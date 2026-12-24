// electron-builder.config.cjs の正式リリースの門番（ECHO_RELEASE=1）を、別プロセスで読み込んで確かめる
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const config = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../electron-builder.config.cjs');
const SIGN = ['CSC_LINK', 'CSC_NAME', 'CSC_KEY_PASSWORD', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'ECHO_WIN_SIGN_ENDPOINT', 'ECHO_WIN_SIGN_ACCOUNT', 'ECHO_WIN_SIGN_PROFILE', 'ECHO_WIN_PUBLISHER', 'ECHO_WIN_ALLOW_UNSIGNED', 'ECHO_RELEASE', 'ECHO_UPDATE_URL'];

function load(env, args) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !SIGN.includes(k)));
  const code = `process.argv.push(...${JSON.stringify(args)}); const c = require(${JSON.stringify(config)}); console.log(JSON.stringify({ publisher: c.win?.signtoolOptions?.publisherName ?? null }))`;
  return spawnSync(process.execPath, ['-e', code], { env: { ...clean, ...env }, encoding: 'utf8' });
}

const release = { ECHO_RELEASE: '1', ECHO_UPDATE_URL: 'https://gnosis-echo.com/update' };

test('正式リリースで Windows の署名が無ければ止める', () => {
  const r = load(release, ['--win']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ECHO_WIN_SIGN_ENDPOINT/);
});

test('ECHO_WIN_ALLOW_UNSIGNED=1 なら Windows だけ未署名で通し、発行元の照合を持たせない', () => {
  const r = load({ ...release, ECHO_WIN_ALLOW_UNSIGNED: '1' }, ['--win']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /未署名のまま/);
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').at(-1)), { publisher: null });
});

test('ECHO_WIN_ALLOW_UNSIGNED は mac の署名・公証の不足を許さない', () => {
  const r = load({ ...release, ECHO_WIN_ALLOW_UNSIGNED: '1' }, ['--mac']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /CSC_LINK/);
});
