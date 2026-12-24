// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasPlainKey, isSealedKey, openAiKey, sealAiKey, sealConnections, type KeyCrypt } from './ai-key-seal.ts';
import { createProvider, type AiConnection } from './ai-connections.ts';

/** 代役の暗号（中身を反転するだけ。保存に平文が見えないことは確かめられる） */
const crypt: KeyCrypt = {
  encrypt: (plain) => Buffer.from(plain, 'utf8').reverse(),
  decrypt: (data) => Buffer.from(data).reverse().toString('utf8'),
};
const unavailable: KeyCrypt = { encrypt: () => null, decrypt: () => null };

test('sealAiKey: 封をした値に平文は見えず、開くと元に戻る。二重に封をしない', () => {
  const sealed = sealAiKey('sk-plain-value', crypt);
  assert.ok(isSealedKey(sealed));
  assert.ok(!sealed.includes('sk-plain-value'));
  assert.equal(openAiKey(sealed, crypt, 'x'), 'sk-plain-value');
  assert.equal(sealAiKey(sealed, crypt), sealed);
  assert.equal(sealAiKey('', crypt), '');
});

test('sealAiKey: 暗号化が使えない・例外・開いて戻らないときはキーを失わず平文のまま', () => {
  assert.equal(sealAiKey('k', unavailable), 'k');
  assert.equal(sealAiKey('k', { encrypt: () => { throw new Error('denied'); }, decrypt: () => null }), 'k');
  assert.equal(sealAiKey('k', { encrypt: () => Buffer.from('x'), decrypt: () => 'other' }), 'k');
});

test('openAiKey: 平文はそのまま。開けない封は接続の名前つきのエラーにする', () => {
  assert.equal(openAiKey('plain', undefined, 'x'), 'plain');
  const sealed = sealAiKey('k', crypt);
  assert.throws(() => openAiKey(sealed, unavailable, '社内'), /社内/);
  assert.throws(() => openAiKey(sealed, undefined, '社内'), /社内/);
  assert.throws(() => openAiKey(sealed, { encrypt: () => null, decrypt: () => { throw new Error('bad'); } }, '社内'), /社内/);
});

test('sealConnections: 平文が残っているときだけ一覧を返し、ほかの項目は変えない', () => {
  assert.equal(sealConnections(undefined, crypt), null);
  assert.equal(sealConnections([{ id: 'plan', apiKey: '' }], crypt), null);
  const next = sealConnections([{ id: 'a', apiKey: 'k' }, { id: 'plan', apiKey: '' }], crypt)!;
  assert.equal(next[0].id, 'a');
  assert.ok(isSealedKey(next[0].apiKey));
  assert.equal(next[1].apiKey, '');
  assert.equal(sealConnections(next, crypt), null);
  assert.equal(sealConnections([{ apiKey: 'k' }], unavailable), null);
});

test('sealConnections: 断られたら残りのキーでは暗号化を試さない', () => {
  let calls = 0;
  const refusing: KeyCrypt = { encrypt: () => { calls += 1; return null; }, decrypt: () => null };
  assert.equal(sealConnections([{ apiKey: 'a' }, { apiKey: 'b' }, { apiKey: 'c' }], refusing), null);
  assert.equal(calls, 1);
});

test('hasPlainKey: 空のキーと封をしたキーは数えない', () => {
  assert.equal(hasPlainKey(undefined), false);
  assert.equal(hasPlainKey([{ apiKey: '' }, { apiKey: sealAiKey('k', crypt) }]), false);
  assert.equal(hasPlainKey([{ apiKey: 'k' }]), true);
});

test('createProvider: 開けない封のキーは AI に送らず止める。開けるものは作れる', () => {
  const conn: AiConnection = { id: 'c', label: 'Claude', kind: 'anthropic', apiKey: sealAiKey('k', crypt), model: 'm' };
  assert.throws(() => createProvider(conn, { crypt: unavailable }), /Claude/);
  assert.throws(() => createProvider(conn), /Claude/);
  assert.equal(createProvider(conn, { crypt }).model, 'm');
});
