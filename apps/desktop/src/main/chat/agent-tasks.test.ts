// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskOf } from './agent-tasks.ts';
import type { ChatMessage, ChatView } from './chat-types.ts';

const msg = (m: Partial<ChatMessage> & Pick<ChatMessage, 'role'>, i: number): ChatMessage => ({ id: `m${i}`, at: '2026-11-08T00:00:00.000Z', ...m });
const view = (messages: Array<Partial<ChatMessage> & Pick<ChatMessage, 'role'>>, over: Partial<ChatView> = {}): ChatView => ({
  id: 'c1',
  title: 'ログイン画面を確かめて',
  createdAt: '2026-11-08T00:00:00.000Z',
  updatedAt: '2026-11-08T00:01:00.000Z',
  accountId: 'default',
  via: 'cli',
  phase: 'idle',
  messages: messages.map(msg),
  ...over,
});
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc_DEF-123';

test('タスク: 最後の依頼より後の返事・道具の行だけを見せ、返事を終えたら completed', () => {
  const v = view(
    [
      { role: 'user', text: '前の依頼', via: 'cli' },
      { role: 'ai', text: '前の返事' },
      { role: 'user', text: 'ログイン画面を確かめて', via: 'cli' },
      { role: 'ai', card: { kind: 'tool', text: '画面を読みました', ok: true } },
      { role: 'ai', text: '期待どおりでした' },
    ],
    { lastEnd: 'done' },
  );
  const task = taskOf(v, false, 'svc');
  assert.equal(task.state, 'completed');
  assert.deepEqual(task.entries.map((e) => e.kind), ['tool', 'text']);
  assert.equal(task.message, '期待どおりでした');
  assert.equal(task.project, 'svc');
});

test('タスク: 参照を読んだ中身（excerpt）は CLI に返さず、道具の行だけを返す', () => {
  const v = view([
    { role: 'user', text: '仕様を確かめて', via: 'cli' },
    { role: 'ai', card: { kind: 'tool', text: '参照を読みました: app/a.ts', ok: true, excerpt: { kind: 'file', path: 'app/a.ts', from: 1, total: 1, text: 'const secret = 1;' } } },
    { role: 'ai', text: '確かめました' },
  ]);
  const json = JSON.stringify(taskOf(v, false, 'svc'));
  assert.ok(!json.includes('const secret'));
  assert.ok(json.includes('参照を読みました: app/a.ts'));
});

test('タスク: 外へ返す文字列は全部 JWT を伏せる（状態の文・質問・答えの候補・道具の行と URL・題）', () => {
  const v = view(
    [
      { role: 'user', text: 'x', via: 'cli' },
      { role: 'ai', card: { kind: 'tool', text: `読んだ ${jwt}`, ok: true, url: `https://example.test/?t=${jwt}` } },
      { role: 'ai', card: { kind: 'question', text: `この ${jwt} を使いますか`, choices: [`はい ${jwt}`] } },
    ],
    { title: `題 ${jwt}`, lastEnd: 'done' },
  );
  const task = taskOf(v, false, null);
  assert.equal(task.state, 'input-required');
  assert.ok(!JSON.stringify(task).includes(jwt), JSON.stringify(task));
});

test('タスク: 考えている間は working、ログイン待ちは auth-required と理由、止まった前のプロセスのものは unknown', () => {
  const asked = [{ role: 'user' as const, text: 'x', via: 'cli' as const }];
  assert.equal(taskOf(view(asked, { phase: 'thinking' }), true, null).state, 'working');
  const login = taskOf(view(asked, { phase: 'thinking', waitingLogin: { account: 'admin', reason: '管理画面を見るため' } }), true, null);
  assert.equal(login.state, 'auth-required');
  assert.match(login.message, /管理画面を見るため/);
  assert.equal(taskOf(view(asked, { phase: 'thinking' }), false, null).state, 'unknown');
});

test('タスク: 答え待ちの質問は input-required（答えたら外れる）', () => {
  const asking = view([
    { role: 'user', text: 'x', via: 'cli' },
    { role: 'ai', card: { kind: 'question', text: '本番ですか', choices: ['はい', 'いいえ'] } },
  ], { lastEnd: 'done' });
  const t1 = taskOf(asking, false, null);
  assert.equal(t1.state, 'input-required');
  assert.equal(t1.message, '本番ですか');
  const answered = view([
    { role: 'user', text: 'x', via: 'cli' },
    { role: 'ai', card: { kind: 'question', text: '本番ですか', choices: [], answered: 'いいえ' } },
  ], { lastEnd: 'done' });
  assert.equal(taskOf(answered, false, null).state, 'completed');
});

test('タスク: 保存した終わり方から canceled / failed / input-required。終わり方が無ければ completed と言わない', () => {
  const m = [
    { role: 'user' as const, text: 'x', via: 'cli' as const },
    { role: 'ai' as const, text: '止めました。' },
  ];
  assert.equal(taskOf(view(m, { lastEnd: 'stopped' }), false, null).state, 'canceled');
  assert.equal(taskOf(view(m, { lastEnd: 'error' }), false, null).state, 'failed');
  assert.equal(taskOf(view(m, { lastEnd: 'limit' }), false, null).state, 'input-required');
  assert.equal(taskOf(view(m), false, null).state, 'unknown');
});
