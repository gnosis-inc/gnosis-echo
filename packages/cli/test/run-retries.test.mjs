// #1074: run --retries。1 回目に落ちて 2 回目に通ったテストは、成功かつ flaky として返す。
// 先に `npm run build` で core と runner の dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.GNOSIS_ECHO_LANG = 'ja';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const repo = path.resolve(here, '../../..');
const core = await import(pathToFileURL(path.join(repo, 'packages/core/dist/index.js')).href);

const TEST_YAML = `id: top
title: トップを見る
purpose: トップが開ける
features: [トップ]
nodes:
  - id: a1
    steps:
      - { action: goto, path: /, describe: トップを開く }
  - id: c1
    after: [a1]
    check:
      confirms: トップ
      causedBy: a1
      steps:
        - { action: expectVisible, text: トップ, describe: 見出しが出る }
`;

/**
 * ブラウザでの 1 回目のページ読み込みだけ「準備中」を返す（コールドスタートの代わり）。
 * ウォームアップ（node の fetch）と favicon は数えない
 */
async function setup(failFirst, config = {}) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico' || !/Mozilla/.test(req.headers['user-agent'] ?? '')) {
      res.writeHead(req.url === '/favicon.ico' ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><h1>トップ</h1></body></html>');
      return;
    }
    hits++;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><body><h1>${hits <= failFirst ? '準備中' : 'トップ'}</h1></body></html>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-run-retries-'));
  const p = new core.Project(dir);
  p.writeConfig({ name: 'retries', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 1500, headed: false, accounts: [], ...config });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests', 'top.yaml'), TEST_YAML);
  const userData = path.join(dir, '_userdata');
  const env = { ...process.env, GNOSIS_ECHO_SESSIONS_DIR: path.join(dir, '_sessions'), GNOSIS_ECHO_USER_DATA: userData, GNOSIS_ECHO_RUNS_QUOTA_MB: '0' };
  core.acceptTerms(userData, 'cli');
  const cli = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, ...args, '--project', dir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c.toString()));
      child.stderr.on('data', (c) => (stderr += c.toString()));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  return { server, dir, cli, project: core.openProjectWithEvidence(dir, userData).project, hits: () => hits };
}

test('run --retries 1: 1 回目に落ちて 2 回目に通ったテストは成功かつ flaky', async () => {
  const s = await setup(1);
  try {
    const r = await s.cli('run', '--retries', '1', '--json');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const j = JSON.parse(r.stdout);
    assert.equal(j.passed, 1);
    assert.equal(j.failed, 0);
    assert.equal(j.flaky, 1);
    const c = j.cases[0];
    assert.equal(c.status, 'passed');
    assert.equal(c.flaky, true);
    assert.equal(c.attempts, 2);
    const dir = s.project.caseResultDir(j.runId, 'top');
    const res = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
    assert.equal(res.status, 'passed');
    assert.equal(res.flaky, true);
    assert.equal(res.attempts, 2);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'attempt-1', 'result.json'), 'utf8')).status, 'failed', '落ちた回の結果が残る');
    assert.ok(fs.readdirSync(path.join(dir, 'attempt-1')).length > 1, '落ちた回の画像・録画なども一緒に残る');
    assert.ok(fs.existsSync(path.join(dir, 'accounts.json')));
  } finally {
    s.server.close();
  }
});

test('project.yaml の retries が既定になる（--retries が優先）', async () => {
  const s = await setup(1, { retries: 1 });
  try {
    const r = await s.cli('run', '--json');
    const j = JSON.parse(r.stdout);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(j.cases[0].flaky, true);
  } finally {
    s.server.close();
  }
});

test('run: やり直しなし（既定）なら落ちたまま。--retries の不正な値は断る', async () => {
  const s = await setup(1000);
  try {
    const r = await s.cli('run', '--json');
    assert.equal(r.status, 1);
    const j = JSON.parse(r.stdout);
    assert.equal(j.failed, 1);
    assert.equal(j.flaky, 0);
    assert.equal(j.cases[0].attempts, undefined);
    // 最後まで落ちるなら、やり直した回数だけ attempts に残り、flaky ではない
    const r2 = await s.cli('run', '--retries', '1', '--json');
    assert.equal(r2.status, 1);
    const j2 = JSON.parse(r2.stdout);
    assert.equal(j2.cases[0].attempts, 2);
    assert.equal(j2.cases[0].flaky, undefined);
    for (const args of [['--retries'], ['--retries', ''], ['--retries=']]) {
      const none = await s.cli('run', ...args);
      assert.notEqual(none.status, 0, args.join(' '));
      assert.match(none.stderr + none.stdout, /--retries は 0〜10/);
    }
    const bad = await s.cli('run', '--retries', 'x');
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr + bad.stdout, /--retries は 0〜10/);
  } finally {
    s.server.close();
  }
});
