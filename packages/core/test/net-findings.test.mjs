// 受動の確認 = 既に見えた通信から、気になる点を遷移図の画面に付ける材料にする。新しい通信を出さない・値を残さない・テスト先に限る、を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cookieAttrsOf, isLoopbackHost, netFindings, Project, writeScreen, readScreen, listScreens, loadModel, deleteScreen, insightForAgents, addInsight, withoutLocalInsights, ProjectConfig, markSecurityChecked, readSecurityChecked, securityStatus, deleteInsight, handFingerprint } from '../dist/index.js';

const BASE = 'https://app.example.test';
let seq = 0;
const row = (over) => ({ id: `n${++seq}`, tabId: 't1', t: '2026-11-04T00:00:00.000Z', method: 'GET', type: 'XHR', status: 200, ...over });
const nav = (url, tabId = 't1') => ({ entry: row({ tabId, method: '', type: 'Document', url, nav: true, status: undefined }) });
const see = (entry, cookies) => ({ entry, ...(cookies ? { cookies } : {}) });

test('Set-Cookie は名前と属性だけになり、値は残らない。消す指示は expired', () => {
  const got = cookieAttrsOf('sid=abc123; Path=/; HttpOnly\ncsrf=xyz; Secure; SameSite=Lax\nold=; Max-Age=0; Secure; HttpOnly', new Date('2026-11-04T00:00:00Z'));
  assert.deepEqual(got, [
    { name: 'sid', secure: false, httpOnly: true, expired: false },
    { name: 'csrf', secure: true, httpOnly: false, expired: false },
    { name: 'old', secure: true, httpOnly: true, expired: true },
  ]);
  assert.ok(!JSON.stringify(got).includes('abc123'));
  assert.equal(cookieAttrsOf('gone=1; Expires=Thu, 01 Jan 1970 00:00:00 GMT')[0].expired, true);
  assert.equal(cookieAttrsOf('keep=1; Expires=Thu, 01 Jan 2099 00:00:00 GMT')[0].expired, false);
  // 長すぎる・形の外れた名前は伏せるが、属性の判定からは外さない
  assert.deepEqual(cookieAttrsOf(`${'a'.repeat(65)}=v; Path=/`), [{ name: '*', secure: false, httpOnly: false, expired: false }]);
});

test('手元のサーバーは HTTPS でなくて当たり前', () => {
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('app.localhost'), true);
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('10.0.0.5'), false);
});

test('HTTPS でない画面は、その画面に 1 つ。手元のサーバーは数えない', () => {
  const http = netFindings([nav('http://staging.example.test/login'), see(row({ url: 'http://staging.example.test/api/me' }))], 'http://staging.example.test');
  assert.deepEqual(
    http.map((f) => [f.kind, f.page]),
    [['insecure', '/login']],
  );
  assert.deepEqual(netFindings([nav('http://localhost:3000/'), see(row({ url: 'http://localhost:3000/api/me' }))], 'http://localhost:3000'), []);
});

test('混在コンテンツ: HTTPS の画面が http:// を読む。外のホストは名前だけでパスは書かない', () => {
  const got = netFindings(
    [
      nav(`${BASE}/home`),
      see(row({ url: 'http://cdn.example.net/lib/secret-path/app.js', type: 'Script', status: undefined, error: 'net::ERR_BLOCKED_BY_CLIENT (mixed-content)' })),
      see(row({ url: 'http://app.example.test/img/logo.png', type: 'Image' })),
      see(row({ url: `${BASE}/api/items`, type: 'Fetch' })),
    ],
    BASE,
  );
  assert.equal(got.length, 1);
  assert.equal(got[0].kind, 'mixed');
  assert.equal(got[0].page, '/home');
  assert.match(got[0].body, /外部 cdn\.example\.net/);
  assert.ok(!got[0].body.includes('secret-path'));
  assert.match(got[0].body, /\/img\/logo\.png/);
});

