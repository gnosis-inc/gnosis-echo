// `npm test -w @gnosis-echo/desktop`。左の欄のタブの favicon
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstIcon, iconDataUrl, keepTabIcon, tabIconState } from './tab-icon.ts';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('画像は data URL にする（型が無ければ中身から決める）', () => {
  assert.equal(iconDataUrl(png, 'image/png; charset=binary'), `data:image/png;base64,${png.toString('base64')}`);
  assert.equal(iconDataUrl(png, ''), `data:image/png;base64,${png.toString('base64')}`);
  assert.match(iconDataUrl(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'application/octet-stream') ?? '', /^data:image\/svg\+xml;base64,/);
});

test('画像でないもの・空・大きすぎるものは載せない', () => {
  assert.equal(iconDataUrl(Buffer.from('<html></html>'), 'text/html'), null);
  assert.equal(iconDataUrl(Buffer.alloc(0), 'image/png'), null);
  assert.equal(iconDataUrl(Buffer.concat([png, Buffer.alloc(512 * 1024)]), 'image/png'), null);
});

test('大きいアイコン（360px の PNG など 40KB 超）も使い、タブの状態には目印だけ載せる', () => {
  const small = iconDataUrl(png, 'image/png');
  const big = iconDataUrl(Buffer.concat([png, Buffer.alloc(43 * 1024)]), 'image/png');
  assert.match(big ?? '', /^data:image\/png;base64,/);
  assert.deepEqual(tabIconState(small), { icon: small });
  const state = tabIconState(big);
  assert.equal(state.icon, undefined);
  assert.match(state.iconKey ?? '', /^[0-9a-f]{16}$/);
  assert.deepEqual(tabIconState(big), state);
  assert.deepEqual(tabIconState(null), {});
});

test('先頭の候補が取れなければ次の候補を使う。どれも取れなければ無し', async () => {
  const asked: string[] = [];
  const load = async (url: string) => (asked.push(url), url === 'b' ? 'data:b' : null);
  assert.equal(await firstIcon(['a', 'b', 'c'], load), 'data:b');
  assert.deepEqual(asked, ['a', 'b']);
  assert.equal(await firstIcon(['a'], load), null);
  assert.equal(await firstIcon([], load), null);
});

test('同じサイトの中の移動・再読み込みではアイコンを残し、別のサイト・http(s) 以外では消す', () => {
  assert.equal(keepTabIcon('http://127.0.0.1:4390', 'http://127.0.0.1:4390/'), true);
  assert.equal(keepTabIcon('https://github.com', 'https://github.com/gnosis-inc'), true);
  assert.equal(keepTabIcon('https://github.com', 'https://example.com/'), false);
  assert.equal(keepTabIcon('http://127.0.0.1:4390', 'http://127.0.0.1:4391/'), false);
  assert.equal(keepTabIcon('', 'https://github.com/'), false);
  assert.equal(keepTabIcon('null', 'data:text/html,<h1>x</h1>'), false);
});
