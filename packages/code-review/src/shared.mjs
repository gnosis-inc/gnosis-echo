// コードレビューの結果を git の ref（refs/echo/reviews）で共有する。別の PC・チームの echo も fetch して同じ結果を読む。
// ref の木は <変更の鍵>/<版>.json。書くときは一時的な index で木を作って commit し、push する。押し負けたら取り直して積み直す。
// push・fetch では git のフックを動かさない（作業中のリポジトリの .githooks を、結果を残すたびに走らせない）。
// 読んだものは results.mjs の validRecord で形を確かめ、source: 'shared' を付けて渡す（push できる人なら誰でも書けるので、画面は「別の PC の結果」と出す）。
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyOf, validRecord } from './results.mjs';
import { parseConfig } from './config.mjs';

export const SHARED_REF = 'refs/echo/reviews';
const MAX_BYTES = 1_000_000;
const RETRIES = 4;
const IDENTITY = { GIT_AUTHOR_NAME: 'gnosis-echo', GIT_AUTHOR_EMAIL: 'noreply@gnosis-echo.com', GIT_COMMITTER_NAME: 'gnosis-echo', GIT_COMMITTER_EMAIL: 'noreply@gnosis-echo.com' };
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

/** レビューが読み書きする remote（gitlab があればそれ、無ければ origin。repositoryFor と同じ選び方で、書く先と読む先をそろえる） */
export function reviewRemote(root, run = execFileSync) {
  const remotes = run('git', ['remote'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split(/\s+/);
  return remotes.includes('gitlab') ? 'gitlab' : 'origin';
}

/** そのリポジトリが結果を共有する設定か（作業フォルダの docs/review/config.yaml の shareResults: true）。読めなければ false */
export function sharesResults(root) {
  try {
    return parseConfig(fs.readFileSync(path.join(root, 'docs/review/config.yaml'), 'utf8')).shareResults === true;
  } catch {
    return false;
  }
}

// 裏での取得が認証の画面や入力待ちで止まらないように（取れなければ失敗にする）
const QUIET = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

const gitIn = (root, run) => (args, opts = {}) => run('git', args, { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts }).trim();

/** 共有の ref を取ってくる。まだ誰も書いていない（ref が無い）なら false */
export function fetchShared(root, { remote = reviewRemote(root), run = execFileSync } = {}) {
  const git = gitIn(root, run);
  try {
    git([...NO_HOOKS, 'fetch', '-q', '--no-tags', '--', remote, `+${SHARED_REF}:${SHARED_REF}`], { env: QUIET, timeout: 30_000 });
    return true;
  } catch (e) {
    if (/couldn't find remote ref|no such ref/i.test(String(e.stderr ?? e.message))) return false;
    throw e;
  }
}

/** fetchShared と同じことを、画面（Electron の main）を止めずに行う。失敗は投げずに false */
export function fetchSharedAsync(root, { remote, timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    try { remote ??= reviewRemote(root); } catch { resolve(false); return; }
    execFile('git', [...NO_HOOKS, 'fetch', '-q', '--no-tags', '--', remote, `+${SHARED_REF}:${SHARED_REF}`], { cwd: root, timeout: timeoutMs, env: QUIET }, (e) => resolve(!e));
  });
}

const tip = (git) => {
  try { return git(['rev-parse', '-q', '--verify', `${SHARED_REF}^{commit}`]); } catch { return ''; }
};

/** 共有の ref に 1 件書いて push する。同じ変更・同じ版は上書き。push した commit を返す */
export function shareResult(root, record, { remote = reviewRemote(root), run = execFileSync } = {}) {
  if (!validRecord(record)) throw new Error('コードレビューの結果の形が正しくありません');
  const { source: _source, ...plain } = record; // 読んだときの印は残さない
  return writeShared(root, [{ file: `${dirOf(plain.url)}/${plain.head}.json`, body: `${JSON.stringify(plain)}\n` }], `review ${plain.url} ${plain.head.slice(0, 7)}`, { remote, run });
}

const dirOf = (url) => keyOf(url, '0'.repeat(40)).slice(0, 16);
const REPLY_MAX = 20_000;
const validReply = (r) => Boolean(r) && r.version === 1 && typeof r.url === 'string' && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at))
  && typeof r.author === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(r.author) && typeof r.body === 'string' && r.body.length <= REPLY_MAX;

