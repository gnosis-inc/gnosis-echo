// dmg の公証（scripts/notarize-dmg.mjs）。Apple には送らず、順番と latest-mac.yml の合わせ直しを確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { notarizeDmgs, notaryAuth } from '../scripts/notarize-dmg.mjs';

const API = { APPLE_API_KEY: 'k', APPLE_API_KEY_ID: 'i', APPLE_API_ISSUER: 's' };

test('notaryAuth: 揃っていなければ null', () => {
  assert.equal(notaryAuth({ APPLE_API_KEY: 'k' }), null);
  assert.deepEqual(notaryAuth(API).slice(0, 2), ['--key', 'k']);
  assert.ok(notaryAuth({ APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'p', APPLE_TEAM_ID: 't' }).includes('--team-id'));
});

test('公証の環境変数が無ければ何も呼ばない', () => {
  assert.deepEqual(notarizeDmgs(os.tmpdir(), {}, () => assert.fail('呼ばない')), []);
});

test('公証 → 添付 → 検証の順に呼び、dmg の項目だけ合わせ直して blockmap を消す', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarize-'));
  fs.writeFileSync(path.join(dir, 'a.dmg'), 'old');
  fs.writeFileSync(path.join(dir, 'a.dmg.blockmap'), 'x');
  fs.writeFileSync(path.join(dir, 'latest-mac.yml'), YAML.stringify({ version: '1', path: 'a.zip', sha512: 'zip', files: [{ url: 'a.zip', sha512: 'zip', size: 1 }, { url: 'a.dmg', sha512: 'old', size: 3 }] }));
  const calls = [];
  notarizeDmgs(dir, API, (cmd, args) => {
    calls.push(args[0] === 'notarytool' ? 'submit' : args[1]);
    if (args[1] === 'staple') fs.writeFileSync(path.join(dir, 'a.dmg'), 'stapled');
  });
  assert.deepEqual(calls, ['submit', 'staple', 'validate']);
  assert.equal(fs.existsSync(path.join(dir, 'a.dmg.blockmap')), false);
  const info = YAML.parse(fs.readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8'));
  assert.equal(info.sha512, 'zip');
  assert.deepEqual(info.files[0], { url: 'a.zip', sha512: 'zip', size: 1 });
  assert.deepEqual(info.files[1], { url: 'a.dmg', sha512: crypto.createHash('sha512').update('stapled').digest('base64'), size: 7 });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('失敗しても例外に認証の値を出さない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarize-'));
  fs.writeFileSync(path.join(dir, 'a.dmg'), 'x');
  const env = { APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'dummy-secret', APPLE_TEAM_ID: 't' };
  assert.throws(
    () => notarizeDmgs(dir, env, (_cmd, args) => { throw new Error(`Command failed: xcrun ${args.join(' ')}`); }),
    (e) => /a\.dmg の公証/.test(e.message) && !`${e.message}${e.stack}${e.cause ?? ''}`.includes('dummy-secret'),
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
