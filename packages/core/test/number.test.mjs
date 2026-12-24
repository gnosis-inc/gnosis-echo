// 画面の数を読む・比べる（expectNumber）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNumber, compareNumbers, numberQuery, Step } from '../dist/index.js';

test('書式を読む', () => {
  assert.equal(parseNumber('¥12,300'), 12300);
  assert.equal(parseNumber('12,300円'), 12300);
  assert.equal(parseNumber('１２，３００円'), 12300);
  assert.equal(parseNumber('12.5%'), 12.5);
  assert.equal(parseNumber('△1,000円'), -1000);
  assert.equal(parseNumber('(1,000)'), -1000);
  assert.equal(parseNumber('-¥500'), -500);
  assert.equal(parseNumber('合計 3,000 円（税込）'), 3000);
  assert.equal(parseNumber('合計'), null);
  assert.equal(parseNumber('小計 2 件 4,000円', '([\\d,]+)円'), 4000);
});

test('空白・改行で区切られた別の数をつなげない', () => {
  assert.equal(parseNumber('12 34'), 12);
  assert.equal(parseNumber('1\n2'), 1);
  assert.equal(parseNumber('¥ 1,200'), 1200);
  assert.equal(parseNumber('- 500'), -500);
});

test('比べる', () => {
  assert.ok(compareNumbers(0.1 + 0.2, 'equals', 0.3));
  assert.ok(!compareNumbers(1, 'equals', 2));
  assert.ok(compareNumbers(1, 'lessThan', 2));
  assert.ok(!compareNumbers(2, 'lessThan', 2));
  assert.ok(compareNumbers(2, 'lessOrEqual', 2));
  assert.ok(compareNumbers(3, 'greaterThan', 2));
  assert.ok(compareNumbers(2, 'greaterOrEqual', 2));
  assert.ok(compareNumbers(10, 'equals', 12, 2));
});

test('手の形: 比べる相手は 1 つ・要素の指定が要る', () => {
  const ok = Step.safeParse({ action: 'expectNumber', describe: 'd', selector: '.a', sum: true, equals: '{{total}}' });
  assert.ok(ok.success);
  assert.deepEqual(numberQuery(ok.data), { op: 'equals', to: '{{total}}' });
  assert.ok(!Step.safeParse({ action: 'expectNumber', describe: 'd', selector: '.a' }).success);
  assert.ok(!Step.safeParse({ action: 'expectNumber', describe: 'd', selector: '.a', equals: 1, lessThan: 2 }).success);
  assert.ok(!Step.safeParse({ action: 'expectNumber', describe: 'd', equals: 1 }).success);
  assert.ok(Step.safeParse({ action: 'expectText', describe: 'd', selector: '.a', take: { name: 'x', pattern: '\\d+' } }).success);
});

test('expectText の contains を省けるのは take があるときだけ', () => {
  assert.ok(!Step.safeParse({ action: 'expectText', describe: 'd', selector: '.a' }).success);
  assert.ok(Step.safeParse({ action: 'expectText', describe: 'd', selector: '.a', contains: 'x' }).success);
});
