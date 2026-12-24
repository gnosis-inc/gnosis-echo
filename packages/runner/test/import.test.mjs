// 移し替えモード（--import-cases）の確認。手元の http サーバに対して cases/ の木を本当に再生し、遷移図の手になることを見る。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

/** トップ → 一覧（リンク）。一覧で名前を入れて「作成」を押すと項目が増える（サーバに覚える）。「消す」で消える。
 * 一覧のリンクを多めにしてあるのは、項目が 1 つ増えても「ほぼ同じ画面」（役割と名前の行の重なり 85% 以上）に畳まれるようにするため */
function makeServer() {
  const items = [];
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (u.pathname === '/list') {
      const name = u.searchParams.get('name');
      if (name) items.push(name);
      const del = u.searchParams.get('del');
      if (del) items.splice(items.indexOf(del), 1);
      res.end(
        `<!doctype html><html><body><h1>一覧</h1><nav><a href="/">トップへ</a><a href="/list">ヘルプ</a><a href="/list">設定</a><a href="/list">お知らせ</a><a href="/list">検索</a><a href="/list">プロフィール</a><a href="/list">ログ</a><a href="/list">メンバー</a><a href="/list">請求</a></nav>
<form action="/list" method="get"><input name="name" aria-label="名前"><button type="submit">作成</button></form>
<ul>${items.map((i) => `<li>${i} <a href="/list?del=${encodeURIComponent(i)}">${i} を消す</a></li>`).join('')}</ul></body></html>`,
      );
      return;
    }
    res.end('<!doctype html><html><body><h1>トップ</h1><a href="/list">一覧</a></body></html>');
  });
}

test('--import-cases: 木を再生して、移動と操作の手にする。cases/ は消え、テストの use はそのまま通る', async () => {
  const server = makeServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-import-'));
  fs.mkdirSync(path.join(dir, 'cases'));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'project.yaml'), `name: t\nbaseUrl: http://127.0.0.1:${server.address().port}\nstepTimeoutMs: 3000\n`);
  const w = (id, obj) => fs.writeFileSync(path.join(dir, 'cases', `${id}.yaml`), YAML.stringify({ id, ...obj }));
  w('top', { title: 'トップを開く', steps: [{ action: 'goto', path: '/', describe: '開く' }, { action: 'expectVisible', text: 'トップ', describe: '出る' }] });
  w('to-list', { title: '一覧へ', from: 'top', steps: [{ action: 'click', role: 'link', name: '一覧', describe: '一覧へ' }] });
  w('create', {
    title: '項目を作る',
    from: 'to-list',
    test: true,
    makes: { item: 'echo-test-{{token}}-item' },
    steps: [{ action: 'fill', role: 'textbox', name: '名前', value: '{{item}}', describe: '名前を入れる' }, { action: 'click', role: 'button', name: '作成', describe: '作成' }, { action: 'expectVisible', text: '{{item}}', describe: '増えた' }],
    finally: [{ action: 'click', role: 'link', name: '{{item}} を消す', describe: '消す' }],
  });
  w('ask', { title: '人に頼む', from: 'to-list', steps: [{ action: 'awaitUser', message: 'やって', describe: '人がやる' }] });
  fs.writeFileSync(
    path.join(dir, 'tests', 't-1.yaml'),
    YAML.stringify({ id: 't-1', title: '項目を作れる', purpose: '作った項目が一覧に出ること', features: ['作成'], nodes: [{ id: 'make', use: 'create' }, { id: 'see', after: ['make'], check: { confirms: '作成', steps: [{ action: 'expectVisible', text: '{{item}}', describe: '出る' }], causedBy: 'make' } }] }),
  );
  const child = spawn(process.execPath, [entry, '--workspace', dir, '--import-cases'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => (out += c.toString()));
  child.stderr.on('data', (c) => (err += c.toString()));
  const code = await new Promise((r) => child.on('close', r));
  server.close();
  assert.equal(code, 0, err);
  const events = out
    .split('\n')
    .filter((l) => l.trim().startsWith('{'))
    .map((l) => JSON.parse(l));
  const nodes = events.filter((e) => e.type === 'import:node');
  assert.deepEqual(
    nodes.map((e) => [e.id, e.status]),
    [
      ['top', 'placed'],
      ['to-list', 'placed'],
      ['ask', 'placed'],
      ['create', 'placed'],
    ],
    '木の順（子は id 順）',
  );
  assert.match(nodes.find((e) => e.id === 'ask').error, /人の操作を待つ手/);
  const done = events.find((e) => e.type === 'import:done');
  assert.equal(done.loginWall, false);
  assert.equal(done.summary.placed.length, 4);
  assert.deepEqual(done.summary.problems, []);
  // 遷移図のファイル
  const screens = fs.readdirSync(path.join(dir, 'model', 'screens')).map((f) => YAML.parse(fs.readFileSync(path.join(dir, 'model', 'screens', f), 'utf8')));
  const top = screens.find((s) => s.start);
  const list = screens.find((s) => s.path === '/list');
  assert.ok(top && list, '開始画面と一覧');
  assert.equal(top.hands.find((h) => h.id === 'top').kind, 'op');
  const toList = top.hands.find((h) => h.id === 'to-list');
  assert.equal(toList.kind, 'move');
  assert.equal(toList.to, list.id);
  const create = list.hands.find((h) => h.id === 'create');
  assert.equal(create.kind, 'op');
  assert.equal(create.to, list.id, '作った後も一覧（似た画面に畳む）');
  assert.deepEqual(create.makes, { item: 'echo-test-{{token}}-item' });
  assert.equal(create.cleanup.length, 1);
  assert.equal(list.hands.find((h) => h.id === 'ask').to, undefined);
  assert.equal(fs.existsSync(path.join(dir, 'cases')), false, 'cases/ は消える');
  assert.ok(fs.existsSync(path.join(dir, '_local', 'model', 'default.json')), '手元の情報');
  assert.ok(fs.existsSync(path.join(dir, '_local', 'model', 'shots', `${top.id}.jpg`)), '写し');
  // 後始末が走り、作った項目は残っていない（サーバの一覧は空）
  const server2 = makeServer();
  server2.close();
  // テストはそのまま展開できる
  const core = await import('../../core/dist/index.js');
  const { plan, problems } = core.planTest(new core.Project(dir), 't-1');
  assert.deepEqual(problems, []);
  assert.equal(plan.units[0].at.from, list.id);
});
