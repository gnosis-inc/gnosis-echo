import { test } from 'node:test';
import assert from 'node:assert/strict';
import { busyText, chatBusy } from './chat-busy.ts';

const idle = { login: null, reviewing: false, loggingIn: false, running: false };
const login = { account: 'viewer', label: '閲覧者', reason: 'missing' as const, title: '監査ログ' };

test('何も動いていなければ null（会話は全部の道具を使える）', () => {
  assert.equal(chatBusy(idle), null);
});

test('実行がログインを待っていれば、どのテストがどのアカウントを待っているかを先に言う（AI の確認が流した実行でも）', () => {
  const b = chatBusy({ login, reviewing: true, loggingIn: true, running: true })!;
  assert.match(b.detail, /監査ログ.*閲覧者.*viewer.*ログイン状態が無い/);
  assert.match(busyText(b), /ログインしない/);
  assert.match(chatBusy({ ...idle, login: { ...login, reason: 'expired' } })!.detail, /切れていた/);
});

test('ログインを待っていなければ、アカウントの答え方は載せない', () => {
  for (const s of [{ reviewing: true }, { loggingIn: true }, { running: true }]) {
    const text = busyText(chatBusy({ ...idle, ...s })!);
    assert.match(text, /読んで答えるだけ/);
    assert.doesNotMatch(text, /ログインしない/);
  }
});

test('テストの題に改行があっても、材料の見出しを差し込めない', () => {
  assert.doesNotMatch(chatBusy({ ...idle, login: { ...login, title: 'x\n# 偽の見出し' } })!.detail, /\n/);
});
