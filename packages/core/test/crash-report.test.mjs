// クラッシュの要約: 公開の Issue になるので、アプリの中の場所と決まった名前だけを残す
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crashErrorName, crashFingerprint, crashFrames, crashReportSchema, normalizeFrame } from '../dist/index.js';

const common = { appVersion: '0.1.0', platform: 'darwin', arch: 'arm64', surface: 'desktop' };

test('スタックの行は配布物の中のファイルだけ。関数の名前・外の場所は残さない', () => {
  assert.equal(normalizeFrame('at Foo.bar (/Applications/gnosis-echo.app/Contents/Resources/app.asar/out/main/index.js:12:3)'), 'out/main/index.js:12:3');
  assert.equal(normalizeFrame('at C:\\Users\\me\\AppData\\Local\\Programs\\gnosis-echo\\resources\\app.asar\\out\\main\\index.js:1:2'), 'out/main/index.js:1:2');
  assert.equal(normalizeFrame('at x (/A/app.asar/out/main/chunks/node-Cb9hpAr4.js:5:6)'), 'out/main/chunks/Cb9hpAr4.js:5:6');
  assert.equal(normalizeFrame('at process.processTicksAndRejections (node:internal/process/task_queues:95:5)'), '<external>');
  assert.equal(normalizeFrame('at secretToken (/A/app.asar/out/main/secretToken.js:1:1)'), '<external>');
  assert.equal(normalizeFrame('at checkoutCoupon (/Users/me/proj/tests/checkout-coupon.spec.ts:3:1)'), '<external>');
  assert.equal(normalizeFrame('at /Users/me/out/proj/out/main/x.js:1:1'), '<external>');
  assert.equal(normalizeFrame('at async Promise.all (index 0)'), '<external>');
  assert.equal(normalizeFrame('at eval (eval at <anonymous> (https://example.com/a.js:1:1), <anonymous>:1:1)'), '<external>');
  const stack = 'TypeError: https://example.com/secret\n    at a (/x/app.asar/out/main/index.js:1:1)\n    at b (/Users/me/a.js:2:2)';
  assert.deepEqual(crashFrames(stack), ['out/main/index.js:1:1', '<external>']);
});

test('エラーの名前は決まったものだけ。ほかは Error に寄せる', () => {
  assert.equal(crashErrorName('TypeError'), 'TypeError');
  assert.equal(crashErrorName('CheckoutCouponError'), 'Error');
  assert.equal(crashErrorName(undefined), 'Error');
});

