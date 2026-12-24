import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appPages, hitLayer, inputCommands, windowLayers } from './app-mirror.ts';

test('映せる窓は page だけ（devtools は除く）', () => {
  const list = [
    { type: 'page', id: 'a', title: 'App', url: 'file:///x/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/a' },
    { type: 'page', id: 'd', title: 'DevTools', url: 'devtools://devtools/bundled/inspector.html', webSocketDebuggerUrl: 'ws://x' },
    { type: 'service_worker', id: 's', title: '', url: 'https://x/sw.js', webSocketDebuggerUrl: 'ws://y' },
  ];
  assert.deepEqual(appPages(list).map((p) => p.id), ['a']);
  assert.deepEqual(appPages(null), []);
});

test('割合の座標を画面の大きさに直してマウスを送る', () => {
  const mods = { value: 0 };
  const [[method, params]] = inputCommands({ kind: 'mouse', event: 'down', x: 0.5, y: 2, button: 'left', clickCount: 1 }, { width: 800, height: 600 }, mods, false);
  assert.equal(method, 'Input.dispatchMouseEvent');
  assert.deepEqual(params, { type: 'mousePressed', x: 400, y: 600, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });
});

test('修飾キーは押している間だけ効き、⌘A は全選択の命令を添える', () => {
  const mods = { value: 0 };
  const size = { width: 1, height: 1 };
  inputCommands({ kind: 'key', event: 'down', key: 'Meta' }, size, mods, true);
  assert.equal(mods.value, 4);
  const [[, a]] = inputCommands({ kind: 'key', event: 'down', key: 'a' }, size, mods, true);
  assert.deepEqual(a.commands, ['selectAll']);
  assert.equal(a.text, undefined);
  inputCommands({ kind: 'key', event: 'up', key: 'Meta' }, size, mods, true);
  assert.equal(mods.value, 0);
  const [[, typed]] = inputCommands({ kind: 'key', event: 'down', key: 'a' }, size, mods, true);
  assert.equal(typed.text, 'a');
  assert.deepEqual(inputCommands({ kind: 'text', text: 'あいう' }, size, mods, true), [['Input.insertText', { text: 'あいう' }]]);
});

test('フックの答えで、窓の本体と埋め込みのページを結びつける', () => {
  const pg = (id: string, url: string, title = '') => ({ id, url, title, ws: `ws://x/${id}` });
  // CDP の並びでは埋め込みのページが先に来ることがある
  const pages = [pg('view', 'https://example.com/', 'Example'), pg('main', 'file:///app/index.html', 'App')];
  const layout = [{ title: 'App', url: 'file:///app/index.html', views: [{ url: 'https://example.com/', title: 'Example', bounds: { x: 200, y: 40, width: 600, height: 400 } }] }];
  const [w] = windowLayers(pages, layout);
  assert.equal(w.main.id, 'main');
  assert.deepEqual(w.views.map((v) => v.page.id), ['view']);
  // 埋め込みの上の点はそのページの中の割合に、外は本体に
  assert.deepEqual(hitLayer(w, 500, 240, { width: 1000, height: 800 }), { id: 'view', x: 0.5, y: 0.5 });
  assert.deepEqual(hitLayer(w, 100, 400, { width: 1000, height: 800 }), { id: 'main', x: 0.1, y: 0.5 });
  // フックが答えないときは、ページを 1 枚ずつ窓にする
  assert.deepEqual(windowLayers(pages, null).map((x) => x.id), ['view', 'main']);
});
