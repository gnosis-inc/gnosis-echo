import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resultScreen } from '../out-test/storyboard-screen.js';

test('スマホの実行でも PC 指定の節は横長、指定なしの節は実行端末を使う', () => {
  const result = { device: 'Pixel 7', units: [{ key: 'desktop', device: 'pc' }, { key: 'default' }] };
  assert.equal(resultScreen(result, 'desktop'), undefined);
  assert.deepEqual(resultScreen(result, 'default'), { width: 412, height: 839 });
  assert.deepEqual(resultScreen(result, 'old'), { width: 412, height: 839 });
});

test('全節に端末を指定し実行端末が省略された結果も、各節の比率を使う', () => {
  const result = { units: [{ key: 'phone', device: 'iPhone 15' }, { key: 'desktop', device: 'pc' }] };
  assert.deepEqual(resultScreen(result, 'phone'), { width: 393, height: 659 });
  assert.equal(resultScreen(result, 'desktop'), undefined);
  assert.equal(resultScreen({}, 'legacy'), undefined);
});
