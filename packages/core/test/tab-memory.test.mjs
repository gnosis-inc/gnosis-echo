import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, memoryHeadline } from '../dist/index.js';

test('formatBytes: 単位を上げ、小さいうちは小数 1 桁', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(-1), '0 B');
  assert.equal(formatBytes(850), '850 B');
  assert.equal(formatBytes(1234), '1.2 KB');
  assert.equal(formatBytes(56_000), '56 KB');
  assert.equal(formatBytes(1_234_567), '1.2 MB');
  assert.equal(formatBytes(142_000_000), '142 MB');
  assert.equal(formatBytes(1_430_000_000), '1.4 GB');
});

test('memoryHeadline: プロセスの使用量、無ければ JS ヒープ', () => {
  assert.equal(memoryHeadline({ process: 100, heapUsed: 10 }), 100);
  assert.equal(memoryHeadline({ heapUsed: 10 }), 10);
  assert.equal(memoryHeadline(null), undefined);
});
