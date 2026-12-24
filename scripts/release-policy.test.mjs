import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RC_MARK } from './release-cut.mjs';
import { violations } from './release-policy.mjs';

const assets = (v) =>
  [`gnosis-echo-${v}-arm64.dmg`, `gnosis-echo-${v}-arm64-mac.zip`, `gnosis-echo.Setup.${v}.exe`, 'latest.yml', 'latest-mac.yml', `gnosis-echo-cli-${v}-linux-x64.tar.gz`, `gnosis-echo-cli-${v}-linux-x64.tar.gz.sha256`].map((name) => ({ name }));
const stable = (v, extra = {}) => ({ tag_name: `v${v}`, draft: false, prerelease: false, body: '', assets: [...assets(v), { name: 'previous-feeds.tar.gz' }], ...extra });

test('正式は配布物と控えがそろい、Latest が一番大きい版なら通る', () => {
  assert.deepEqual(violations(stable('0.3.1'), { latestTag: 'v0.3.1', stableTags: ['v0.3.0', 'v0.3.1'] }), []);
});

test('タグの形・ci- の pre-release・配布物・控え・Latest の位置', () => {
  assert.match(violations({ tag_name: 'release-1', draft: false })[0], /タグの形/);
  assert.match(violations({ tag_name: 'v1.2.3-rc.1', draft: false })[0], /タグの形/);
  assert.deepEqual(violations({ tag_name: 'release-1', draft: true }), []); // 下書きは見ない
  assert.match(violations({ tag_name: 'ci-main', draft: false, prerelease: false })[0], /pre-release/);
  assert.deepEqual(violations({ tag_name: 'ci-main', draft: false, prerelease: true }), []);
  assert.deepEqual(violations({ tag_name: 'dev-20261216-b9d9419', draft: false, prerelease: true }), []);
  assert.match(violations({ tag_name: 'dev-20261216-b9d9419', draft: false, prerelease: false })[0], /pre-release/);
  const missing = violations(stable('0.3.1', { assets: assets('0.3.1').filter((a) => !a.name.endsWith('.dmg')) }));
  assert.ok(missing.some((m) => /dmg/.test(m)));
  assert.ok(missing.some((m) => /previous-feeds/.test(m)));
  assert.ok(violations(stable('0.3.1', { assets: [...stable('0.3.1').assets, { name: 'gnosis-echo-0.3.0-arm64.dmg' }] })).some((m) => /別の版/.test(m)));
  assert.ok(violations(stable('0.3.0'), { latestTag: 'v0.3.0', stableTags: ['v0.3.0', 'v0.3.1'] }).some((m) => /Latest/.test(m)));
});

test('v の pre-release は Cut Release の rc だけ（控えは要らない）', () => {
  const rc = { tag_name: 'v0.3.2', draft: false, prerelease: true, body: `${RC_MARK}\n先行版`, assets: assets('0.3.2') };
  assert.deepEqual(violations(rc), []);
  assert.match(violations({ ...rc, body: '' })[0], /rc ではありません/);
});

test('Linux の CLI は 0.2.3 から', () => {
  const old = stable('0.2.2', { assets: [...assets('0.2.2').filter((a) => !a.name.includes('cli')), { name: 'previous-feeds.tar.gz' }] });
  assert.deepEqual(violations(old), []);
});
