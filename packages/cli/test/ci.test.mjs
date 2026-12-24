// gnosis-echo ci: 設定の読み方と、status / tick / pause の動き（runner は無いので、起動・書き換えは --dry-run で見る）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.GNOSIS_ECHO_LANG = 'ja';
const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const { parseCiConfig, decideWithPause, acquireLock } = await import('../dist/ci.js');

test('設定は reach と gitlab を読み、~ を展開し、誤りを集める', () => {
  const { config, problems } = parseCiConfig(
    'reach: [https://gitlab.example.com/api/v4/version, ftp://x]\npolicy: { maxJobs: 2 }\n' +
      'gitlab: { config: ~/.gitlab-runner/config.toml, label: a.b, dockerSocket: /tmp/d.sock }\n');
  assert.deepEqual(problems, []);
  assert.deepEqual(config.reach, ['https://gitlab.example.com/api/v4/version']);
  assert.equal(config.policy.maxJobs, 2);
  assert.equal(config.gitlab.config, path.join(os.homedir(), '.gitlab-runner/config.toml'));
  const bad = parseCiConfig('policy: { maxJobs: -1 }\ngitlab: { label: a }\n');
  assert.equal(bad.problems.length, 3); // reach が無い・maxJobs・gitlab の欠け
  assert.ok(bad.problems.includes('policy.maxJobs は 0 以上の整数で書いてください'), JSON.stringify(bad.problems));
});

test('gitlab の相対パスは設定ファイルの置き場を基準にする（launchd の作業フォルダ / に引きずられない）', () => {
  const base = path.join(os.tmpdir(), 'echo-ci-conf');
  const { config, problems } = parseCiConfig(
    'reach: [https://gitlab.example.com/]\ngitlab: { config: runner/config.toml, label: a.b, dockerSocket: ../vm/docker.sock }\n', base);
  assert.deepEqual(problems, []);
  assert.equal(config.gitlab.config, path.join(base, 'runner/config.toml'));
  assert.equal(config.gitlab.dockerSocket, path.join(os.tmpdir(), 'vm/docker.sock'));
});

test('止めている間は 0 本、期限を過ぎたら元の決め方', () => {
  const d = { jobs: 3, code: 'idle', reason: '' };
  assert.deepEqual(decideWithPause(d, { pausedUntil: 2000 }, 1000), { ...d, jobs: 0, paused: true });
  assert.deepEqual(decideWithPause(d, { pausedUntil: 2000 }, 3000), { ...d, paused: false });
});

