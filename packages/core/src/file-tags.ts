import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { t } from './i18n';
import { ensureLocalIgnored, projectLocalDir } from './local-dir';
import { sessionKeys } from './branches';
import { appUserDataDir } from './identity';
import type { Project } from './workspace';

/**
 * テストで上げる大きいファイルを、git には名札（名前・大きさ・ハッシュ）だけ入れ、本体は別の置き場に置く。
 * 設計: Notion「結果の共有（echo-storage）の設計」の 2026-11-23 の追記。
 *
 * - 名札は `files/<名前>.dvc`。DVC の .dvc と同じ形（outs に md5・size・hash・path）なので、DVC を使う人は dvc pull でも取れる
 * - 本体は置き場の `files/md5/<先頭 2 文字>/<残り>`（DVC 3 の並び）。中身のハッシュが名前なので、上書きは起きない
 * - files/ の中の本体は git に入れない（名札と同じフォルダの .gitignore に `/<名前>` を足す。DVC と同じ）
 * - 置き場はこの PC の設定（アプリの保存領域の file-stores.json）か、project.yaml の fileStore（取るときだけ）。今はフォルダ（社内の共有フォルダ・
 *   同期されるドライブ）だけ。S3 互換・echo-storage は後の段
 * - 手元の本体を echo が置いた（取った・track した）ときの大きさ・時刻・md5 を _local/file-tags.json に覚える。
 *   人が差し替えた本体は上書きしない。echo が置いたままの古い版なら、名札が新しくなったときに取り直す
 *
 * 置き場の場所は project.yaml（他人が作ったリポジトリ）からも来るが、読むものはハッシュで確かめ、書くのは人が track したときだけ
 */

export const TAG_EXT = '.dvc';

export type FileTag = {
  /** files/ からの相対（/ 区切り）。本体の名前 */
  rel: string;
  md5: string;
  size: number;
};

const MD5 = /^[0-9a-f]{32}$/;

const toPosix = (p: string) => p.split(path.sep).join('/');
const isLink = (p: string) => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/** rel の名札のパス（files/ の外を指すなら null） */
export function fileTagPath(filesDir: string, rel: string): string | null {
  const base = path.resolve(filesDir);
  const abs = path.resolve(base, rel + TAG_EXT);
  return abs.startsWith(base + path.sep) ? abs : null;
}

/** 名札を読む。無い・形が違うなら null */
export function readFileTag(filesDir: string, rel: string): FileTag | null {
  const file = fileTagPath(filesDir, rel);
  if (!file || !fs.existsSync(file)) return null;
  try {
    const raw = YAML.parse(fs.readFileSync(file, 'utf8')) as { outs?: Array<{ md5?: unknown; size?: unknown; path?: unknown }> };
    const out = raw?.outs?.[0];
    // path は名札と同じフォルダの本体だけを指す（別の場所・別の名前を指す名札は読まない）
    if (!out || typeof out.md5 !== 'string' || !MD5.test(out.md5) || typeof out.size !== 'number' || out.path !== path.posix.basename(rel)) return null;
    return { rel: toPosix(path.relative(filesDir, path.resolve(filesDir, rel))), md5: out.md5, size: out.size };
  } catch {
    return null;
  }
}

/** files/ の中の名札すべて */
export function listFileTags(filesDir: string): FileTag[] {
  const out: FileTag[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && e.name.endsWith(TAG_EXT)) {
        const tag = readFileTag(filesDir, toPosix(path.relative(filesDir, abs)).slice(0, -TAG_EXT.length));
        if (tag) out.push(tag);
      }
    }
  };
  walk(filesDir);
  return out.sort((a, b) => a.rel.localeCompare(b.rel, 'ja'));
}

