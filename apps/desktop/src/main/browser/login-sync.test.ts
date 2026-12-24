// 保存したログインを運ぶ形（login-sync.ts）。キーチェーンは偽物、置き場は一時フォルダ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addAuthenticator, commonLoginPath, listAuthenticators, readAuthenticator, readSharedLogin, writeSharedLogin, type LoginSecretStore, type SharedLogin } from '@gnosis-echo/core';
import { acceptLoginItem, acceptTotpItem, loginSecretSources, secretSelection } from './login-sync.ts';

function fakeStore(): LoginSecretStore & { map: Map<string, string>; reads: number } {
  const map = new Map<string, string>();
  const s = {
    map,
    reads: 0,
    get: (n: string) => (s.reads++, map.get(n) ?? null),
    strict: (n: string) => (s.reads++, map.get(n) ?? null),
    set: (n: string, v: string) => void map.set(n, v),
    remove: (n: string) => void map.delete(n),
  };
  return s;
}

const ORIGIN = 'https://mail.example.test';
const login = (password: string): SharedLogin => ({
  login: { v: 2, origin: ORIGIN, loginUrl: `${ORIGIN}/login`, auto: true, savedAt: '2026-11-04T00:00:00.000Z', user: true },
  username: 'me@example.test',
  password,
});

function place() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-logins-'));
  const store = fakeStore();
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auth-'));
  return { dir, authDir, store, sp: commonLoginPath(dir, ORIGIN)! };
}

test('ユーザー名とパスワードを運ぶ形で読み、届いた側に置ける。認証アプリの鍵は別の文書（置き場の 1 件ごと）', () => {
  const a = place();
  writeSharedLogin(a.sp, login('pw-1'), a.store);
  const entry = addAuthenticator(a.authDir, { origin: ORIGIN, totp: 'JBSWY3DPEHPK3PXP', user: 'me@example.test' }, a.store);
  const [logins, totp] = loginSecretSources({ dir: () => a.dir, authDir: () => a.authDir, store: a.store, totp: true, onChange: () => {} });
  const items = logins.read();
  assert.deepEqual(Object.keys(items), [`o:${ORIGIN}`]);
  assert.equal(JSON.stringify(items).includes('JBSWY3DP'), false);
  const keys = totp.read();
  assert.deepEqual(keys, { [`a:${entry.id}`]: { entry, totp: 'JBSWY3DPEHPK3PXP' } });

  const b = place();
  const [bl, bt] = loginSecretSources({ dir: () => b.dir, authDir: () => b.authDir, store: b.store, totp: true, onChange: () => {} });
  bl.apply(items);
  assert.deepEqual(readSharedLogin(b.sp, b.store), login('pw-1'));
  // 鍵はログインの有無に関係なく受け取る（同じ id で置く）
  assert.equal(bt.accept(`a:${entry.id}`, keys[`a:${entry.id}`]), true);
  bt.apply(keys);
  assert.equal(readAuthenticator(b.authDir, entry.id, b.store)?.entry.user, 'me@example.test');
  // ログインを受け取り直しても鍵は残る
  bl.apply({ [`o:${ORIGIN}`]: login('pw-2') });
  assert.equal(listAuthenticators(b.authDir).length, 1);
  assert.equal(readSharedLogin(b.sp, b.store)!.password, 'pw-2');
  // 消されたら保存も値も消える
  bl.apply({ [`o:${ORIGIN}`]: undefined });
  assert.equal(readSharedLogin(b.sp, b.store), null);
  bt.apply({ [`a:${entry.id}`]: undefined });
  assert.equal(listAuthenticators(b.authDir).length, 0);
});

test('一覧にあるのに読めない鍵があれば、その回の共有をやめる（黙って抜いてほかの端末で消させない）', () => {
  const a = place();
  addAuthenticator(a.authDir, { origin: ORIGIN, totp: 'JBSWY3DPEHPK3PXP' }, a.store);
  const locked = { ...a.store, strict: () => { throw new Error('locked'); } };
  const [, totp] = loginSecretSources({ dir: () => a.dir, authDir: () => a.authDir, store: locked, totp: true, onChange: () => {} });
  assert.throws(() => totp.read());
  // 読めるようになれば、読めなかった回をキャッシュしていない
  const [, ok] = loginSecretSources({ dir: () => a.dir, authDir: () => a.authDir, store: a.store, totp: true, onChange: () => {} });
  assert.equal(Object.keys(ok.read()).length, 1);
});

