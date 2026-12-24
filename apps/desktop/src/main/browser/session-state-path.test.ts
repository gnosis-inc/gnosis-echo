import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passkeysPath } from '@gnosis-echo/core';
import { sessionStatePath } from './session-state-path.ts';

test('cookies and passkeys of fresh review sessions never use a named account or the working directory', () => {
  const account = { storagePath: '/saved/member.json' };
  const local = { ...account, fresh: 1, stash: '/temporary/local.json' };
  const server = { ...account, fresh: 2, stash: '/temporary/server.json' };
  assert.equal(sessionStatePath(account), account.storagePath);
  assert.notEqual(passkeysPath(sessionStatePath(local)!), passkeysPath(account.storagePath));
  assert.notEqual(passkeysPath(sessionStatePath(local)!), passkeysPath(sessionStatePath(server)!));
  assert.equal(sessionStatePath({ ...account, fresh: 1 }), null, 'an unallocated fresh session cannot fall back to account secrets');
  assert.equal(sessionStatePath({ storagePath: '', fresh: 1 }), null, 'no relative .passkeys.json is read or written');
  assert.equal(sessionStatePath({ storagePath: '' }), null);
});
