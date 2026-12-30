import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BrowserState } from '../browser/browser-host.ts';
import { boundTabProblem, pinnedTabUsable } from './tab-binding.ts';

type Tab = BrowserState['tabs'][number];
const tab = (id: string, extra: Partial<Tab> = {}): Tab => ({ id, title: id, url: 'https://app.test/x', loading: false, active: false, account: 'default', device: 'pc', ...extra });
/** そのタブの状態（BrowserPane.tabState と同じく、url・account はそのタブのもの。tabs の active は人が見ているタブ） */
const stateOf = (url: string, tabs: Tab[], account = 'default'): BrowserState => ({ open: true, account, device: 'pc', url, title: '', favicon: null, loading: false, canGoBack: false, canGoForward: false, consoleErrors: 0, failedRequests: 0, tabs, verify: null, conditions: {}, autoLogin: null, savedLogin: null, codeNeed: false, netRules: 0, zoom: 100, find: null, passkey: null, savePrompt: null });
const run = { settings: { after: 'https://app.test/', role: 'default' }, automation: { account: 'default' } } as unknown as Parameters<typeof boundTabProblem>[2];

test('人が別のタブを見ていても、縛ったタブが使えるなら止めない', () => {
  // 人は t2 を見ている（active）。AI の確認は t1 に縛っている
  const state = stateOf('https://app.test/settings', [tab('t1'), tab('t2', { active: true, url: 'https://other.test/' })]);
  assert.equal(boundTabProblem({ tab: 't1', account: 'default' }, state, run, 'https://app.test/'), null);
});

test('縛ったタブが閉じたら、閉じたことを理由に止める', () => {
  assert.match(boundTabProblem({ tab: 't1', account: 'default' }, null, run, 'https://app.test/') ?? '', /閉じられた/);
});

test('縛ったタブのセッション・アカウントが替わったら止める', () => {
  const state = stateOf('https://app.test/', [tab('t1', { fresh: 3 })]);
  assert.ok(boundTabProblem({ tab: 't1', account: 'default' }, state, run, 'https://app.test/'));
  assert.equal(boundTabProblem({ tab: 't1', account: 'default', fresh: 3 }, state, run, 'https://app.test/'), null);
  assert.ok(boundTabProblem({ tab: 't1', account: 'admin', fresh: 3 }, state, run, 'https://app.test/'));
});

test('縛ったタブが登録した環境の外へ出たら止める', () => {
  const state = stateOf('https://evil.test/', [tab('t1')]);
  assert.match(boundTabProblem({ tab: 't1', account: 'default' }, state, run, 'https://app.test/') ?? '', /登録した環境/);
});

test('異常値の確認は、縛ったタブのアカウントと実行先を今と同じ強さで確かめる', () => {
  const inputs = { ...run, automation: { account: 'default', mode: 'inputs' } } as unknown as typeof run;
  const state = stateOf('https://app.test/', [tab('t1', { account: 'admin' })], 'admin');
  // 見えているタブではなく、縛ったタブ（admin）のアカウントで見る
  assert.match(boundTabProblem({ tab: 't1', account: 'admin' }, state, inputs, 'https://app.test/') ?? '', /異常値/);
  assert.match(boundTabProblem({ tab: 't1', account: 'default' }, stateOf('https://app.test/', [tab('t1')]), inputs, 'https://prod.test/') ?? '', /異常値/);
  assert.equal(boundTabProblem({ tab: 't1', account: 'default' }, stateOf('https://app.test/', [tab('t1')]), inputs, 'https://app.test/'), null);
});

test('次の対象画面: 縛ったタブが使えれば見えていなくてもそのまま使う', () => {
  const r = { automation: { account: 'default' } } as unknown as Parameters<typeof pinnedTabUsable>[2];
  const hidden = stateOf('https://app.test/a', [tab('t1'), tab('t2', { active: true })]);
  assert.equal(pinnedTabUsable(hidden, 't1', r, 'https://app.test/', undefined), true);
  // 別の origin・別のアカウント・共通のセッション・新しいセッションのタブは使わない
  assert.equal(pinnedTabUsable(stateOf('https://other.test/', [tab('t1')]), 't1', r, 'https://app.test/', undefined), false);
  assert.equal(pinnedTabUsable(stateOf('https://app.test/', [tab('t1')], 'admin'), 't1', r, 'https://app.test/', undefined), false);
  assert.equal(pinnedTabUsable(stateOf('https://app.test/', [tab('t1', { common: true })]), 't1', r, 'https://app.test/', undefined), false);
  assert.equal(pinnedTabUsable(stateOf('https://app.test/', [tab('t1', { fresh: 2 })]), 't1', r, 'https://app.test/', undefined), false);
  // そのアカウントのログイン情報で入った新しいブラウザは使う（#1705）
  assert.equal(pinnedTabUsable(stateOf('https://app.test/', [tab('t1', { fresh: 2, login: true })]), 't1', r, 'https://app.test/', undefined), true);
  assert.equal(pinnedTabUsable(hidden, 't9', r, 'https://app.test/', undefined), false);
});

test('次の対象画面: 実行先を明示した確認は、その実行先の空のセッションのタブだけ', () => {
  const r = { automation: { account: 'default' }, environment: { url: 'https://preview.test/' } } as unknown as Parameters<typeof pinnedTabUsable>[2];
  const state = stateOf('https://preview.test/', [tab('t1', { fresh: 4 })]);
  assert.equal(pinnedTabUsable(state, 't1', r, 'https://preview.test/', 4), true);
  assert.equal(pinnedTabUsable(state, 't1', r, 'https://preview.test/', 5), false);
  assert.equal(pinnedTabUsable(state, 't1', r, 'https://preview.test/', undefined), false);
  assert.equal(pinnedTabUsable(stateOf('https://preview.test/', [tab('t1')]), 't1', r, 'https://preview.test/', 4), false);
});
