// アプリの中のブラウザでの操作を遷移図へ自動で反映する計算のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reflectMove, pathShape, screenForPathLike, maskStepValues, handStepsKey } from '../dist/index.js';

let seq = 0;
const newId = (kind) => `${kind === 'screen' ? 's' : 'h'}-${++seq}`;
const click = (name) => ({ action: 'click', describe: `「${name}」をクリックする`, role: 'link', name });
const fill = (name, value) => ({ action: 'fill', describe: `「${name}」に入力する`, role: 'textbox', name, value });
const model = () => ({
  screens: [
    { id: 's-top', title: 'トップ', path: '/', start: true, hands: [{ id: 'h-list', kind: 'move', title: '「予約一覧」を押す', steps: [click('予約一覧')], to: 's-list' }] },
    { id: 's-list', title: '予約一覧', path: '/list', hands: [] },
  ],
});

test('パスの形: 番号・uuid・長い 16 進は * に', () => {
  assert.equal(pathShape('/items/123/edit'), '/items/*/edit');
  assert.equal(pathShape('/u/3f2504e0-4f89-11d3-9a0c-0305e82c3301'), '/u/*');
  assert.equal(pathShape('/files/deadbeefcafe?x=1'), '/files/*');
  assert.equal(pathShape('/'), '/');
});

test('同じ形の画面は同じ画面（画面を増やさない）', () => {
  const m = { screens: [{ id: 's-1', title: '詳細', path: '/items/123', hands: [] }] };
  assert.equal(screenForPathLike(m, '/items/456')?.id, 's-1');
  assert.equal(screenForPathLike(m, '/items'), null);
});

test('開いた画面が無ければ足す。あれば足さない', () => {
  const m = model();
  const r = reflectMove(m, { from: null, to: { path: '/settings', title: '設定' }, steps: [], account: 'admin' }, { newId, now: 't' });
  assert.equal(r.addedScreens.length, 1);
  assert.equal(r.addedScreens[0].title, '設定');
  assert.deepEqual(r.addedScreens[0].accounts, ['admin']);
  assert.equal(r.addedScreens[0].origin.by, 'human');
  assert.equal(r.skipped, 'no-steps');
  const r2 = reflectMove(m, { from: null, to: { path: '/settings/' }, steps: [], account: 'default' }, { newId });
  assert.equal(r2.addedScreens.length, 0);
  assert.equal(r2.write.length, 0);
});

test('題が URL や host なら path を題にする', () => {
  const m = model();
  const r = reflectMove(m, { from: null, to: { path: '/list/new', title: '127.0.0.1:8765/list/new' }, steps: [], account: 'default' }, { newId });
  assert.equal(r.addedScreens[0].title, '/list/new');
  const r2 = reflectMove(m, { from: null, to: { path: '/about', title: 'example.com' }, steps: [], account: 'default' }, { newId });
  assert.equal(r2.addedScreens[0].title, '/about');
  const r3 = reflectMove(m, { from: null, to: { path: '/help', title: 'ヘルプ: v1.2' }, steps: [], account: 'default' }, { newId });
  assert.equal(r3.addedScreens[0].title, 'ヘルプ: v1.2');
});

test('空の遷移図では最初の画面が開始画面', () => {
  const m = { screens: [] };
  const r = reflectMove(m, { from: null, to: { path: '/', title: 'ホーム' }, steps: [], account: 'default' }, { newId });
  assert.equal(r.addedScreens[0].start, true);
  assert.equal(r.addedScreens[0].accounts, undefined);
});

test('手を重ねて移った → 出る手を足す（移動）。同じ手が既にあれば足さない', () => {
  const m = model();
  const r = reflectMove(m, { from: { path: '/list' }, to: { path: '/settings', title: '設定' }, steps: [click('設定')], account: 'admin' }, { newId, now: 't' });
  assert.ok(r.addedHand);
  assert.equal(r.addedHand.screen.id, 's-list');
  assert.equal(r.addedHand.hand.kind, 'move');
  assert.equal(r.addedHand.hand.title, '「設定」をクリックする');
  assert.equal(r.addedHand.hand.to, r.addedScreens[0].id);
  assert.deepEqual(r.addedHand.hand.accounts, ['admin']);
  assert.deepEqual(r.write.map((s) => s.id).sort(), [r.addedScreens[0].id, 's-list'].sort());
  // 既にある手（探検が作った単発の click）は足さない
  const r2 = reflectMove(m, { from: { path: '/' }, to: { path: '/list' }, steps: [click('予約一覧')], account: 'default' }, { newId });
  assert.equal(r2.addedHand, null);
  assert.equal(r2.skipped, 'exists');
  assert.equal(m.screens[0].hands.length, 1);
});

test('既にある手に行き先が無ければ補う', () => {
  const m = model();
  delete m.screens[0].hands[0].to;
  const r = reflectMove(m, { from: { path: '/' }, to: { path: '/list' }, steps: [click('予約一覧')], account: 'default' }, { newId });
  assert.equal(r.skipped, 'exists');
  assert.equal(m.screens[0].hands[0].to, 's-list');
  assert.deepEqual(r.write.map((s) => s.id), ['s-top']);
});

test('入力して移った → 操作の手。値は {{名前}} に', () => {
  const m = model();
  const r = reflectMove(m, { from: { path: '/list' }, to: { path: '/list/new/done' }, steps: [fill('名前', '田中'), fill('メモ', 'x'), click('保存')], account: 'default' }, { newId });
  assert.ok(r.addedHand);
  assert.equal(r.addedHand.hand.kind, 'op');
  assert.equal(r.addedHand.hand.title, '入力して「保存」をクリックする');
  assert.deepEqual(r.addedHand.hand.steps.filter((s) => s.action === 'fill').map((s) => s.value), ['{{名前}}', '{{メモ}}']);
  assert.ok(!JSON.stringify(r.write).includes('田中'));
});

test('パスワード欄（値が空）を含む手は上げない。画面は足す', () => {
  const m = model();
  const r = reflectMove(m, { from: { path: '/login', title: 'ログイン' }, to: { path: '/' }, steps: [fill('メール', 'a@b'), fill('パスワード', ''), click('ログイン')], account: 'admin' }, { newId });
  assert.equal(r.skipped, 'secret');
  assert.equal(r.addedHand, null);
  assert.equal(r.addedScreens.length, 1);
  assert.equal(r.addedScreens[0].path, '/login');
});

test('同じ画面に留まる操作（保存して同じ URL）も操作の手になる', () => {
  const m = model();
  const r = reflectMove(m, { from: { path: '/list' }, to: { path: '/list' }, steps: [click('更新')], account: 'default' }, { newId });
  assert.ok(r.addedHand);
  assert.equal(r.addedHand.hand.kind, 'op');
  assert.equal(r.addedHand.hand.to, 's-list');
});

test('手の同一性は値と文を見ない', () => {
  assert.equal(handStepsKey([fill('名前', 'a'), click('保存')]), handStepsKey([{ ...fill('名前', 'b'), describe: '違う文' }, click('保存')]));
  assert.notEqual(handStepsKey([click('保存')]), handStepsKey([click('削除')]));
  const masked = maskStepValues([fill('名前', 'a'), fill('名前', 'b')]);
  assert.deepEqual(masked.values, ['名前', '名前2']);
});