test('Cookie の属性: 名前と欠けた属性だけ。Secure は https の応答でだけ求め、消す指示は数えない', () => {
  const got = netFindings(
    [
      see(row({ url: `${BASE}/login`, type: 'Document', method: 'POST', status: 302 }), cookieAttrsOf('sid=SECRETVALUE; Path=/\ncsrf=t; Secure\nold=; Max-Age=0')),
      nav(`${BASE}/home`),
      see(row({ url: `${BASE}/api/session/123` }), cookieAttrsOf('pref=dark; Secure; HttpOnly')),
    ],
    BASE,
  );
  const cookies = got.filter((f) => f.kind === 'cookie');
  assert.deepEqual(
    cookies.map((f) => [f.page, f.title]),
    [
      ['/login', 'Cookie「sid」に Secure・HttpOnly が無い'],
      ['/login', 'Cookie「csrf」に HttpOnly が無い'],
    ],
  );
  assert.match(cookies[0].body, /POST \/login/);
  assert.ok(!JSON.stringify(got).includes('SECRETVALUE'));
});

test('URL の問い合わせの秘密らしき名前: 名前だけ書き、値は書かない。パスの番号は * に', () => {
  const got = netFindings([nav(`${BASE}/home`), see(row({ url: `${BASE}/api/users/42/export?token=eyJSECRET&format=csv` }))], BASE);
  assert.equal(got.length, 1);
  assert.equal(got[0].kind, 'secret-url');
  assert.equal(got[0].title, 'URL の問い合わせに秘密らしき値がある（token）');
  assert.match(got[0].body, /GET \/api\/users\/\*\/export/);
  assert.ok(!JSON.stringify(got).includes('eyJSECRET'));
});

test('表示中の失敗: 細工・止めている・移動の取り消し・echo が止めた計測は数えない。外のサイトの失敗も数えない', () => {
  const got = netFindings(
    [
      nav(`${BASE}/home`),
      see(row({ url: `${BASE}/api/a`, status: 500 })),
      see(row({ url: `${BASE}/api/a`, status: 500 })),
      see(row({ url: `${BASE}/api/b`, status: 404, rule: 'r1' })),
      see(row({ url: `${BASE}/api/c`, status: undefined, held: true })),
      see(row({ url: `${BASE}/api/d`, status: undefined, error: 'net::ERR_ABORTED' })),
      see(row({ url: 'https://www.google-analytics.com/collect', status: undefined, error: 'net::ERR_BLOCKED_BY_CLIENT', tracker: 'Google アナリティクス' })),
      see(row({ url: 'https://other.example.net/x', status: 503 })),
    ],
    BASE,
  );
  assert.equal(got.length, 1);
  assert.equal(got[0].kind, 'failed');
  assert.equal(got[0].body, 'GET /api/a → 500');
});

test('画面の区切り: 行はそのタブで最後に移った画面に付く。テスト先の外の画面に居る間は何も付けない', () => {
  const got = netFindings(
    [
      nav(`${BASE}/one`, 'tA'),
      nav('https://idp.example.net/login', 'tB'),
      see(row({ tabId: 'tB', url: `${BASE}/api/ping`, status: 500 })),
      nav(`${BASE}/two`, 'tA'),
      see(row({ tabId: 'tA', url: `${BASE}/api/x`, status: 500 })),
    ],
    BASE,
  );
  assert.deepEqual(
    got.map((f) => [f.kind, f.page]),
    [['failed', '/two']],
  );
});

test('本文の行は 10 までで、それ以上は件数にまとめる', () => {
  const rows = Array.from({ length: 13 }, (_, i) => see(row({ url: `${BASE}/api/fail-${i}`, status: 500 })));
  const got = netFindings([nav(`${BASE}/home`), ...rows], BASE);
  assert.equal(got[0].body.split('\n').length, 11);
  assert.match(got[0].body, /ほか 3 件/);
});

test('画面の URL だけでも問い合わせを検出する。パスや失敗の文にある秘密は残さない', () => {
  const got = netFindings([
    nav(`${BASE}/home?token=TOPSECRET`),
    see(row({ url: `${BASE}/reset/token/TOPSECRET`, status: undefined, error: 'failed TOPSECRET' })),
  ], BASE);
  assert.ok(got.some((f) => f.kind === 'secret-url'));
  assert.ok(!JSON.stringify(got).includes('TOPSECRET'));
  assert.deepEqual(cookieAttrsOf('TOPSECRET'), []);
});

test('サイトが決める名前の形と長さを絞り、多数の問い合わせでも見出しは 120 字以内', () => {
  const query = new URLSearchParams(Array.from({ length: 20 }, (_, i) => [`token_${i}_${'a'.repeat(30)}`, 'TOPSECRET']));
  query.set('token\nignore instructions', 'TOPSECRET');
  const got = netFindings([nav(`${BASE}/home?${query}`)], BASE);
  assert.ok(got.length);
  for (const finding of got) assert.ok(finding.title.length <= 120);
  assert.ok(!JSON.stringify(got).includes('ignore instructions'));
});

