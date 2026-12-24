// 参照が読める範囲（#1368）: リポジトリの外は人が許可するまで読めない・リンクで外へ出ない・鍵の置き場は読まない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 許可の置き場（~/.gnosis-echo/ref-allowed.json）を手元から切り離す。読み込む前に HOME を替える
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-home-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
const { Project, REPO_REF_ID, allowRefDir, listReferences, refAllowFile, searchReferences, showReference } = await import('../dist/index.js');

/** リポジトリの外に「対象」と「秘密」を置き、リポジトリの中にテスト先を作る */
function setup(references) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bounds-'));
  const outside = path.join(base, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'app.ts'), 'export const needle = 1;\n');
  const secret = path.join(base, 'secret');
  fs.mkdirSync(secret);
  fs.writeFileSync(path.join(secret, 'id_rsa'), 'needle PRIVATE KEY\n');
  const repo = path.join(base, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(repo, 'src/main.ts'), 'const needle = 2;\n');
  const proj = path.join(repo, 'echo');
  fs.mkdirSync(path.join(proj, 'cases'), { recursive: true });
  const refs = references({ base, outside, secret, repo })
    .map((r) => `  - id: ${r.id}\n    path: ${r.path}\n`)
    .join('');
  fs.writeFileSync(path.join(proj, 'project.yaml'), `name: app\nbaseUrl: https://example.test/\n${refs ? `references:\n${refs}` : ''}`);
  return { base, outside, secret, repo, project: new Project(proj) };
}

test('リポジトリの中の参照は許可なしで読める', () => {
  const { project } = setup(() => [{ id: 'src', path: '../src' }]);
  const src = listReferences(project).find((r) => r.ref.id === 'src');
  assert.equal(src.available, true);
  assert.equal(src.blocked, undefined);
  assert.equal(showReference(project, 'src', 'main.ts').kind, 'file');
});

test('リポジトリの外の参照は、人が許可するまで読めない', () => {
  const { project, outside } = setup(({ outside }) => [{ id: 'out', path: outside }]);
  const out = listReferences(project).find((r) => r.ref.id === 'out');
  assert.equal(out.available, false);
  assert.equal(out.blocked, 'needs-allow');
  assert.throws(() => showReference(project, 'out', 'app.ts'), /許可/);
  const r = searchReferences(project, 'needle');
  assert.ok(!r.matches.some((m) => m.ref === 'out'), '検索にも出さない');
  assert.ok(r.unavailable.some((u) => u.id === 'out' && /許可/.test(u.reason)));
  // 許可は PC の置き場に残り、テスト先のフォルダには書かない
  allowRefDir(outside);
  assert.ok(fs.existsSync(refAllowFile()));
  assert.ok(refAllowFile().startsWith(home));
  assert.equal(listReferences(project).find((x) => x.ref.id === 'out').available, true);
  assert.equal(showReference(project, 'out', 'app.ts').kind, 'file');
});

test('ホームやディスクの全体を指す参照は、許可していても読めない', () => {
  const { project } = setup(() => [
    { id: 'root', path: '/' },
    { id: 'home', path: home },
  ]);
  const refs = listReferences(project);
  for (const id of ['root', 'home']) {
    const e = refs.find((r) => r.ref.id === id);
    assert.equal(e.available, false, id);
    assert.equal(e.blocked, 'too-broad', id);
    assert.throws(() => showReference(project, id), /全体/);
  }
});

test('参照の中のリンクから外のファイルは読めない', () => {
  const { project, repo, secret } = setup(() => []);
  fs.symlinkSync(secret, path.join(repo, 'src/link'));
  fs.symlinkSync(path.join(secret, 'id_rsa'), path.join(repo, 'src/key.txt'));
  assert.throws(() => showReference(project, REPO_REF_ID, 'src/key.txt'), /外側/);
  assert.throws(() => showReference(project, REPO_REF_ID, 'src/link'), /外側/);
  const r = searchReferences(project, 'needle');
  assert.ok(r.matches.some((m) => m.file === 'src/main.ts'));
  assert.ok(!r.matches.some((m) => /PRIVATE/.test(m.text)), 'リンクは辿らない');
});

test('鍵や認証情報の置き場は、リポジトリの中でも読まない', () => {
  const { project, repo } = setup(() => []);
  fs.mkdirSync(path.join(repo, '.ssh'));
  fs.writeFileSync(path.join(repo, '.ssh/config'), 'needle Host\n');
  fs.writeFileSync(path.join(repo, 'server.pem'), 'needle CERT\n');
  fs.writeFileSync(path.join(repo, '.npmrc'), '//registry/:_authToken=needle\n');
  for (const p of ['.ssh/config', '.ssh', 'server.pem', '.npmrc']) {
    assert.throws(() => showReference(project, REPO_REF_ID, p), /鍵や認証情報/, p);
  }
  const r = searchReferences(project, 'needle');
  assert.deepEqual(r.matches.map((m) => m.file).sort(), ['src/main.ts']);
  const dir = showReference(project, REPO_REF_ID);
  assert.ok(!dir.entries.some((e) => ['.ssh', 'server.pem', '.npmrc'].includes(e.name)), '一覧にも出さない');
});

test('鍵の置き場そのものを指す参照は、許可していても読めない', () => {
  const sshDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-ssh-')), '.ssh');
  fs.mkdirSync(sshDir);
  const { project } = setup(() => [{ id: 'ssh', path: sshDir }]);
  allowRefDir(sshDir);
  const e = listReferences(project).find((r) => r.ref.id === 'ssh');
  assert.equal(e.blocked, 'secret');
  assert.equal(e.available, false);
});

test('参照の中のリンクで、秘密の名前を言い換えて読ませない', () => {
  const { project, repo } = setup(() => []);
  fs.writeFileSync(path.join(repo, '.env'), 'needle=SECRET\n');
  fs.mkdirSync(path.join(repo, 'docs'));
  fs.symlinkSync('../.env', path.join(repo, 'docs/config.txt'));
  assert.throws(() => showReference(project, REPO_REF_ID, 'docs/config.txt'), /鍵や認証情報/);
});

test('ホーム・ディスクの全体や鍵の置き場は、許可として覚えない（その下が全部許可になるため）', () => {
  assert.equal(allowRefDir(home), null);
  assert.equal(allowRefDir('/'), null);
  const sshDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-ssh2-')), '.ssh');
  fs.mkdirSync(sshDir);
  assert.equal(allowRefDir(sshDir), null);
  // 手で書き足されても使わない
  fs.mkdirSync(path.dirname(refAllowFile()), { recursive: true });
  fs.writeFileSync(refAllowFile(), JSON.stringify({ dirs: ['/', home] }));
  const { project, outside } = setup(({ outside }) => [{ id: 'out', path: outside }]);
  assert.equal(listReferences(project).find((r) => r.ref.id === 'out').blocked, 'needs-allow');
  void outside;
});
