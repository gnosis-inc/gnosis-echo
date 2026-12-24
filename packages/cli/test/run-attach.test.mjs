// 段 2: CLI の run は、このテスト先を開いている echo のアプリが動いていれば、そのタブで走らせる（runner --attach）。
// アプリの代わりは core の serveControl（link でつなぎっぱなし）、ランナーの代わりは GNOSIS_ECHO_RUNNER の小さなスクリプト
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

// Unix ソケットのパスは 104 バイトまでなので、短い所を家にする
const home = fs.mkdtempSync(process.platform === 'win32' ? path.join(os.tmpdir(), 'ec-') : '/tmp/ec-');
process.env.HOME = home;
process.env.USERPROFILE = home;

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

/** --attach ならタブを頼み、tab:ready を待ってから通ったことにする。無ければそのまま通る。受けた引数は args.json に */
const FAKE_RUNNER = `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(process.env.FAKE_ARGS, JSON.stringify(args));
fs.writeFileSync(process.env.FAKE_ARGS + '.headed', String(process.env.GNOSIS_ECHO_HEADED));
const say = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
say({ type: 'run:start', caseId: 'top', title: 'トップを見る', totalSteps: 1 });
const done = () => { say({ type: 'step:end', record: { index: 0, describe: 'トップを開く', status: 'passed' } }); say({ type: 'run:end', status: 'passed' }); process.exit(0); };
if (!args.includes('--attach')) done();
say({ type: 'tab:open', channel: 'b1', account: 'default', device: 'pc' });
let buf = '';
process.stdin.on('data', (c) => {
  buf += c;
  for (const line of buf.split('\\n').slice(0, -1)) {
    const m = JSON.parse(line);
    if (m.type === 'tab:ready') { say({ type: 'cdp:out', channel: 'b1', data: '{"id":1}' }); }
    if (m.type === 'cdp:in') { say({ type: 'tab:close', channel: 'b1' }); done(); }
  }
  buf = buf.slice(buf.lastIndexOf('\\n') + 1);
});
`;

// 起動の確かめ（ウォームアップ）が答えるように、小さなサーバーを置く
const site = http.createServer((_req, res) => res.end('<h1>トップ</h1>'));
await new Promise((r) => site.listen(0, '127.0.0.1', r));
site.unref();

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-run-attach-'));
  const p = new core.Project(dir);
  p.writeConfig({ name: 'attach', baseUrl: `http://127.0.0.1:${site.address().port}`, stepTimeoutMs: 1500, headed: true, accounts: [] });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests', 'top.yaml'), TEST_YAML);
  const runner = path.join(dir, '_runner.cjs');
  fs.writeFileSync(runner, FAKE_RUNNER);
  const argsFile = path.join(dir, '_args.json');
  const userData = path.join(dir, '_userdata');
  core.acceptTerms(userData, 'cli');
  const { CI: _ci, GITHUB_ACTIONS: _gha, GNOSIS_ECHO_HEADED: _h, ...base } = process.env;
  const env = { ...base, HOME: home, USERPROFILE: home, GNOSIS_ECHO_RUNNER: runner, FAKE_ARGS: argsFile, GNOSIS_ECHO_SESSIONS_DIR: path.join(dir, '_sessions'), GNOSIS_ECHO_USER_DATA: userData, GNOSIS_ECHO_RUNS_QUOTA_MB: '0' };
  const cliWith = (extraEnv, ...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, ...args, '--project', dir], { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c.toString()));
      child.stderr.on('data', (c) => (stderr += c.toString()));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  const cli = (...args) => cliWith({}, ...args);
  return { dir, userData, cli, cliWith, headed: () => fs.readFileSync(`${argsFile}.headed`, 'utf8'), runnerArgs: () => JSON.parse(fs.readFileSync(argsFile, 'utf8')) };
}

test('run: このテスト先を開いたアプリがあれば、そのタブで走らせ（--attach）、タブの頼み・CDP・手の結果をアプリへ流し、答えをランナーへ返す', async () => {
  const s = setup();
  const links = [];
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => (req.op === 'status' ? { ok: true, op: 'status', projectRoot: s.dir } : { ok: false, error: 'x' }),
    link: (req, conn) => {
      const got = { req, msgs: [], closed: false };
      links.push(got);
      conn.send({ ok: true });
      conn.onMessage((m) => {
        got.msgs.push(m.type);
        if (m.type === 'tab:open') conn.send({ type: 'tab:ready', channel: m.channel });
        if (m.type === 'cdp:out') conn.send({ type: 'cdp:in', channel: m.channel, data: '{"id":1,"result":{}}' });
      });
      conn.onClose(() => (got.closed = true));
    },
  });
  try {
    const r = await s.cli('run', '--test', 'top');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(s.runnerArgs().includes('--attach'));
    assert.match(r.stdout, /echo のアプリ（gnosis-echo-test \d+）のタブで走らせます/);
    assert.equal(links.length, 1);
    assert.equal(links[0].req.op, 'run-link');
    assert.equal(links[0].req.title, 'top');
    assert.deepEqual(links[0].req.accounts, ['default']);
    assert.equal(links[0].req.token, undefined);
    // 画面の写し・AI への問いは流さない。run:start もアプリの行は自分で作るので流さない
    assert.deepEqual(links[0].msgs, ['tab:open', 'cdp:out', 'tab:close', 'step:end', 'run:end']);
    for (let i = 0; i < 200 && !links[0].closed; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(links[0].closed, true);
  } finally {
    close();
  }
});

