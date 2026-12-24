import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addTempWorktree } from './temp-tree.mjs';

/** Only run the command from the trusted policy commit, never from the MR tree. */
export function runSizeCommand({ root, policy, base, head, run = execFileSync }) {
  const [command, ...args] = policy.config.sizeCommand;
  if (!command) return '';
  let allowed;
  try { allowed = run('git', ['config', '--local', '--no-includes', '--get', 'echoReview.sizeCommandCommit'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch { /* Remote policy never grants permission to execute local code. */ }
  if (!/^[a-f0-9]{40}$/.test(policy.policyHead ?? '') || allowed !== policy.policyHead) throw new Error(`変更量のコマンドの実行は未許可です。取り込み先の版 ${policy.policyHead} の config.yaml とコマンドの内容を確認し、実行する場合だけ git config --local echoReview.sizeCommandCommit ${policy.policyHead} で許可してください`);
  const home = mkdtempSync(path.join(os.tmpdir(), 'echo-review-size-home-'));
  const tmp = path.join(home, 'tmp');
  mkdirSync(tmp);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SystemRoot|WINDIR|PATHEXT|COMSPEC|LANG|LC_ALL|TZ)$/i.test(key)));
  Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp });
  // コマンドは比較元と比較先の版を git で読むので、ここだけは worktree が要る。終わり方によらず remove --force と prune で消す（temp-tree.mjs）
  let worktree = null;
  try {
    worktree = addTempWorktree({ root, rev: policy.policyHead, prefix: 'echo-review-size-', run });
    return run(command, [...args, base, head], { cwd: worktree.tree, env, encoding: 'utf8', timeout: 30_000, maxBuffer: 1_000_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch { throw new Error('変更量の表のコマンドに失敗しました'); }
  finally {
    worktree?.cleanup();
    rmSync(home, { recursive: true, force: true });
  }
}
