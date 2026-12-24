// 共通のセッションの Cookie を運ぶ形（session-sync.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StorageCookie, StorageState } from '@gnosis-echo/core';
import { REFRESH_MS, applySessionState, invalidateSessionState, withSessionState, acceptSessionItem, cookiesByHost, replaceHostCookies, sessionSecretSource } from './session-sync.ts';

const cookie = (name: string, value: string, domain = '.mail.example.test', extra: Partial<StorageCookie> = {}): StorageCookie => ({
  name,
  value,
  domain,
  path: '/',
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: 'Lax',
  ...extra,
});

test('Cookie はホストごと（先頭の . は外す）。期限切れと開かせないサイトは送らない', () => {
  const st: StorageState = {
    cookies: [cookie('SID', 'a'), cookie('host', 'b', 'mail.example.test'), cookie('old', 'c', '.mail.example.test', { expires: 10 }), cookie('bank', 'd', '.smbc.co.jp')],
    origins: [],
  };
  const by = cookiesByHost(st, 1000);
  assert.deepEqual([...by.keys()], ['mail.example.test']);
  assert.deepEqual(by.get('mail.example.test')!.map((c) => c.name), ['SID', 'host']);
});

test('値だけ書き換わった Cookie では送り直さない。名前の組が変わった・時間がたったときだけ今の値を出す', () => {
  let clock = 1_000_000;
  let st: StorageState = { cookies: [cookie('SID', 'a'), cookie('SIDCC', 'x1')], origins: [] };
  const src = sessionSecretSource({ read: () => st, apply: () => {}, now: () => clock });
  const first = JSON.stringify(src.read());
  st = { cookies: [cookie('SID', 'a'), cookie('SIDCC', 'x2')], origins: [] };
  assert.equal(JSON.stringify(src.read()), first);
  // ログインし直した（名前の組が変わった）
  st = { cookies: [cookie('SID', 'b'), cookie('SIDCC', 'x3'), cookie('OSID', 'o')], origins: [] };
  const relog = src.read() as Record<string, { cookies: StorageCookie[] }>;
  assert.equal(relog['d:mail.example.test'].cookies.find((c) => c.name === 'SID')!.value, 'b');
  // 名前の組は同じでも、時間がたてば今の値
  st = { cookies: [cookie('SID', 'b'), cookie('SIDCC', 'x9'), cookie('OSID', 'o')], origins: [] };
  clock += REFRESH_MS;
  const later = src.read() as Record<string, { cookies: StorageCookie[] }>;
  assert.equal(later['d:mail.example.test'].cookies.find((c) => c.name === 'SIDCC')!.value, 'x9');
});

test('届いた Cookie はそのホストの分を入れ替え、当てた値を送り返さない', async () => {
  let st: StorageState = { cookies: [cookie('SID', 'mine'), cookie('keep', 'k', '.other.example.test')], origins: [] };
  const src = sessionSecretSource({ read: () => st, apply: (by) => (st = replaceHostCookies(st, by)), now: () => 5 });
  await src.apply({ 'd:mail.example.test': { cookies: [cookie('SID', 'theirs'), cookie('SIDCC', 'z')] } });
  assert.deepEqual(st.cookies.map((c) => `${c.name}=${c.value}`).sort(), ['SID=theirs', 'SIDCC=z', 'keep=k']);
  // 書き戻しで値が少し変わっても、送るのは当てた値
  st = { ...st, cookies: st.cookies.map((c) => (c.name === 'SIDCC' ? { ...c, value: 'rotated' } : c)) };
  const out = src.read() as Record<string, { cookies: StorageCookie[] }>;
  assert.equal(out['d:mail.example.test'].cookies.find((c) => c.name === 'SIDCC')!.value, 'z');
  // 消された（ログアウト）ホストは Cookie を消す
  await src.apply({ 'd:mail.example.test': undefined });
  assert.deepEqual(st.cookies.map((c) => c.name), ['keep']);
});

