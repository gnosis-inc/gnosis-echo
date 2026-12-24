import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { clockShiftScript, describeConditions, hasConditions, geoPreset, networkPreset } from '../dist/index.js';

test('札の文と有無', () => {
  assert.deepEqual(describeConditions({}), []);
  assert.equal(hasConditions({}), false);
  assert.deepEqual(describeConditions({ geo: 'tokyo', network: 'offline', timezone: 'UTC', locale: 'en-US', clockShiftMs: 7 * 86400000 }), ['位置: 東京', '回線: オフライン', '時間帯: UTC', '言語: en-US', '時刻: 7 日後']);
  assert.equal(geoPreset('osaka').latitude, 34.7024);
  assert.equal(networkPreset('slow3g').latencyMs, 400);
  assert.equal(geoPreset('nowhere'), null);
});

test('Date をずらすスクリプト: now / new Date() はずれ、引数つきはそのまま。2 度当てても二重にならない', () => {
  const ctx = { Date, console };
  vm.createContext(ctx);
  ctx.window = ctx;
  const shift = 7 * 86400000;
  vm.runInContext(clockShiftScript(shift), ctx);
  const real = Date.now();
  const got = vm.runInContext('Date.now()', ctx);
  assert.ok(Math.abs(got - (real + shift)) < 2000, `now ずれ ${got - real}`);
  const fresh = vm.runInContext('new Date().getTime()', ctx);
  assert.ok(Math.abs(fresh - (real + shift)) < 2000);
  assert.equal(vm.runInContext('new Date(0).getTime()', ctx), 0);
  assert.equal(vm.runInContext('new Date() instanceof Date', ctx), true);
  assert.equal(vm.runInContext('typeof Date()', ctx), 'string');
  vm.runInContext(clockShiftScript(shift), ctx);
  const again = vm.runInContext('Date.now()', ctx);
  assert.ok(Math.abs(again - (Date.now() + shift)) < 2000, '二重にずれている');
});
