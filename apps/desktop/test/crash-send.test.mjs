import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { buildSync } from 'esbuild';

// 子の Electron が固まったときに止めるまでの時間。テストする処理は WORK_LIMIT、負荷で遅くなる Electron の起動は STARTUP_LIMIT。
const WORK_LIMIT = 15_000;
const STARTUP_LIMIT = 120_000;

// 同じ保存先を使う別Electronプロセス。実際のnet.fetchから届いた本文も検査する。
test('クラッシュの送信: 環境による禁止・429・同意切替・時計の巻き戻りを再起動後も守る', { timeout: 600_000 }, async t => {
  const desktop = fileURLToPath(new URL('..', import.meta.url));
  const cache = path.resolve(desktop, '../../node_modules/.cache');
  fs.mkdirSync(cache, { recursive: true });
  const dir = fs.mkdtempSync(path.join(cache, 'crash-send-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bundle = path.join(dir, 'fixture.cjs');
  buildSync({ entryPoints: [path.join(desktop, 'test/fixtures/crash-send.cjs')], outfile: bundle, bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'warning' });
  let status = 204;
  const received = [];
  let hold = false;
  let held = false;
  let aborted = 0;
  const awaitingRequest = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === '/pending') {
      if (held) res.writeHead(204).end();
      else awaitingRequest.push(res);
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.equal(req.url, '/crash');
    received.push(JSON.parse(body));
    if (hold) {
      held = true;
      res.on('close', () => aborted++);
      for (const ready of awaitingRequest.splice(0)) ready.writeHead(204).end();
      return; // off が通信を切るまで、応答を返さない。
    }
    res.writeHead(status).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile);
  const settingsFile = path.join(profile, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ crashReports: true, optedIn: false }));
  const settings = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const entries = () => fs.readFileSync(path.join(profile, 'diagnostics/crash-log.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const run = (action, extra = {}) => new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'DO_NOT_TRACK', 'GNOSIS_ECHO_TELEMETRY_DISABLED', 'CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'CIRCLECI', 'TRAVIS', 'BUILDKITE', 'JENKINS_URL', 'TEAMCITY_VERSION']) delete env[key];
    Object.assign(env, { ECHO_TELEMETRY_URL: url, ...extra });
    const args = [bundle, profile, action];
    const headless = process.platform === 'linux' && !env.DISPLAY;
    const child = spawn(headless ? 'xvfb-run' : electron, headless ? ['-a', electron, ...args] : args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let done = false;
    let cutAfterDone = false;
    // 固まったら止める。起動できたという印（fixture の whenReady の直後）までは長く待つ（#1168）: CPU が混んでいると
    // Electron の起動だけで 15 秒を超える。印から、終わったという印（fixture の最後）までを 15 秒で待つ。
    // 終わりの印の後の Electron の後片付けは待ちすぎない（#1157）: CPU が混んでいると、Chromium が終了前に
    // 必ず済ませる仕事（session を作ると始まる DB の初期化など）が優先度の低いスレッドで順番を待ち、
    // quit から終わるまで数十秒かかることがある。確かめたい送信・保存はその前に済んでいる。
    let stage = '起動';
    let timer = setTimeout(() => child.kill('SIGKILL'), STARTUP_LIMIT);
    const collect = b => {
      output += b;
      if (stage === '起動' && output.includes('crash-send:ready\n')) {
        stage = '処理';
        clearTimeout(timer);
        timer = setTimeout(() => child.kill('SIGKILL'), WORK_LIMIT);
      }
      if (done || !output.includes('crash-send:done\n')) return;
      done = true;
      stage = '後片付け';
      clearTimeout(timer);
      timer = setTimeout(() => { cutAfterDone = true; child.kill('SIGKILL'); }, 3_000);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      // 自分で閉じたなら 0 で終わること（3 秒以内の後片付けで落ちたら気づく。打ち切った回は見ない）
      if (code === 0 || cutAfterDone) resolve();
      else reject(new Error(`${action}: exit ${code}/${signal}（${stage}の途中）\n${output}`));
    });
  });

  for (const blocked of [{ DO_NOT_TRACK: '1' }, { CI: 'false' }, { GNOSIS_ECHO_TELEMETRY_DISABLED: '1' }]) await run('record-send', blocked);
  assert.equal(entries().length, 3);
  assert.ok(entries().every(e => e.share !== true && !e.consentId));
  assert.equal(received.length, 0);
  await run('flush'); // 禁止解除後にも、同じ保存先の古い記録は送らない。
  assert.equal(received.length, 0);

  await run('record');
  const captured = entries().at(-1);
  assert.equal(captured.share, true);
  assert.equal(captured.consentId, settings().crashConsentId);
  const before = settings().crashReportedUpTo;
  for (const retryable of [429, 503, 408]) {
    status = retryable;
    await run('flush', { TEST_APP_VERSION: '0.2.0' });
    assert.equal(settings().crashReportedUpTo, before, `${retryable} must not mark delivered`);
    assert.equal(received.at(-1).reports.length, 1);
    assert.equal(received.at(-1).reports[0].common.appVersion, '0.1.0');
    assert.deepEqual(Object.keys(received.at(-1).reports[0]).sort(), ['common', 'exitCode', 'kind', 'reason']);
    assert.equal('installId' in received.at(-1).reports[0].common, false);
  }
  status = 204;
  await run('flush');
  assert.equal(settings().crashReportedUpTo, captured.at);
  const delivered = received.length;
  await run('flush');
  assert.equal(received.length, delivered);

  // 429で残った記録は、時計を戻したoff→onの後も復活しない。
  status = 429;
  await run('record-send');
  const oldConsent = settings().crashConsentId;
  const throttled = received.length;
  status = 204;
  await run('rollback');
  assert.notEqual(settings().crashConsentId, oldConsent);
  await run('flush');
  assert.equal(received.length, throttled);
  await run('record-send'); // 新しい同意の記録は送れる。
  assert.equal(received.length, throttled + 1);

  hold = true;
  await run('race');
  hold = false;
  assert.equal(aborted, 1, 'off must close the pending HTTP response');
  assert.equal(entries().at(-1).exitCode, 22);
  assert.notEqual(entries().at(-1).share, true);
  const afterRace = received.length;
  await run('flush');
  assert.equal(received.length, afterRace);

  status = 400; // 恒久的に不正な記録を起動のたびに送り続けない。
  await run('record-send');
  const invalid = received.length;
  await run('flush');
  assert.equal(received.length, invalid);
});