test('保存したログインを運ばなくても、認証アプリの鍵だけを運べる（パスワードは読まない）', () => {
  const a = place();
  writeSharedLogin(a.sp, login('pw-1'), a.store);
  addAuthenticator(a.authDir, { origin: ORIGIN, totp: 'JBSWY3DPEHPK3PXP' }, a.store);
  const list = loginSecretSources({ dir: () => a.dir, authDir: () => a.authDir, store: a.store, logins: false, totp: true, onChange: () => {} });
  assert.deepEqual(list.map((s) => s.kind), ['totp']);
  assert.equal(JSON.stringify(list[0].read()).includes('pw-1'), false);
  assert.deepEqual(loginSecretSources({ dir: () => a.dir, authDir: () => a.authDir, store: a.store, logins: false, totp: false, onChange: () => {} }), []);
});

test('保存のファイルが変わらなければキーチェーンを読み直さない', () => {
  const a = place();
  writeSharedLogin(a.sp, login('pw-1'), a.store);
  const [logins] = loginSecretSources({ dir: () => a.dir, authDir: () => a.authDir, store: a.store, totp: false, onChange: () => {} });
  logins.read();
  const after = a.store.reads;
  logins.read();
  logins.read();
  assert.equal(a.store.reads, after);
});

test('受け取る側で確かめ直す: http(s) の origin だけ・開かせないサイト・形の違うものを断る', () => {
  const { dir } = place();
  const ok = login('pw');
  assert.equal(acceptLoginItem(dir, `o:${ORIGIN}`, ok), true);
  assert.equal(acceptLoginItem(dir, `o:${ORIGIN}`, undefined), true);
  assert.equal(acceptLoginItem(dir, 'o:file:///etc', ok), false);
  assert.equal(acceptLoginItem(dir, `o:${ORIGIN}/path`, ok), false);
  // 保存の origin が項目と違う
  assert.equal(acceptLoginItem(dir, 'o:https://other.example.test', ok), false);
  // 前の版の形（手順と values）・パスワードの無いもの・大きすぎる値
  assert.equal(acceptLoginItem(dir, `o:${ORIGIN}`, { recipe: { v: 1, origin: ORIGIN }, values: {} }), false);
  assert.equal(acceptLoginItem(dir, `o:${ORIGIN}`, { ...ok, password: '' }), false);
  assert.equal(acceptLoginItem(dir, `o:${ORIGIN}`, { ...ok, username: 'x'.repeat(600) }), false);
  assert.equal(acceptLoginItem(dir, `o:${ORIGIN}`, { ...ok, login: { ...ok.login, loginUrl: 'javascript:alert(1)' } }), false);
  // 認証アプリの鍵
  const id = 'a'.repeat(24);
  const item = { entry: { id, origin: ORIGIN, addedAt: '2026-11-09T00:00:00.000Z' }, totp: 'JBSWY3DPEHPK3PXP' };
  assert.equal(acceptTotpItem(`a:${id}`, item), true);
  assert.equal(acceptTotpItem(`a:${id}`, undefined), true);
  assert.equal(acceptTotpItem(`a:${id}`, { ...item, totp: 'not a key!' }), false);
  assert.equal(acceptTotpItem(`a:${'b'.repeat(24)}`, item), false);
  assert.equal(acceptTotpItem('a:x', item), false);
  assert.equal(acceptTotpItem(`a:${id}`, { ...item, entry: { ...item.entry, origin: 'http://x/y' } }), false);
  assert.equal(acceptTotpItem(`a:${id}`, { ...item, entry: { ...item.entry, origin: 'file:///etc' } }), false);
});

test('ログインに使う秘密は未設定なら共有し、切った人は止めたまま。AI の接続は選んだときだけ', () => {
  const on = { logins: true, totp: true, sessions: true, passkeys: true };
  assert.deepEqual(secretSelection(undefined), on);
  assert.deepEqual(secretSelection({ logins: false }), { ...on, logins: false });
  assert.deepEqual(secretSelection({ totp: false, sessions: true }), { ...on, totp: false });
  assert.deepEqual(secretSelection({ passkeys: false, sessions: false }), { ...on, passkeys: false, sessions: false });
  assert.equal(secretSelection(undefined).ai, undefined);
  assert.equal(secretSelection({ ai: true }).ai, true);
});
