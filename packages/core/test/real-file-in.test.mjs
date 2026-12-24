// files/ の中のファイルの実体（#1366）。upload の判定はリンクをたどった先で行う
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { realFileIn, readRealFile, WebUrl, isWebDestination } from '../dist/index.js';

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-real-file-')));
  const files = path.join(root, 'files');
  fs.mkdirSync(path.join(files, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(files, 'a.txt'), 'A');
  fs.writeFileSync(path.join(root, 'secret'), 'S');
  return { root, files };
}

test('realFileIn: files/ の中のふつうのファイルは実体のパス', () => {
  const { root, files } = setup();
  try {
    assert.deepEqual(realFileIn(files, 'a.txt'), { path: path.join(files, 'a.txt') });
    fs.symlinkSync(path.join(files, 'a.txt'), path.join(files, 'sub', 'b.txt'));
    assert.deepEqual(realFileIn(files, 'sub/b.txt'), { path: path.join(files, 'a.txt') });
    assert.equal(readRealFile(path.join(files, 'a.txt')).toString(), 'A');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('realFileIn: 外を指すもの・無いものは断る', () => {
  const { root, files } = setup();
  try {
    fs.symlinkSync(path.join(root, 'secret'), path.join(files, 'link'));
    fs.symlinkSync(root, path.join(files, 'up'));
    fs.symlinkSync(path.join(root, 'nothing'), path.join(files, 'broken'));
    assert.deepEqual(realFileIn(files, 'link'), { problem: 'outside' });
    assert.deepEqual(realFileIn(files, 'up/secret'), { problem: 'outside' });
    assert.deepEqual(realFileIn(files, '../secret'), { problem: 'outside' });
    assert.deepEqual(realFileIn(files, path.join(root, 'secret')), { problem: 'outside' });
    assert.deepEqual(realFileIn(files, 'broken'), { problem: 'missing' });
    assert.deepEqual(realFileIn(files, 'none.txt'), { problem: 'missing' });
    assert.deepEqual(realFileIn(files, 'sub'), { problem: 'missing' });
    // files/ 自体がリンク
    const other = path.join(root, 'p2');
    fs.mkdirSync(other);
    fs.symlinkSync(root, path.join(other, 'files'));
    assert.deepEqual(realFileIn(path.join(other, 'files'), 'secret'), { problem: 'outside' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('WebUrl / isWebDestination: http(s) だけ', () => {
  assert.ok(WebUrl.safeParse('https://example.com').success);
  assert.ok(WebUrl.safeParse('http://127.0.0.1:3000/x').success);
  assert.ok(!WebUrl.safeParse('file:///Users').success);
  assert.ok(!WebUrl.safeParse('data:text/html,x').success);
  assert.ok(isWebDestination('https://a.example/'));
  assert.ok(isWebDestination('about:blank'));
  assert.ok(!isWebDestination('file:///'));
  assert.ok(!isWebDestination('chrome://settings'));
});
