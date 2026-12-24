import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { feedNames, restoreNames } from '../scripts/restore-asset-names.mjs';

const feed = `version: 0.1.0
files:
  - url: gnosis-echo Setup 0.1.0.exe
    sha512: abc
    size: 3
path: gnosis-echo Setup 0.1.0.exe
sha512: abc
releaseDate: '2026-11-08T06:00:00.000Z'
`;

test('更新フィードが指すファイル名を読む（url と path）', () => {
  assert.deepEqual(feedNames(feed), ['gnosis-echo Setup 0.1.0.exe']);
});

test('GitHub が空白を . にした配布物と blockmap を元の名前に戻し、元からある名前は触らない', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-assets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'latest.yml'), feed);
  writeFileSync(path.join(dir, 'latest-mac.yml'), 'version: 0.1.0\nfiles:\n  - url: gnosis-echo-0.1.0-arm64.dmg\n    sha512: x\n    size: 1\n');
  writeFileSync(path.join(dir, 'gnosis-echo.Setup.0.1.0.exe'), 'exe');
  writeFileSync(path.join(dir, 'gnosis-echo.Setup.0.1.0.exe.blockmap'), 'map');
  writeFileSync(path.join(dir, 'gnosis-echo-0.1.0-arm64.dmg'), 'dmg');
  writeFileSync(path.join(dir, 'gnosis-echo.0.1.0.exe'), 'portable');
  assert.deepEqual(restoreNames(dir), [
    ['gnosis-echo.Setup.0.1.0.exe', 'gnosis-echo Setup 0.1.0.exe'],
    ['gnosis-echo.Setup.0.1.0.exe.blockmap', 'gnosis-echo Setup 0.1.0.exe.blockmap'],
    ['gnosis-echo.0.1.0.exe', 'gnosis-echo 0.1.0.exe'],
  ]);
  assert.ok(existsSync(path.join(dir, 'gnosis-echo 0.1.0.exe')));
  assert.ok(existsSync(path.join(dir, 'gnosis-echo Setup 0.1.0.exe')));
  assert.ok(existsSync(path.join(dir, 'gnosis-echo-0.1.0-arm64.dmg')));
  assert.deepEqual(restoreNames(dir), []); // 2 回目は何もしない
});
