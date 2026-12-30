import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { currentEdition, editionHome, editionService, editionUserData } from '../dist/index.js';

test('版: 環境変数・同梱の CLI・ソースから動かすもの', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-edition-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, APPDATA: path.join(home, 'AppData'), XDG_CONFIG_HOME: path.join(home, '.config') };
  assert.equal(currentEdition(env), 'release', '開発版のデータが無ければ今までどおり');
  fs.mkdirSync(editionUserData('dev', env), { recursive: true });
  assert.equal(currentEdition(env), 'dev', 'ソースから動かすものは、開発版のデータがあればそちらに付く');
  assert.equal(currentEdition({ ...env, GNOSIS_ECHO_BUNDLED: '1' }), 'release', '前の版のランチャーから動く配布版の CLI');
  assert.equal(currentEdition({ ...env, GNOSIS_ECHO_EDITION: 'release' }), 'release');
  assert.equal(currentEdition({ HOME: '/none', GNOSIS_ECHO_EDITION: 'dev' }), 'dev');
});

test('置き場と鍵の名前: 配布版は最初の版から変えない。開発版は別', () => {
  assert.equal(path.basename(editionUserData('release')), 'desktop');
  assert.equal(path.basename(editionUserData('dev')), 'desktop-dev');
  assert.equal(editionHome('release'), path.join(os.homedir(), '.gnosis-echo'));
  assert.equal(editionHome('dev'), path.join(os.homedir(), '.gnosis-echo-dev'));
  for (const s of ['gnosis-echo', 'gnosis-echo-origins']) assert.equal(editionService(s, 'release'), s);
  assert.equal(editionService('gnosis-echo', 'dev'), 'gnosis-echo-dev');
  assert.equal(editionService('gnosis-echo-origins', 'dev'), 'gnosis-echo-dev-origins');
});