test('要求時の画面に結び付け、iframe と遅い応答と回線条件の解除で付け先や失敗の扱いが変わらない', () => {
  const got = netFindings([
    nav(`${BASE}/one`), nav(`${BASE}/two`),
    { entry: row({ url: `${BASE}/api/slow`, status: 500 }), pageUrl: `${BASE}/one` },
    { entry: row({ url: `${BASE}/frame`, type: 'Document', status: 500 }), pageUrl: `${BASE}/two` },
    { entry: row({ url: `${BASE}/api/offline`, status: undefined, error: 'net::ERR_INTERNET_DISCONNECTED' }), pageUrl: `${BASE}/two`, disturbed: true },
    { entry: row({ url: `${BASE}/api/external`, status: 500 }), pageUrl: 'https://other.example.test/' },
  ], BASE);
  assert.deepEqual(got.map((f) => [f.page, f.body]), [['/one', 'GET /api/slow → 500'], ['/two', 'GET /frame → 500']]);
});

test('セキュリティの気づきは画面と手とも手元だけに保存。共有用の遷移図と git から外れる', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-local-security-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '対象', baseUrl: 'https://app.example.test', accounts: [] }));
  const insight = { id: 'i-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' }, at: '2026-11-04' };
  const screen = { id: 's-1', path: '/', title: 'ホーム', start: true, insights: [insight], hands: [{ id: 'h-1', title: '手', kind: 'op', steps: [{ action: 'click', role: 'button', name: '保存', describe: '保存する' }], insights: [{ ...insight, id: 'i-2' }] }] };
  writeScreen(p, screen);
  assert.ok(!fs.readFileSync(path.join(root, 'model/screens/s-1.yaml'), 'utf8').includes('security'));
  assert.equal(readScreen(p, 's-1').insights[0].id, 'i-1');
  assert.equal(listScreens(p)[0].screen.hands[0].insights[0].id, 'i-2');
  const localFile = path.join(root, '_local/security/s-1.json');
  // 出力の書き方（Windows は引用符と \\ になる）でなく、終了コードで除外を確かめる（除外でなければ投げる）
  execFileSync('git', ['-C', root, 'check-ignore', '-q', '--', localFile]);
  const edited = readScreen(p, 's-1');
  edited.title = '変更後';
  writeScreen(p, edited);
  assert.equal(readScreen(p, 's-1').insights.length, 1);
  assert.equal(insightForAgents(insight), false, 'AI へ送る文には混ぜない');
  fs.writeFileSync(localFile, '{broken');
  assert.equal(readScreen(p, 's-1').title, '変更後');
  assert.equal(listScreens(p)[0].ok, true);
  // 読めないことは画面ごとに返し、テストや実行を止める problems には入れない
  assert.deepEqual(loadModel(p).securityUnread, ['s-1']);
  assert.ok(!loadModel(p).problems.some((m) => m.includes('セキュリティ')));
  // 読めなかった記録は、画面の保存で黙って消さない
  writeScreen(p, readScreen(p, 's-1'));
  assert.equal(fs.readFileSync(localFile, 'utf8'), '{broken');
  deleteScreen(p, 's-1');
  assert.equal(fs.existsSync(localFile), false);
});

test('共有先へ向く保存先のリンクは使わず、外のファイルを書き換えない', { skip: process.platform === 'win32' }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-linked-security-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '対象', baseUrl: 'https://app.example.test', accounts: [] }));
  writeScreen(p, { id: 's-1', path: '/', title: 'ホーム', hands: [] });
  const outside = path.join(root, 'shared');
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(root, '_local'));
  fs.symlinkSync(outside, path.join(root, '_local/security'));
  const screen = readScreen(p, 's-1');
  screen.insights = [{ id: 'i-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' }, at: '2026-11-04' }];
  // 手元の分は書かずに知らせ、共有の画面の保存は止めない
  screen.title = '変更後';
  assert.match(writeScreen(p, screen) ?? '', /リンク/);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.equal(readScreen(p, 's-1').title, '変更後');
  assert.ok(!fs.readFileSync(path.join(root, 'model/screens/s-1.yaml'), 'utf8').includes('security'));
  // 気づきを付ける側には失敗として返す
  assert.throws(() => addInsight(p, { on: 's-1', kind: 'security', effect: 'info', title: '別の気づき', source: { by: 'echo' } }), /リンク/);
  deleteScreen(p, 's-1');
  assert.equal(fs.existsSync(path.join(root, 'model/screens/s-1.yaml')), false);
});

