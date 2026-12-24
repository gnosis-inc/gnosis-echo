// 動いているアプリへの口（CLI → アプリ）: 案内のファイル・合言葉・1 行の頼みと答え
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callApp, callerLabel, cleanCaller, controlDir, findApp, linkApp, listRunningApps, redactStorage, resolveControlTab, serveControl, setControlCaller } from '../dist/index.js';

// Unix ソケットのパスは 104 バイトまでなので、短い所を家にする
const home = fs.mkdtempSync(process.platform === 'win32' ? path.join(os.tmpdir(), 'ec-') : '/tmp/ec-');
process.env.HOME = home;
process.env.USERPROFILE = home;

test('口を開くと案内が書かれ（本人だけ読める）、合言葉つきの頼みに答える。閉じると案内が消える', async () => {
  const seen = [];
  const { info, close } = await serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      seen.push(req.op);
      if (req.op === 'act') return { ok: true, op: 'act', results: req.steps.map((_, i) => ({ n: i + 1, describe: 'x', ok: true })), stopped: false, page: null };
      return { ok: true, op: 'read', page: { url: 'u', title: 't', outline: '- button "保存"' } };
    },
  });
  try {
    const apps = listRunningApps();
    assert.equal(apps.length, 1);
    assert.equal(apps[0].endpoint, info.endpoint);
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(controlDir(), `${process.pid}.json`)).mode & 0o777, 0o600);
    const r = await callApp(apps[0], { op: 'read' });
    assert.deepEqual(r, { ok: true, op: 'read', page: { url: 'u', title: 't', outline: '- button "保存"' } });
    const a = await callApp(apps[0], { op: 'act', steps: [{}, {}] });
    assert.equal(a.ok && a.op === 'act' && a.results.length, 2);
    const bad = await callApp({ ...apps[0], token: 'x'.repeat(48) }, { op: 'read' });
    assert.deepEqual(bad, { ok: false, error: '合言葉が違います' });
    assert.deepEqual(seen, ['read', 'act']);
  } finally {
    close();
  }
  assert.equal(listRunningApps().length, 0);
});

test('つなぎっぱなしの頼み（run-link）: 受けたら閉じるまで行を行き来し、どちらから閉じても切れたと分かる。合言葉違い・受け口の無いアプリは断る', async () => {
  const got = [];
  let appSide;
  const { info, close } = await serveControl({
    app: 'gnosis-echo-test',
    handle: async () => ({ ok: true, op: 'done' }),
    link: (req, conn) => {
      appSide = { req, closed: false };
      conn.send({ ok: true });
      conn.onMessage((m) => conn.send({ echo: m.n }));
      conn.onClose(() => (appSide.closed = true));
    },
  });
  try {
    const link = await linkApp(info, { projectRoot: '/p', title: 't', accounts: ['default'] });
    assert.deepEqual(appSide.req, { op: 'run-link', projectRoot: '/p', title: 't', accounts: ['default'] });
    const back = new Promise((resolve) => link.onMessage((m) => (got.push(m.echo), got.length === 2 && resolve())));
    link.send({ n: 1 });
    link.send({ n: 2 });
    await back;
    assert.deepEqual(got, [1, 2]);
    let cliClosed = false;
    link.onClose(() => (cliClosed = true));
    link.close();
    for (let i = 0; i < 200 && !appSide.closed; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(appSide.closed, true);
    assert.equal(cliClosed, true);
    await assert.rejects(linkApp({ ...info, token: 'x'.repeat(48) }, { projectRoot: '/p', title: 't', accounts: [] }), /合言葉が違います/);
  } finally {
    close();
  }
  const plain = await serveControl({ app: 'gnosis-echo-test', handle: async () => ({ ok: true, op: 'done' }) });
  try {
    await assert.rejects(linkApp(plain.info, { projectRoot: '/p', title: 't', accounts: [] }), /つなぎっぱなしの頼みを受けません/);
  } finally {
    plain.close();
  }
});

test('死んだプロセスの案内は一覧に出さず、消す', () => {
  fs.mkdirSync(controlDir(), { recursive: true });
  const file = path.join(controlDir(), '999999.json');
  fs.writeFileSync(file, JSON.stringify({ pid: 999999, endpoint: '/nowhere.sock', token: 't', app: 'x', startedAt: '2026-01-01' }));
  assert.equal(listRunningApps().length, 0);
  assert.equal(fs.existsSync(file), false);
});

test('findApp: 数字は pid、それ以外は名前（同じ名前なら先頭 = 新しい方）。合わなければ null', () => {
  const apps = [
    { pid: 30, endpoint: 'c', token: 't', app: 'gnosis-echo-dev', startedAt: '2026-10-26T03:00:00Z' },
    { pid: 20, endpoint: 'b', token: 't', app: 'gnosis-echo', startedAt: '2026-10-26T02:00:00Z' },
    { pid: 10, endpoint: 'a', token: 't', app: 'gnosis-echo-dev', startedAt: '2026-10-26T01:00:00Z' },
  ];
  assert.equal(findApp(apps, '20')?.endpoint, 'b');
  assert.equal(findApp(apps, ' 10 ')?.endpoint, 'a');
  assert.equal(findApp(apps, 'gnosis-echo')?.pid, 20);
  assert.equal(findApp(apps, 'gnosis-echo-dev')?.pid, 30);
  assert.equal(findApp(apps, '99'), null);
  assert.equal(findApp(apps, 'echo'), null);
});

test('redactStorage: HttpOnly の Cookie・秘密の名前・JSON のトークン・JWT を伏せ、ほかは残す', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln';
  const v = redactStorage({
    url: 'https://a.test/',
    origin: 'https://a.test',
    cookies: [
      { name: 'sid', value: 'abc', domain: 'a.test', path: '/', expires: 0, httpOnly: true, secure: true },
      { name: 'ui_density', value: 't1', domain: 'a.test', path: '/', expires: 0, httpOnly: false, secure: true },
      { name: 'access_token', value: 'x', domain: 'a.test', path: '/', expires: 0, httpOnly: false, secure: true },
    ],
    localStorage: [
      { name: 'theme', value: 'dark' },
      { name: 'auth', value: JSON.stringify({ user: 'u', stsTokenManager: { accessToken: 'x', expirationTime: 1 } }) },
      { name: 'raw', value: `Bearer ${jwt}` },
    ],
    sessionStorage: [{ name: 'refreshToken', value: 'r' }],
    passkeys: [{ id: 'p', rpId: 'a.test', userName: 'u' }],
  });
  assert.deepEqual(v.cookies.map((c) => c.value), ['***', 't1', '***']);
  assert.equal(v.localStorage[0].value, 'dark');
  const auth = JSON.parse(v.localStorage[1].value);
  assert.equal(auth.user, 'u');
  assert.equal(auth.stsTokenManager, '***');
  assert.equal(v.localStorage[2].value, 'Bearer ***');
  assert.equal(v.sessionStorage[0].value, '***');
  assert.equal('passkeys' in v, false);
});

