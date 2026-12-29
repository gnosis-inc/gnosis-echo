// `npm test -w @gnosis-echo/desktop`。左の欄のドラッグ＆ドロップでのタブの並べ替え
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveTabIn, planSessionMove, planTabMove, reviewTabsLast } from './tab-order.ts';

const ids = (tabs: Array<{ id: string }>) => tabs.map((t) => t.id).join(',');

test('タブを別のタブの前・後ろ・最後へ動かす', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  assert.equal(moveTabIn(tabs, 'd', 'a'), true);
  assert.equal(ids(tabs), 'd,a,b,c');
  assert.equal(moveTabIn(tabs, 'd', 'c', true), true);
  assert.equal(ids(tabs), 'a,b,c,d');
  assert.equal(moveTabIn(tabs, 'a', 'c', true), true);
  assert.equal(ids(tabs), 'b,c,a,d');
  assert.equal(moveTabIn(tabs, 'b', null), true);
  assert.equal(ids(tabs), 'c,a,d,b');
});

test('自分の上・無いタブ・並びが変わらない移動はしない', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }];
  assert.equal(moveTabIn(tabs, 'a', 'a'), false);
  assert.equal(moveTabIn(tabs, 'a', 'zz'), false);
  assert.equal(moveTabIn(tabs, 'zz', 'a'), false);
  assert.equal(moveTabIn(tabs, 'a', 'b'), false);
  assert.equal(moveTabIn(tabs, 'b', 'a', true), false);
  assert.equal(moveTabIn(tabs, 'b', null), false);
  assert.equal(ids(tabs), 'a,b');
});

test('AI が握っているタブは動かさず、その番号が変わる移動もしない（CLI が番号で指している）', () => {
  const tabs = [{ id: 'a' }, { id: 'b', ai: { id: 'job' } }, { id: 'c' }, { id: 'd' }];
  assert.equal(moveTabIn(tabs, 'b', 'a'), false);
  assert.equal(moveTabIn(tabs, 'b', null), false);
  // b をまたいで a を後ろへ回すと b の番号が 2 → 1 になる
  assert.equal(moveTabIn(tabs, 'a', null), false);
  assert.equal(moveTabIn(tabs, 'a', 'c'), false);
  assert.equal(moveTabIn(tabs, 'd', 'a'), false);
  assert.equal(ids(tabs), 'a,b,c,d');
  // b の後ろ同士なら動かせる
  assert.equal(moveTabIn(tabs, 'd', 'c'), true);
  assert.equal(ids(tabs), 'a,b,d,c');
  assert.equal(planTabMove(tabs, 'd', null)?.map((t) => t.id).join(','), 'a,b,c,d');
});

test('AI・CLI のタブグループのタブ（AI が手放した後も）は動かさず、その番号が変わる移動もしない', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'g1', aiGroup: 'cli' }, { id: 'g2', aiGroup: 'cli' }, { id: 'c' }];
  assert.equal(moveTabIn(tabs, 'g2', 'g1'), false);
  assert.equal(moveTabIn(tabs, 'g1', null), false);
  assert.equal(moveTabIn(tabs, 'a', null), false);
  assert.equal(moveTabIn(tabs, 'c', 'a'), false);
  assert.equal(ids(tabs), 'a,b,g1,g2,c');
  // グループの前同士・後ろ同士なら動かせる
  assert.equal(moveTabIn(tabs, 'b', 'a'), true);
  assert.equal(ids(tabs), 'b,a,g1,g2,c');
});

test('一覧に出さないタブ（お気に入りの常駐タブ）が AI のグループのままでも、その番号を変えない', () => {
  const tabs = [{ id: 'a' }, { id: 'fav', favorite: 'f1', aiGroup: 'cli' }, { id: 'b' }];
  assert.equal(planTabMove(tabs, 'b', 'a'), null);
  // 一覧に出ているタブだけで確かめると動かせてしまう（画面は節のタブ全部で確かめる）
  assert.notEqual(planTabMove(tabs.filter((t) => !('favorite' in t)), 'b', 'a'), null);
});

