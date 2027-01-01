import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dragPx, setUiZoom } from '../out-test/ui-zoom.js';

test('縮めた画面では、同じマウスの動きが多くの CSS px になる', () => {
  const set = [];
  const root = { style: { setProperty: (name, value) => set.push(`${name}=${value}`) } };
  assert.equal(dragPx(100, 130), 30);
  setUiZoom(0.75, root);
  assert.equal(dragPx(100, 130), 40);
  assert.deepEqual(set, ['--ui-zoom=0.75']);
  setUiZoom(1, root);
  assert.equal(dragPx(100, 130), 30);
});
