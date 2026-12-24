// 人が遷移図を直す: 画面を足す・直す・消す、線を引く・付け替える、箱の位置、探検が人の描いた画面に重なることを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Project,
  addScreen,
  applyExploration,
  connectScreens,
  emptyModelLocal,
  fingerprintSource,
  loadModel,
  readLayout,
  removeScreen,
  updateMove,
  updateScreen,
  writeLayout,
  writeScreen,
} from '../dist/index.js';

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-model-edit-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599' });
  return p;
}

const screens = (p) => loadModel(p).model.screens;
const byId = (p, id) => screens(p).find((s) => s.id === id);

test('最初に足した画面は開始画面になり、パスは / 付きにそろう', () => {
  const p = makeProject();
  const top = addScreen(p, { title: ' トップ ', path: '/' });
  const list = addScreen(p, { title: '一覧', path: 'items/?page=2', kind: 'dialog' });
  assert.equal(top.start, true);
  assert.equal(top.title, 'トップ');
  assert.equal(list.start, undefined);
  assert.equal(list.path, '/items');
  assert.equal(list.kind, 'dialog');
  assert.equal(list.origin.by, 'human');
  assert.deepEqual(loadModel(p).problems, []);
  assert.throws(() => addScreen(p, { title: '  ', path: '/x' }), /名前/);
  assert.throws(() => addScreen(p, { title: 'x', path: ' ' }), /パス/);
});

test('画面の題・パス・種類を直し、開始画面を付け替える', () => {
  const p = makeProject();
  const top = addScreen(p, { title: 'トップ', path: '/' });
  const list = addScreen(p, { title: '一覧', path: '/items', kind: 'menu' });
  updateScreen(p, list.id, { title: '商品一覧', path: '/products', kind: 'page' });
  const got = byId(p, list.id);
  assert.equal(got.title, '商品一覧');
  assert.equal(got.path, '/products');
  assert.equal(got.kind, undefined);
  updateScreen(p, list.id, { start: true });
  assert.equal(byId(p, list.id).start, true);
  assert.equal(byId(p, top.id).start, undefined);
  assert.deepEqual(loadModel(p).problems, []);
});

test('線を引くと、行き先へのリンクがあればそれを押す移動、無ければ URL を開く移動になる', () => {
  const p = makeProject();
  writeScreen(p, {
    id: 's-top',
    title: 'トップ',
    path: '/',
    start: true,
    controls: [{ role: 'link', name: '一覧', href: '/items/' }],
    hands: [],
  });
  const list = addScreen(p, { title: '一覧', path: '/items' });
  const done = addScreen(p, { title: '完了', path: '/done' });
  const a = connectScreens(p, 's-top', list.id).hand;
  assert.equal(a.kind, 'move');
  assert.equal(a.to, list.id);
  assert.deepEqual(a.steps, [{ action: 'click', describe: '「一覧」を押す', role: 'link', name: '一覧', exact: true }]);
  assert.equal(a.title, '「一覧」を押す');
  const b = connectScreens(p, list.id, done.id).hand;
  assert.deepEqual(b.steps, [{ action: 'goto', describe: '/done を開く', path: '/done' }]);
  assert.equal(b.title, '完了 へ');
  assert.throws(() => connectScreens(p, list.id, list.id), /同じ画面/);
  assert.deepEqual(loadModel(p).problems, []);
});

test('移動の行き先・押すものを付け替える（URL を開く手は行き先に合わせて開く URL も変わる）', () => {
  const p = makeProject();
  const top = addScreen(p, { title: 'トップ', path: '/' });
  const a = addScreen(p, { title: 'A', path: '/a' });
  const b = addScreen(p, { title: 'B', path: '/b' });
  const hand = connectScreens(p, top.id, a.id).hand;
  const moved = updateMove(p, hand.id, { to: b.id }).hand;
  assert.equal(moved.to, b.id);
  assert.deepEqual(moved.steps, [{ action: 'goto', describe: '/b を開く', path: '/b' }]);
  const clicked = updateMove(p, hand.id, { via: { control: { role: 'button', name: 'B を開く' } } }).hand;
  assert.deepEqual(clicked.steps, [{ action: 'click', describe: '「B を開く」を押す', role: 'button', name: 'B を開く', exact: true }]);
  // 押すものを要素にしたあとで行き先だけ変えても、押すものは変えない
  assert.deepEqual(updateMove(p, hand.id, { to: a.id }).hand.steps, clicked.steps);
  assert.throws(() => updateMove(p, hand.id, { to: top.id }), /同じ画面/);
});

