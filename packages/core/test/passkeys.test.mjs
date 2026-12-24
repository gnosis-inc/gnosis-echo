// echo-browser のパスキーの保存（読み書き・合わせ方・ページに渡す id の絞り込み）のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergePasskeys, passkeyIdsFor, passkeysForHost, passkeysPath, readPasskeys, rpIdAllowed, writePasskeys } from '../dist/index.js';

const pk = (id, rpId, signCount = 0) => ({ credentialId: id, isResidentCredential: true, rpId, privateKey: `key-${id}`, userHandle: 'AQID', signCount, userName: `${id}@example.test` });

test('passkeysPath: ログイン状態の隣', () => {
  assert.equal(passkeysPath('/x/sessions/p/admin.json'), '/x/sessions/p/admin.passkeys.json');
});

test('書いて読める・空なら消える・無ければ空・壊れていれば null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-pk-'));
  const file = path.join(dir, 'admin.passkeys.json');
  writePasskeys(file, [pk('a', 'app.example.test')]);
  assert.deepEqual(readPasskeys(file).map((p) => p.credentialId), ['a']);
  assert.ok(!fs.existsSync(`${file}.tmp`));
  writePasskeys(file, []);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(readPasskeys(file), []);
  fs.writeFileSync(file, '{', 'utf8');
  assert.equal(readPasskeys(file), null);
  fs.writeFileSync(file, JSON.stringify([{ credentialId: 'x' }, pk('b', 'app.example.test')]), 'utf8');
  assert.deepEqual(readPasskeys(file).map((p) => p.credentialId), ['b']);
});

test('mergePasskeys: 同じ鍵は署名の回数が多い方、足りない項目は前のもので埋める', () => {
  const merged = mergePasskeys([pk('a', 'r.test', 5), pk('b', 'r.test', 1)], [{ ...pk('a', 'r.test', 3), userName: undefined }, pk('b', 'r.test', 2), pk('c', 'r.test')]);
  assert.deepEqual(merged.map((p) => [p.credentialId, p.signCount]), [['a', 5], ['b', 2], ['c', 0]]);
  assert.equal(merged[0].userName, 'a@example.test');
});

test('rpIdAllowed / passkeyIdsFor: そのホストか親のドメインの鍵だけ渡す', () => {
  assert.equal(rpIdAllowed('example.test', 'app.example.test'), true);
  assert.equal(rpIdAllowed('app.example.test', 'app.example.test'), true);
  assert.equal(rpIdAllowed('other.test', 'app.example.test'), false);
  assert.equal(rpIdAllowed('ample.test', 'app.example.test'), false);
  assert.equal(rpIdAllowed('', 'app.example.test'), false);
  const list = [pk('a', 'example.test'), pk('b', 'app.example.test'), pk('c', 'other.test')];
  assert.deepEqual(passkeyIdsFor(list, 'example.test', 'app.example.test'), ['a']);
  assert.deepEqual(passkeyIdsFor(list, 'other.test', 'app.example.test'), []);
  assert.deepEqual(passkeysForHost(list, 'app.example.test').map((p) => p.credentialId), ['a', 'b']);
});

test('codec を通すと平文が残らず、同じ codec で読める・平文の保存も読める', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-pk-'));
  const file = path.join(dir, 'admin.passkeys.json');
  const codec = { encrypt: (s) => Buffer.from('E' + Buffer.from(s).toString('base64')), decrypt: (b) => Buffer.from(b.toString().slice(1), 'base64').toString() };
  writePasskeys(file, [pk('a', 'app.example.test')], codec);
  assert.equal(fs.readFileSync(file, 'utf8').includes('key-a'), false);
  assert.deepEqual(readPasskeys(file, codec).map((p) => p.credentialId), ['a']);
  assert.equal(readPasskeys(file), null);
  writePasskeys(file, [pk('b', 'app.example.test')]);
  assert.deepEqual(readPasskeys(file, codec).map((p) => p.credentialId), ['b']);
  const bad = { ...codec, decrypt: () => { throw new Error('開けない'); } };
  writePasskeys(file, [pk('c', 'app.example.test')], codec);
  assert.equal(readPasskeys(file, bad), null);
});
