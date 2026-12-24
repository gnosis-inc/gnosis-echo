import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Project } from '@gnosis-echo/core';
const exec = promisify(execFile);
const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));

test('files place・ref save・inbox check: 画面と同じく、名前どおりに置く・参照を丸ごと置き換える・形の違いで止める', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-place-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = new Project(root);
  project.writeConfig({ name: 'place test', baseUrl: 'http://localhost:3000', accounts: [] });
  const cli = (...args) => exec(process.execPath, [bin, '--project', root, ...args], { env: { ...process.env, GNOSIS_ECHO_LANG: 'ja' } });
  const src = path.join(root, 'src.pdf');
  fs.writeFileSync(src, 'pdf-1');
  assert.match((await cli('files', 'place', 'forms/a.pdf', src)).stdout, /置きました: files\/forms\/a\.pdf/);
  assert.equal(fs.readFileSync(path.join(project.filesDir, 'forms', 'a.pdf'), 'utf8'), 'pdf-1');
  fs.writeFileSync(src, 'pdf-2');
  await cli('files', 'place', 'forms/a.pdf', src);
  assert.equal(fs.readFileSync(path.join(project.filesDir, 'forms', 'a.pdf'), 'utf8'), 'pdf-2');
  await assert.rejects(cli('files', 'place', '../out.pdf', src), (e) => e.code === 2 && /files\/ の外/.test(e.stderr));
  await assert.rejects(cli('files', 'place', 'b.pdf', path.join(root, 'none.pdf')), (e) => e.code === 2);
  assert.deepEqual(JSON.parse((await cli('files', 'place', 'c.pdf', src, '--json')).stdout), { ok: true, path: 'files/c.pdf' });
  // files/ の中のリンクをたどって外を上書きしない（フォルダのリンク・置き先のリンク）
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-place-out-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'keep');
  fs.symlinkSync(outside, path.join(project.filesDir, 'linked'), 'dir');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(project.filesDir, 'link.txt'));
  await assert.rejects(cli('files', 'place', 'linked/secret.txt', src), (e) => e.code === 2 && /files\/ の外/.test(e.stderr));
  await assert.rejects(cli('files', 'place', 'link.txt', src), (e) => e.code === 2 && /リンク/.test(e.stderr));
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'keep');
  await assert.rejects(cli('files', 'place', 'linked/new/x.txt', src), (e) => e.code === 2);
  assert.equal(fs.existsSync(path.join(outside, 'new')), false);

  const refs = [{ id: 'frontend', path: '../app' }, { id: 'spec', url: 'https://docs.example.test/spec' }];
  assert.match((await cli('ref', 'save', '--value', JSON.stringify(refs))).stdout, /参照を 2 件保存しました/);
  assert.deepEqual(project.readProjectConfig().references.map((r) => r.id), ['frontend', 'spec']);
  await assert.rejects(cli('ref', 'save', '--value', '[{"path":"x"}]'), (e) => e.code === 2 && /形が違います/.test(e.stderr));
  await assert.rejects(cli('ref', 'save', '--value', '{oops'), (e) => e.code === 2);
  assert.deepEqual(project.readProjectConfig().references.map((r) => r.id), ['frontend', 'spec']);

  await assert.rejects(cli('inbox', 'check', 'org_x', 'yahoo'), (e) => e.code === 2);
});