test('status / tick --dry-run / pause を CLI から', async (t) => {
  const server = http.createServer((_req, res) => {
    res.statusCode = 401;
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-ci-'));
  const runnerConfig = path.join(dir, 'config.toml');
  fs.writeFileSync(runnerConfig, 'concurrent = 99\n');
  const config = path.join(dir, 'ci-host.yaml');
  fs.writeFileSync(config, `reach: [http://127.0.0.1:${server.address().port}/api/v4/version]\n` +
    `gitlab: { config: ${runnerConfig}, label: test.echo.no-such-runner, dockerSocket: ${path.join(dir, 'none.sock')} }\n`);
  const env = { ...process.env, GNOSIS_ECHO_PLAIN_NODE: '1', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' };
  const ci = (...args) => new Promise((resolve, reject) => {
    // サーバーを同じプロセスで動かすので、子は非同期で待つ
    import('node:child_process').then(({ execFile }) =>
      execFile(process.execPath, [bin, 'ci', ...args, '--config', config], { env, encoding: 'utf8' }, (e, stdout) => (e ? reject(e) : resolve(stdout))));
  });

  const status = JSON.parse(await ci('status', '--json'));
  assert.equal(status.host.reachable, true);
  assert.ok(['busy', 'idle'].includes(status.code), status.code);
  assert.equal(status.runnerRunning, false);

  const tick = JSON.parse(await ci('tick', '--dry-run', '--json'));
  assert.ok(tick.actions.some((x) => x.kind === 'start'), JSON.stringify(tick.actions));
  assert.ok(tick.done.includes('runner を起動'), JSON.stringify(tick.done));
  // 試しだけなので書き換えない
  assert.equal(fs.readFileSync(runnerConfig, 'utf8'), 'concurrent = 99\n');

  // 鍵を待っている間に handoff の印が置かれたら、鍵を取った後に読み直して runner を起こさない
  const lock = path.join(dir, 'ci-host.lock');
  fs.mkdirSync(lock);
  const waiting = ci('tick', '--dry-run', '--json');
  await new Promise((r) => setTimeout(r, 1500));
  fs.writeFileSync(path.join(dir, 'ci-host-state.json'), JSON.stringify({ handoffAt: Date.now() }));
  fs.rmSync(lock, { recursive: true });
  const held = JSON.parse(await waiting);
  assert.equal(held.code, 'handoff');
  assert.deepEqual(held.actions, []);
  fs.writeFileSync(path.join(dir, 'ci-host-state.json'), '{}');

  await ci('pause', '5');
  const paused = JSON.parse(await ci('status', '--json'));
  assert.equal(paused.code, 'paused');
  assert.equal(paused.jobs, 0);
  await ci('resume');
  assert.notEqual(JSON.parse(await ci('status', '--json')).code, 'paused');
});

test('設定が無ければ書き方の場所を言って止まる', () => {
  const r = (() => {
    try {
      execFileSync(process.execPath, [bin, 'ci', 'status', '--config', path.join(os.tmpdir(), 'no-such-ci-host.yaml')],
        { env: { ...process.env, GNOSIS_ECHO_PLAIN_NODE: '1' }, encoding: 'utf8', stdio: 'pipe' });
      return null;
    } catch (e) {
      return e;
    }
  })();
  assert.ok(r);
  assert.match(r.stderr, /設定がありません/);
});

test('鍵は 1 つずつ。持ち主が離せば次が取れ、待ちきれなければ null', async () => {
  const lock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-ci-lock-')), 'ci-host.lock');
  const release = await acquireLock(lock, 0);
  assert.ok(release);
  assert.equal(await acquireLock(lock, 300), null);
  setTimeout(release, 100);
  const second = await acquireLock(lock, 2000);
  assert.ok(second);
  second();
  // 落ちたプロセスが残した古い鍵は取り直せる
  fs.mkdirSync(lock);
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(lock, old, old);
  const third = await acquireLock(lock, 0);
  assert.ok(third);
  third();
});

test('install --dry-run は書く plist と動かすコマンドを出すだけ（launchd に触らない）', { skip: process.platform !== 'darwin' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-ci-install-'));
  const config = path.join(dir, 'ci-host.yaml');
  fs.writeFileSync(config, 'reach: [http://127.0.0.1:9/]\ngitlab: { config: /tmp/none.toml, label: test.echo.install, dockerSocket: /tmp/none.sock }\n');
  // gitlab-runner が無い環境でも試せるよう、偽物を PATH の先頭に置く
  const bin2 = path.join(dir, 'bin');
  fs.mkdirSync(bin2);
  fs.writeFileSync(path.join(bin2, 'gitlab-runner'), '#!/bin/sh\n', { mode: 0o755 });
  const env = { ...process.env, GNOSIS_ECHO_PLAIN_NODE: '1', PATH: `${bin2}:${process.env.PATH}`, HTTPS_PROXY: 'http://proxy.example:8080' };
  const out = execFileSync(process.execPath, [bin, 'ci', 'install', '--dry-run', '--config', config], { env, encoding: 'utf8' });
  assert.match(out, /LaunchAgents\/test\.echo\.install\.plist: runner 本体/);
  assert.ok(out.includes(`${path.join(bin2, 'gitlab-runner')} run --config /tmp/none.toml`), out);
  assert.match(out, /test\.echo\.install\.tick\.plist: 30 秒ごとの ci tick/);
  assert.ok(out.includes(`ci tick --config ${config}`), out);
  assert.match(out, /環境変数: PATH, .*HTTPS_PROXY/);
  assert.ok(!fs.existsSync(path.join(os.homedir(), 'Library', 'LaunchAgents', 'test.echo.install.plist')));
  const un = execFileSync(process.execPath, [bin, 'ci', 'uninstall', '--dry-run', '--config', config], { env, encoding: 'utf8' });
  assert.match(un, /外すもの: test\.echo\.install, test\.echo\.install\.tick, test\.echo\.install\.sleep/);
  const j = JSON.parse(execFileSync(process.execPath, [bin, 'ci', 'install', '--dry-run', '--json', '--config', config], { env, encoding: 'utf8' }));
  assert.deepEqual(j.agents.slice(0, 2).map((a) => a.role), ['runner', 'tick']);
  assert.equal(j.agents[1].args.at(-1), config);
  // LaunchAgents の外を指すラベルは断る
  fs.writeFileSync(config, 'reach: [http://127.0.0.1:9/]\ngitlab: { config: /tmp/none.toml, label: ../Preferences/x, dockerSocket: /tmp/none.sock }\n');
  assert.throws(() => execFileSync(process.execPath, [bin, 'ci', 'uninstall', '--config', config], { env, encoding: 'utf8', stdio: 'pipe' }), /gitlab\.label/);
});
