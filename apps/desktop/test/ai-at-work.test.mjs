// 見えているタブを AI が動かしている間だけ枠と札を出す判定のテスト（#1517）。lib/ を out-test/ に出してから読む。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiAtWork, PAGE_AI_ROW } from '../out-test/ai-at-work.js';

const stop = () => undefined;

test('aiAtWork: タブを指さない会話の AI・CLI は、ペイン A の見えているタブだけ', () => {
  const rows = [{ id: PAGE_AI_ROW, running: true, now: '保存 を押す', halt: stop }];
  assert.deepEqual(aiAtWork({ id: 't1' }, rows, true), { run: false, now: '保存 を押す', halt: stop });
  assert.equal(aiAtWork({ id: 't2' }, rows, false), null);
});

test('aiAtWork: タブを指した操作（PR の確認）はそのタブだけ。見えているかは問わない', () => {
  const rows = [{ id: PAGE_AI_ROW, running: true, now: 'x', tabId: 't5' }];
  assert.equal(aiAtWork({ id: 't1' }, rows, true), null);
  assert.deepEqual(aiAtWork({ id: 't5' }, rows, false), { run: false, now: 'x', halt: null });
});

test('aiAtWork: タブを借りているテスト・仕事は tab.ai か tabId で当てる。テストは run', () => {
  const rows = [
    { id: 'r1', running: true, now: 'ログイン', tabId: 't3', run: true, halt: stop },
    { id: 'j1', running: true, now: '読む' },
  ];
  assert.equal(aiAtWork({ id: 't3' }, rows, false)?.run, true);
  assert.equal(aiAtWork({ id: 't4', ai: 'j1' }, rows, false)?.now, '読む');
  assert.equal(aiAtWork({ id: 't9' }, rows, true), null);
});

test('aiAtWork: 終わった行・タブが無いときは出さない（操作の無いときに枠を残さない）', () => {
  const rows = [{ id: PAGE_AI_ROW, running: false, now: '' }, { id: 'r1', running: false, now: '', tabId: 't3' }];
  assert.equal(aiAtWork({ id: 't3' }, rows, true), null);
  assert.equal(aiAtWork(null, rows, true), null);
});

test('aiAtWork: テストが人の手を待っている間は出さない（人が触る番）', () => {
  const rows = [{ id: 'r1', running: true, waiting: true, now: '画面を確かめてから続けてください', tabId: 't3', run: true }];
  assert.equal(aiAtWork({ id: 't3' }, rows, true), null);
});

test('aiAtWork: 会話の AI の行は、考えている・読んでいる・手を起こしているの区別を札に渡す', () => {
  const rows = [{ id: PAGE_AI_ROW, running: true, now: '「押す」を押す', doing: 'think' }];
  assert.deepEqual(aiAtWork({ id: 't1' }, rows, true), { run: false, now: '「押す」を押す', doing: 'think', halt: null });
  assert.equal(aiAtWork({ id: 't1' }, [{ ...rows[0], doing: 'read' }], true)?.doing, 'read');
  assert.equal('doing' in (aiAtWork({ id: 't3' }, [{ id: 'r1', running: true, now: 'x', tabId: 't3', run: true }], false) ?? {}), false);
});