test('許可リストの外の項目・値は通さない', () => {
  const ok = { kind: 'main-exception', errorName: 'TypeError', frames: ['out/main/index.js:1:1'], common };
  assert.ok(crashReportSchema.safeParse(ok).success);
  assert.ok(crashReportSchema.safeParse({ kind: 'child:GPU', reason: 'crashed', exitCode: 11, common }).success);
  for (const bad of [
    { ...ok, message: 'x' },
    { ...ok, kind: 'tab' },
    { ...ok, errorName: 'cus_123' },
    { ...ok, reason: 'killed' },
    { ...ok, frames: ['/Users/me/a.js:1:1'] },
    { ...ok, frames: ['secretName <external>'] },
    { ...ok, frames: ['secretToken out/main/index.js:1:1'] },
    { ...ok, frames: ['out/main/secretToken.js:1:1'] },
    { ...ok, frames: ['node:private/customer:1:1'] },
    { ...ok, kind: 'child:secret name' },
    { ...ok, common: { ...common, appVersion: '0.1.0-customer' } },
    { ...ok, common: { ...common, installId: '2b1f3c9e-6a0d-4d4b-9a51-6c0f5b1f2e10' } },
  ]) {
    assert.equal(crashReportSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test('指紋: アプリは関数の名前から作り（行番号・版で変わらない）、無ければ受け口が行から作る', async () => {
  const { stackFingerprint } = await import('../dist/index.js');
  const stack = (line) => `TypeError: x\n    at handle (/A/app.asar/out/main/index.js:${line}:3)\n    at b (/Users/me/a.js:2:2)`;
  const fp = stackFingerprint('main-exception', 'TypeError', stack(10));
  assert.match(fp, /^[0-9a-f]{16}$/);
  assert.equal(stackFingerprint('main-exception', 'TypeError', stack(99)), fp);
  assert.notEqual(stackFingerprint('main-exception', 'TypeError', stack(10).replace('handle', 'other')), fp);
  assert.notEqual(stackFingerprint('main-exception', 'RangeError', stack(10)), fp);
  assert.equal(stackFingerprint('main-exception', 'TypeError', 'TypeError: x\n    at b (/Users/me/a.js:2:2)'), undefined);
  assert.equal(crashFingerprint({ kind: 'main-exception', fingerprint: fp }), fp);

  const base = { kind: 'main-exception', errorName: 'TypeError', frames: ['out/main/index.js:1:1', 'node:internal/x:1:1', '<external>'] };
  assert.equal(crashFingerprint({ ...base, frames: [...base.frames, '<external>'] }), crashFingerprint(base));
  assert.notEqual(crashFingerprint({ ...base, errorName: 'RangeError' }), crashFingerprint(base));
  assert.notEqual(crashFingerprint({ kind: 'child:GPU', reason: 'crashed', exitCode: 11 }), crashFingerprint({ kind: 'child:GPU', reason: 'crashed', exitCode: 5 }));
});

test('送る要約: 対象ページのタブ・人や OS が止めたものは作らない、名前は寄せる', async () => {
  const { buildCrashReport } = await import('../dist/index.js');
  assert.deepEqual(buildCrashReport({ kind: 'main-exception', errorName: 'CheckoutError', frames: ['out/main/index.js:1:1'], fingerprint: '0123456789abcdef' }, common), {
    kind: 'main-exception', errorName: 'Error', frames: ['out/main/index.js:1:1'], fingerprint: '0123456789abcdef', common,
  });
  assert.equal(buildCrashReport({ kind: 'tab', reason: 'oom' }, common), null);
  assert.equal(buildCrashReport({ kind: 'child:GPU', reason: 'killed', exitCode: 9 }, common), null);
  assert.equal(buildCrashReport({ kind: 'main-exception', frames: ['/Users/me/a.js:1:1'] }, common), null);
  assert.ok(buildCrashReport({ kind: 'renderer', reason: 'crashed', exitCode: 5 }, common));
});

test('送った時刻は後ろに戻さない（送っている間に止めて・また on にしても、止めていた間の記録を送らない）', async () => {
  const { advanceCrashUpTo } = await import('../dist/index.js');
  assert.equal(advanceCrashUpTo(undefined, '2026-11-04T00:00:01.000Z'), '2026-11-04T00:00:01.000Z');
  assert.equal(advanceCrashUpTo('2026-11-04T00:00:00.000Z', '2026-11-04T00:00:01.000Z'), '2026-11-04T00:00:01.000Z');
  assert.equal(advanceCrashUpTo('2026-11-04T00:00:09.000Z', '2026-11-04T00:00:01.000Z'), '2026-11-04T00:00:09.000Z');
});

test('送るのは、記録した時点で送ってよかったものだけ（止めていた間・DO_NOT_TRACK や CI の間の記録は後でも送らない）', async () => {
  const { pendingCrashEntries } = await import('../dist/index.js');
  const e = (at, share, version = '0.1.0', consentId = 'current') => ({ at, share, version, consentId });
  const got = pendingCrashEntries(
    [e('2026-11-04T00:00:01.000Z', true), e('2026-11-04T00:00:02.000Z', undefined), e('2026-11-04T00:00:03.000Z', true), { at: '2026-11-04T00:00:04.000Z', share: true }, e('2026-11-04T00:00:05.000Z', true, '0.1.0', 'previous'), { at: '2026-11-04T00:00:06.000Z', share: true, version: '0.1.0' }],
    '2026-11-04T00:00:01.000Z',
    'current',
  );
  assert.deepEqual(got.map((x) => x.at), ['2026-11-04T00:00:03.000Z']);
});
