// 共通のセッションのパスキーを運ぶ形（passkey-sync.ts）。置き場は一時フォルダ・暗号化は偽物
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPasskeys, writePasskeys, type Passkey, type PasskeyCodec } from '@gnosis-echo/core';
import { acceptPasskeyItem, okRpId, passkeySecretSource } from './passkey-sync.ts';

const codec: PasskeyCodec = { encrypt: (s) => Buffer.from(`X${Buffer.from(s).toString('base64')}`), decrypt: (d) => Buffer.from(d.toString().slice(1), 'base64').toString() };

const key = (id: string, signCount = 0, rpId = 'example.test'): Passkey => ({ credentialId: id, isResidentCredential: true, rpId, privateKey: `PRIV${id}`, userHandle: 'dXNlcg==', signCount, userName: 'me@example.test' });

function place() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-pk-'));
  const file = path.join(dir, 'default.passkeys.json');
  const applied: string[][] = [];
  const src = passkeySecretSource({ file: () => file, codec: () => codec, applied: (r) => void applied.push(r) });
  return { file, src, applied };
}

test('パスキーを 1 鍵ずつ読み、届いた側に保存する。消えた鍵は消し、開いているタブへ伝える', async () => {
  const a = place();
  writePasskeys(a.file, [key('AAAA', 3), key('BBBB')], codec);
  const items = a.src.read();
  assert.deepEqual(Object.keys(items).sort(), ['k:AAAA', 'k:BBBB']);
  for (const [k, v] of Object.entries(items)) assert.equal(a.src.accept(k, v), true);

  const b = place();
  writePasskeys(b.file, [key('CCCC')], codec);
  await b.src.apply(items);
  assert.deepEqual(readPasskeys(b.file, codec)?.map((p) => p.credentialId).sort(), ['AAAA', 'BBBB', 'CCCC']);

  await b.src.apply({ 'k:BBBB': undefined });
  assert.deepEqual(readPasskeys(b.file, codec)?.map((p) => p.credentialId).sort(), ['AAAA', 'CCCC']);
  assert.deepEqual(b.applied.at(-1), ['BBBB']);
});

test('同じ鍵は署名の回数が多い方を残す（古い写しで戻さない）', async () => {
  const b = place();
  writePasskeys(b.file, [key('AAAA', 9)], codec);
  await b.src.apply({ 'k:AAAA': key('AAAA', 4) });
  assert.equal(readPasskeys(b.file, codec)?.[0]?.signCount, 9);
  await b.src.apply({ 'k:AAAA': key('AAAA', 12) });
  assert.equal(readPasskeys(b.file, codec)?.[0]?.signCount, 12);
});

test('開けない保存は送らず、上書きもしない（ほかの端末の鍵を消さない）', async () => {
  const a = place();
  fs.writeFileSync(a.file, 'not-encrypted-by-this-codec');
  assert.throws(() => a.src.read());
  await assert.rejects(async () => a.src.apply({ 'k:AAAA': key('AAAA') }));
  assert.equal(fs.readFileSync(a.file, 'utf8'), 'not-encrypted-by-this-codec');
});

test('決まった項目だけ保存する（余計なものは落とす）', async () => {
  const b = place();
  await b.src.apply({ 'k:AAAA': { ...key('AAAA'), extra: 'x' } as Passkey });
  assert.equal('extra' in (readPasskeys(b.file, codec)?.[0] ?? {}), false);
});

test('届いた鍵を確かめる: 名前と id・rpId の形・開かせないサイト・大きさ', () => {
  const k = key('AAAA');
  assert.equal(acceptPasskeyItem('k:AAAA', k), true);
  assert.equal(acceptPasskeyItem('k:AAAA', undefined), true);
  assert.equal(acceptPasskeyItem('x:AAAA', k), false);
  assert.equal(acceptPasskeyItem('k:BBBB', k), false);
  assert.equal(acceptPasskeyItem('k:AAAA', { ...k, rpId: 'https://example.test' }), false);
  assert.equal(acceptPasskeyItem('k:AAAA', { ...k, rpId: undefined }), false);
  assert.equal(acceptPasskeyItem('k:AAAA', { ...k, signCount: -1 }), false);
  assert.equal(acceptPasskeyItem('k:AAAA', { ...k, privateKey: 'A'.repeat(9000) }), false);
  assert.equal(acceptPasskeyItem('k:AAAA', { ...k, userName: 'x'.repeat(600) }), false);
  assert.equal(acceptPasskeyItem('k:AAAA', { ...k, isResidentCredential: 'yes' }), false);
  assert.equal(okRpId('accounts.google.com'), true);
  assert.equal(okRpId('localhost'), true);
  assert.equal(okRpId('bad host'), false);
  assert.equal(okRpId('paypay.ne.jp'), false);
});
