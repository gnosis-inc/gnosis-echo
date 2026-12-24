import test from 'node:test';
import assert from 'node:assert/strict';
import { RateMeter, formatRate, NETWORK_PRESETS } from '../dist/index.js';

test('速さ: 窓の平均、止まったら 0 と直前の山', () => {
  const m = new RateMeter(2000);
  assert.deepEqual(m.read(0), { bps: 0, last: 0 });
  m.add(100_000, 100);
  m.add(300_000, 900);
  assert.deepEqual(m.read(1000), { bps: 200_000, last: 200_000 });
  m.add(100_000, 1500);
  assert.deepEqual(m.read(2000), { bps: 250_000, last: 250_000 });
  // 窓の外に出たら 0、直前の山は残る
  assert.deepEqual(m.read(5000), { bps: 0, last: 250_000 });
  // 次の山は測り直す（前の山より低くても）
  m.add(20_000, 5500);
  assert.deepEqual(m.read(6000), { bps: 10_000, last: 10_000 });
});

test('速さの文', () => {
  assert.equal(formatRate(0), '0 B/s');
  assert.equal(formatRate(850), '850 B/s');
  assert.equal(formatRate(1234), '1.2 KB/s');
  assert.equal(formatRate(56_000), '56 KB/s');
  assert.equal(formatRate(1_234_567), '1.2 MB/s');
  assert.equal(formatRate(23_000_000), '23 MB/s');
});

test('回線は速い順', () => {
  const down = NETWORK_PRESETS.filter((n) => !n.offline).map((n) => n.downKbps);
  assert.deepEqual(down, [...down].sort((a, b) => b - a));
  assert.equal(NETWORK_PRESETS.at(-1).id, 'offline');
});
