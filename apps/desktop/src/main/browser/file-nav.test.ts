import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockedFileNavigation } from './file-nav.ts';

const page = 'file:///repo/docs/page.html';
test('file: のページの中から別のファイルへは移らせない。同じファイルの中・人が開いた移動・http(s) は止めない', () => {
  assert.equal(blockedFileNavigation('file:///Users/me/.ssh/id_ed25519', page, true), true);
  assert.equal(blockedFileNavigation('file:///repo/docs/other.html', page, true), true);
  assert.equal(blockedFileNavigation('FILE:///etc/hosts', 'https://example.com/', true), true);
  assert.equal(blockedFileNavigation(`${page}#tasks`, page, true), false);
  assert.equal(blockedFileNavigation(`${page}?tab=2`, page, true), false);
  assert.equal(blockedFileNavigation('file:///Users/me/.ssh/id_ed25519', page, false), false);
  assert.equal(blockedFileNavigation('https://github.com/example/app/issues/1', page, true), false);
});
