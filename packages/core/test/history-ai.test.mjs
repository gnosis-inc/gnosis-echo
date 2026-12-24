// 操作の履歴を AI に渡す形（区切り・値の伏せ）のテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentSection, groupHistory, historyForAi, historyForAiText, sectionSteps } from '../dist/index.js';

const base = { t: '2026-10-26T00:00:00.000Z', account: 'admin', device: 'pc' };
const items = [
  { ...base, id: '1', kind: 'nav', how: 'open', url: 'http://a.test/', title: 'ホーム' },
  { ...base, id: '2', kind: 'step', url: 'http://a.test/', step: { action: 'click', describe: '「一覧」をクリックする', role: 'link', name: '一覧' } },
  { ...base, id: '3', kind: 'mark', title: '予約を作る' },
  { ...base, id: '4', kind: 'nav', how: 'typed', url: 'http://a.test/list/new?x=1', title: '新規' },
  { ...base, id: '5', kind: 'step', url: 'http://a.test/list/new', step: { action: 'fill', describe: '「お客様」に入力する', role: 'textbox', name: 'お客様', value: '佐藤' } },
  { ...base, id: '6', kind: 'step', url: 'http://a.test/list/new', step: { action: 'fill', describe: '「お客様」に入力する', role: 'textbox', name: 'お客様', value: '鈴木' } },
  { ...base, id: '7', kind: 'nav', how: 'back', url: 'http://a.test/list' },
  { ...base, id: '7b', kind: 'step', url: 'http://a.test/list/new', step: { action: 'fill', describe: 'この要素に入力する', selector: '#q', value: 'x' } },
  { ...base, id: '8', kind: 'step', url: 'http://a.test/list/new', step: { action: 'click', describe: '「保存」をクリックする', role: 'button', name: '保存' } },
  { ...base, id: '9', kind: 'step', url: 'http://a.test/list', step: { action: 'expectVisible', describe: '「保存しました」が表示されている', text: '保存しました' }, ok: true },
];

test('区切りでまとまり、いまの区切りは最後の区切りから後', () => {
  assert.equal(groupHistory(items).length, 2);
  const cur = currentSection(items);
  assert.equal(cur.mark.title, '予約を作る');
  assert.equal(cur.rows.length, 7);
});

test('手の列: 移動は goto、戻るは入れない、対象の外は入れない', () => {
  const steps = sectionSteps(currentSection(items), 'http://a.test');
  assert.deepEqual(steps.map((s) => s.action), ['goto', 'fill', 'fill', 'fill', 'click', 'expectVisible']);
  assert.equal(steps[0].path, '/list/new?x=1');
  assert.equal(sectionSteps({ mark: null, rows: [{ ...base, id: 'x', kind: 'nav', how: 'open', url: 'http://other.test/' }] }, 'http://a.test').length, 0);
});

test('AI に渡す文: 値は {{名前}}（重なれば番号）、実値は入らない', () => {
  const r = historyForAi(currentSection(items), 'http://a.test');
  assert.equal(r.title, '予約を作る');
  assert.deepEqual(r.values, ['お客様', 'お客様2', '値']);
  assert.equal(r.steps[3].value, '{{値}}');
  assert.equal(r.steps[5].action, 'expectVisible');
  assert.ok(!r.text.includes('佐藤') && !r.text.includes('鈴木'));
  assert.ok(r.text.includes('{{お客様2}}'));
  assert.equal(historyForAiText([], 'http://a.test'), null);
  assert.ok(historyForAiText(items, 'http://a.test').startsWith('# 予約を作る'));
});
