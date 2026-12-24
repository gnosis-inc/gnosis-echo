import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeRef, codeRefOfPath, headLines, keepCodeFile, resolveCodeRef, resolveUploadRef, runCode, sweepCodeRuns, CODE_RUN_TTL_MS } from './code-runs.ts';

const workerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'code-worker.ts');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-code-'));

test('CSV を作り、行数・容量が返り、code-runs/… で指せる', async () => {
  const base = tmp();
  const r = await runCode({
    base,
    workerPath,
    code: `
      const n = 1000, rows = ['id,name'];
      for (let i = 0; i < n; i++) rows.push(i + ',user' + (i % 300));
      echo.write('users.csv', rows.join('\\n') + '\\n');
      echo.write('orders.csv', 'id,user\\n');
      echo.write('orders.csv', '1,user1\\n2,user2');
      console.log('done', n);`,
  });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.files.map((f) => [f.name, f.lines]), [['users.csv', 1001], ['orders.csv', 3]]);
  assert.equal(r.files[0].bytes, fs.statSync(path.join(r.dir, 'users.csv')).size);
  assert.match(r.log, /done 1000/);
  const abs = resolveCodeRef(base, codeRef(r.id, 'users.csv'));
  assert.ok(abs);
  assert.equal(headLines(abs!, 2), 'id,name\n0,user0');
  assert.equal(resolveCodeRef(base, codeRef(r.id, '../x.csv')), null);
  assert.equal(resolveCodeRef(base, `code-runs/../../etc/hosts`), null);
  assert.equal(resolveCodeRef(base, '/etc/hosts'), null);
});

test('箱の中にファイル・ネット・process は無い', async () => {
  const base = tmp();
  const r = await runCode({ base, workerPath, code: `echo.write('x.txt', [typeof require, typeof process, typeof fetch, typeof XMLHttpRequest, typeof globalThis.std, typeof globalThis.os].join(','))` });
  assert.equal(r.error, undefined);
  assert.equal(fs.readFileSync(path.join(r.dir, 'x.txt'), 'utf8'), 'undefined,undefined,undefined,undefined,undefined,undefined');
});

test('時間切れ・出力の上限・ファイル名・コードのエラーは理由を返し、ファイルを残さない', async () => {
  const base = tmp();
  const slow = await runCode({ base, workerPath, code: `echo.write('a.txt','x'); for(;;){}`, timeMs: 1000 });
  assert.equal(slow.error?.reason, 'timeout');
  assert.equal(fs.existsSync(slow.dir), false);
  const big = await runCode({ base, workerPath, code: `for(let i=0;i<100;i++) echo.write('a.txt','x'.repeat(1000))`, limits: { outputBytes: 10_000 } });
  assert.equal(big.error?.reason, 'output');
  const name = await runCode({ base, workerPath, code: `echo.write('../a.txt','x')` });
  assert.equal(name.error?.reason, 'name');
  const caught = await runCode({ base, workerPath, code: `try { echo.write('/etc/a.txt','x') } catch {} ; echo.write('b.txt','y')` });
  assert.equal(caught.error?.reason, 'name', '握りつぶしても止まる');
  const thrown = await runCode({ base, workerPath, code: `null.x` });
  assert.equal(thrown.error?.reason, 'error');
  assert.match(thrown.error!.message, /TypeError/);
  const mem = await runCode({ base, workerPath, code: `const a=[]; for(;;) a.push('x'.repeat(1e6)+a.length)`, limits: { memoryBytes: 32 * 1024 * 1024 } });
  assert.equal(mem.error?.reason, 'memory');
});

test('期限を過ぎた置き場は掃除で消え、指せなくなる', async () => {
  const base = tmp();
  const r = await runCode({ base, workerPath, code: `echo.write('a.csv','x')` });
  const later = Date.now() + CODE_RUN_TTL_MS + 1000;
  assert.equal(resolveCodeRef(base, codeRef(r.id, 'a.csv'), later), null);
  assert.equal(sweepCodeRuns(base, later), 1);
  assert.equal(fs.existsSync(r.dir), false);
});

test('files/ に写す（もとからあるもの・リンクの先には書かない）', async () => {
  const base = tmp();
  const proj = tmp();
  const r = await runCode({ base, workerPath, code: `echo.write('a.csv','x'); echo.write('b.csv','y')` });
  assert.equal(keepCodeFile(proj, path.join(r.dir, 'a.csv'), 'a.csv'), 'echo-a.csv');
  assert.ok(fs.existsSync(path.join(proj, 'files', 'echo-a.csv')));
  assert.throws(() => keepCodeFile(proj, path.join(r.dir, 'a.csv'), 'a.csv'), /もうあります/);
  // 切れたリンク（先はテスト先の外）にも作らない
  const outside = path.join(tmp(), 'planted.csv');
  fs.symlinkSync(outside, path.join(proj, 'files', 'echo-b.csv'));
  assert.throws(() => keepCodeFile(proj, path.join(r.dir, 'b.csv'), 'b.csv'), /もうあります/);
  assert.equal(fs.existsSync(outside), false);
  // files/ 自体が外を指すリンク
  const proj2 = tmp();
  fs.symlinkSync(tmp(), path.join(proj2, 'files'));
  assert.throws(() => keepCodeFile(proj2, path.join(r.dir, 'a.csv'), 'a.csv'), /外を指している/);
});

test('上げられるのは code-runs/ と files/ の中だけ（外を指すリンクは拒む）', async () => {
  const base = tmp();
  const proj = tmp();
  const filesDir = path.join(proj, 'files');
  fs.mkdirSync(filesDir);
  fs.writeFileSync(path.join(filesDir, 'a.csv'), 'x');
  fs.writeFileSync(path.join(proj, 'secret.txt'), 's');
  fs.symlinkSync(path.join(proj, 'secret.txt'), path.join(filesDir, 'link.txt'));
  const r = await runCode({ base, workerPath, code: `echo.write('g.csv','x')` });
  const where = { codeBase: base, projectRoot: proj };
  assert.ok('path' in resolveUploadRef(codeRef(r.id, 'g.csv'), where));
  assert.ok('path' in resolveUploadRef('files/a.csv', where));
  assert.ok('path' in resolveUploadRef('a.csv', where));
  for (const bad of ['files/link.txt', '../secret.txt', '/etc/hosts', 'files/../secret.txt', codeRef(r.id, 'nope.csv')]) assert.ok('problem' in resolveUploadRef(bad, where), bad);
  assert.ok('problem' in resolveUploadRef('files/a.csv', { codeBase: base, projectRoot: null }));
  // files/ 自体が / などを指すリンクなら、その中は上げない
  const evil = tmp();
  fs.symlinkSync('/', path.join(evil, 'files'));
  assert.ok('problem' in resolveUploadRef('files/etc/hosts', { codeBase: base, projectRoot: evil }));
});

test('code-runs の中のパスは code-runs/… の名前に戻せる（外は null）', async () => {
  const base = tmp();
  const r = await runCode({ base, workerPath, code: `echo.write('a.csv','x')` });
  assert.equal(codeRefOfPath(base, path.join(r.dir, 'a.csv')), codeRef(r.id, 'a.csv'));
  assert.equal(codeRefOfPath(base, path.join(base, 'other.csv')), null);
  assert.equal(codeRefOfPath(base, '/etc/hosts'), null);
});
