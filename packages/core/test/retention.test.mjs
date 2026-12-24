// 実行記録（runs/）の保持: 上限を超えたら古い順に消す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planRunsPruning, pruneRuns, measureRuns, mbToBytes } from '../dist/index.js';

const MB = 1024 * 1024;
const r = (runId, mb) => ({ runId, bytes: mb * MB });

test('planRunsPruning: 上限以下になるまで古い順に消し、最新のランは残す', () => {
  const runs = [r('r1', 60), r('r2', 60), r('r3', 60), r('r4', 60)]; // 240MB
  assert.deepEqual(planRunsPruning(runs, 200 * MB), ['r1']);
  assert.deepEqual(planRunsPruning(runs, 100 * MB), ['r1', 'r2', 'r3']);
  // 最新 1 件だけで上限を超えていても最新は消さない
  assert.deepEqual(planRunsPruning(runs, 10 * MB), ['r1', 'r2', 'r3']);
});

test('planRunsPruning: 上限内なら何も消さない。0 以下は「制限しない」', () => {
  const runs = [r('r1', 50), r('r2', 50)];
  assert.deepEqual(planRunsPruning(runs, 200 * MB), []);
  assert.deepEqual(planRunsPruning(runs, 0), []);
  assert.deepEqual(planRunsPruning(runs, -1), []);
  assert.deepEqual(planRunsPruning([], 1), []);
});

test('planRunsPruning: protect（実行中のラン）は飛ばして、その先の古いものを消す', () => {
  const runs = [r('r1', 100), r('r2', 100), r('r3', 100)];
  // r1 を守ると、r2 を消しても 200MB で上限ちょうど → r2 だけ
  assert.deepEqual(planRunsPruning(runs, 200 * MB, ['r1']), ['r2']);
});

test('pruneRuns: 実ファイルを消し、前後の容量を返す。runs/ の外には手を出さない', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-retention-'));
  const runsDir = path.join(root, 'runs');
  const write = (runId, bytes) => {
    const dir = path.join(runsDir, runId, 'case-a');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'video.webm'), Buffer.alloc(bytes));
    fs.writeFileSync(path.join(runsDir, runId, 'manifest.json'), '{}');
  };
  write('2026-01-01T00-00-00-000Z', 3 * MB);
  write('2026-01-02T00-00-00-000Z', 3 * MB);
  write('2026-01-03T00-00-00-000Z', 3 * MB);
  fs.writeFileSync(path.join(root, 'project.yaml'), 'name: x\n');

  const measured = measureRuns(runsDir);
  assert.deepEqual(
    measured.map((m) => m.runId),
    ['2026-01-01T00-00-00-000Z', '2026-01-02T00-00-00-000Z', '2026-01-03T00-00-00-000Z'],
  );
  assert.ok(measured.every((m) => m.bytes >= 3 * MB));

  const result = pruneRuns(runsDir, mbToBytes(7));
  assert.deepEqual(result.deleted, ['2026-01-01T00-00-00-000Z']);
  assert.ok(result.bytesBefore > result.bytesAfter);
  assert.equal(fs.existsSync(path.join(runsDir, '2026-01-01T00-00-00-000Z')), false);
  assert.equal(fs.existsSync(path.join(runsDir, '2026-01-03T00-00-00-000Z')), true);
  assert.equal(fs.existsSync(path.join(root, 'project.yaml')), true);

  // runs/ が無いプロジェクトでも落ちない
  assert.deepEqual(pruneRuns(path.join(root, 'nope'), 1), { deleted: [], bytesBefore: 0, bytesAfter: 0 });
  fs.rmSync(root, { recursive: true, force: true });
});
