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
const given = process.argv.slice(2);
fs.writeFileSync(process.env.FAKE_ARGS, JSON.stringify(given));
const args = process.env.FAKE_OWN ? [] : given;
const say = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
say({ type: 'run:start', caseId: 'top', title: 'トップを見る', totalSteps: 1 });
const done = () => { say({ type: 'step:end', record: { index: 0, describe: 'トップを開く', status: 'passed' } }); say({ type: 'run:end', status: 'passed' }); process.exit(0); };
if (!args.includes('--attach')) { if (process.env.FAKE_HUMAN) say({ type: 'await:user', index: 0, message: '印を押す' }); else done(); }
if (args.includes('--attach')) say({ type: 'tab:open', channel: 'b1', account: 'default', device: 'pc' });
let buf = '';
process.stdin.on('data', (c) => {
  buf += c;
  for (const line of buf.split('\\n').slice(0, -1)) {
    const m = JSON.parse(line);
    if (m.type === 'tab:ready') { say({ type: 'cdp:out', channel: 'b1', data: '{"id":1}' }); }
    if (m.type === 'cdp:in' && process.env.FAKE_HUMAN) say({ type: 'await:user', index: 0, message: '印を押す' });
    else if (m.type === 'cdp:in') { say({ type: 'tab:close', channel: 'b1' }); done(); }
    if (m.type === 'user:continue') done();
    if (m.type === 'run:cancel') { say({ type: 'run:end', status: 'failed' }); process.exit(0); }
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
  p.writeConfig({ name: 'attach', baseUrl: `http://127.0.0.1:${site.address().port}`, stepTimeoutMs: 1500, accounts: [] });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests', 'top.yaml'), TEST_YAML);
  const runner = path.join(dir, '_runner.cjs');
  fs.writeFileSync(runner, FAKE_RUNNER);
  const argsFile = path.join(dir, '_args.json');
  const userData = path.join(dir, '_userdata');
  core.acceptTerms(userData, 'cli');
  const { CI: _ci, GITHUB_ACTIONS: _gha, ...base } = process.env;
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
  return { dir, userData, cli, cliWith, ranRunner: () => fs.existsSync(argsFile), runnerArgs: () => JSON.parse(fs.readFileSync(argsFile, 'utf8')) };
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

test('run: --headed は無くなったと伝え、走らせずに終わる（--no-headed は今までどおり受ける）', async () => {
  const s = setup();
  const r = await s.cli('run', '--test', 'top', '--headed');
  assert.equal(r.status, 2, r.stderr + r.stdout);
  assert.match(r.stderr, /--headed は無くなりました.*echo のアプリ/);
  assert.equal(s.ranRunner(), false);
  assert.equal((await s.cli('run', '--test', 'top', '--no-headed')).status, 0);
});

/** 頼みを受けてタブを貸し、awaitUser が来たら onHuman に任せるアプリ */
const humanApp = (s, onHuman) => {
  const got = [];
  return core
    .serveControl({
      app: 'human',
      userData: s.userData,
      handle: async () => ({ ok: true, op: 'status', projectRoot: s.dir }),
      link: (_req, conn) => {
        conn.send({ ok: true });
        conn.onMessage((m) => {
          got.push(m.type);
          if (m.type === 'tab:open') conn.send({ type: 'tab:ready', channel: m.channel });
          if (m.type === 'cdp:out') conn.send({ type: 'cdp:in', channel: m.channel, data: '{}' });
          if (m.type === 'await:user') onHuman(conn, m);
        });
      },
    })
    .then(({ close }) => ({ got, close }));
};

test('run: 手での操作はアプリに知らせて待ち、続けるで進み、やめるで失敗にする', async () => {
  const s = setup();
  for (const [answer, status] of [['user:continue', 0], ['run:cancel', 1]]) {
    const messages = [];
    const app = await humanApp(s, (conn, m) => (messages.push(m.message), setTimeout(() => conn.send({ type: answer }), 50)));
    try {
      const r = await s.cliWith({ FAKE_HUMAN: '1' }, 'run', '--test', 'top');
      assert.equal(r.status, status, r.stderr + r.stdout);
      assert.deepEqual(messages, ['印を押す']);
    } finally {
      app.close();
    }
  }
});

test('run: アプリにつないでいても、テストが自前のブラウザで走るなら、手での操作は待たずに理由を言って止まる', async () => {
  const s = setup();
  const app = await humanApp(s, () => undefined);
  try {
    const r = await s.cliWith({ FAKE_HUMAN: '1', FAKE_OWN: '1' }, 'run', '--test', 'top');
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.match(r.stdout + r.stderr, /アプリの中で実行してください/);
    assert.ok(s.runnerArgs().includes('--human-on-tab'));
    assert.ok(!app.got.includes('await:user'));
  } finally {
    app.close();
  }
});

test('run: --auto-continue なら待たずに進み、アプリにも待っていると知らせない', async () => {
  const s = setup();
  const app = await humanApp(s, () => undefined);
  try {
    const r = await s.cliWith({ FAKE_HUMAN: '1' }, 'run', '--test', 'top', '--auto-continue');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(!app.got.includes('await:user'));
    assert.equal(s.runnerArgs().includes('--human-on-tab'), false);
  } finally {
    app.close();
  }
});

test('run: アプリを使えないとき、手での操作は待たずに止まり、アプリで流す道を案内する', async () => {
  const s = setup();
  const r = await s.cliWith({ FAKE_HUMAN: '1' }, 'run', '--test', 'top');
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stdout + r.stderr, /awaitUser でブロックしています/);
  assert.equal(s.runnerArgs().includes('--attach'), false);
});

/** login-link に、決めた知らせを順に返すアプリ */
const loginApp = (s, replies, over = {}) => {
  const got = { reqs: [], msgs: [] };
  return core
    .serveControl({
      app: 'login',
      userData: s.userData,
      handle: async () => ({ ok: true, op: 'status', projectRoot: s.dir }),
      link: (req, conn) => {
        got.reqs.push(req);
        conn.onMessage((m) => got.msgs.push(m.type));
        conn.send({ ok: true });
        for (const r of replies) conn.send(r);
      },
      ...over,
    })
    .then(({ close }) => ({ got, close }));
};

test('login: アプリに頼み、保存できたら終わる。窓のためのランナーは起こさない', async () => {
  const s = setup();
  const app = await loginApp(s, [{ type: 'login:saved' }]);
  try {
    const r = await s.cli('login', '--json');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(JSON.parse(r.stdout), { account: 'default', saved: true });
    assert.deepEqual(app.got.reqs, [{ op: 'login-link', projectRoot: s.dir, account: 'default' }]);
    assert.equal(s.ranRunner(), false);
  } finally {
    app.close();
  }
});

test('login: 人がやめた・タブが閉じた・アプリが断ったら、理由を出して終了コード 1', async () => {
  const s = setup();
  for (const [replies, want] of [
    [[{ type: 'login:cancelled' }], /ログインを保存しませんでした/],
    [[{ type: 'login:gone' }], /タブが閉じられた/],
    [[{ type: 'login:failed', error: '鍵がない' }], /鍵がない/],
  ]) {
    const app = await loginApp(s, replies);
    try {
      const r = await s.cli('login');
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, want);
    } finally {
      app.close();
    }
  }
  const app = await loginApp(s, [], { link: (_q, conn) => (conn.send({ ok: false, error: 'このテスト先は使えません' }), conn.close()) });
  try {
    const r = await s.cli('login');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /このテスト先は使えません/);
  } finally {
    app.close();
  }
});

test('login: アプリが動いていない・別の userData のアプリだけなら、アプリを開くよう案内して終了コード 1', async () => {
  const s = setup();
  const alone = await s.cli('login');
  assert.equal(alone.status, 1);
  assert.match(alone.stderr, /echo のアプリが動いていません.*アプリを開いて/);
  const app = await loginApp(s, [{ type: 'login:saved' }], { userData: '/elsewhere' });
  try {
    assert.equal((await s.cli('login')).status, 1);
    assert.equal(app.got.reqs.length, 0);
  } finally {
    app.close();
  }
});
