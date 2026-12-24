import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HumanInput, HUMAN_POINTER_MS } from './human-input.ts';

test('テストのマウスを通している間のマウスは人の手にしない', () => {
  const h = new HumanInput();
  h.aiInput(true);
  h.mouse(1000);
  h.aiInput(false);
  assert.equal(h.step('click', 1100), false);
  h.mouse(2000);
  assert.equal(h.step('click', 2100), true);
  h.mouse(3000);
  assert.equal(h.step('click', 3000 + HUMAN_POINTER_MS + 1), false, '古いマウスは別の手のもの');
});

test('人のマウス 1 回は押す手 1 つにだけ数える（すぐ後のテストの押下を人の手にしない）', () => {
  const h = new HumanInput();
  h.mouse(1000);
  assert.equal(h.step('click', 1050), true);
  h.aiInput(true);
  h.mouse(1500);
  h.aiInput(false);
  assert.equal(h.step('click', 1550), false);
});

test('手にならない人の押下（入力欄を押しただけ）のすぐ後のテストの押下は、人の手にしない', () => {
  const h = new HumanInput();
  h.mouse(1000);
  h.aiInput(true);
  h.mouse(1100);
  assert.equal(h.step('click', 1150), false);
  h.aiInput(false);
});

test('入力欄の手は、前の入力欄の手からあとに人が文字を打ったときだけ人の手', () => {
  const h = new HumanInput();
  // テストが文字を入れ（何も来ない）、人が別の所を押して欄を離れた: 先に fill、続いて click が届く
  h.mouse(1000);
  assert.equal(h.step('fill', 1010), false, 'テストが入れた値');
  assert.equal(h.step('click', 1020), true, '押したのは人');
  // 人が打ってから、テストのマウスで欄を離れた
  h.key({ key: 'a' }, 2000);
  h.aiInput(true);
  h.mouse(2100);
  assert.equal(h.step('fill', 2110), true, '打ったのは人');
  assert.equal(h.step('click', 2120), false, '押したのはテスト');
  h.aiInput(false);
});

test('入力欄で Enter: fill と press が続けて届き、両方とも人の手。テストの Enter は人の手にしない', () => {
  const h = new HumanInput();
  h.key({ key: 'a' }, 1000);
  h.key({ key: 'Enter' }, 1100);
  assert.equal(h.step('fill', 1110), true);
  assert.equal(h.step('press', 1111, 'Enter'), true);
  assert.equal(h.step('press', 1200, 'Enter'), false, '人の Enter 1 回は 1 手だけ');
  h.key({ key: 'b' }, 2000);
  assert.equal(h.step('press', 2050, 'Enter'), false, '人は Enter を押していない');
  h.key({ key: 'Enter', control: true }, 3000);
  assert.equal(h.step('press', 3010, 'Control+Enter'), true);
});

test('人が打ったあと、欄を離れる前にテストが文字を入れたら、届いた値は人の手にしない', () => {
  const h = new HumanInput();
  h.key({ key: 'a' }, 1000);
  h.aiInput(true, 'text');
  assert.equal(h.step('fill', 1200), false);
});

test('貼り付けで直した値は人の手', () => {
  const h = new HumanInput();
  h.key({ key: 'v', meta: true }, 1000);
  assert.equal(h.step('fill', 1500), true);
  h.key({ key: 'v', control: true }, 2000);
  assert.equal(h.step('fill', 2500), true);
});

test('選ぶ手は人のキーかマウスのどちらかがあれば人の手', () => {
  const h = new HumanInput();
  assert.equal(h.step('select', 100), false);
  h.mouse(200);
  assert.equal(h.step('select', 5000), true, '選択肢の窓はマウスの通知が来ないので猶予は長め');
  assert.equal(h.step('select', 6000), false);
});

test('文字を打たないキー・ショートカットは数えない（そのあとのテストの入力を人の手にしない）', () => {
  const h = new HumanInput();
  h.key({ key: 'Escape' }, 100);
  h.key({ key: 'f', meta: true }, 110);
  h.key({ key: 'ArrowDown' }, 120);
  assert.equal(h.step('fill', 200), false);
  h.key({ key: 'Backspace' }, 300);
  assert.equal(h.step('fill', 400), true);
  h.key({ key: 'x' }, 500);
  assert.equal(h.step('fill', 500 + 60_001), false, '古いキーは別の手のもの');
});