test('run --no-login・環境変数のログイン・アプリが無い: 自前のブラウザで走らせる（--attach を付けない）', async () => {
  const s = setup();
  const r1 = await s.cli('run', '--test', 'top');
  assert.equal(r1.status, 0, r1.stderr + r1.stdout);
  assert.ok(!s.runnerArgs().includes('--attach'));
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async () => ({ ok: true, op: 'status', projectRoot: s.dir }),
    link: () => assert.fail('ログインを自分で決めたのにタブを頼んだ'),
  });
  try {
    // ログインを自分で決めたときも、人のログイン状態のタブは使わない
    const envLogin = { [core.accountEnvName('default', 'USERNAME')]: 'u', [core.accountEnvName('default', 'PASSWORD')]: 'p', [core.accountEnvName('default', 'ORIGIN')]: 'http://127.0.0.1' };
    for (const [extraEnv, extra] of [[{}, ['--no-login']], [envLogin, []]]) {
      const r2 = await s.cliWith(extraEnv, 'run', '--test', 'top', ...extra);
      assert.equal(r2.status, 0, r2.stderr + r2.stdout);
      assert.ok(!s.runnerArgs().includes('--attach'), extra.join(' ') || 'env');
    }
  } finally {
    close();
  }
});

test('run: アプリがタブを断ったら、理由を言って自前のブラウザで走らせる', async () => {
  const s = setup();
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async () => ({ ok: true, op: 'status', projectRoot: s.dir }),
    link: (_req, conn) => {
      conn.send({ ok: false, error: 'テスト先を開いていません' });
      conn.close();
    },
  });
  try {
    const r = await s.cli('run', '--test', 'top');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(!s.runnerArgs().includes('--attach'));
    assert.match(r.stdout, /自前のブラウザで走らせます: テスト先を開いていません/);
  } finally {
    close();
  }
});

test('run: 前に出ているのが別のテスト先でも、同じ userData のアプリが貸してくれればそのタブで走らせる。userData の違うアプリには頼まない', async () => {
  const s = setup();
  const asked = [];
  const serve = (app, userData) =>
    core.serveControl({
      app,
      userData,
      handle: async () => ({ ok: true, op: 'status', projectRoot: os.tmpdir() }),
      link: (_req, conn) => {
        asked.push(app);
        conn.send({ ok: true });
        conn.onMessage((m) => {
          if (m.type === 'tab:open') conn.send({ type: 'tab:ready', channel: m.channel });
          if (m.type === 'cdp:out') conn.send({ type: 'cdp:in', channel: m.channel, data: '{"id":1,"result":{}}' });
        });
      },
    });
  const stranger = await serve('stranger', path.join(s.dir, '_other'));
  try {
    const alone = await s.cli('run', '--test', 'top');
    assert.equal(alone.status, 0, alone.stderr + alone.stdout);
    assert.ok(!s.runnerArgs().includes('--attach'));
    assert.deepEqual(asked, []);
  } finally {
    stranger.close();
  }
  const mine = await serve('mine', s.userData);
  try {
    const r = await s.cli('run', '--test', 'top');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(s.runnerArgs().includes('--attach'));
    assert.deepEqual(asked, ['mine']);
    // 無くした --own-browser が付いた古い手順も、断らずに echo のタブで走らせる
    const old = await s.cli('run', '--own-browser', '--test', 'top');
    assert.equal(old.status, 0, old.stderr + old.stdout);
    assert.match(old.stderr, /--own-browser は無くなりました/);
    assert.ok(s.runnerArgs().includes('--attach'));
  } finally {
    mine.close();
  }
});

test('run: project.yaml が headed: true でも、窓を出すのは --headed のときだけ', async () => {
  const s = setup();
  for (const [args, want] of [[[], '0'], [['--headed'], '1']]) {
    const r = await s.cli('run', '--test', 'top', ...args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(s.headed(), want, args.join(' ') || '（なし）');
  }
});
