import assert from 'node:assert/strict';
import test from 'node:test';
import { AppLinkInbox, parseAppLink } from './app-link.ts';

test('parseAppLink: 決めた行き先だけを受け、サインインの戻りやほかは受けない', () => {
  assert.equal(parseAppLink('gnosis-echo://workspaces'), 'workspaces');
  assert.equal(parseAppLink('gnosis-echo://workspaces/'), 'workspaces');
  assert.equal(parseAppLink('gnosis-echo://workspaces?x=1'), 'workspaces');
  for (const id of ['repo', 'ai', 'account', 'target'] as const) assert.equal(parseAppLink(`gnosis-echo://setup/${id}`), `setup/${id}`);
  assert.equal(parseAppLink('gnosis-echo://setup/other'), null);
  assert.equal(parseAppLink('gnosis-echo://auth/callback?code=c'), null);
  assert.equal(parseAppLink('gnosis-echo://other'), null);
  assert.equal(parseAppLink('https://workspaces'), null);
  assert.equal(parseAppLink('not a url'), null);
});

test('AppLinkInbox: 画面に渡せなかったリンクは取っておき、take で 1 回だけ渡す', () => {
  let ready = false;
  const sent: string[] = [];
  const inbox = new AppLinkInbox((l) => {
    if (!ready) return false;
    sent.push(l);
    return true;
  });
  inbox.push('workspaces');
  assert.deepEqual(sent, []);
  assert.equal(inbox.take(), 'workspaces');
  assert.equal(inbox.take(), null);
  ready = true;
  inbox.push('workspaces');
  assert.deepEqual(sent, ['workspaces']);
  assert.equal(inbox.take(), null);
});

test('AppLinkInbox: 初回の規約の画面の間に届いたリンクは、送れる窓があっても取っておく（#1655）', () => {
  const sent: string[] = [];
  const inbox = new AppLinkInbox((l) => {
    sent.push(l);
    return true;
  });
  inbox.push('workspaces');
  assert.deepEqual(sent, []);
  // 規約に同意していつもの画面が出た
  assert.equal(inbox.take(), 'workspaces');
  inbox.push('workspaces');
  assert.deepEqual(sent, ['workspaces']);
});