/**
 * 作り手の返事（必ず直すものへの「直した・直さない＋理由」）を共有の ref に足す（<変更の鍵>/replies/<時刻>-<乱数>.json、追記のみ）。
 * author は返事を書いた forge のアカウント（読む側は信頼する人の返事だけを使う）
 */
export function shareReply(root, { url, author, body, at = new Date().toISOString() }, { remote = reviewRemote(root), run = execFileSync } = {}) {
  const reply = { version: 1, url, at, author, body };
  if (!validReply(reply)) throw new Error('返事の形が正しくありません');
  const name = `${at.replace(/[^0-9TZ]/g, '')}-${crypto.randomBytes(4).toString('hex')}.json`;
  return writeShared(root, [{ file: `${dirOf(url)}/replies/${name}`, body: `${JSON.stringify(reply)}\n` }], `reply ${url}`, { remote, run });
}

/** 返事の指紋（status の説明に入れ、書き手を GitHub の status で確かめる） */
export function replyDigest(reply) {
  return crypto.createHash('sha256').update(JSON.stringify({ version: reply.version, url: reply.url, at: reply.at, author: reply.author, body: reply.body })).digest('hex').slice(0, 16);
}

/** 手元にある共有の ref から、その変更への返事を古い順に（fetch はしない） */
export function readReplies(root, url, { run = execFileSync } = {}) {
  const git = gitIn(root, run);
  if (!tip(git)) return [];
  const dir = `${dirOf(url)}/replies`;
  let names;
  try { names = git(['ls-tree', '--name-only', `${SHARED_REF}:${dir}`]).split('\n').filter(Boolean); } catch { return []; }
  return names.filter((n) => /^[0-9TZ]+-[0-9a-f]{8}\.json$/.test(n)).flatMap((n) => {
    try {
      const spec = `${SHARED_REF}:${dir}/${n}`;
      if (Number(git(['cat-file', '-s', spec])) > REPLY_MAX * 2) return [];
      const r = JSON.parse(git(['cat-file', 'blob', spec]));
      return validReply(r) && r.url === url ? [r] : [];
    } catch {
      return [];
    }
  }).sort((a, b) => a.at.localeCompare(b.at));
}

/** その変更の場所に、名前を決めた 1 つのファイルを置く（画面での確かめの記録など）。name は英数字と . - だけ */
export function shareFile(root, url, name, body, { remote = reviewRemote(root), run = execFileSync } = {}) {
  if (!/^[\w.-]{1,100}$/.test(name) || name.startsWith('.')) throw new Error('共有のファイルの名前が正しくありません');
  return writeShared(root, [{ file: `${dirOf(url)}/${name}`, body }], `${name} ${url}`, { remote, run });
}

const SHOT_FILE = /^shots\/[0-9a-f]{32}\.png$/;

/**
 * その変更の場所に、いくつかのファイルを 1 回の commit で置く（画面での確かめの記録と紙芝居のスクショ #1271）。
 * name は shareFile と同じ形か shots/<中身の sha256 の頭 32 桁>.png。body は文字か Buffer
 */
export function shareFiles(root, url, files, { remote = reviewRemote(root), run = execFileSync } = {}) {
  if (!files.length) throw new Error('共有するファイルがありません');
  for (const f of files) {
    const ok = SHOT_FILE.test(f.name) ? crypto.createHash('sha256').update(f.body).digest('hex').startsWith(f.name.slice(6, 38)) : /^[\w.-]{1,100}$/.test(f.name) && !f.name.startsWith('.');
    if (!ok) throw new Error('共有のファイルの名前が正しくありません');
  }
  const name = files.find((f) => !SHOT_FILE.test(f.name))?.name ?? files[0].name;
  return writeShared(root, files.map((f) => ({ file: `${dirOf(url)}/${f.name}`, body: f.body })), `${name} ${url}`, { remote, run });
}

