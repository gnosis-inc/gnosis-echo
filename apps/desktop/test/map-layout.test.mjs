// 遷移図の箱の配置のテスト。lib/ を out-test/ に出してから読む（npm test が先にビルドする）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestRows, boxAt, countCrossings, freeSpot, gridLayout, orderByDepth, refineBands, savedLayout, shortHand, shortTitle } from '../out-test/map-layout.js';

const SPEC = { cardW: 100, cardH: 50, gapX: 20, gapY: 10, pad: 0 };

test('orderByDepth は子を親の並びに合わせる', () => {
  // 親 a1 a2、子は名前順だと b1(a2の子) b2(a1の子)。並べ替えると b2 b1
  const depth = { r: 0, a1: 1, a2: 1, b1: 2, b2: 2 };
  const bands = orderByDepth(Object.keys(depth), (id) => depth[id], [
    { from: 'r', to: 'a1' },
    { from: 'r', to: 'a2' },
    { from: 'a2', to: 'b1' },
    { from: 'a1', to: 'b2' },
  ]);
  assert.deepEqual(bands, [['r'], ['a1', 'a2'], ['b2', 'b1']]);
});

test('orderByDepth はつながりの無い箱の順を保つ', () => {
  assert.deepEqual(orderByDepth(['x', 'y', 'z'], () => 0, []), [['x', 'y', 'z']]);
});

test('gridLayout は段数で折り返し、帯ごとに左から右へ置く', () => {
  const l = gridLayout([['r'], ['a', 'b', 'c', 'd', 'e']], 2, SPEC);
  assert.equal(l.rows, 2);
  // 5 つを 2 段 → 3 列。上の段に a b c、下の段に d e（真ん中寄せ）
  assert.equal(l.pos.get('a').y, l.pos.get('c').y);
  assert.ok(l.pos.get('d').y > l.pos.get('a').y);
  assert.ok(l.pos.get('a').x > l.pos.get('r').x);
  assert.equal(l.pos.get('d').x, l.pos.get('a').x + 60);
  // 箱どうしが重ならない
  const ps = [...l.pos.values()];
  for (let i = 0; i < ps.length; i++)
    for (let j = i + 1; j < ps.length; j++)
      assert.ok(Math.abs(ps[i].x - ps[j].x) >= 100 || Math.abs(ps[i].y - ps[j].y) >= 50);
});

test('bestRows は縦長の枠なら段を増やし、横長の枠なら減らす', () => {
  const bands = [Array.from({ length: 30 }, (_, i) => `s${i}`)];
  const tall = bestRows(bands, { w: 400, h: 1600 }, SPEC);
  const wide = bestRows(bands, { w: 1600, h: 300 }, SPEC);
  assert.ok(tall > wide, `${tall} > ${wide}`);
  assert.equal(bestRows(bands, { w: 0, h: 0 }, SPEC), 5);
});

test('shortTitle は「〜を押した状態」を外す', () => {
  assert.equal(shortTitle('「分析・データ設定」を押した状態（分析・データ設定）'), '分析・データ設定');
  assert.equal(shortTitle('「フォルダの色」を押したメニュー'), 'フォルダの色');
  assert.equal(shortTitle('「共有範囲」を押したダイアログ（「a」のメンバーを管理）'), '「a」のメンバーを管理');
  assert.equal(shortTitle('データ タブ'), 'データ タブ');
  assert.equal(shortTitle('名前の無いボタンを押したメニュー'), '名前の無いボタンを押したメニュー');
});

test('shortHand は「〜を押す」を外す', () => {
  assert.equal(shortHand('「保存」を押す'), '保存');
  assert.equal(shortHand('名前の無いボタンを押す'), '名前の無いボタンを押す');
});

test('refineBands は入れ替えで交差を減らし、増やさない', () => {
  // a1→b2, a2→b1 は交差する。入れ替えると 0
  const bands = [['a1', 'a2'], ['b1', 'b2']];
  const edges = [{ from: 'a1', to: 'b2' }, { from: 'a2', to: 'b1' }];
  const spec = { ...SPEC, pad: 10 };
  assert.equal(countCrossings(gridLayout(bands, 2, spec).pos, edges, spec), 1);
  const out = refineBands(bands, 2, edges, spec);
  assert.equal(countCrossings(gridLayout(out, 2, spec).pos, edges, spec), 0);
  assert.deepEqual(bands, [['a1', 'a2'], ['b1', 'b2']]);
});

test('10 画面のうち深さ 2 に 7 画面ある図は、高い枠でも横へ折り返す', () => {
  const bands = [['root'], ['a', 'b'], ['c', 'd', 'e', 'f', 'g', 'h', 'i']];
  const spec = { cardW: 184, cardH: 172, gapX: 56, gapY: 18, pad: 28 };
  const rows = bestRows(bands, { w: 500, h: 1000 }, spec);
  const l = gridLayout(bands, rows, spec);
  assert.ok(new Set(bands[2].map((id) => l.pos.get(id).x)).size > 1);
  assert.ok(l.height < l.width);
});

test('savedLayout は人の位置を使い、位置の無い箱は人の箱の下に並べ、左上に寄せる', () => {
  const spec = { cardW: 100, cardH: 50, gapX: 20, gapY: 10, pad: 5 };
  // 位置が無ければ自動の並べ方と同じ
  assert.deepEqual(savedLayout([['a'], ['b']], 2, {}, spec), gridLayout([['a'], ['b']], 2, spec));
  const l = savedLayout([['a'], ['b', 'c']], 2, { a: { x: -40, y: 100 }, b: { x: 200, y: 120 } }, spec);
  assert.deepEqual(l.pos.get('a'), { x: 5, y: 5 });
  assert.deepEqual(l.pos.get('b'), { x: 245, y: 25 });
  // c は人の箱の一番下（b の y=120 → 寄せて 25）の下、左端（a の x）にそろう
  assert.deepEqual(l.pos.get('c'), { x: 5, y: 25 + 50 + 30 });
  assert.equal(l.width, 245 + 100 + 5);
  assert.equal(l.height, 105 + 50 + 5);
});

test('boxAt は点に重なる箱を、後に描いた（上の）ものから返す', () => {
  const pos = new Map([['a', { x: 0, y: 0 }], ['b', { x: 50, y: 0 }]]);
  assert.equal(boxAt(pos, { w: 100, h: 50 }, { x: 60, y: 10 }, ['a', 'b']), 'b');
  assert.equal(boxAt(pos, { w: 100, h: 50 }, { x: 10, y: 10 }, ['a', 'b']), 'a');
  assert.equal(boxAt(pos, { w: 100, h: 50 }, { x: 10, y: 60 }, ['a', 'b']), null);
});

test('freeSpot は箱と重ならない近くの位置を返す', () => {
  const size = { w: 100, h: 50 };
  assert.deepEqual(freeSpot(new Map(), size, { x: 10, y: 10 }, 10), { x: 10, y: 10 });
  const pos = new Map([['a', { x: 0, y: 0 }]]);
  const q = freeSpot(pos, size, { x: 20, y: 10 }, 10);
  assert.ok(q.x >= 110 || q.y >= 60, JSON.stringify(q));
  assert.ok(Math.hypot(q.x - 20, q.y - 10) <= 120);
});
