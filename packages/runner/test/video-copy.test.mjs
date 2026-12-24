import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keepVideo } from '../dist/drivers/graph.js';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-video-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const raw = path.join(dir, 'page.webm');
  fs.writeFileSync(raw, 'webm');
  return { dir, raw, dest: path.join(dir, 'video-default.webm') };
}

const busy = (code) => () => {
  throw Object.assign(new Error(code), { code });
};

test('録画は動かせればそのまま動かす', async (t) => {
  const { raw, dest } = setup(t);
  assert.deepEqual(await keepVideo(raw, dest), { file: dest, partial: false });
  assert.equal(fs.readFileSync(dest, 'utf8'), 'webm');
});

test('掴まれていればやり直し、放されたら動かす', async (t) => {
  const { raw, dest } = setup(t);
  let calls = 0;
  const rename = (a, b) => (++calls < 3 ? busy('EBUSY')() : fs.renameSync(a, b));
  assert.deepEqual(await keepVideo(raw, dest, { waitMs: 1, rename }), { file: dest, partial: false });
  assert.equal(calls, 3);
});

test('掴まれたままなら .partial.webm に写して残す（元は消さない）', async (t) => {
  const { dir, raw, dest } = setup(t);
  const kept = await keepVideo(raw, dest, { tries: 2, waitMs: 1, rename: busy('EPERM') });
  assert.deepEqual(kept, { file: path.join(dir, 'video-default.partial.webm'), partial: true });
  assert.equal(fs.readFileSync(kept.file, 'utf8'), 'webm');
  assert.equal(fs.existsSync(raw), true);
  assert.equal(fs.existsSync(dest), false);
});

test('掴まれた以外の失敗はそのまま返し、写しを残さない', async (t) => {
  const { dir, dest } = setup(t);
  await assert.rejects(keepVideo(path.join(dir, 'nothing.webm'), dest), { code: 'ENOENT' });
  await assert.rejects(keepVideo(path.join(dir, 'nothing.webm'), dest, { tries: 1, rename: busy('EBUSY') }), { code: 'EBUSY' });
  assert.deepEqual(fs.readdirSync(dir), ['page.webm']);
});
