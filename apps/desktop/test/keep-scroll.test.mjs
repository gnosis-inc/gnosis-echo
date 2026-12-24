import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepScroll } from '../out-test/keep-scroll.js';

test('keepScroll: 動かして先頭に戻った位置を、動かす前に戻す。触っていない所はそのまま', () => {
  const list = { scrollTop: 240, scrollLeft: 0 };
  const code = { scrollTop: 0, scrollLeft: 30 };
  const still = { scrollTop: 0, scrollLeft: 0 };
  const root = { scrollTop: 0, scrollLeft: 0, querySelectorAll: () => [list, code, still] };
  const restore = keepScroll(root);
  list.scrollTop = 0;
  code.scrollLeft = 0;
  still.scrollTop = 5;
  restore();
  assert.deepEqual([list.scrollTop, code.scrollLeft, still.scrollTop], [240, 30, 5]);
});
