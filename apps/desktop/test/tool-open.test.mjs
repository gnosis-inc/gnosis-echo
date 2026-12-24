// 道具の入口（#1580）。別窓に出しているときは、入口を押すとタブを替えて別窓を前に出す
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { showTool } from '../out-test/tool-open.js';

function press(id, popped) {
  const log = [];
  showTool(id, { popped, popup: { focus: () => log.push('focus') }, setTab: (x) => log.push(`tab:${x}`) });
  return log;
}

test('別窓に出している間に入口を押すと、そのタブにして別窓を前に出す', () => {
  assert.deepEqual(press('net', true), ['tab:net', 'focus']);
});

test('元の窓に出ているときは、タブを替えるだけ', () => {
  assert.deepEqual(press('net', false), ['tab:net']);
});

test('開発者ツールは元の窓に戻して出すので、別窓は前に出さない', () => {
  assert.deepEqual(press('devtools', true), ['tab:devtools']);
});

test('別窓がもう閉じていても落ちない', () => {
  assert.doesNotThrow(() => showTool('net', { popped: true, popup: null, setTab: () => {} }));
});