test('PR の確認のタブは後ろに寄せ、ふつうのタブとの境目をまたぐ移動はしない', () => {
  const tabs = reviewTabsLast([{ id: 'p1', review: {} }, { id: 'a' }, { id: 'g', aiGroup: 'cli', review: {} }, { id: 'p2', review: {} }, { id: 'b' }, { id: 'c' }]);
  assert.equal(ids(tabs), 'a,g,b,c,p1,p2', 'AI のグループの中のものは動かさない');
  assert.equal(planTabMove(tabs, 'p1', 'b'), null);
  assert.equal(planTabMove(tabs, 'c', null), null);
  assert.equal(planTabMove(tabs, 'b', null)?.map((t) => t.id).join(','), 'a,g,c,b,p1,p2');
  assert.equal(planTabMove(tabs, 'p2', 'p1')?.map((t) => t.id).join(','), 'a,g,b,c,p2,p1');
});

test('ブラウザ（節）を前・後ろ・最後へ動かす。節の中のタブの並びはそのまま', () => {
  const s = (key: string, ...tabs: Array<{ id: string; ai?: unknown; aiGroup?: string }>) => ({ key, tabs });
  const list = [s('admin', { id: 'a1' }, { id: 'a2' }), s('member', { id: 'm1' }), s('guest', { id: 'g1' })];
  assert.equal(planSessionMove(list, 'guest', 'admin')?.map((x) => x.key).join(','), 'guest,admin,member');
  assert.equal(planSessionMove(list, 'admin', 'member', true)?.map((x) => x.key).join(','), 'member,admin,guest');
  assert.equal(planSessionMove(list, 'admin', null)?.map((x) => x.key).join(','), 'member,guest,admin');
  assert.equal(planSessionMove(list, 'admin', 'member'), null, '並びが変わらない');
  assert.equal(planSessionMove(list, 'admin', 'zz'), null);
});

test('AI のタブの番号が変わるブラウザの移動はしない', () => {
  const s = (key: string, ...tabs: Array<{ id: string; ai?: unknown; aiGroup?: string }>) => ({ key, tabs });
  const list = [s('admin', { id: 'a1' }), s('member', { id: 'm1', aiGroup: 'cli' }), s('guest', { id: 'g1' }), s('x', { id: 'x1' })];
  assert.equal(planSessionMove(list, 'admin', null), null, 'member の CLI のタブの番号が 2 → 1');
  assert.equal(planSessionMove(list, 'member', 'admin'), null);
  assert.equal(planSessionMove(list, 'x', 'guest')?.map((x) => x.key).join(','), 'admin,member,x,guest');
  // タブの数が同じ節同士の入れ替えでも、AI のタブの位置が変わるなら断る
  const two = [s('a', { id: 'a1', ai: {} }), s('b', { id: 'b1' })];
  assert.equal(planSessionMove(two, 'b', 'a'), null);
});

test('共通のブラウザは動かさず、並びの中の位置もそのまま。全体で AI のタブの番号を確かめる', () => {
  const s = (key: string, common: boolean, ...tabs: Array<{ id: string; ai?: unknown; aiGroup?: string }>) => ({ key, common, tabs });
  const fixed = (x: { common: boolean }) => x.common;
  // [AI, A, B, 共通] で B を A の前へ: 共通は最後のまま
  const list = [s('ai', false, { id: 'x', ai: {} }), s('a', false, { id: 'a1' }), s('b', false, { id: 'b1' }), s('c', true, { id: 'c1' })];
  assert.equal(planSessionMove(list, 'b', 'a', false, fixed)?.map((x) => x.key).join(','), 'ai,b,a,c');
  assert.equal(planSessionMove(list, 'c', 'a', false, fixed), null, '共通は動かさない');
  assert.equal(planSessionMove(list, 'a', 'c', false, fixed), null, '共通の前後は行き先にしない');
  // 共通をはさんでも詰めるだけ: [A, 共通, B] で B を A の前へ → [B, 共通, A]
  const mid = [s('a', false, { id: 'a1' }), s('c', true, { id: 'c1' }), s('b', false, { id: 'b1' })];
  assert.equal(planSessionMove(mid, 'b', 'a', false, fixed)?.map((x) => x.key).join(','), 'b,c,a');
  // 一覧に出さない節（お気に入りの CLI のタブだけ）の番号が変わる移動は断る
  const hidden = [s('a', false, { id: 'a1' }), s('h', false, { id: 'h1', aiGroup: 'cli' }), s('b', false, { id: 'b1' })];
  assert.equal(planSessionMove(hidden, 'b', 'a', false, fixed), null);
});
