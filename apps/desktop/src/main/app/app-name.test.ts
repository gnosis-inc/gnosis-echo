import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appDisplayName, configureAppName, isDevEdition, needsMockKeychain } from './app-name.ts';

for (const isPackaged of [true, false]) {
  test(`${isPackaged ? '配布版' : '開発版'}: 表示名を揃え、内部名と保存先を保つ`, (t) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-name-'));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    let name = '@gnosis-echo/desktop';
    let pinned: string | undefined;
    const getPath = () => pinned ?? path.join(base, name);
    const oldPath = getPath();
    fs.mkdirSync(oldPath, { recursive: true });
    fs.writeFileSync(path.join(oldPath, 'settings.json'), '{"language":"en"}');

    configureAppName({
      isPackaged,
      getPath,
      setName(value) {
        assert.equal(isPackaged, false, '配布版の暗号鍵の識別名を変えない');
        name = value;
      },
      setPath(key, value) {
        assert.equal(key, 'userData');
        pinned = value;
      },
    });

    assert.equal(name, isPackaged ? '@gnosis-echo/desktop' : 'gnosis-echo-dev');
    assert.equal(appDisplayName({ isPackaged, getName: () => name }), isPackaged ? 'gnosis-echo' : 'gnosis-echo-dev');
    if (isPackaged) {
      assert.equal(getPath(), oldPath);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(getPath(), 'settings.json'), 'utf8')), { language: 'en' });
    } else {
      assert.notEqual(getPath(), oldPath, '開発版は配布版（手元の本番）の保存先を共有しない');
      assert.equal(fs.existsSync(path.join(getPath(), 'settings.json')), false);
    }
  });
}

test('開発版の保存先: worktree ごとに別、明示したら明示が勝つ', () => {
  const shared = '/data/@gnosis-echo/desktop';
  const mk = (appPath: string, env: NodeJS.ProcessEnv = {}, argv: string[] = []) => {
    let p = shared;
    configureAppName({ isPackaged: false, getPath: () => p, setPath: (_k, v) => void (p = v), setName: () => {}, getAppPath: () => appPath }, env, argv);
    return p;
  };
  const a = mk('/w/a/apps/desktop');
  assert.notEqual(a, mk('/w/b/apps/desktop'));
  assert.equal(a, mk('/w/a/apps/desktop'));
  assert.equal(mk('/w/a', { GNOSIS_ECHO_USER_DATA: '/x' }), '/x');
  assert.equal(mk('/w/a', { GNOSIS_ECHO_USER_DATA: '/x' }, ['--user-data-dir=/y']), shared, '--user-data-dir は Electron が既に反映済みの値を保つ');
});

test('入れた開発版: 名前だけで見分け、保存先は Electron が name から決めたまま変えない', () => {
  const dev = { isPackaged: true, getName: () => '@gnosis-echo/desktop-dev' };
  assert.equal(isDevEdition(dev), true);
  assert.equal(appDisplayName(dev), 'gnosis-echo-dev');
  assert.equal(isDevEdition({ isPackaged: true, getName: () => '@gnosis-echo/desktop' }), false);
  assert.equal(isDevEdition({ isPackaged: false, getName: () => '@gnosis-echo/desktop-dev' }), false, 'npm run dev は入れた開発版ではない');
});

test('仮のキーチェーン: 開発版の mac で HOME が差し替えられているときだけ', () => {
  assert.equal(needsMockKeychain(false, 'darwin', '/tmp/h', '/Users/me'), true);
  assert.equal(needsMockKeychain(false, 'darwin', '/Users/me/', '/Users/me'), false, 'ふだんの開発起動は本物のまま');
  assert.equal(needsMockKeychain(true, 'darwin', '/tmp/h', '/Users/me'), false, '配布版は変えない');
  assert.equal(needsMockKeychain(false, 'linux', '/tmp/h', '/home/me'), false);
});