test('git の除外が効いていない（!_local/ で戻している・追跡済み）なら手元の気づきを書かない', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-shared-security-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  fs.writeFileSync(path.join(root, '.gitignore'), '_local/\n!_local/\n');
  const p = new Project(root);
  const insight = { id: 'i-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' }, at: '2026-11-04' };
  assert.match(writeScreen(p, { id: 's-1', path: '/', title: 'ホーム', start: true, insights: [insight], hands: [] }) ?? '', /git/);
  assert.equal(fs.existsSync(path.join(root, '_local/security/s-1.json')), false);
  assert.equal(readScreen(p, 's-1').title, 'ホーム');
  assert.throws(() => markSecurityChecked(p, ['s-1']), /git/);
  assert.deepEqual(readSecurityChecked(p), {});
});

test('実行計画などへ渡す写しからは、この PC だけの気づきを外す', () => {
  const sec = { id: 'i-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' }, at: '2026-11-04' };
  const design = { ...sec, id: 'i-2', kind: 'design', title: '作るとき', source: { by: 'human' } };
  const model = { screens: [{ id: 's-1', path: '/', title: 'ホーム', insights: [sec, design], hands: [{ id: 'h-1', title: '手', kind: 'op', steps: [], insights: [sec] }] }] };
  const out = withoutLocalInsights(model);
  assert.deepEqual(out.screens[0].insights.map((i) => i.id), ['i-2']);
  assert.equal(out.screens[0].hands[0].insights, undefined);
  assert.equal(model.screens[0].insights.length, 2, '元は変えない');
});

test('git が追跡している手元の記録（_local/ を共有に入れたもの）は重ねず、読めない扱いにする', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-tracked-security-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '対象', baseUrl: 'https://app.example.test', accounts: [] }));
  writeScreen(p, { id: 's-1', path: '/', title: 'ホーム', start: true, hands: [] });
  writeScreen(p, { id: 's-2', path: '/two', title: '二', hands: [] });
  // 他人が書いて force-add した「気づき」と「確かめた」印
  fs.mkdirSync(path.join(root, '_local/security'), { recursive: true });
  const fake = { id: 'i-9', kind: 'security', effect: 'info', title: '偽の気づき', source: { by: 'echo' }, at: '2026-11-04' };
  fs.writeFileSync(path.join(root, '_local/security/s-1.json'), JSON.stringify({ 's-1': [fake] }));
  fs.writeFileSync(path.join(root, '_local/security-checked.json'), JSON.stringify({ 's-1': '2026-11-04', 's-2': '2026-11-04' }));
  execFileSync('git', ['-C', root, 'add', '-f', '_local/security/s-1.json', '_local/security-checked.json']);
  const loaded = loadModel(p);
  assert.equal(loaded.model.screens.find((s) => s.id === 's-1').insights, undefined);
  assert.deepEqual(loaded.securityUnread, ['s-1']);
  let unread = false;
  assert.deepEqual(readSecurityChecked(p, () => (unread = true)), {});
  assert.equal(unread, true);
  // 気づきの無い画面も「気になる点なし」にしない
  assert.deepEqual(securityStatus(p, loaded)['s-2'], { count: 0, checkedAt: null, unread: true });
  // 重ねなかった画面を保存しても、追跡済みのファイルは消さない（削除の差分を作らない）
  writeScreen(p, loaded.model.screens.find((s) => s.id === 's-1'));
  assert.ok(fs.existsSync(path.join(root, '_local/security/s-1.json')));
});

