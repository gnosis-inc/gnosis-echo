// `npm test -w @gnosis-echo/desktop`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendMessage,
  interruptedChats,
  latestPlan,
  listChats,
  loadChat,
  mergeAttachments,
  migrateChatsToCommon,
  newChat,
  pendingQuestion,
  toSummary,
  saveChat,
  selectedItems,
  titleFrom,
  toView,
} from './chat-store.ts';

test('会話: 保存して読み戻せる。写しには添付の中身を含めない。古い画面の読み取りは落とす', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-chat-'));
  const chat = newChat({ accountId: 'default' });
  mergeAttachments(chat, [{ name: '検証.xlsx', kind: 'text', text: '#\t項目' }]);
  mergeAttachments(chat, [{ name: '検証.xlsx', kind: 'text', text: '#\t項目（新）' }]);
  (chat as unknown as Record<string, unknown>).screen = { aria: '- button "歯車"', url: 'https://example.test/' };
  appendMessage(chat, { role: 'user', text: 'この表の項目をテストにしたい', attachmentNames: ['検証.xlsx'] });
  chat.phase = 'thinking';
  saveChat(dir, chat);
  const back = loadChat(dir, chat.id);
  assert.ok(back);
  assert.equal(back.attachments.length, 1);
  assert.equal(back.attachments[0].kind === 'text' && back.attachments[0].text, '#\t項目（新）');
  assert.equal(back.phase, 'idle', '途中で落ちた会話は idle に戻す');
  const view = toView(back) as Record<string, unknown>;
  assert.equal(view.attachments, undefined);
  assert.equal(view.screen, undefined);
  assert.equal((back as unknown as Record<string, unknown>).screen, undefined);
  assert.equal((view.messages as unknown[]).length, 1);
  assert.deepEqual(listChats(dir).map((c) => c.id), [chat.id]);
  assert.equal(loadChat(dir, 'nope'), null);
  assert.equal(loadChat(dir, '../x'), null, '不正な id は読まない');
});

test('会話: 最後の計画カードと、チェックが付いた項目を取り出す', () => {
  const chat = newChat({ accountId: 'default' });
  assert.equal(latestPlan(chat), null);
  appendMessage(chat, {
    role: 'ai',
    card: {
      kind: 'plan',
      summary: '',
      tests: [{ no: '#3', title: 'a', request: 'ra', reason: '', selected: true }],
      skipped: [{ no: '#13', title: 'b', request: 'rb', reason: '権限', selected: false }],
    },
  });
  appendMessage(chat, {
    role: 'ai',
    card: {
      kind: 'plan',
      summary: '',
      tests: [
        { no: '#3', title: 'a', request: 'ra', reason: '', selected: false },
        { no: '#4', title: 'c', request: 'rc', reason: '', selected: true },
      ],
      skipped: [{ no: '#13', title: 'b', request: 'rb', reason: '権限', selected: true }],
    },
  });
  const plan = latestPlan(chat);
  assert.ok(plan);
  assert.deepEqual(selectedItems(plan).map((t) => t.no), ['#4', '#13']);
});

