import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatTabs, ChatTarget, chatTabList, chatTabUrl } from './chat-tab.ts';

const row = (id: string, more: object = {}) => ({ id, title: id, url: `https://x.test/${id}`, account: 'admin', active: false, ...more });

test('番の始まりは見えているタブ。選ぶと固定し、閉じられたら見えているタブへ黙って移らない', () => {
  const open = new Set(['a']);
  const target = new ChatTarget({ exists: (id) => open.has(id) });
  assert.equal(target.id, undefined);
  target.set('a');
  assert.equal(target.id, 'a');
  open.delete('a');
  assert.throws(() => target.id, /閉じられました/);
  target.set(null);
  assert.equal(target.id, undefined);
});

test('会話が開いたタブは会話ごとに覚え、閉じたら忘れる', () => {
  const tabs = new ChatTabs();
  tabs.add('c1', 'a');
  assert.ok(tabs.has('c1', 'a'));
  assert.ok(!tabs.has('c2', 'a'));
  tabs.prune(() => false);
  assert.ok(!tabs.has('c1', 'a'));
});

test('共通のブラウザのタブは、見えているものとこの会話が開いたものだけ選べる', () => {
  const at = { mine: (id: string) => id === 'm', target: () => false, taken: (id: string) => (id === 't' ? '使用中' : null) };
  const list = chatTabList([row('t'), row('mail', { common: true }), row('seen', { common: true, active: true }), row('m', { common: true })], at);
  assert.deepEqual(list.map((x) => x.id), ['t', 'seen', 'm']);
  assert.equal(list[0].taken, '使用中');
});

test('開く先は相対ならテスト先から、http / https だけ', () => {
  assert.equal(chatTabUrl('/files', 'https://x.test/app/'), 'https://x.test/files');
  assert.equal(chatTabUrl('', 'https://x.test/'), 'https://x.test/');
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x']) assert.equal(chatTabUrl(bad, 'https://x.test/'), null);
});
