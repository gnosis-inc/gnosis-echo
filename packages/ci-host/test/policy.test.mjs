import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, DEFAULT_POLICY, HANDOFF_HOLD_SECONDS, policyFrom, stillHandingOff } from '../dist/index.js';

const base = { onAc: true, battery: 80, idleSeconds: 99999, reachable: true, handingOff: false };
const p = { idleSeconds: 600, busyJobs: 1, maxJobs: 3, minBattery: 10 };

test('離席中は上限まで、人が使っている間は少なく拾う', () => {
  assert.equal(decide(base, p).jobs, 3);
  assert.equal(decide({ ...base, idleSeconds: 5 }, p).jobs, 1);
  // 使っている間の本数は上限を超えない
  assert.equal(decide({ ...base, idleSeconds: 5 }, { ...p, busyJobs: 4, maxJobs: 2 }).jobs, 2);
});

test('電池でも拾い、残りが下限未満なら拾わない', () => {
  assert.equal(decide({ ...base, onAc: false, battery: 80 }, p).jobs, 3);
  assert.equal(decide({ ...base, onAc: false, battery: 9 }, p).jobs, 0);
  // 電源につながっていれば残りが少なくても拾う。電池の無い機械も拾う
  assert.equal(decide({ ...base, onAc: true, battery: 5 }, p).jobs, 3);
  assert.equal(decide({ ...base, onAc: false, battery: null }, p).jobs, 3);
});

test('CI に届かない・手放している最中は拾わない', () => {
  // 届かないまま拾うと clone や image の取得で数秒で落ち、ジョブを次々に吸い込む
  assert.deepEqual(decide({ ...base, reachable: false }, p), { jobs: 0, code: 'unreachable', reason: 'CI に届かない' });
  assert.equal(decide({ ...base, handingOff: true }, p).jobs, 0);
});

test('手放しの印は決まった間だけ効く（起きた後まで残らない）', () => {
  const t = 1_000_000;
  assert.equal(stillHandingOff(null, t), false);
  assert.equal(stillHandingOff(t, t + 10_000), true);
  assert.equal(stillHandingOff(t, t + (HANDOFF_HOLD_SECONDS + 1) * 1000), false);
  // 時計が戻ったときは無視する
  assert.equal(stillHandingOff(t, t - 1000), false);
});

test('設定の policy はおかしな値を既定に戻して理由を返す', () => {
  assert.deepEqual(policyFrom(undefined), { policy: DEFAULT_POLICY, problems: [] });
  assert.deepEqual(policyFrom({ maxJobs: 2 }).policy, { ...DEFAULT_POLICY, maxJobs: 2 });
  const bad = policyFrom({ maxJobs: -1, busyJobs: 1.5, nope: 1 });
  assert.deepEqual(bad.policy, DEFAULT_POLICY);
  assert.deepEqual(bad.problems, [{ kind: 'invalid', key: 'maxJobs' }, { kind: 'invalid', key: 'busyJobs' }, { kind: 'unknown', key: 'nope' }]);
  assert.deepEqual(policyFrom([1]).problems, [{ kind: 'not-object' }]);
});