test('会話: 古い保存（building・lessons・createdNodeIds 入り）も読めて、古い欄は落とす', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-chat-'));
  const chat = newChat({ accountId: 'default' }) as unknown as Record<string, unknown>;
  chat.phase = 'building';
  chat.lessons = ['x'];
  chat.buildNotes = ['y'];
  chat.createdNodeIds = ['n-1'];
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${chat.id}.json`), JSON.stringify(chat));
  const back = loadChat(dir, chat.id as string) as unknown as Record<string, unknown>;
  assert.ok(back);
  assert.equal(back.phase, 'idle');
  assert.equal(back.lessons, undefined);
  assert.equal(back.buildNotes, undefined);
  assert.equal(back.createdNodeIds, undefined);
});

test('会話の名前: 依頼文か添付の名前から', () => {
  assert.equal(titleFrom('  この表の項目を\nテストにしたい ', []), 'この表の項目を テストにしたい');
  assert.equal(titleFrom('', ['検証.xlsx']), '検証.xlsx から作る');
  assert.equal(titleFrom('', []), '新しい会話');
  assert.equal(titleFrom('あ'.repeat(50), []).length, 41);
});

test('toSummary: 質問が答えを待っている間だけ asking', () => {
  const chat = newChat({ accountId: 'default' });
  assert.equal(toSummary(chat).asking, false);
  appendMessage(chat, { role: 'ai', card: { kind: 'question', text: '管理者ですか？', choices: [] } });
  assert.equal(toSummary(chat).asking, true);
  appendMessage(chat, { role: 'user', text: '管理者です' });
  assert.equal(toSummary(chat).asking, false);
});

test('pendingQuestion: 答え待ちの質問は、AI の最後の質問でまだ答えが無く、その後に利用者の発言が無いもの', () => {
  const chat = newChat({ accountId: 'default' });
  assert.equal(pendingQuestion(chat), null);
  appendMessage(chat, { role: 'user', text: 'この表の項目をテストにしたい' });
  appendMessage(chat, { role: 'ai', text: '表を読みました。' });
  appendMessage(chat, { role: 'ai', card: { kind: 'question', text: '管理者ですか？', choices: ['はい', 'いいえ'] } });
  const q = pendingQuestion(chat);
  assert.ok(q);
  assert.equal(q.text, '管理者ですか？');
  // 文で答えた（send がカードに記して、発言を足す）
  q.answered = '管理者です';
  appendMessage(chat, { role: 'user', text: '管理者です' });
  assert.equal(pendingQuestion(chat), null);
  // 次の往復で計画が出れば、質問はもう開いていない
  appendMessage(chat, { role: 'ai', card: { kind: 'plan', tests: [], skipped: [], summary: '' } });
  assert.equal(pendingQuestion(chat), null);
  // 古い質問が答えられていなくても、その後に利用者の発言があれば開いていない
  const old = newChat({ accountId: 'default' });
  appendMessage(old, { role: 'ai', card: { kind: 'question', text: 'x', choices: [] } });
  appendMessage(old, { role: 'user', text: '別の話' });
  appendMessage(old, { role: 'ai', text: 'はい' });
  assert.equal(pendingQuestion(old), null);
});

test('考えている最中に止まった会話を、読んで idle に戻る前のファイルから拾う（古い順）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-chat-'));
  const a = newChat({ accountId: 'default' });
  const b = newChat({ accountId: 'default' });
  const c = newChat({ accountId: 'default' });
  a.phase = 'thinking';
  a.updatedAt = '2026-10-26T02:00:00.000Z';
  b.phase = 'thinking';
  b.updatedAt = '2026-10-26T01:00:00.000Z';
  for (const x of [a, b, c]) saveChat(dir, x);
  fs.writeFileSync(path.join(dir, 'broken.json'), '{');
  assert.deepEqual(interruptedChats(dir), [b.id, a.id]);
  assert.deepEqual(interruptedChats(path.join(dir, 'none')), []);
});

test('newChat: 使う AI の接続を選んで始められる。選ばなければ持たない（= 既定の接続）', () => {
  assert.equal(newChat({ accountId: 'default', connectionId: 'g1' }).connectionId, 'g1');
  assert.equal('connectionId' in newChat({ accountId: 'default' }), false);
});

test('会話を共通の置き場へ移す: テスト先ごとの <id>.json だけを移し、仕事とメモは残す。同じ id は上書きしない', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-chats-'));
  const per = path.join(root, 'chats');
  const common = path.join(root, 'chats-all');
  fs.mkdirSync(path.join(per, 'a', 'jobs'), { recursive: true });
  fs.mkdirSync(path.join(per, 'b'), { recursive: true });
  fs.writeFileSync(path.join(per, 'a', 'c1.json'), '{"id":"c1"}');
  fs.writeFileSync(path.join(per, 'a', 'jobs', 'j1.json'), '{}');
  fs.writeFileSync(path.join(per, 'b', 'c2.json'), '{"id":"c2"}');
  fs.mkdirSync(common, { recursive: true });
  fs.writeFileSync(path.join(common, 'c2.json'), '{"id":"c2","kept":true}');
  assert.equal(migrateChatsToCommon(per, common), 1);
  assert.deepEqual(fs.readdirSync(common).sort(), ['c1.json', 'c2.json']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(common, 'c2.json'), 'utf8')).kept, true);
  assert.ok(fs.existsSync(path.join(per, 'a', 'jobs', 'j1.json')));
  assert.equal(migrateChatsToCommon(per, common), 0);
  assert.equal(migrateChatsToCommon(path.join(root, 'missing'), common), 0);
});
