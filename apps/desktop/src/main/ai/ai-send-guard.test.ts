import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAttachments, type AiAttachment } from '@gnosis-echo/ai';
import { GoogleSendBlocked, allowsGoogleData, googleSendBlock, guardedProvider, readWithGoogleLogin } from './ai-send-guard.ts';
import { mergeAttachments, newChat, toView } from '../chat/chat-store.ts';
import type { AiProvider } from '@gnosis-echo/ai';

const drive = 'https://drive.google.com/open?id=abc';
const on = async () => true;
const off = async () => false;
const login: AiAttachment[] = parseAttachments([{ name: 'a', kind: 'text', text: 'x', source: drive }]);

test('添付の出どころは main まで届く（届かないと守りが効かない）', () => {
  assert.equal(login[0].source, drive);
  assert.equal(readWithGoogleLogin(login[0]), true);
  const [key] = parseAttachments([{ name: 'k', kind: 'pdf', data: 'eA==', source: drive, readWith: 'service-account' }]);
  assert.equal(readWithGoogleLogin(key), false);
  const [other] = parseAttachments([{ name: 'o', kind: 'text', text: 'x', source: drive, readWith: 'nonsense' }]);
  assert.equal(readWithGoogleLogin(other), true);
});

test('Google のログインで読んだ資料だけが対象。手元のファイル・Web・壊れた URL の扱い', () => {
  const att = (source?: string): AiAttachment => ({ name: 'n', kind: 'text', text: 'x', ...(source ? { source } : {}) });
  assert.equal(readWithGoogleLogin(att()), false);
  assert.equal(readWithGoogleLogin(att('https://example.com/a')), false);
  assert.equal(readWithGoogleLogin(att('https://docs.google.com/document/d/1')), true);
  assert.equal(readWithGoogleLogin(att('壊れた')), true);
});

test('送れる接続は学習に使わない契約の API だけ。Azure は Azure の URL のときだけ', () => {
  assert.equal(allowsGoogleData({ kind: 'anthropic' }), true);
  assert.equal(allowsGoogleData({ kind: 'openai' }), true);
  assert.equal(allowsGoogleData({ kind: 'azure', endpoint: 'https://x.openai.azure.com' }), true);
  assert.equal(allowsGoogleData({ kind: 'azure', endpoint: 'https://evil.example.com/x.openai.azure.com' }), false);
  assert.equal(allowsGoogleData({ kind: 'azure', endpoint: 'http://x.openai.azure.com' }), false);
  assert.equal(allowsGoogleData({ kind: 'azure' }), false);
  assert.equal(allowsGoogleData({ kind: 'bedrock', endpoint: 'https://bedrock-runtime.ap-northeast-1.amazonaws.com' }), true);
  assert.equal(allowsGoogleData({ kind: 'bedrock', endpoint: 'https://bedrock-runtime.ap-northeast-1.amazonaws.com.evil.example' }), false);
  assert.equal(allowsGoogleData({ kind: 'vertex', endpoint: 'https://aiplatform.googleapis.com/v1/projects/my-project/locations/global' }), true);
  assert.equal(allowsGoogleData({ kind: 'vertex' }), false);
  assert.equal(allowsGoogleData({ kind: 'chatgpt' }), false);
  assert.equal(allowsGoogleData({ kind: 'compatible', endpoint: 'https://x.openai.azure.com' }), false);
});

test('切断中はどの接続にも送らない。状態を読めないときも送らない。資料が無ければ見にいかない', async () => {
  assert.equal(await googleSendBlock(true, true, on), null);
  assert.match((await googleSendBlock(true, true, off))!, /接続が切れている/);
  assert.match((await googleSendBlock(true, false, on))!, /この AI の接続には送りません/);
  assert.match((await googleSendBlock(true, true, () => Promise.reject(new Error('x'))))!, /接続が切れている/);
  assert.equal(await googleSendBlock(false, false, () => Promise.reject(new Error('呼ばない'))), null);
});

test('同じ名前で差し替えても印は残り、画面には渡さない', () => {
  const chat = newChat({ accountId: 'a' });
  mergeAttachments(chat, parseAttachments([{ name: 'a', kind: 'text', text: 'x' }]));
  assert.equal(chat.hasGoogleData, undefined);
  mergeAttachments(chat, login);
  mergeAttachments(chat, parseAttachments([{ name: 'a', kind: 'text', text: '手元' }]));
  assert.equal(chat.attachments.some(readWithGoogleLogin), false);
  assert.equal(chat.hasGoogleData, true);
  assert.equal('hasGoogleData' in toView(chat), false);
});

test('送るたびに確かめ、途中で切断したら次の呼び出しから止まる', async () => {
  const sent: string[] = [];
  let connected = true;
  const raw: AiProvider = {
    label: 'l',
    model: 'm',
    structured: async () => (sent.push('structured'), {}) as never,
    turn: async () => (sent.push('turn'), {}) as never,
  };
  const ai = guardedProvider(raw, true, true, async () => connected);
  await ai.turn({} as never);
  await ai.structured({} as never);
  assert.deepEqual(sent, ['turn', 'structured']);
  connected = false;
  await assert.rejects(ai.turn({} as never), GoogleSendBlocked);
  await assert.rejects(ai.structured({} as never), GoogleSendBlocked);
  assert.equal(sent.length, 2);
});
