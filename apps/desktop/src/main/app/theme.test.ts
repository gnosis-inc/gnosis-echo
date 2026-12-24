import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isThemeSetting, usesDark, windowColors } from './theme.ts';

test('決めていない・OS に合わせるなら OS の明暗、固定したら OS に関わらずその配色', () => {
  for (const osDark of [true, false]) {
    assert.equal(usesDark(undefined, osDark), osDark);
    assert.equal(usesDark('system', osDark), osDark);
    assert.equal(usesDark('dark', osDark), true);
    assert.equal(usesDark('light', osDark), false);
  }
});

test('設定に残せるのは 3 つの値だけ', () => {
  assert.ok(['system', 'light', 'dark'].every(isThemeSetting));
  assert.ok(![undefined, null, '', 'Dark', 1].some(isThemeSetting));
});

test('窓の地の色は、画面の色（styles.css）と同じ', () => {
  const css = fs.readFileSync(new URL('../../renderer/src/styles.css', import.meta.url), 'utf8');
  const [light, dark] = [windowColors(false), windowColors(true)];
  for (const key of ['bg', 'panel', 'fg'] as const) assert.ok(css.includes(`--${key}: light-dark(${light[key]}, ${dark[key]});`), key);
});
