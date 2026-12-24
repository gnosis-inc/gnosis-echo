import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLocalTarget, writeLocalTarget, readLocalTargets } from '../dist/index.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-local-target-'));

test('上書き URL を置く・読む・消す（git 管理外は自分の _local）', () => {
  const root = tmp();
  assert.equal(readLocalTarget(root), null);
  writeLocalTarget(root, 'http://localhost:3000/');
  assert.equal(readLocalTarget(root), 'http://localhost:3000');
  assert.ok(fs.existsSync(path.join(root, '_local', 'targets.json')));
  writeLocalTarget(root, null);
  assert.equal(readLocalTarget(root), null);
  assert.deepEqual(readLocalTargets(root), {});
});

test('http(s) 以外は断る。別のフォルダの上書きは混ざらない', () => {
  const a = tmp();
  assert.throws(() => writeLocalTarget(a, 'localhost:3000'), /http/);
  writeLocalTarget(a, 'https://a.example.test');
  const b = tmp();
  assert.equal(readLocalTarget(b), null);
});