test('画面を消すと、来る移動は消え、操作は行き先だけ外れる。開始画面はほかがある間は消せない', () => {
  const p = makeProject();
  const top = addScreen(p, { title: 'トップ', path: '/' });
  const list = addScreen(p, { title: '一覧', path: '/items' });
  const move = connectScreens(p, top.id, list.id).hand;
  const top2 = byId(p, top.id);
  top2.hands.push({ id: 'h-make', kind: 'op', title: '作って一覧へ', to: list.id, steps: [{ action: 'click', role: 'button', name: '作成', describe: '作成を押す' }] });
  writeScreen(p, top2);
  writeLayout(p, { [top.id]: { x: 0, y: 0 }, [list.id]: { x: 300, y: 0 } });
  assert.throws(() => removeScreen(p, top.id), /開始画面/);
  const r = removeScreen(p, list.id);
  assert.deepEqual(r, { removedHands: [move.id], detachedHands: ['h-make'] });
  assert.equal(byId(p, list.id), undefined);
  const hands = byId(p, top.id).hands;
  assert.deepEqual(hands.map((h) => [h.id, h.to]), [['h-make', undefined]]);
  assert.deepEqual(Object.keys(readLayout(p)), [top.id]);
  assert.deepEqual(loadModel(p).problems, []);
  // 最後の 1 つなら開始画面も消せる
  removeScreen(p, top.id);
  assert.deepEqual(screens(p), []);
});

test('箱の位置は model/layout.yaml に丸めて書き、空なら消す。壊れていれば読まずに自動へ', () => {
  const p = makeProject();
  assert.deepEqual(readLayout(p), {});
  writeLayout(p, { 's-b': { x: 10.6, y: -3.2 }, 's-a': { x: 1, y: 2 }, '../x': { x: 0, y: 0 } });
  assert.deepEqual(readLayout(p), { 's-a': { x: 1, y: 2 }, 's-b': { x: 11, y: -3 } });
  const file = path.join(p.root, 'model', 'layout.yaml');
  assert.match(fs.readFileSync(file, 'utf8'), /^screens:\n {2}s-a:/);
  // 画面の一覧には混ざらない
  assert.deepEqual(loadModel(p).problems, []);
  fs.writeFileSync(file, 'screens: [1, 2', 'utf8');
  assert.deepEqual(readLayout(p), {});
  writeLayout(p, {});
  assert.equal(fs.existsSync(file), false);
});

test('探検は、人が描いた同じパス・同じ種類の画面に重ね、題は人のまま残す', () => {
  const p = makeProject();
  const top = addScreen(p, { title: 'トップ', path: '/' });
  const drawn = addScreen(p, { title: '人が付けた名前', path: '/settings' });
  const { model } = loadModel(p);
  const local = emptyModelLocal('default');
  const aria = '- heading "設定" [level=1]\n- button "保存"';
  const st = (id, pathname, depth, via) => ({
    id,
    url: `http://127.0.0.1:4599${pathname}`,
    path: pathname,
    title: pathname === '/' ? 'Top' : 'Settings',
    ariaExcerpt: pathname === '/' ? '- heading "Top" [level=1]\n- link "設定"' : aria,
    signature: fingerprintSource(pathname, pathname === '/' ? '- heading "Top" [level=1]\n- link "設定"' : aria),
    fingerprint: undefined,
    controls: pathname === '/' ? [{ role: 'link', name: '設定', selector: 'a', href: '/settings' }] : [{ role: 'button', name: '保存', selector: 'button' }],
    depth,
    via,
    storage: { cookies: [], localStorage: {}, sessionStorage: {} },
  });
  const r = applyExploration(
    model,
    local,
    {
      states: [st('x0', '/', 0, []), st('x1', '/settings', 1, [{ fromId: 'x0', control: { role: 'link', name: '設定', selector: 'a' } }])],
      edges: [{ from: 'x0', to: 'x1', control: { role: 'link', name: '設定', selector: 'a' } }],
      skipped: [],
      expanded: [],
      exploredAt: new Date().toISOString(),
      durationMs: 1,
      partial: false,
      full: true,
    },
    'default',
  );
  assert.equal(r.added.length, 0);
  assert.equal(r.matched.get('x0'), top.id);
  assert.equal(r.matched.get('x1'), drawn.id);
  const settings = model.screens.find((s) => s.id === drawn.id);
  assert.equal(settings.title, '人が付けた名前');
  assert.ok(settings.signature);
  assert.deepEqual(settings.controls.map((c) => c.name), ['保存']);
});