/** upload が使える（本体があるか、名札があって流す前に置き場から取れる） */
export function fileOrTagIn(filesDir: string, rel: string): boolean {
  const abs = path.resolve(filesDir, rel);
  return (abs.startsWith(path.resolve(filesDir) + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile()) || readFileTag(filesDir, rel) !== null;
}

function writeFileTag(filesDir: string, tag: FileTag): void {
  const file = fileTagPath(filesDir, tag.rel)!;
  if (isLink(file)) throw new Error(t('名札がリンクになっているので書きません: files/{rel}{ext}', { rel: tag.rel, ext: TAG_EXT }));
  fs.writeFileSync(file, YAML.stringify({ outs: [{ md5: tag.md5, size: tag.size, hash: 'md5', path: path.posix.basename(tag.rel) }] }), 'utf8');
}

/** 名札と同じフォルダの .gitignore に本体の行を足す（on）・外す（off）。.gitignore がリンクなら触らない */
function ignoreBody(filesDir: string, rel: string, on = true): void {
  const file = path.join(path.dirname(path.join(filesDir, rel)), '.gitignore');
  if (isLink(file)) return;
  // gitignore の型の文字（* ? [ ] \）と、先頭の ! # は \ で打ち消す（名前そのものだけに当たるように）
  const line = `/${path.basename(rel).replace(/[*?[\]\\]/g, '\\$&').replace(/^[!#]/, '\\$&')}`;
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = cur.split(/\r?\n/);
  if (on === lines.includes(line)) return;
  if (on) fs.writeFileSync(file, cur ? `${cur.replace(/\n*$/, '\n')}${line}\n` : `${line}\n`, 'utf8');
  else fs.writeFileSync(file, lines.filter((l) => l !== line).join('\n'), 'utf8');
}

/** abs が git の索引に入っているか（git 管理外・git が無いなら false） */
function gitTracks(abs: string): boolean {
  try {
    execFileSync('git', ['-C', path.dirname(abs), 'ls-files', '--error-unmatch', '--', path.basename(abs)], { stdio: 'ignore', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    return true;
  } catch {
    return false;
  }
}

export async function md5OfFile(abs: string): Promise<string> {
  const hash = crypto.createHash('md5');
  for await (const chunk of fs.createReadStream(abs)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

// ---- 手元の本体の覚え ----

type Seen = { size: number; mtimeMs: number; md5: string };

const seenFile = (project: Project) => projectLocalDir(project.root, 'file-tags.json');

/** 覚えの鍵。_local は worktree をまたいで 1 つなので、本体のある files/ の場所ごとに分ける */
const seenKey = (project: Project, rel: string) => `${path.resolve(project.filesDir)}\n${rel}`;

function readAllSeen(project: Project): Record<string, Seen> {
  try {
    return JSON.parse(fs.readFileSync(seenFile(project), 'utf8')) as Record<string, Seen>;
  } catch {
    return {};
  }
}

/** このテスト先（worktree）の覚え。鍵は files/ からの相対 */
function readSeen(project: Project): Record<string, Seen> {
  const prefix = seenKey(project, '');
  return Object.fromEntries(Object.entries(readAllSeen(project)).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
}

function remember(project: Project, rel: string, abs: string, md5: string | null): void {
  const all = readAllSeen(project);
  if (md5 === null) delete all[seenKey(project, rel)];
  else {
    const st = fs.statSync(abs);
    all[seenKey(project, rel)] = { size: st.size, mtimeMs: st.mtimeMs, md5 };
  }
  writeSeen(project, all);
}

function writeSeen(project: Project, all: Record<string, Seen>): void {
  const file = seenFile(project);
  // 取り込んだリポジトリが _local/ やこのファイルをリンクにしていても、リンク先は書き換えない（覚えは無くても動く）
  if (isLink(file) || isLink(path.dirname(file))) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ensureLocalIgnored(file);
  fs.writeFileSync(file, JSON.stringify(all), 'utf8');
}

// ---- 置き場 ----

/**
 * この PC で決めた置き場は、テスト先のフォルダではなくアプリの保存領域に置く（テスト先の _local/ は取り込んだリポジトリに
 * 入れられうるので、そこにある設定を「この人が選んだ写し先」と見なさない）。鍵はリポジトリ＋位置（worktree をまたいで同じ）
 */
const storesFile = () => path.join(appUserDataDir(), 'file-stores.json');

function readStores(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(storesFile(), 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

const expandHome = (where: string) => (where === '~' || where.startsWith('~/') ? path.join(os.homedir(), where.slice(1)) : where);

function localStore(project: Project): string | undefined {
  const v = readStores()[sessionKeys(project.root).key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/**
 * 置き場の場所（この PC の設定が先、無ければ project.yaml の fileStore）。決めていなければ null。
 * local: true なら、この PC で決めた置き場だけ（書き込むときはこちら。他人のリポジトリが写し先を決められないように）
 */
export function fileStoreOf(project: Project, opts: { local?: boolean } = {}): string | null {
  const where = localStore(project) ?? (opts.local ? undefined : project.readProjectConfig().fileStore);
  if (!where) return null;
  const expanded = expandHome(where);
  if (!path.isAbsolute(expanded)) throw new Error(t('ファイルの置き場はフォルダの絶対パスで書いてください'));
  return expanded;
}

/** この PC の置き場を決める（null で消す。project.yaml の fileStore に戻る） */
export function setLocalFileStore(project: Project, where: string | null): void {
  if (where !== null && !path.isAbsolute(expandHome(where))) throw new Error(t('ファイルの置き場はフォルダの絶対パスで書いてください'));
  const all = readStores();
  const key = sessionKeys(project.root).key;
  if (where === null) delete all[key];
  else all[key] = where;
  const file = storesFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(all, null, 2), 'utf8');
}

/** 置き場を開く。理由には場所を入れない（実行の記録に残り、共有されうるため。場所は files store で本人が見る） */
function requireStore(project: Project, opts: { local?: boolean } = {}): string {
  const store = fileStoreOf(project, opts);
  if (!store && opts.local && project.readProjectConfig().fileStore) {
    throw new Error(t('写す置き場は、この PC で決めてください（gnosis-echo files store <フォルダ>）。project.yaml の fileStore は取るときだけ使います'));
  }
  if (!store) throw new Error(t('ファイルの置き場が決まっていません（gnosis-echo files store <フォルダ>）'));
  if (!fs.existsSync(store) || !fs.statSync(store).isDirectory()) throw new Error(t('ファイルの置き場が開けません'));
  return store;
}

export const storeObject = (store: string, md5: string): string => path.join(store, 'files', 'md5', md5.slice(0, 2), md5.slice(2));

/**
 * files/ の rel を名札にする: 本体を置き場へ写し、名札を書き、本体を git から外す。本体は files/ に残す（そのまま流せる）。
 * 中身が変わったファイルをもう一度 track すると、名札が新しい中身を指す（古い本体は置き場に残る）。写した先の置き場を返す
 */
export async function trackFile(project: Project, rel: string): Promise<FileTag & { store: string }> {
  const abs = path.resolve(project.filesDir, rel);
  // 本体がリンクなら写さない（取り込んだリポジトリの files/ が手元の秘密を指していても、置き場へ出さない）
  if (!fileTagPath(project.filesDir, rel) || isLink(abs) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(t('ファイルが見つかりません: files/{path}', { path: rel }));
  }
  if (fs.realpathSync(abs) !== path.join(fs.realpathSync(project.root), 'files', path.relative(project.filesDir, abs))) {
    throw new Error(t('files/ の外を指すファイルは名札にできません: files/{path}', { path: rel }));
  }
  if (rel.endsWith(TAG_EXT)) throw new Error(t('名札（{ext}）は名札にできません', { ext: TAG_EXT }));
  if (fs.existsSync(fileTagPath(project.filesDir, rel)!) && !readFileTag(project.filesDir, rel)) {
    throw new Error(t('同じ名前のファイルがあります: files/{path}', { path: rel + TAG_EXT }));
  }
  // git に入っている本体は .gitignore では外れない（DVC と同じく断り、外し方を示す）
  if (gitTracks(abs)) {
    throw new Error(t('files/{path} は git に入っています。git rm --cached で git から外してから名札にしてください', { path: rel }));
  }
  const store = requireStore(project, { local: true });
  const md5 = await md5OfFile(abs);
  const tag: FileTag = { rel: toPosix(path.relative(project.filesDir, abs)), md5, size: fs.statSync(abs).size };
  const dest = storeObject(store, md5);
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.tmp`;
    try {
      fs.copyFileSync(abs, tmp);
      fs.renameSync(tmp, dest);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  writeFileTag(project.filesDir, tag);
  ignoreBody(project.filesDir, tag.rel);
  remember(project, tag.rel, abs, md5);
  return { ...tag, store };
}

/**
 * 名札を外す（本体も files/ から消す。置き場の本体は残す。ほかのブランチの名札が指しているかもしれない）。
 * remove で消し方を決める（アプリはゴミ箱へ。track の後に手直しした本体は、置き場にも git にも無いので戻せるように）
 */
export async function untrackFile(project: Project, rel: string, remove: (abs: string) => unknown = (abs) => fs.rmSync(abs)): Promise<void> {
  const tag = readFileTag(project.filesDir, rel);
  if (!tag) return;
  const body = path.join(project.filesDir, tag.rel);
  if (fs.existsSync(body)) await remove(body);
  await remove(fileTagPath(project.filesDir, tag.rel)!);
  ignoreBody(project.filesDir, tag.rel, false);
  remember(project, tag.rel, '', null);
}

/** 名札つきのファイルの名前を変える（名札・本体・.gitignore を一緒に動かす）。to は files/ からの相対 */
export function renameTaggedFile(project: Project, from: FileTag, to: string): void {
  const toTag = fileTagPath(project.filesDir, to);
  if (!toTag) throw new Error(t('files/ の外は指せません: {path}', { path: to }));
  // 名札として読めない .dvc（ふつうのファイル）も、本体を動かす前に衝突として断る
  if (fs.existsSync(path.join(project.filesDir, to)) || fs.lstatSync(toTag, { throwIfNoEntry: false })) {
    throw new Error(t('同じ名前のファイルがあります: files/{path}', { path: to }));
  }
  const body = path.join(project.filesDir, from.rel);
  if (fs.existsSync(body)) fs.renameSync(body, path.join(project.filesDir, to));
  writeFileTag(project.filesDir, { ...from, rel: to });
  fs.rmSync(fileTagPath(project.filesDir, from.rel)!);
  ignoreBody(project.filesDir, from.rel, false);
  ignoreBody(project.filesDir, to);
  // 覚えはそのまま移す（rename は大きさ・時刻を変えないので、手直し済みかどうかの見分けが残る）
  const all = readAllSeen(project);
  const seen = all[seenKey(project, from.rel)];
  delete all[seenKey(project, from.rel)];
  if (seen) all[seenKey(project, to)] = seen;
  writeSeen(project, all);
}

export type PullResult = {
  /** 置き場から取ったもの */
  pulled: string[];
  /** 取れなかったもの（理由つき） */
  failed: Array<{ rel: string; reason: string }>;
};

/**
 * 名札の本体を files/ に揃える。本体が無い・echo が置いた古い版のままなら置き場から取り、md5 を確かめてから置く。
 * 人が差し替えた（echo が置いたときと違い、名札とも違う）本体は上書きせず、理由つきで失敗にする。
 * 1 件ずつ取り、取れなかったものは理由を返す（投げない）。rels を渡せばそれだけ
 */
export async function pullFiles(project: Project, rels?: string[]): Promise<PullResult> {
  const want = new Set(rels);
  const tags = listFileTags(project.filesDir).filter((tag) => !rels || want.has(tag.rel));
  const result: PullResult = { pulled: [], failed: [] };
  if (tags.length === 0) return result;
  const seen = readSeen(project);
  let store: string | null = null;
  for (const tag of tags) {
    const dest = path.join(project.filesDir, tag.rel);
    try {
      if (fs.existsSync(dest)) {
        const st = fs.statSync(dest);
        const known = seen[tag.rel];
        // echo が置いたときから変わっていなければ、覚えた md5 を使う（毎回大きいファイルを読まない）
        const unchanged = known && known.size === st.size && known.mtimeMs === st.mtimeMs;
        const md5 = unchanged ? known.md5 : st.size === tag.size ? await md5OfFile(dest) : null;
        if (md5 === tag.md5) {
          if (!unchanged) remember(project, tag.rel, dest, md5);
          continue;
        }
        if (!unchanged) {
          result.failed.push({ rel: tag.rel, reason: t('手元のファイルが名札と違います（files track で名札を新しくするか、消してから取り直す）') });
          continue;
        }
        // echo が置いた古い版のまま。名札が新しくなったので取り直す
      }
      store ??= requireStore(project);
      const src = storeObject(store, tag.md5);
      if (!fs.existsSync(src)) {
        result.failed.push({ rel: tag.rel, reason: t('置き場にありません') });
        continue;
      }
      const tmp = `${dest}.${process.pid}.pull`;
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, tmp);
        if (fs.statSync(tmp).size !== tag.size || (await md5OfFile(tmp)) !== tag.md5) {
          result.failed.push({ rel: tag.rel, reason: t('置き場の中身が名札と違います') });
          continue;
        }
        fs.renameSync(tmp, dest);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
      ignoreBody(project.filesDir, tag.rel);
      remember(project, tag.rel, dest, tag.md5);
      result.pulled.push(tag.rel);
    } catch (e) {
      // fs の例外の文には絶対パスが入るので、echo の文（場所を入れない）か、種類の符号だけを返す
      const code = (e as NodeJS.ErrnoException).code;
      result.failed.push({ rel: tag.rel, reason: code ? t('ファイルを写せませんでした（{code}）', { code }) : (e as Error).message });
    }
  }
  return result;
}