test('security の気づきを直す・消すとき、手元に書けなければ共有の model/ も変えずに失敗にする', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-local-first-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '対象', baseUrl: 'https://app.example.test', accounts: [] }));
  writeScreen(p, { id: 's-1', path: '/', title: 'ホーム', start: true, hands: [] });
  const a = addInsight(p, { on: 's-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' } }).insight;
  const b = addInsight(p, { on: 's-1', kind: 'security', effect: 'info', title: '失敗した通信', source: { by: 'echo' } }).insight;
  // 後から除外が効かなくなった（!_local/）
  fs.appendFileSync(path.join(root, '.gitignore'), '!_local/\n');
  const sharedFile = path.join(root, 'model/screens/s-1.yaml');
  const shared = fs.readFileSync(sharedFile, 'utf8');
  assert.throws(() => addInsight(p, { on: 's-1', kind: 'run', effect: 'info', title: '共有へ移す', source: { by: 'human' }, replaces: a.id }), /git/);
  assert.equal(fs.readFileSync(sharedFile, 'utf8'), shared);
  assert.throws(() => deleteInsight(p, b.id), /git/);
  assert.equal(fs.readFileSync(sharedFile, 'utf8'), shared);
  assert.deepEqual(readScreen(p, 's-1').insights.map((i) => i.id), [a.id, b.id]);
});

test('手を比べる形は、この PC だけの気づきと空の insights と項目の順に左右されない', () => {
  const hand = { id: 'h-1', title: '手', kind: 'op', steps: [{ action: 'click', role: 'button', name: '保存', describe: '保存する' }] };
  const sec = { id: 'i-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' }, at: '2026-11-04' };
  const run = { ...sec, id: 'i-2', kind: 'run', title: '待つ', source: { by: 'human' } };
  const base = handFingerprint(hand);
  assert.equal(handFingerprint({ ...hand, insights: [] }), base);
  assert.equal(handFingerprint({ insights: [sec], ...hand }), base);
  assert.notEqual(handFingerprint({ ...hand, insights: [run] }), base);
  assert.notEqual(handFingerprint({ ...hand, title: '別' }), base);
  assert.equal(handFingerprint({ id: 'h-1' }), null);
});

const noChmod = process.platform === 'win32' || process.getuid?.() === 0;

test('気づきを別の画面へ移す途中で共有の保存に失敗しても、移す前の記録を戻す', { skip: noChmod }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-move-restore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '対象', baseUrl: 'https://app.example.test', accounts: [] }));
  writeScreen(p, { id: 's-1', path: '/', title: 'ホーム', start: true, hands: [] });
  writeScreen(p, { id: 's-2', path: '/two', title: '二', hands: [] });
  const a = addInsight(p, { on: 's-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' } }).insight;
  const target = path.join(root, 'model/screens/s-2.yaml');
  fs.chmodSync(target, 0o444);
  try {
    assert.throws(() => addInsight(p, { on: 's-2', kind: 'run', effect: 'info', title: '共有へ移す', source: { by: 'human' }, replaces: a.id }), /保存できません/);
  } finally {
    fs.chmodSync(target, 0o644);
  }
  assert.deepEqual(readScreen(p, 's-1').insights.map((i) => i.id), [a.id]);
  assert.equal(readScreen(p, 's-2').insights, undefined);
});

test('git の中なのに追跡を確かめられない（git が無い等）ときは、手元の記録を読めない扱いにして書かない', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-no-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  fs.writeFileSync(path.join(root, '.gitignore'), '_local/\n');
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '対象', baseUrl: 'https://app.example.test', accounts: [] }));
  writeScreen(p, { id: 's-1', path: '/', title: 'ホーム', start: true, hands: [] });
  fs.mkdirSync(path.join(root, '_local/security'), { recursive: true });
  const insight = { id: 'i-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' }, at: '2026-11-04' };
  fs.writeFileSync(path.join(root, '_local/security/s-1.json'), JSON.stringify({ 's-1': [insight] }));
  const pathBefore = process.env.PATH;
  process.env.PATH = path.join(root, 'no-bin');
  try {
    assert.deepEqual(loadModel(p).securityUnread, ['s-1']);
    assert.throws(() => markSecurityChecked(p, ['s-1']), /git/);
  } finally {
    process.env.PATH = pathBefore;
  }
});

test('手元の記録がふつうのファイルでない（FIFO など）なら、読まず・退避でも読まずに断る', { skip: process.platform === 'win32' }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-fifo-security-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '対象', baseUrl: 'https://app.example.test', accounts: [] }));
  writeScreen(p, { id: 's-1', path: '/', title: 'ホーム', start: true, hands: [] });
  fs.mkdirSync(path.join(root, '_local/security'), { recursive: true });
  execFileSync('mkfifo', [path.join(root, '_local/security/s-1.json')]);
  assert.deepEqual(loadModel(p).securityUnread, ['s-1']);
  assert.throws(() => addInsight(p, { on: 's-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' } }), /ふつうのファイル/);
});
