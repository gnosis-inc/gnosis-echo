import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnUntil } from './spawn-until.ts';

const FOREVER = ['-e', "process.stdout.write('始めた'); setInterval(() => {}, 1000)"];

test('終わるまで待って、終了コードと出力を返す', async () => {
  const r = await spawnUntil(process.execPath, ['-e', "process.stdin.on('data', (d) => process.stdout.write(d)).on('end', () => { process.exitCode = 3 })"], { stdin: '渡した', limitMs: 60_000 });
  assert.deepEqual(r, { code: 3, stdout: '渡した', stderr: '' });
});

test('止める依頼が来たら、終わらない子も止める', async () => {
  const r = await spawnUntil(process.execPath, FOREVER, { stopped: () => true, limitMs: 60_000 });
  assert.equal(r.ended, 'stopped');
});

test('時間切れになったら、終わらない子も止める', async () => {
  const r = await spawnUntil(process.execPath, FOREVER, { limitMs: 1 });
  assert.equal(r.ended, 'timeout');
});
