// 探検の進み具合の 1 行（lib/explore-usage.ts。#1669）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, usageText } from '../out-test/explore-usage.js';

const startedAt = '2026-12-26T00:00:00.000Z';
const at = (s) => Date.parse(startedAt) + s * 1000;

test('走っている間は 見つけた画面・経過 / 最長・AI の量', () => {
  assert.equal(usageText({ count: '12 画面', startedAt, limitMs: 540_000 }, at(192)), '12 画面 · 3:12 / 最長 9:00 · AI 0 トークン');
  assert.equal(usageText({ startedAt, limitMs: 540_000 }, at(0)), '0:00 / 最長 9:00 · AI 0 トークン');
});

test('終わったら、かかった時間で止まる', () => {
  const endedAt = new Date(at(75)).toISOString();
  assert.equal(usageText({ count: '3 画面', startedAt, limitMs: 540_000, endedAt }, at(9999)), '3 画面 · 1:15 / 最長 9:00 · AI 0 トークン');
});

test('時計が戻っても負にしない', () => assert.equal(clock(-5), '0:00'));