test('resolveControlTab: タブは id で指す。番号は（いまその番号のタブがあっても）断り、無い id も断る', () => {
  const tabs = [
    { n: 1, id: 't7', session: 'admin@pc', title: 'A', url: 'http://x/a', active: true },
    { n: 2, id: 't3', session: 'admin@pc', title: 'B', url: 'http://x/b', active: false },
  ];
  assert.equal(resolveControlTab(tabs, ' t3 ').tab.id, 't3');
  const byNumber = resolveControlTab(tabs, '2');
  assert.match(byNumber.error, /id でタブを指して/);
  // 番号で頼み直されないよう、いまの 2 番の id は教えない
  assert.doesNotMatch(byNumber.error, /t3/);
  assert.match(resolveControlTab(tabs, 't9').error, /「t9」はありません/);
  // echo が使われずに閉じたタブは、そう答える
  assert.match(resolveControlTab(tabs, 't9', new Set(['t9'])).error, /30 分使われなかったので echo が閉じました/);
  assert.equal(resolveControlTab(tabs, 't3', new Set(['t3'])).tab.id, 't3');
});

test('CLI の名乗り（#1438）: setControlCaller で決めた名前が頼みに添えられ、決めなければ付かない', async () => {
  const seen = [];
  const { close } = await serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      seen.push(req.caller ?? null);
      return { ok: true, op: 'done' };
    },
  });
  try {
    const [app] = listRunningApps();
    await callApp(app, { op: 'tabs' });
    setControlCaller('  claude\n1 ');
    await callApp(app, { op: 'tabs' });
    setControlCaller(undefined);
    await callApp(app, { op: 'tabs' });
    assert.deepEqual(seen, [null, 'claude 1', null]);
  } finally {
    setControlCaller(undefined);
    close();
  }
});

test('cleanCaller・callerLabel: 制御文字と余分な空白を除いて 32 文字まで、無ければ「CLI」', () => {
  assert.equal(cleanCaller(' a\tb\u0000c '), 'a b c');
  assert.equal(cleanCaller('あ'.repeat(40)), 'あ'.repeat(32));
  assert.equal(cleanCaller(undefined), '');
  assert.equal(callerLabel('codex'), 'CLI-codex');
  assert.equal(callerLabel(''), 'CLI');
});

test('HOME が長くてソケットのパスが上限を超えても、短いフォルダに口を作ってつながり、終わりに片付ける', { skip: process.platform === 'win32' }, async () => {
  const before = process.env.HOME;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-long-home-'));
  process.env.HOME = path.join(root, 'x'.repeat(90));
  fs.mkdirSync(process.env.HOME);
  try {
    const { info, close } = await serveControl({ app: 'gnosis-echo-test', handle: async () => ({ ok: true, op: 'done' }) });
    assert.ok(Buffer.byteLength(info.endpoint) <= 103, info.endpoint);
    assert.equal(fs.statSync(path.dirname(info.endpoint)).mode & 0o777, 0o700, '本人だけが入れる');
    assert.deepEqual(await callApp(listRunningApps()[0], { op: 'status' }), { ok: true, op: 'done' });
    close();
    assert.equal(fs.existsSync(path.dirname(info.endpoint)), false);
  } finally {
    process.env.HOME = before;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
