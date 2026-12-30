// 保存したログインの置き場は、記録・秘密と同じ版のものを使う（#1704）。
// 配布版の場所に決め打ちすると、開発版のログインが見つからず、accounts logout / rm が配布版のログインを消す
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { editionUserData } from '@gnosis-echo/core';
import { appSessionsDir } from '../dist/run.js';

const NAMES = ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME', 'GNOSIS_ECHO_EDITION', 'GNOSIS_ECHO_BUNDLED', 'GNOSIS_ECHO_SESSIONS_DIR', 'GNOSIS_ECHO_USER_DATA'];

test('保存したログインの置き場は、使っている版のもの。明示があればそれ', (t) => {
  const before = NAMES.map((n) => [n, process.env[n]]);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-sessions-'));
  t.after(() => {
    for (const [n, v] of before) if (v === undefined) delete process.env[n]; else process.env[n] = v;
    fs.rmSync(home, { recursive: true, force: true });
  });
  for (const n of NAMES) delete process.env[n];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const release = path.join(editionUserData('release'), 'sessions');
  const dev = path.join(editionUserData('dev'), 'sessions');
  assert.match(release, /@gnosis-echo[\\/]desktop[\\/]sessions$/, '配布版の場所は最初の版から変えない');

  assert.equal(appSessionsDir(), release, '開発版のデータが無い PC は今までどおり');
  process.env.GNOSIS_ECHO_EDITION = 'dev';
  assert.equal(appSessionsDir(), dev);
  delete process.env.GNOSIS_ECHO_EDITION;
  fs.mkdirSync(editionUserData('dev'), { recursive: true });
  assert.equal(appSessionsDir(), dev, 'リポジトリの CLI は、開発版のデータがあればそちら');
  process.env.GNOSIS_ECHO_EDITION = 'release';
  assert.equal(appSessionsDir(), release);
  process.env.GNOSIS_ECHO_SESSIONS_DIR = path.join(home, 'x');
  assert.equal(appSessionsDir(), path.join(home, 'x'));
});
