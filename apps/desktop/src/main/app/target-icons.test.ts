import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { TargetIcons, confirmedIconOrigin, fetchTargetIcon, localTargetIcon } from './target-icons.ts';

const response = () => new Response('icon', { headers: { 'content-type': 'image/png' } });
const expected = 'data:image/png;base64,aWNvbg==';
const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let n = 0; n < 200; n++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail('アイコンの更新が届かない');
};

test('未確認の localhost や設定だけで変えたポートには一覧から接続しない', () => {
  const known = ['http://localhost:3000'];
  assert.equal(confirmedIconOrigin('http://localhost:3000/app', known), true);
  for (const url of ['http://localhost:4000', 'http://127.0.0.1:3000', 'http://[::1]:3000', 'https://example.test']) assert.equal(confirmedIconOrigin(url, known), false);
  const icons = new TargetIcons({ dir: () => '', allowed: (url) => confirmedIconOrigin(url, known), changed: () => assert.fail(), fetch: async () => { assert.fail('未確認の接続'); } });
  assert.equal(icons.get({ kind: 'web', url: 'http://localhost:4000' }), undefined);
});

test('同じ origin の画像だけを認証なしで取得し、型・容量・接続先を制限する', async () => {
  const calls: string[] = [];
  const request: typeof fetch = async (url, options) => {
    calls.push(String(url));
    assert.equal(options?.credentials, 'omit');
    assert.equal(options?.redirect, 'error');
    assert.ok(options?.signal);
    return response();
  };
  assert.equal(await fetchTargetIcon('https://example.test/app', undefined, request), expected);
  assert.equal(await fetchTargetIcon('https://example.test/app', 'https://example.test/assets/icon.png', request), expected);
  for (const url of ['file:///private/icon.png', 'https://other.test/icon.png', 'http://127.0.0.1/icon', 'https://user:pass@example.test/icon']) {
    assert.equal(await fetchTargetIcon('https://example.test', url, request), undefined);
  }
  assert.equal(await fetchTargetIcon('https://example.bank', undefined, request), undefined);
  assert.equal(calls.length, 2);
  for (const res of [new Response('html'), new Response('missing', { status: 404 }), new Response('x', { headers: { 'content-type': 'image/png', 'content-length': '999999' } }), new Response(new Uint8Array(512 * 1024 + 1), { headers: { 'content-type': 'image/png' } })]) {
    assert.equal(await fetchTargetIcon('https://example.test', undefined, async () => res), undefined);
  }
});

test('登録したローカル開発先は使え、redirect の行き先には接続しない', async (t) => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url!);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.authorization, undefined);
    if (req.url === '/redirect') res.writeHead(302, { location: '/secret' }).end();
    else res.writeHead(200, { 'content-type': 'image/x-icon' }).end('ico');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  assert.match((await fetchTargetIcon(base))!, /^data:image\/x-icon/);
  await assert.rejects(fetchTargetIcon(base, `${base}/redirect`));
  assert.deepEqual(seen, ['/favicon.ico', '/redirect']);
});

test('一覧を待たせず取得し、失敗時は保持・再起動後は再利用・未確認なら取得しない', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-icons-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = { kind: 'web' as const, url: 'https://example.test' };
  let calls = 0, changed = 0;
  const deps = { dir: () => dir, allowed: () => true, changed: () => { changed++; }, fetch: (async () => { calls++; return response(); }) as typeof fetch };
  const icons = new TargetIcons(deps);
  assert.equal(new TargetIcons({ ...deps, allowed: () => false }).get(source), undefined);
  assert.equal(icons.get(source), undefined);
  icons.get(source);
  await until(() => changed === 1);
  assert.equal(calls, 1);
  assert.equal(icons.get(source), expected);
  // 初回取得の直後に届く、実ページの独自アイコンも取りこぼさない。
  icons.get(source, 'https://example.test/custom.png');
  await until(() => calls === 2);
  icons.get(source, 'https://example.test/other.png');
  assert.equal(calls, 2, '連発するイベントを抑える');
  await until(async () => { const [file] = await fs.readdir(dir); return !!file && await fs.readFile(path.join(dir, file), 'utf8') === expected; });
  const restored = new TargetIcons({ ...deps, fetch: async () => { throw new Error('offline'); } });
  restored.get(source);
  await until(() => restored.get(source) === expected);
  restored.get(source, 'https://example.test/missing.png');
  assert.equal(restored.get(source), expected);
  assert.equal(restored.get({ ...source, url: 'https://different.test' }), undefined);
});

test('ローカルアプリの慣用アイコンを読むが、リンクと大きなファイルは読まない', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-app-icon-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = await fs.realpath(dir);
  await fs.mkdir(path.join(root, 'build'));
  await fs.writeFile(path.join(root, 'icon.png'), 'icon');
  assert.equal(await localTargetIcon(root), expected);
  await fs.symlink(path.join(root, 'icon.png'), path.join(root, 'build/icon.png'));
  await fs.writeFile(path.join(root, 'icon.png'), new Uint8Array(1024 * 1024 + 1));
  assert.equal(await localTargetIcon(root), undefined);
});
