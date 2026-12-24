import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkNewer, compareVersions, liveVersion } from '../scripts/release-version-check.mjs';

test('版の大小（数字で比べ、pre-release は正式より小さい）', () => {
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1);
  assert.equal(compareVersions('0.2.0', '0.10.0'), -1);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0-beta.10', '1.0.0-beta.2'), 1);
  assert.throws(() => compareVersions('latest', '0.1.0'), /読めません/);
});

test('配っている版は両 OS の一番新しいもの（片方だけ先に新しい版がある途中でも）', () => {
  assert.equal(liveVersion(null), null);
  assert.equal(liveVersion({ version: '0.1.0', assets: { dmg: { version: '0.1.0' }, 'win-setup': { version: '0.1.1' } } }), '0.1.1');
});

test('最初の版は通し、同じ版・古い版は止める', () => {
  assert.equal(checkNewer('0.1.0', null).ok, true);
  assert.equal(checkNewer('0.1.1', { version: '0.1.0', assets: {} }).ok, true);
  const same = checkNewer('0.1.0', { version: '0.1.0', assets: {} });
  assert.equal(same.ok, false);
  assert.match(same.why, /もう配っています/);
  const older = checkNewer('0.1.0', { version: '0.1.0', assets: { 'win-setup': { version: '0.2.0' } } });
  assert.equal(older.ok, false);
  assert.match(older.why, /0\.2\.0 より古い/);
});

test('公開ジョブの再実行（--allow-same）は同じ版を通し、古い版は止める', () => {
  assert.equal(checkNewer('0.1.0', { version: '0.1.0', assets: {} }, { allowSame: true }).ok, true);
  assert.equal(checkNewer('0.1.0', { version: '0.1.1', assets: {} }, { allowSame: true }).ok, false);
});
