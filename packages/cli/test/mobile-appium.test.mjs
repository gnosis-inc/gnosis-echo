// Appium を echo の置き場へ入れる（#1005）。npm とドライバの入れ方を、本物を流さずに確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { APPIUM_VERSION, UIAUTOMATOR2_VERSION, appiumDir, appiumStatus, installAppium } from '../dist/mobile-appium.js';

const HOME = path.join(path.sep, 'home', 'someone');
const DIR = appiumDir(HOME);
const APPIUM_PKG = path.join(DIR, 'node_modules', 'appium', 'package.json');
const DRIVER_PKG = path.join(DIR, 'home', 'node_modules', 'appium-uiautomator2-driver', 'package.json');

/** 流したコマンドを覚え、npm / driver install のたびに版のファイルを置く偽物 */
function fake({ files = {}, fail = [] } = {}) {
  const fs = new Map(Object.entries(files));
  const calls = [];
  return {
    calls,
    files: fs,
    deps: {
      home: HOME,
      platform: 'linux',
      exists: (f) => fs.has(f),
      readText: (f) => fs.get(f) ?? null,
      writeText: (f, s) => fs.set(f, s),
      run: (file, args, opts) => {
        calls.push({ file, args, opts });
        if (fail.includes(file)) return null;
        if (file === 'npm') fs.set(APPIUM_PKG, JSON.stringify({ version: APPIUM_VERSION }));
        if (file === 'node' && args.includes('uninstall')) fs.delete(DRIVER_PKG);
        else if (file === 'node' && args.includes('install')) {
          // 本物の Appium と同じく、入っている同じ名前のドライバの install は断る
          if (fs.has(DRIVER_PKG)) return null;
          fs.set(DRIVER_PKG, JSON.stringify({ version: UIAUTOMATOR2_VERSION }));
        }
        return '';
      },
    },
  };
}

test('置き場は ~/.gnosis-echo/appium、ドライバは APPIUM_HOME を分けて入れる', () => {
  const f = fake();
  const r = installAppium(f.deps);
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(DIR, path.join(HOME, '.gnosis-echo', 'appium'));
  const [npm, driver] = f.calls;
  assert.equal(npm.file, 'npm');
  assert.deepEqual(npm.args, ['install', '--prefix', DIR, '--no-audit', '--no-fund', '--ignore-scripts', `appium@${APPIUM_VERSION}`]);
  // ドライバは PC の node で流す（アプリ本体の中の CLI でも node を使う）
  assert.equal(driver.file, 'node');
  assert.deepEqual(driver.args.slice(1), ['driver', 'install', `uiautomator2@${UIAUTOMATOR2_VERSION}`]);
  for (const c of f.calls) {
    assert.equal(c.opts.env.APPIUM_HOME, path.join(DIR, 'home'));
    // ドライバを入れる npm にも install-scripts を流させない
    assert.equal(c.opts.env.npm_config_ignore_scripts, 'true');
  }
  assert.ok(f.files.has(path.join(DIR, 'package.json')));
});

test('入っていれば何もしない', () => {
  const f = fake({ files: { [APPIUM_PKG]: JSON.stringify({ version: APPIUM_VERSION }), [DRIVER_PKG]: JSON.stringify({ version: UIAUTOMATOR2_VERSION }) } });
  const r = installAppium(f.deps);
  assert.deepEqual([r.ok, r.changed, f.calls.length], [true, false, 0]);
  assert.equal(appiumStatus(f.deps).installed, true);
});

test('版が違えば入れ直す（Appium だけ古いならドライバはそのまま）', () => {
  const f = fake({ files: { [APPIUM_PKG]: JSON.stringify({ version: '3.0.0' }), [DRIVER_PKG]: JSON.stringify({ version: UIAUTOMATOR2_VERSION }) } });
  assert.equal(appiumStatus(f.deps).installed, false);
  installAppium(f.deps);
  assert.deepEqual(f.calls.map((c) => c.file), ['npm']);
});

test('ドライバが別の版なら外してから入れる', () => {
  const f = fake({ files: { [APPIUM_PKG]: JSON.stringify({ version: APPIUM_VERSION }), [DRIVER_PKG]: JSON.stringify({ version: '8.0.0' }) } });
  const r = installAppium(f.deps);
  assert.equal(r.ok, true);
  assert.deepEqual(f.calls.map((c) => c.args.slice(1, 3).join(' ')), ['driver uninstall', 'driver install']);
  assert.equal(r.status.uiautomator2, UIAUTOMATOR2_VERSION);
});

test('npm が失敗したら理由を返し、ドライバは入れに行かない', () => {
  const f = fake({ fail: ['npm'] });
  const r = installAppium(f.deps);
  assert.equal(r.ok, false);
  assert.match(r.error, /npm install/);
  assert.equal(f.calls.length, 1);
});

test('置き場に書けなくても、失敗の結果で返す（--json で読める）', () => {
  const f = fake();
  const r = installAppium({ ...f.deps, writeText: () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); } });
  assert.equal(r.ok, false);
  assert.match(r.error, /EACCES/);
  assert.equal(f.calls.length, 0);
});

test('Windows の npm は npm.cmd', () => {
  const f = fake({ fail: ['npm.cmd'] });
  installAppium({ ...f.deps, platform: 'win32' });
  assert.equal(f.calls[0].file, 'npm.cmd');
});