/** shareFiles で置いたスクショを読む（fetch はしない）。中身が名前と合わない・無い・大きすぎれば null */
export function readShot(root, url, name, { run = execFileSync } = {}) {
  if (!/^[0-9a-f]{32}\.png$/.test(name)) return null;
  const git = gitIn(root, run);
  if (!tip(git)) return null;
  const spec = `${SHARED_REF}:${dirOf(url)}/shots/${name}`;
  try {
    if (Number(git(['cat-file', '-s', spec])) > 2 * MAX_BYTES) return null;
    const body = run('git', ['cat-file', 'blob', spec], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * MAX_BYTES });
    return crypto.createHash('sha256').update(body).digest('hex').startsWith(name.slice(0, 32)) ? body : null;
  } catch {
    return null;
  }
}

/** shareFile で置いたファイルを読む（fetch はしない）。無ければ・大きすぎれば null */
export function readFile(root, url, name, { run = execFileSync } = {}) {
  const git = gitIn(root, run);
  if (!tip(git) || !/^[\w.-]{1,100}$/.test(name)) return null;
  const spec = `${SHARED_REF}:${dirOf(url)}/${name}`;
  try {
    if (Number(git(['cat-file', '-s', spec])) > MAX_BYTES) return null;
    return git(['cat-file', 'blob', spec]);
  } catch {
    return null;
  }
}

/** 共有の ref の木にファイル（[{ file, body }]）を置いて 1 回で commit し、push する。押し負けたら取り直して積み直す */
function writeShared(root, entries, message, { remote, run }) {
  const git = gitIn(root, run);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-shared-'));
  try {
    for (let attempt = 1; ; attempt++) {
      fetchShared(root, { remote, run });
      const parent = tip(git);
      const env = { ...process.env, ...IDENTITY, GIT_INDEX_FILE: path.join(tmp, `index-${attempt}`) };
      if (parent) git(['read-tree', parent], { env });
      for (const { file, body } of entries) {
        const blob = git(['hash-object', '-w', '--stdin'], { input: body });
        git(['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { env });
      }
      const tree = git(['write-tree'], { env });
      if (parent && git(['rev-parse', `${parent}^{tree}`]) === tree) return parent; // 同じ中身はもう共有されている
      const commit = git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message], { env });
      try {
        git([...NO_HOOKS, 'push', '-q', '--', remote, `${commit}:${SHARED_REF}`], { env: QUIET });
        git(['update-ref', SHARED_REF, commit]);
        return commit;
      } catch (e) {
        // 他の人が先に書いた（押し負け）なら取り直して積み直す。それ以外の失敗（権限・ネットワーク）はそのまま投げる
        if (attempt >= RETRIES || !/rejected|non-fast-forward|fetch first|failed to update ref/i.test(String(e.stderr ?? e.message))) throw e;
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** 手元にある共有の ref から、その変更の結果を読む（fetch はしない）。head を渡せばその版だけ。新しい順 */
export function readShared(root, url, head, { run = execFileSync } = {}) {
  const git = gitIn(root, run);
  if (!tip(git)) return [];
  const dir = dirOf(url);
  let names;
  try { names = git(['ls-tree', '--name-only', `${SHARED_REF}:${dir}`]).split('\n').filter(Boolean); } catch { return []; }
  return names
    .filter((n) => /^[0-9a-f]{40}\.json$/.test(n) && (!head || n === `${head}.json`))
    .flatMap((n) => {
      try {
        const spec = `${SHARED_REF}:${dir}/${n}`;
        if (Number(git(['cat-file', '-s', spec])) > MAX_BYTES) return [];
        const r = JSON.parse(git(['cat-file', 'blob', spec]));
        return validRecord(r) && r.url === url && `${r.head}.json` === n ? [{ ...r, source: 'shared' }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}
