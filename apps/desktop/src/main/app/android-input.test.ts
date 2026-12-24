import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adbText, androidCommands, newInputState, textUnsupported } from './android-input.ts';

const SIZE = { width: 1081, height: 2401 };

test('押して、ほとんど動かさずに離せば tap（割合を端末の px に直す）', () => {
  const s = newInputState();
  assert.deepEqual(androidCommands({ kind: 'mouse', event: 'down', x: 0.5, y: 0.25 }, SIZE, s, 0), []);
  assert.deepEqual(androidCommands({ kind: 'mouse', event: 'up', x: 0.502, y: 0.251 }, SIZE, s, 80), [['shell', 'input', 'tap', '540', '600']]);
  assert.equal(s.touch, null);
});

test('押したまま動かして離せば swipe。時間は押していた長さ（100〜2000ms）', () => {
  const s = newInputState();
  androidCommands({ kind: 'mouse', event: 'down', x: 0.5, y: 0.8 }, SIZE, s, 1000);
  androidCommands({ kind: 'mouse', event: 'move', x: 0.5, y: 0.5 }, SIZE, s, 1200);
  assert.deepEqual(androidCommands({ kind: 'mouse', event: 'up', x: 0.5, y: 0.2 }, SIZE, s, 1350), [['shell', 'input', 'swipe', '540', '1920', '540', '480', '350']]);
  androidCommands({ kind: 'mouse', event: 'down', x: 0.5, y: 0.8 }, SIZE, s, 0);
  assert.equal(androidCommands({ kind: 'mouse', event: 'up', x: 0.5, y: 0.2 }, SIZE, s, 10)[0][7], '100');
});

test('右クリック・押していない離しは何も送らない', () => {
  const s = newInputState();
  assert.deepEqual(androidCommands({ kind: 'mouse', event: 'down', x: 0.5, y: 0.5, button: 'right' }, SIZE, s, 0), []);
  assert.deepEqual(androidCommands({ kind: 'mouse', event: 'up', x: 0.5, y: 0.5 }, SIZE, s, 0), []);
});

test('ホイールの下向きは指を上へ滑らせる（画面の 4 割まで）', () => {
  const [[, , , x, y, x2, y2]] = androidCommands({ kind: 'wheel', x: 0.5, y: 0.5, dx: 0, dy: 5000 }, SIZE, newInputState(), 0);
  assert.equal(x, x2);
  assert.equal(Number(y) - Number(y2), 960);
  assert.deepEqual(androidCommands({ kind: 'wheel', x: 0.5, y: 0.5, dx: 0, dy: 0 }, SIZE, newInputState(), 0), []);
});

test('キーは keyevent、文字は input text。⌘ を押している間は打たない', () => {
  const s = newInputState();
  assert.deepEqual(androidCommands({ kind: 'key', event: 'down', key: 'Enter' }, SIZE, s, 0), [['shell', 'input', 'keyevent', '66']]);
  assert.deepEqual(androidCommands({ kind: 'key', event: 'down', key: 'a' }, SIZE, s, 0), [['shell', 'input', 'text', "'a'"]]);
  assert.deepEqual(androidCommands({ kind: 'key', event: 'up', key: 'a' }, SIZE, s, 0), []);
  androidCommands({ kind: 'key', event: 'down', key: 'Meta' }, SIZE, s, 0);
  assert.deepEqual(androidCommands({ kind: 'key', event: 'down', key: 'c' }, SIZE, s, 0), []);
  androidCommands({ kind: 'key', event: 'up', key: 'Meta' }, SIZE, s, 0);
  androidCommands({ kind: 'key', event: 'down', key: 'Shift' }, SIZE, s, 0);
  assert.deepEqual(androidCommands({ kind: 'key', event: 'down', key: 'A' }, SIZE, s, 0), [['shell', 'input', 'text', "'A'"]]);
  assert.deepEqual(androidCommands({ kind: 'nav', action: 'back' }, SIZE, s, 0), [['shell', 'input', 'keyevent', '4']]);
});

test('input text の文字は一重引用で包み、空白は %s。打てない文字は送らない', () => {
  assert.equal(adbText("it's a test"), `'it'\\''s%sa%stest'`);
  assert.equal(adbText('50%'), `'50\\%'`);
  assert.equal(adbText('$(rm -rf /)'), `'$(rm%s-rf%s/)'`);
  assert.equal(adbText('こんにちは'), null);
  assert.equal(adbText(''), null);
  assert.deepEqual(androidCommands({ kind: 'text', text: '日本語' }, SIZE, newInputState(), 0), []);
});

test('貼り付けの改行は Enter、日本語は打てないものとして知らせる', () => {
  assert.deepEqual(androidCommands({ kind: 'text', text: 'ab\ncd' }, SIZE, newInputState(), 0), [
    ['shell', 'input', 'text', "'ab'"],
    ['shell', 'input', 'keyevent', '66'],
    ['shell', 'input', 'text', "'cd'"],
  ]);
  assert.equal(textUnsupported({ kind: 'text', text: 'ab\ncd' }), false);
  assert.equal(textUnsupported({ kind: 'text', text: 'こんにちは' }), true);
  assert.equal(textUnsupported({ kind: 'key', event: 'down', key: 'あ' }), true);
  assert.equal(textUnsupported({ kind: 'key', event: 'down', key: 'Enter' }), false);
  // 混ざっていたら何も送らない（半分だけ入るのを避ける）
  assert.deepEqual(androidCommands({ kind: 'text', text: 'abc日本' }, SIZE, newInputState(), 0), []);
});
