// 本文の切り替えと戻り先のテスト（#1544）。lib/ を out-test/ に出してから読む。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyAt, onBrowserSignal, openDetailFrom, shownMode } from '../out-test/body-mode.js';

test('結果・差分を閉じると、開く前に見ていた画面に戻る（遷移図は出ない）', () => {
  for (const from of ['browser', 'change', 'tasks', 'review']) {
    const s = openDetailFrom(bodyAt(from));
    assert.equal(shownMode(s, true), 'detail');
    assert.equal(shownMode(s, false), from);
  }
});

test('遷移図から開いた結果を閉じると、遷移図に戻る', () => {
  assert.equal(shownMode(openDetailFrom(bodyAt('change')), false), 'change');
});

test('続けて別のものを開いても、戻り先は最初に見ていた画面', () => {
  assert.equal(shownMode(openDetailFrom(openDetailFrom(bodyAt('browser'))), false), 'browser');
});

test('枠の ⋯ でブラウザを閉じた合図ではテストの一覧、ブラウザを出す合図ではブラウザ', () => {
  const seen = [];
  const go = { browser: () => seen.push('browser'), tests: () => seen.push('tests') };
  onBrowserSignal('tests', go);
  onBrowserSignal('browser', go);
  assert.deepEqual(seen, ['tests', 'browser']);
});
