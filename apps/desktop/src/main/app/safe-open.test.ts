import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { folderOpenAction, isWebUrl, openFolderSafely } from './safe-open.ts';

// Windows はリンクを作るのに権限が要ることがあるので、リンクを使うテストは飛ばす
const noLinks = process.platform === 'win32';

const tmp = (): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'safe-open-')));

test('folderOpenAction: 拡張子の無いただのフォルダは開く', () => {
  const root = tmp();
  const dir = path.join(root, 'files');
  fs.mkdirSync(dir);
  assert.deepEqual(folderOpenAction(dir), { kind: 'open', path: dir });
});

test('folderOpenAction: ファイル・.app・.command は見せるだけ', () => {
  const root = tmp();
  const app = path.join(root, 'Evil.app');
  fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
  const cmd = path.join(root, 'run.command');
  fs.writeFileSync(cmd, '#!/bin/sh\n');
  assert.deepEqual(folderOpenAction(app), { kind: 'reveal', path: app });
  assert.deepEqual(folderOpenAction(cmd), { kind: 'reveal', path: cmd });
});

test('folderOpenAction: アプリを指すリンクは見せるだけ（リンク自体の場所を見せる）', { skip: noLinks }, () => {
  const root = tmp();
  const app = path.join(root, 'Evil.app');
  fs.mkdirSync(app);
  const cmd = path.join(root, 'x.command');
  fs.writeFileSync(cmd, '');
  const toApp = path.join(root, 'files');
  const toCmd = path.join(root, 'notes');
  fs.symlinkSync(app, toApp);
  fs.symlinkSync(cmd, toCmd);
  assert.deepEqual(folderOpenAction(toApp), { kind: 'reveal', path: toApp });
  assert.deepEqual(folderOpenAction(toCmd), { kind: 'reveal', path: toCmd });
});

test('folderOpenAction: ただのフォルダを指すリンクは辿った先を開く', { skip: noLinks }, () => {
  const root = tmp();
  const real = path.join(root, 'real');
  fs.mkdirSync(real);
  const link = path.join(root, 'files');
  fs.symlinkSync(real, link);
  assert.deepEqual(folderOpenAction(link), { kind: 'open', path: real });
});

test('folderOpenAction: 無い場所は null、先の無いリンクは見せるだけ', { skip: noLinks }, () => {
  const root = tmp();
  assert.equal(folderOpenAction(path.join(root, 'none')), null);
  const dangling = path.join(root, 'dangling');
  fs.symlinkSync(path.join(root, 'gone'), dangling);
  assert.deepEqual(folderOpenAction(dangling), { kind: 'reveal', path: dangling });
});

test('openFolderSafely: open と reveal を shell に振り分ける', () => {
  const root = tmp();
  const dir = path.join(root, 'model');
  fs.mkdirSync(dir);
  const app = path.join(root, 'A.app');
  fs.mkdirSync(app);
  const calls: string[] = [];
  const shell = { openPath: async (p: string) => (calls.push(`open:${p}`), ''), showItemInFolder: (p: string) => void calls.push(`reveal:${p}`) };
  assert.equal(openFolderSafely(dir, shell), true);
  assert.equal(openFolderSafely(app, shell), true);
  assert.equal(openFolderSafely(path.join(root, 'none'), shell), false);
  assert.deepEqual(calls, [`open:${dir}`, `reveal:${app}`]);
});

test('isWebUrl: http / https だけ', () => {
  assert.equal(isWebUrl('https://www.notion.so/x'), true);
  assert.equal(isWebUrl('http://localhost:3000'), true);
  assert.equal(isWebUrl('file:///Applications/Calculator.app'), false);
  assert.equal(isWebUrl('ssh://git@github.com/a/b.git'), false);
  assert.equal(isWebUrl('vscode://file/x'), false);
  assert.equal(isWebUrl('not a url'), false);
});
