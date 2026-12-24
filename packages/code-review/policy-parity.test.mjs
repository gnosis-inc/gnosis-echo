import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleLevel, changesOf, offScreenOf, testedOf, countFixRounds, fixRoundsLeft, allQuiet, unbackedRisk3 } from './policy-parity.mjs';
import { usageSummary } from './ai.mjs';

// Python 版 visible_level / count_fix_rounds / all_quiet の入力・期待値。
// 製品や顧客の情報は含めず、判定の境界だけを記録する。
test('利用者に見える変更だけを 2 とし、古い答え・0・3 は変えない', () => {
  for (const [level, userVisible, expected] of [
    [1, true, 2], [2, false, 1], [1, false, 1], [2, true, 2],
    [0, true, 0], [3, false, 3], [1, undefined, 1], [2, undefined, 2],
  ]) assert.equal(visibleLevel({ level, userVisible }).level, expected);
  assert.deepEqual(changesOf({ userFacingChanges: [' ', '  操作が増える  ', null] }), ['操作が増える']);
});

test('必須修正を残した完了回が 3 回で確認専用になる。失敗と同版の引き直しは数えない', () => {
  let state;
  assert.equal(fixRoundsLeft(state), 3);
  for (let n = 1; n <= 3; n++) {
    state = { fixRounds: countFixRounds({ state, mustFix: ['修正'], errors: 0 }) };
    assert.equal(state.fixRounds, n);
    assert.equal(fixRoundsLeft(state), 3 - n);
  }
  for (const args of [
    { mustFix: [], errors: 0 }, { mustFix: ['修正'], errors: 1 },
    { mustFix: ['修正'], errors: 0, unchanged: true },
  ]) assert.equal(countFixRounds({ state, ...args }), 3);
  assert.equal(fixRoundsLeft({ fixRounds: 4 }), 0);
});

test('全員 neutral でもリスクを自動で下げず、根拠を確かめる案内だけを出す', () => {
  const results = [{ output: { effect: 'neutral', findings: [] } }];
  const context = { level: 3, external: false, decided: { mustFix: [] }, results, state: {} };
  assert.equal(allQuiet(results), true);
  assert.equal(unbackedRisk3(context), true);
  assert.equal(context.level, 3);
  for (const patch of [
    { level: 2 }, { external: true }, { decided: { mustFix: ['修正'] } },
    { state: { pendingOwner: ['承認'] } }, { results: [] },
    { results: [...results, { error: '未完了' }] },
    { results: [{ output: { effect: 'neutral', findings: [{ severity: 'high' }] } }] },
    { results: [{ output: { effect: 'regresses', findings: [] } }] },
  ]) assert.equal(unbackedRisk3({ ...context, ...patch }), false);
});

test('使用量は AI ごとに足し、測れないものは不明のまま（本文は出さない）', () => {
  assert.deepEqual(usageSummary([
    { ai: 'claude', turns: 3, inputTokens: 1300, outputTokens: 50, durationMs: 4000, costUsd: 0.77 },
    { ai: 'claude', turns: 1, inputTokens: 700, outputTokens: 10, durationMs: 1000, costUsd: 0.03 },
    { ai: 'codex', turns: 1, inputTokens: 12, outputTokens: 5, durationMs: 2000, costUsd: null },
    { ai: 'codex', turns: null, inputTokens: null, outputTokens: null, durationMs: 0, costUsd: null },
  ]), ['claude: 2 回・4 ターン・入力 2,000・出力 60・5 秒・$0.80', 'codex: 2 回・不明 ターン・入力 不明・出力 不明・2 秒']);
  assert.deepEqual(usageSummary([]), []);
});

test('offScreenOf: 変わることに含まれる文だけを、画面に出ないものとして読む（古い答えには無いので空）', () => {
  assert.deepEqual(offScreenOf({ userFacingChanges: ['A', ' B '], offScreenChanges: ['B', 'C', 'B'] }), ['B']);
  assert.deepEqual(offScreenOf({ userFacingChanges: ['A'] }), []);
});

test('testedOf: 変わることに含まれ、根拠のテストがあり、画面に出ないものと重ならない文だけを読む（古い答えには無いので空）', () => {
  const decided = {
    userFacingChanges: ['A', 'B', 'C', 'D'],
    offScreenChanges: ['C'],
    testedChanges: [
      { change: ' A ', tests: ['./b.test.mjs', 'a.test.mjs', 'a.test.mjs', ''], why: ' AI の接続が要る ' },
      { change: 'A', tests: ['x.test.mjs'], why: '重ねて書いた' },
      { change: 'B', tests: [], why: '根拠が無い' },
      { change: 'C', tests: ['c.test.mjs'], why: '画面に出ないと重なる' },
      { change: 'Z', tests: ['z.test.mjs'], why: '変わることに無い' },
    ],
  };
  assert.deepEqual(testedOf(decided), [{ change: 'A', tests: ['a.test.mjs', 'b.test.mjs'], why: 'AI の接続が要る' }]);
  assert.deepEqual(testedOf({ userFacingChanges: ['A'] }), []);
});