test('受け取る側で確かめ直す: ほかのドメインの Cookie・開かせないサイト・形の違うもの', () => {
  assert.equal(acceptSessionItem('d:mail.example.test', { cookies: [cookie('SID', 'a')] }), true);
  assert.equal(acceptSessionItem('d:mail.example.test', undefined), true);
  assert.equal(acceptSessionItem('d:mail.example.test', { cookies: [cookie('SID', 'a', '.evil.example.test')] }), false);
  assert.equal(acceptSessionItem('d:smbc.co.jp', { cookies: [cookie('SID', 'a', '.smbc.co.jp')] }), false);
  assert.equal(acceptSessionItem('d:Mail_Example', { cookies: [] }), false);
  assert.equal(acceptSessionItem('d:mail.example.test', { cookies: [{ ...cookie('SID', 'a'), sameSite: 'Weird' }] }), false);
  assert.equal(acceptSessionItem('d:mail.example.test', { cookies: [{ ...cookie('SID', 'a'), path: 'nope' }] }), false);
});

test('ログアウトを同期して同じ名前のCookieで入り直すと、古い値を送らない', () => {
  let st: StorageState = { cookies: [cookie('SID', 'old')], origins: [] };
  const src = sessionSecretSource({ read: () => st, apply: () => {}, now: () => 5 });
  src.read();
  st = { cookies: [], origins: [] };
  assert.deepEqual(src.read(), {});
  st = { cookies: [cookie('SID', 'new')], origins: [] };
  assert.deepEqual(src.read(), { 'd:mail.example.test': { cookies: st.cookies } });
});

test('非同期の反映が失敗したら、受信値を適用済みとしてmemoに記録しない', async () => {
  const st: StorageState = { cookies: [cookie('SID', 'local')], origins: [] };
  const src = sessionSecretSource({ read: () => st, apply: async () => { throw new Error('failed'); }, now: () => 5 });
  const before = src.read();
  await assert.rejects(src.apply({ 'd:mail.example.test': { cookies: [cookie('SID', 'remote')] } }) as Promise<void>, /failed/);
  assert.deepEqual(src.read(), before);
});

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; };

test('受信の反映が済むまで、保存と閉じる際の書き戻しを待たせる', async () => {
  let stored: StorageState = { cookies: [cookie('SID', 'old')], origins: [] };
  let live = stored;
  const entered = deferred(), release = deferred();
  const log: string[] = [];
  const receive = applySessionState({ file: 'receive-close', read: () => stored, write: (s) => { stored = s; log.push('saved'); }, hosts: () => [{
    replaceCookies: async (by) => { entered.resolve(); await release.promise; const prev = live; live = replaceHostCookies(live, by); return async () => { live = prev; }; },
  }] }, new Map([['mail.example.test', [cookie('SID', 'new')]]]));
  await entered.promise;
  const close = withSessionState('receive-close', async () => { stored = live; log.push('closed'); });
  assert.equal(stored.cookies[0].value, 'old');
  assert.deepEqual(log, []);
  release.resolve();
  await Promise.all([receive, close]);
  assert.equal(stored.cookies[0].value, 'new');
  assert.deepEqual(log, ['saved', 'closed']);
});

test('後の画面やファイル保存が失敗すると、先に反映した画面も元に戻す', async () => {
  for (const failAt of ['host', 'file']) {
    const stored: StorageState = { cookies: [cookie('SID', 'old')], origins: [] };
    let live = stored;
    await assert.rejects(applySessionState({ file: failAt, read: () => stored, write: () => { throw new Error('file'); }, hosts: () => [
      { replaceCookies: async (by) => { live = replaceHostCookies(live, by); return async () => { live = stored; }; } },
      { replaceCookies: async () => { if (failAt === 'host') throw new Error('host'); return async () => {}; } },
    ] }, new Map([['mail.example.test', [cookie('SID', 'new')]]])), new RegExp(failAt));
    assert.equal(live.cookies[0].value, 'old');
    assert.equal(stored.cookies[0].value, 'old');
    let ran = false;
    await withSessionState(failAt, async () => { ran = true; });
    assert.equal(ran, true);
  }
});

test('明示的な削除より前から待っていた受信は、空の保存でも復活させない', async () => {
  const entered = deferred(), release = deferred();
  const clearing = withSessionState('explicit-clear', async () => { entered.resolve(); await release.promise; invalidateSessionState('explicit-clear'); });
  await entered.promise;
  let saved = false;
  const received = applySessionState({ file: 'explicit-clear', read: () => ({ cookies: [], origins: [] }), write: () => { saved = true; }, hosts: () => [] }, new Map());
  const rejected = assert.rejects(received, /次の同期/);
  release.resolve();
  await Promise.all([clearing, rejected]);
  assert.equal(saved, false);
});
