// mac のタイトルバーに出す文字（テスト先・ブランチ・実行中・AI の作業中・窓の名前）のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titlebarView } from '../out-test/titlebar.js';

const base = { projectName: null, git: null, run: null, activeJobs: 0 };

test('テスト先を開いていなければ何も出さず、窓の名前はアプリ名だけ', () => {
  const v = titlebarView(base);
  assert.equal(v.name, null);
  assert.equal(v.branch, null);
  assert.equal(v.sync, '');
  assert.equal(v.run, null);
  assert.equal(v.ai, null);
  assert.equal(v.windowTitle, 'gnosis-echo');
});

test('テスト先とブランチ、push していない・取り込んでいない数', () => {
  const v = titlebarView({ ...base, projectName: 'shop-site', git: { branch: 'main', head: 'abc1234', ahead: 2, behind: 1 } });
  assert.equal(v.name, 'shop-site');
  assert.equal(v.branch, 'main');
  assert.equal(v.sync, '↑2 ↓1');
  assert.equal(v.windowTitle, 'shop-site — gnosis-echo');
});

test('detached HEAD は短い SHA、差が無ければ数は出さない', () => {
  const v = titlebarView({ ...base, projectName: 'x', git: { branch: null, head: 'abc1234', ahead: 0, behind: 0 } });
  assert.equal(v.branch, 'abc1234');
  assert.equal(v.sync, '');
});

test('実行中は何件目か、対応待ちはその旨。1 件だけなら数は出さない', () => {
  assert.deepEqual(titlebarView({ ...base, run: { awaiting: false, done: 1, total: 5 } }).run, { text: '実行中 2/5', wait: false });
  assert.deepEqual(titlebarView({ ...base, run: { awaiting: true, done: 0, total: 3 } }).run, { text: '対応待ち 1/3', wait: true });
  assert.deepEqual(titlebarView({ ...base, run: { awaiting: false, done: 0, total: 1 } }).run, { text: '実行中', wait: false });
  assert.deepEqual(titlebarView({ ...base, run: { awaiting: false } }).run, { text: '実行中', wait: false });
});

test('AI の作業が動いている間だけ数を出す', () => {
  assert.equal(titlebarView({ ...base, activeJobs: 2 }).ai, 'AI 作業中 2');
  assert.equal(titlebarView({ ...base, activeJobs: 0 }).ai, null);
});
