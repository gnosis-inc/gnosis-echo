// npm run edition -- copy-data の写し方（scripts/edition.mjs）。テスト先の鍵の決め方が core のものなので、
// core をビルドしたあとに走るここで確かめる（scripts/*.test.mjs はビルドより先に走る）
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { copyUserData, placesOf, rootsIn } from '../../../scripts/edition.mjs';
import * as core from '../dist/index.js';

const skip = process.platform === 'win32' ? 'mac だけの道具' : false;
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test('写したデータは、テスト先が新しい置き場を指し、ログインと記録の鍵は前のまま', { skip }, (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-edition-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dev = placesOf('dev', { home });
  const release = placesOf('release', { home });
  const site = path.join(release.userData, 'targets', 'a.example.com');
  const inner = path.join(release.userData, 'repos', 'r', 'echo-test');
  const plain = path.join(release.userData, 'targets', 'plain');
  const outside = path.join(release.support, 'elsewhere');
  for (const d of [site, inner, plain, outside]) write(path.join(d, 'project.yaml'), 'name: a\n');
  for (const d of [site, path.dirname(inner)]) execFileSync('git', ['init', '-q', d]);
  const settings = { currentProject: site, targets: [site, inner, plain, outside], targetInfo: { [site]: { name: 'a' } } };
  write(path.join(release.userData, 'settings.json'), JSON.stringify(settings));
  fs.symlinkSync('host-1', path.join(release.userData, 'SingletonLock'));
  assert.deepEqual(rootsIn(release.userData, settings), [site, inner, plain]);
  const before = [site, inner].map((r) => core.sessionKeys(r).key);

  const warnings = copyUserData(release.userData, dev.userData, core, (a, b) => fs.cpSync(a, b, { recursive: true, verbatimSymlinks: true }));

  const moved = (r) => r.replace(release.userData, dev.userData);
  const now = JSON.parse(fs.readFileSync(path.join(dev.userData, 'settings.json'), 'utf8'));
  assert.deepEqual(now.targets, [moved(site), moved(inner), moved(plain), outside]);
  assert.deepEqual(Object.keys(now.targetInfo), [moved(site)]);
  assert.deepEqual([site, inner].map((r) => core.sessionKeys(moved(r)).key), before);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /plain/);
  assert.equal(fs.lstatSync(path.join(dev.userData, 'SingletonLock'), { throwIfNoEntry: false }), undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(release.userData, 'settings.json'), 'utf8')), settings, '写し元は変えない');
});
