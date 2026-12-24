import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerBeforePerson, syncStatusForControl, VAULT_STEPS_NEED_PERSON } from './sync-control.ts';

test('syncStatusForControl: CI の鍵だけを除き、ほかの状態は残す', () => {
  const status = { enabled: true, state: 'idle', vault: { state: 'ready', code: '1234', ciKey: { box: 'b', name: 'ci', key: 'SECRET' }, ci: [{ box: 'b', name: 'ci' }] } };
  const out = syncStatusForControl(status)!;
  assert.deepEqual(out, { enabled: true, state: 'idle', vault: { state: 'ready', code: '1234', ci: [{ box: 'b', name: 'ci' }] } });
  assert.doesNotMatch(JSON.stringify(out), /SECRET/);
  assert.equal(status.vault.ciKey.key, 'SECRET', '元の状態は変えない');
  assert.equal(syncStatusForControl(null), null);
  assert.equal(syncStatusForControl(undefined), null);
  const plain = { enabled: false, state: 'off' };
  assert.equal(syncStatusForControl(plain), plain);
});

test('VAULT_STEPS_NEED_PERSON: 画面で二度押しの外す・作り直すだけ', () => {
  assert.deepEqual([...VAULT_STEPS_NEED_PERSON], ['revoke', 'rebuild']);
});

test('answerBeforePerson: 確かめを頼んだら押されるのを待たずに理由で答え、押されたら処理が続く', async () => {
  let press!: (ok: boolean) => void;
  let done = false;
  const confirm = () => new Promise<boolean>((r) => (press = r));
  const r = await answerBeforePerson(confirm, async (ask) => {
    if (await ask('消しますか？', 'detail', '消す')) done = true;
    return 'removed';
  });
  assert.deepEqual(r, { waiting: '消しますか？' });
  assert.equal(done, false);
  press(true);
  await new Promise((r) => setImmediate(r));
  assert.equal(done, true);
});

test('answerBeforePerson: 確かめが要らなければ結果、確かめの前のエラーは投げる', async () => {
  const never = () => new Promise<boolean>(() => {});
  assert.deepEqual(await answerBeforePerson(never, async () => 'added'), { result: 'added' });
  await assert.rejects(
    answerBeforePerson(never, async () => {
      throw new Error('サイトが読めません');
    }),
    /サイトが読めません/,
  );
});
