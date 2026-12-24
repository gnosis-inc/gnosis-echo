import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addTempWorktree, extractTree, isStaleReviewTree, STALE_MS, sweepStaleReviewTrees, worktreePaths } from '../src/temp-tree.mjs';

// Windows の git は checkout と同じく改行を CRLF にして書き出すので、改行をそろえて比べる
const read = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const MODULE = fileURLToPath(new URL('../src/temp-tree.mjs', import.meta.url));

function repo(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'echo-temp-tree-repo-'));
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'echo-temp-tree-tmp-'));
  t.after(() => {
    try { execFileSync('git', ['worktree', 'prune'], { cwd: root }); } catch { /* 消えていてよい */ }
    rmSync(root, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src/a.txt'), 'hello\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  const worktrees = () => worktreePaths(git('worktree', 'list', '--porcelain')).length - 1;
  return { root, tmp, git, worktrees };
}

test('PR の中身は worktree を作らずに展開し、cleanup で消える', (t) => {
  const { root, tmp, worktrees } = repo(t);
  const { tree, cleanup } = extractTree({ root, rev: 'HEAD', prefix: 'gnosis-echo-review-9-', tmp });
  assert.equal(read(path.join(tree, 'src/a.txt')), 'hello\n');
  assert.ok(!existsSync(path.join(tree, '.git')), 'git のリポジトリにしない');
  assert.equal(worktrees(), 0, 'worktree を登録しない');
  cleanup();
  cleanup(); // 何度呼んでもよい
  assert.ok(!existsSync(tree));
});

test('PR の中の .gitattributes で担当からファイルを隠したり書き換えたりできない', (t) => {
  const { root, tmp, git } = repo(t);
  writeFileSync(path.join(root, '.gitattributes'), 'src/hidden.txt export-ignore\nsrc/subst.txt export-subst\n');
  writeFileSync(path.join(root, 'src/hidden.txt'), 'secret change\n');
  writeFileSync(path.join(root, 'src/subst.txt'), '$Format:%H$\n');
  git('add', '.');
  git('commit', '-q', '-m', 'attrs');
  const { tree, cleanup } = extractTree({ root, rev: 'HEAD', prefix: 'gnosis-echo-review-9-', tmp });
  t.after(cleanup);
  assert.equal(read(path.join(tree, 'src/hidden.txt')), 'secret change\n');
  assert.equal(read(path.join(tree, 'src/subst.txt')), '$Format:%H$\n');
});

test('展開に失敗したら一時フォルダーを残さない', (t) => {
  const { root, tmp } = repo(t);
  assert.throws(() => extractTree({ root, rev: 'no-such-rev', prefix: 'gnosis-echo-review-9-', tmp }));
  assert.deepEqual(readdirSync(tmp), []);
});

test('git が要るときの worktree は remove --force と prune で消える（中の変更があっても）', (t) => {
  const { root, tmp, worktrees } = repo(t);
  const { tree, cleanup } = addTempWorktree({ root, rev: 'HEAD', prefix: 'echo-review-size-', tmp });
  assert.equal(worktrees(), 1);
  writeFileSync(path.join(tree, 'src/a.txt'), 'changed\n');
  cleanup();
  assert.ok(!existsSync(tree));
  assert.equal(worktrees(), 0);
});

test('Ctrl+C（SIGINT）で止めても一時フォルダーと worktree を消す', { skip: process.platform === 'win32' && 'Windows では SIGINT を送れない' }, async (t) => {
  const { root, tmp, worktrees } = repo(t);
  const script = `
    import { addTempWorktree, extractTree } from ${JSON.stringify(MODULE)};
    const a = extractTree({ root: ${JSON.stringify(root)}, rev: 'HEAD', prefix: 'gnosis-echo-review-1-', tmp: ${JSON.stringify(tmp)} });
    const b = addTempWorktree({ root: ${JSON.stringify(root)}, rev: 'HEAD', prefix: 'echo-review-size-', tmp: ${JSON.stringify(tmp)} });
    console.log('ready');
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => child.stdout.on('data', (d) => String(d).includes('ready') && resolve()));
  assert.equal(worktrees(), 1);
  assert.equal(readdirSync(tmp).length, 2);
  const code = await new Promise((resolve) => { child.on('exit', (c, s) => resolve(c ?? s)); child.kill('SIGINT'); });
  assert.equal(code, 130);
  assert.deepEqual(readdirSync(tmp), []);
  assert.equal(worktrees(), 0);
});

test('例外で落ちても（process.exit でも）消す', (t) => {
  const { root, tmp, worktrees } = repo(t);
  const script = `
    import { addTempWorktree, extractTree } from ${JSON.stringify(MODULE)};
    extractTree({ root: ${JSON.stringify(root)}, rev: 'HEAD', prefix: 'gnosis-echo-review-1-', tmp: ${JSON.stringify(tmp)} });
    addTempWorktree({ root: ${JSON.stringify(root)}, rev: 'HEAD', prefix: 'echo-review-size-', tmp: ${JSON.stringify(tmp)} });
    throw new Error('boom');
  `;
  assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' }));
  assert.deepEqual(readdirSync(tmp), []);
  assert.equal(worktrees(), 0);
});

test('前の実行の残り（古いレビューの worktree）だけを始めに掃除する', (t) => {
  const { root, tmp, git, worktrees } = repo(t);
  const add = (name) => { const dir = path.join(tmp, name); git('worktree', 'add', '-q', '--detach', dir, 'HEAD'); return dir; };
  const old = add('gnosis-echo-review-1286-abc');
  const fresh = add('gnosis-echo-review-1300-def'); // 並行して回っている別のレビュー
  const other = add('someone-elses-workspace'); // オーナーや他のエージェントの作業場所
  const past = (Date.now() - STALE_MS - 60_000) / 1000;
  utimesSync(old, past, past);
  utimesSync(other, past, past);
  const removed = sweepStaleReviewTrees({ root, tmp });
  assert.deepEqual(removed.map((p) => path.basename(p)), ['gnosis-echo-review-1286-abc']);
  assert.ok(!existsSync(old));
  assert.ok(existsSync(fresh) && existsSync(other));
  assert.equal(worktrees(), 2);
});

test('掃除の対象の見分け', () => {
  const tmp = os.tmpdir();
  const now = Date.now();
  const mtime = () => now - STALE_MS - 1;
  assert.equal(isStaleReviewTree(path.join(tmp, 'gnosis-echo-review-1-x'), { tmp, now, mtime }), true);
  assert.equal(isStaleReviewTree(path.join(tmp, 'echo-code-review-x'), { tmp, now, mtime }), true);
  assert.equal(isStaleReviewTree(path.join(tmp, 'gnosis-echo-review-1-x'), { tmp, now, mtime: () => now }), false, '新しいものは消さない');
  assert.equal(isStaleReviewTree(path.join(tmp, 'other-x'), { tmp, now, mtime }), false, '接頭辞が違えば消さない');
  assert.equal(isStaleReviewTree('/Users/me/orca/workspaces/gnosis-echo-review-1-x', { tmp, now, mtime }), false, '一時フォルダーの外は消さない');
  assert.equal(isStaleReviewTree(path.join(tmp, 'gnosis-echo-review-gone'), { tmp, now, mtime: () => { throw new Error('ENOENT'); } }), true, '消えたものは片付ける');
});

test('先に Ctrl+C を待つ処理（受け手）があれば、消すだけで終わり方はそちらに任せる', { skip: process.platform === 'win32' && 'Windows では SIGINT を送れない' }, async (t) => {
  const { root, tmp } = repo(t);
  const script = `
    import { extractTree } from ${JSON.stringify(MODULE)};
    import { readdirSync } from 'node:fs';
    process.once('SIGINT', () => setTimeout(() => { console.log('left ' + readdirSync(${JSON.stringify(tmp)}).length); process.exit(0); }, 50));
    extractTree({ root: ${JSON.stringify(root)}, rev: 'HEAD', prefix: 'gnosis-echo-review-1-', tmp: ${JSON.stringify(tmp)} });
    console.log('ready');
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  await new Promise((resolve) => child.stdout.on('data', (d) => { out += d; if (out.includes('ready')) resolve(); }));
  const code = await new Promise((resolve) => { child.on('exit', (c, s) => resolve(c ?? s)); child.kill('SIGINT'); });
  assert.equal(code, 0, '受け手の止め方で終わる');
  assert.match(out, /left 0/);
});
