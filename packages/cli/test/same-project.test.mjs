// 同じテスト先の見分け（#1105）: 同じリポジトリの別の worktree の同じ位置は同じテスト先
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sameProject } from '../dist/same-project.js';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });

test('置き場が同じ・worktree の同じ位置・別の位置・別のリポジトリ', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'same-project-'));
  try {
    const main = path.join(tmp, 'main');
    fs.mkdirSync(path.join(main, 'echo-test', 'site'), { recursive: true });
    fs.mkdirSync(path.join(main, 'echo-test', 'desktop'), { recursive: true });
    fs.writeFileSync(path.join(main, 'echo-test', 'site', 'project.yaml'), 'name: site\n');
    fs.writeFileSync(path.join(main, 'echo-test', 'desktop', 'project.yaml'), 'name: desktop\n');
    git(main, 'init', '-q');
    git(main, 'add', '.');
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init');
    const wt = path.join(tmp, 'wt');
    git(main, 'worktree', 'add', '-q', wt);
    const other = path.join(tmp, 'other');
    fs.mkdirSync(path.join(other, 'echo-test', 'site'), { recursive: true });
    git(other, 'init', '-q');

    assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(main, 'echo-test', 'site')), 'same');
    assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(wt, 'echo-test', 'site')), 'worktree');
    assert.equal(sameProject(main, wt), 'worktree');
    assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(wt, 'echo-test', 'desktop')), false);
    assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(other, 'echo-test', 'site')), false);
    assert.equal(sameProject(path.join(tmp, 'nope'), path.join(main, 'echo-test', 'site')), false);

    // 判断の決まり（prompts/）の中身が違えば同じテスト先でも頼まない。同じ中身に戻せばまた頼める
    const wtPrompts = path.join(wt, 'echo-test', 'site', 'prompts');
    fs.mkdirSync(wtPrompts, { recursive: true });
    fs.writeFileSync(path.join(wtPrompts, 'check.md'), '厳しく見る\n');
    assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(wt, 'echo-test', 'site')), 'prompts-differ');
    fs.mkdirSync(path.join(main, 'echo-test', 'site', 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(main, 'echo-test', 'site', 'prompts', 'check.md'), '厳しく見る\n');
    assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(wt, 'echo-test', 'site')), 'worktree');

    // リンクの決まり: アプリはリンク先を読むので、指紋もリンク先の中身で比べる（#1108 のレビュー）
    if (process.platform !== 'win32') {
      const shared = path.join(tmp, 'shared');
      fs.mkdirSync(shared);
      fs.writeFileSync(path.join(shared, 'a.md'), '決まり A\n');
      fs.writeFileSync(path.join(shared, 'b.md'), '決まり B\n');
      const mainTask = path.join(main, 'echo-test', 'site', 'prompts', 'task.md');
      const wtTask = path.join(wtPrompts, 'task.md');
      // 片方だけリンクがある
      fs.symlinkSync(path.join(shared, 'a.md'), wtTask);
      assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(wt, 'echo-test', 'site')), 'prompts-differ');
      // 両方リンクで、リンク先の中身が違う
      fs.symlinkSync(path.join(shared, 'b.md'), mainTask);
      assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(wt, 'echo-test', 'site')), 'prompts-differ');
      // リンク先の中身が同じなら同じ
      fs.writeFileSync(path.join(shared, 'b.md'), '決まり A\n');
      assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(wt, 'echo-test', 'site')), 'worktree');
      // 切れたリンクは片方だけなら違う
      fs.rmSync(path.join(shared, 'a.md'));
      assert.equal(sameProject(path.join(main, 'echo-test', 'site'), path.join(wt, 'echo-test', 'site')), 'prompts-differ');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
