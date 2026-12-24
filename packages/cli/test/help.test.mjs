import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HELP, helpFor } from '../dist/help.js';

test('help <コマンド> はそのコマンドの節だけを出し、無いコマンドは null', () => {
  const app = helpFor('app');
  assert.match(app, /app run/);
  assert.ok(app.length < HELP.length / 2);
  assert.doesNotMatch(app, /^ {2}ref </m);
  assert.match(helpFor('secret'), /secret allow/);
  assert.match(helpFor('files'), /files track/, '「|」の後ろに並ぶコマンド');
  assert.equal(helpFor('nope'), null);
  assert.equal(helpFor('.*'), null);
});
