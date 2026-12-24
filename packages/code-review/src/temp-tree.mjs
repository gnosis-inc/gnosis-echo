// レビューが PR / MR の中身を置く一時フォルダー。
// git worktree にすると、Orca など worktree を並べる道具に「知らない作業場所」として出て、
// 中断（Ctrl+C・落ちた）で残ったものがたまる。中身は一時の索引から一時フォルダーに書き出す（git には何も登録しない）。
// git が要る所（変更量のコマンド）だけ worktree を使い、終わり方によらず remove --force と prune で消す。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** レビューが作る一時フォルダーの接頭辞（前の版が worktree で作ったものも含む） */
export const TEMP_PREFIXES = ['gnosis-echo-review-', 'echo-code-review-', 'echo-review-size-'];
/** これより古い残りだけを掃除する（並行して回っている別のレビューの作業場所は消さない） */
export const STALE_MS = 3 * 60 * 60 * 1000;

const live = new Map(); // 一時フォルダー → 片付け
const SIGNALS = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };
const handlers = {};

function cleanupAll() {
  for (const fn of [...live.values()]) fn();
}

function watch() {
  if (process.listeners('exit').includes(cleanupAll)) return;
  process.on('exit', cleanupAll);
  for (const [sig, num] of Object.entries(SIGNALS)) {
    // 先に合図を待っている処理（受け手の止め方など）があれば、終わり方はそちらに任せる
    const others = process.listenerCount(sig) > 0;
    handlers[sig] = () => {
      delete handlers[sig];
      cleanupAll();
      // 他にこの合図を待つ処理が無ければ、既定どおり終わる
      if (!others && process.listenerCount(sig) === 0) process.exit(128 + num);
    };
    process.once(sig, handlers[sig]);
  }
}

function unwatch() {
  if (live.size) return;
  process.off('exit', cleanupAll);
  for (const [sig, fn] of Object.entries(handlers)) {
    process.off(sig, fn);
    delete handlers[sig];
  }
}

/** 片付けを登録する。返す関数は何度呼んでもよい（成功・失敗・中断のどれでも 1 回だけ消す） */
function track(tree, remove) {
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    live.delete(tree);
    try { remove(); } catch { /* 消せなくても次の実行の掃除で拾う */ }
    rmSync(tree, { recursive: true, force: true });
    unwatch();
  };
  live.set(tree, cleanup);
  watch();
  return cleanup;
}

/**
 * rev の中身を一時フォルダーに書き出す（worktree を作らない）。{ tree, cleanup }
 * 一時の索引（GIT_INDEX_FILE）に読んでから checkout-index で書き出す。git archive は PR の中の .gitattributes の
 * export-ignore・export-subst に従うので、PR の作者がファイルを担当から隠したり中身を書き換えたりできてしまう。
 * checkout-index は worktree の checkout と同じ書き出し方で、フックも動かさない
 */
export function extractTree({ root, rev, prefix, run = execFileSync, tmp = os.tmpdir() }) {
  const tree = mkdtempSync(path.join(tmp, prefix));
  const index = mkdtempSync(path.join(tmp, `${prefix}index-`));
  const cleanup = track(tree, () => rmSync(index, { recursive: true, force: true }));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(index, 'index') };
    const git = (...argv) => run('git', ['-c', 'core.hooksPath=/dev/null', ...argv], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    git('read-tree', rev);
    // 接頭辞はそのまま各ファイルの名前の前に付くので、区切りは / にそろえて最後に / を付ける（Windows でも git は / を受け取る）
    git('checkout-index', '-a', '-f', `--prefix=${tree.replaceAll('\\', '/')}/`);
  } catch (e) {
    cleanup();
    throw e;
  }
  rmSync(index, { recursive: true, force: true });
  return { tree, cleanup };
}

/** git が要るときだけの一時 worktree。cleanup で remove --force と prune をする。{ tree, cleanup } */
export function addTempWorktree({ root, rev, prefix, run = execFileSync, tmp = os.tmpdir() }) {
  const tree = mkdtempSync(path.join(tmp, prefix));
  const git = (...argv) => run('git', ['-c', 'core.hooksPath=/dev/null', ...argv], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let attached = false;
  const cleanup = track(tree, () => {
    try { if (attached) git('worktree', 'remove', '--force', tree); }
    finally { git('worktree', 'prune'); }
  });
  try {
    git('worktree', 'add', '-q', '--detach', tree, rev);
    attached = true;
  } catch (e) {
    cleanup();
    throw e;
  }
  return { tree, cleanup };
}

/** git worktree list --porcelain の worktree の場所 */
export function worktreePaths(porcelain) {
  return porcelain.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length));
}

/** 消してよい残りか: 一時フォルダーの直下で、レビューの接頭辞で、十分に古い（無いものは古いとみなす） */
export function isStaleReviewTree(dir, { tmp = os.tmpdir(), now = Date.now(), mtime = (p) => statSync(p).mtimeMs } = {}) {
  // macOS の /var と /private/var、Windows の短い名前（RUNNER~1）をそろえて比べる
  const real = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
  if (real(path.dirname(dir)) !== real(tmp)) return false;
  if (!TEMP_PREFIXES.some((p) => path.basename(dir).startsWith(p))) return false;
  let at;
  try { at = mtime(dir); } catch { return true; }
  return now - at > STALE_MS;
}

/**
 * 前の実行で残ったレビューの worktree を消す（実行の始めに呼ぶ）。
 * 中断や前の版の残り（$TMPDIR/gnosis-echo-review-* など）だけを対象にし、オーナーや他のエージェントの worktree には触らない
 */
export function sweepStaleReviewTrees({ root, run = execFileSync, tmp = os.tmpdir(), now = Date.now(), mtime } = {}) {
  const git = (...argv) => run('git', argv, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const removed = [];
  try {
    git('worktree', 'prune');
    for (const dir of worktreePaths(String(git('worktree', 'list', '--porcelain')))) {
      if (!isStaleReviewTree(dir, { tmp, now, mtime })) continue;
      try {
        git('worktree', 'remove', '--force', dir);
        removed.push(dir);
      } catch { /* 消せないものは残す（次の回にもう一度） */ }
    }
    if (removed.length) git('worktree', 'prune');
  } catch { /* git が使えない場所では何もしない */ }
  return removed;
}

/**
 * 作業フォルダーの中のファイル（/ 区切りの相対パス）。git のリポジトリなら git が追うファイル、
 * extractTree で書き出したフォルダー（git のリポジトリではない）なら中のふつうのファイル全部（リンクはたどらない）。
 * except は数えないファイル名（レビューが置く差分の全文など。前の worktree でも git が追わないので一覧に無かった）
 */
export function listTreeFiles(dir, { except = [] } = {}) {
  try {
    // 上のフォルダーのリポジトリを見つけてそのファイルを出さないよう、探すのは dir の中だけにする
    const out = execFileSync('git', ['ls-files', '--cached', '-z'], { cwd: dir, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(dir)) } });
    return out.split('\0').filter(Boolean);
  } catch { /* git のリポジトリではない */ }
  const files = [];
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile() && !except.includes(name)) files.push(name);
    }
  };
  walk('');
  return files.sort();
}
