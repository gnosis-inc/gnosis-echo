// パスキーの保存から 1 つ消す・要約（設定の「保存したログイン」から）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { passkeyInfos, readPasskeys, removePasskey, writePasskeys } from '../dist/index.js';

const key = (id, rpId, userName) => ({ credentialId: id, isResidentCredential: true, rpId, privateKey: 'secret-' + id, signCount: 0, userName });

test('1 つ消すとほかは残る。無い id は false。開けない保存は上書きしないで throw。要約に秘密鍵は入らない', () => {
  const file = path.join(fs.mkdtempSync(`${os.tmpdir()}/echo-pk-`), 'a.passkeys.json');
  writePasskeys(file, [key('k1', 'example.test', 'a'), key('k2', 'example.test', 'b')]);
  assert.equal(removePasskey(file, 'k1'), true);
  assert.deepEqual(readPasskeys(file).map((p) => p.credentialId), ['k2']);
  assert.equal(removePasskey(file, 'nope'), false);
  assert.equal(removePasskey(file, 'k2'), true);
  assert.equal(fs.existsSync(file), false, '空になったら消える');
  fs.writeFileSync(file, Buffer.from([1, 2, 3]));
  assert.throws(() => removePasskey(file, 'k1', { encrypt: (s) => Buffer.from(s), decrypt: () => { throw new Error('bad key'); } }));
  assert.ok(fs.existsSync(file));
  assert.deepEqual(passkeyInfos([key('k3', 'example.test', 'c'), { ...key('k4', undefined, 'd') }]), [{ id: 'k3', rpId: 'example.test', userName: 'c' }]);
  assert.equal(JSON.stringify(passkeyInfos([key('k3', 'example.test', 'c')])).includes('secret'), false);
});
