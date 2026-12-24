import { t } from './i18n';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { projectLocalDir } from './local-dir';
import { TAG_EXT, readFileTag, renameTaggedFile } from './file-tags';
import { listScreens, writeScreen } from './model';
import { listTestGraphs, writeTestGraph } from './test-graph';
import type { Project } from './workspace';

/**
 * プロジェクトのファイルの置き場 2 つ。
 * - files/: upload の手が上げるファイル。cases/ と同じく git で持ち運ぶ資産
 * - 受け取ったファイル（_local/downloads）: アプリの中のブラウザで人がダウンロードしたもの。この PC だけ
 * 右タブ「ファイル」がこの 2 つを一覧し、中身を見る・名前を変える・消す・files/ に移すをする。
 */

export type ProjectFile = { rel: string; bytes: number; mtime: string };
/** そのファイルを upload で使っているもの（テスト・遷移図の手・古い形の操作） */
export type FileUse = { kind: 'test' | 'hand' | 'node'; id: string; title: string };

export function receivedDir(project: Project): string {
  return projectLocalDir(project.root, 'downloads');
}

/** dir の下のファイル（隠しファイルは除く）。rel は / 区切り。hideTags なら名札（files/*.dvc）も除く */
export function listFilesIn(dir: string, opts: { hideTags?: boolean } = {}): ProjectFile[] {
  const out: ProjectFile[] = [];
  const walk = (abs: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const a = path.join(abs, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      // 名札（files/*.dvc。本体は置き場。file-tags.ts）は並べない。名札として読めない .dvc はふつうのファイル
      if (opts.hideTags && e.isFile() && r.endsWith(TAG_EXT) && readFileTag(dir, r.slice(0, -TAG_EXT.length))) continue;
      if (e.isDirectory()) walk(a, r);
      else if (e.isFile()) {
        const st = fs.statSync(a);
        out.push({ rel: r, bytes: st.size, mtime: st.mtime.toISOString() });
      }
    }
  };
  walk(dir, '');
  return out.sort((a, b) => a.rel.localeCompare(b.rel, 'ja'));
}

/**
 * upload で上げる files/ の中のファイルの実体（#1366）。files/ はテスト先の中身（信頼できない）なので、名前ではなく
 * リンクをたどった先で判定する: files/ 自体がリンクなら断り、ファイルの実体が files/ の実体の中のふつうのファイルなら実体のパス。
 * 'outside' = 外を指す（../・絶対パス・リンクで外）、'missing' = 無い（切れたリンクも）
 */
export function realFileIn(filesDir: string, rel: string): { path: string } | { problem: 'outside' | 'missing' } {
  const r = rel.replace(/\\/g, '/');
  if (!r || path.isAbsolute(r) || /^[A-Za-z]:/.test(r) || r.split('/').some((x) => x === '..')) return { problem: 'outside' };
  let base: string;
  try {
    const st = fs.lstatSync(filesDir);
    if (st.isSymbolicLink() || !st.isDirectory()) return { problem: 'outside' };
    base = fs.realpathSync(filesDir);
  } catch {
    return { problem: 'missing' };
  }
  let abs: string;
  try {
    abs = fs.realpathSync(path.join(base, r));
  } catch {
    // 切れたリンクは外を指していることもあるが、無いものとして扱う（読めないので外へは出ない）
    return { problem: 'missing' };
  }
  if (!abs.startsWith(base + path.sep)) return { problem: 'outside' };
  try {
    if (!fs.statSync(abs).isFile()) return { problem: 'missing' };
  } catch {
    return { problem: 'missing' };
  }
  return { path: abs };
}

/** realFileIn で確かめた実体を読む。開いた後の中身がふつうのファイルかも確かめる（確かめてから読むまでの入れ替え対策） */
export function readRealFile(abs: string): Buffer {
  const fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`not a file: ${path.basename(abs)}`);
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** dir の中を指す rel の実体。外を指す・無いなら null */
export function fileIn(dir: string, rel: string): string | null {
  const base = path.resolve(dir);
  const abs = path.resolve(base, rel);
  if (!abs.startsWith(base + path.sep)) return null;
  return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null;
}

/** ファイル名として使える名前か（区切り・制御文字・. と .. を拒む）。問題があればその理由 */
export function fileNameProblem(name: string): string | null {
  if (!name.trim()) return t('名前が空です');
  if (/[/\\:\0-\x1f]/.test(name)) return t('名前に / \\ : や制御文字は使えません');
  if (name === '.' || name === '..' || name.startsWith('.')) return t('. で始まる名前は使えません');
  return null;
}

const hashOf = (abs: string): string => crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');

/** dir の中で、name と重ならない名前（sales.csv → sales-2.csv → …） */
function freeName(dir: string, name: string): string {
  if (!fs.existsSync(path.join(dir, name))) return name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) {
    const n = `${stem}-${i}${ext}`;
    if (!fs.existsSync(path.join(dir, n))) return n;
  }
}

/**
 * src を dir に写して、その rel を返す。中身が同じファイルが既にあればそれを返す（写さない）。
 * 名前が同じで中身が違うときは番号を付ける。name を省くと src の名前
 */
/**
 * テストが使う名前（files/ の中の場所 rel）に、そのまま置く（あれば上書き）。画面の「置く」と CLI の files place が使う。
 * files/ の外へは出さない: 途中のフォルダや置き先がリンクで外を指していれば断る（リンクをたどって外のファイルを上書きしない）
 */
export function placeFileInto(dir: string, rel: string, src: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const base = fs.realpathSync(dir);
  const dest = path.resolve(base, rel);
  const inside = (p: string) => p.startsWith(base + path.sep);
  if (!inside(dest)) throw new Error(t('files/ の外は指せません: {path}', { path: rel }));
  if (!fs.statSync(src, { throwIfNoEntry: false })?.isFile()) throw new Error(t('ファイルが見つかりません: {path}', { path: src }));
  // 途中のフォルダは 1 段ずつ確かめてから作る（リンクを先にたどって外にフォルダを作らない）
  let parent = base;
  for (const part of path.relative(base, path.dirname(dest)).split(path.sep).filter(Boolean)) {
    const next = path.join(parent, part);
    const st = fs.lstatSync(next, { throwIfNoEntry: false });
    if (st?.isSymbolicLink() || (st && !st.isDirectory())) throw new Error(t('files/ の外は指せません: {path}', { path: rel }));
    if (!st) fs.mkdirSync(next);
    parent = next;
  }
  if (fs.lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(t('リンクには置けません: {path}', { path: rel }));
  const target = path.join(parent, path.basename(dest));
  fs.copyFileSync(src, target);
  return path.relative(base, target).split(path.sep).join('/');
}

export function importFileInto(dir: string, src: string, name = path.basename(src)): string {
  const problem = fileNameProblem(name);
  if (problem) throw new Error(problem);
  const st = fs.statSync(src);
  if (!st.isFile()) throw new Error(t('ファイルではありません: {name}', { name: path.basename(src) }));
  fs.mkdirSync(dir, { recursive: true });
  let srcHash: string | null = null;
  for (const f of listFilesIn(dir)) {
    if (f.bytes !== st.size) continue;
    srcHash ??= hashOf(src);
    if (hashOf(path.join(dir, f.rel)) === srcHash) return f.rel;
  }
  const free = freeName(dir, name);
  fs.copyFileSync(src, path.join(dir, free));
  return free;
}

/** 受け取ったファイルを置く先（同じ名前があれば番号を付ける） */
export function receivedPath(project: Project, name: string): string {
  // 名前はページが決めるので、置き場がリンクだとリポジトリの外の好きな所に好きな名前で置かれる。置く前に断る
  const dir = projectLocalDir(project.root, 'downloads', { noLinks: true });
  fs.mkdirSync(dir, { recursive: true });
  const safe = fileNameProblem(name) ? 'download' : name;
  return path.join(dir, freeName(dir, safe));
}

// ---- 使っているところ ----

type Upload = { action: 'upload'; file: string };
const isUpload = (v: object): v is Upload => (v as { action?: unknown }).action === 'upload' && typeof (v as { file?: unknown }).file === 'string';

/** v の中の手のうち is に当たるものすべてに fn を当てる（変えたら true） */
function eachStep<T extends object>(v: unknown, is: (x: object) => x is T, fn: (step: T) => boolean): boolean {
  if (Array.isArray(v)) return v.reduce<boolean>((changed, x) => eachStep(x, is, fn) || changed, false);
  if (typeof v !== 'object' || v === null) return false;
  if (is(v)) return fn(v);
  return Object.values(v).reduce<boolean>((changed, x) => eachStep(x, is, fn) || changed, false);
}

/** 手の中の何か（key が返す文字）→ それを使っているもの（テスト・遷移図の手・古い形の操作） */
export function stepUses<T extends object>(project: Project, is: (x: object) => x is T, key: (step: T) => string | string[]): Map<string, FileUse[]> {
  const out = new Map<string, FileUse[]>();
  const collect = (v: unknown, use: FileUse) =>
    eachStep(v, is, (s) => {
      for (const k of [key(s)].flat()) {
        const list = out.get(k) ?? [];
        if (!list.some((u) => u.kind === use.kind && u.id === use.id)) list.push(use);
        out.set(k, list);
      }
      return false;
    });
  for (const e of listTestGraphs(project)) if (e.ok) collect(e.graph, { kind: 'test', id: e.graph.id, title: e.graph.title });
  for (const e of listScreens(project)) {
    if (!e.ok) continue;
    for (const h of e.screen.hands) collect(h, { kind: 'hand', id: h.id, title: h.title });
  }
  for (const e of project.listNodes()) if (e.ok) collect(e.node, { kind: 'node', id: e.node.id, title: e.node.title });
  return out;
}

/** is に当たる手を fn で書き換えて保存する（テスト・遷移図・古い形の操作。fn は変えたら true） */
export function rewriteSteps<T extends object>(project: Project, is: (x: object) => x is T, fn: (step: T) => boolean): void {
  for (const e of listTestGraphs(project)) if (e.ok && eachStep(e.graph, is, fn)) writeTestGraph(project, e.graph);
  for (const e of listScreens(project)) if (e.ok && eachStep(e.screen.hands, is, fn)) writeScreen(project, e.screen);
  for (const e of project.listNodes()) if (e.ok && eachStep(e.node, is, fn)) project.writeNode(e.node);
}

const normRel = (rel: string) => path.posix.normalize(rel.replace(/\\/g, '/'));

/** files/ の rel → それを upload で使っているもの */
export function fileUses(project: Project): Map<string, FileUse[]> {
  return stepUses(project, isUpload, (s) => normRel(s.file));
}

/**
 * files/ の中で名前を変え、upload の手の参照も書き換える（テスト・遷移図・古い形の操作）。
 * 置き場（フォルダ）は変えない。新しい rel を返す
 */
export function renameProjectFile(project: Project, rel: string, name: string): string {
  const problem = fileNameProblem(name);
  if (problem) throw new Error(problem);
  const tag = readFileTag(project.filesDir, rel);
  if (tag) {
    // 名札つき: 名札・本体（あれば）・.gitignore を一緒に動かす（本体だけ動くと、大きい本体が git に入る）
    const to = path.posix.join(path.posix.dirname(tag.rel), name);
    if (to === tag.rel) return tag.rel;
    renameTaggedFile(project, tag, to);
    rewriteSteps(project, isUpload, (s) => {
      if (normRel(s.file) !== tag.rel) return false;
      s.file = to;
      return true;
    });
    return to;
  }
  const abs = fileIn(project.filesDir, rel);
  if (!abs) throw new Error(t('ファイルが見つかりません: files/{path}', { path: rel }));
  const from = normRel(rel);
  const to = path.posix.join(path.posix.dirname(from), name);
  if (to === from) return from;
  const dest = path.join(project.filesDir, to);
  // 本体がまだ無い名札（files/<to>.dvc）とも重ねない（名札として読めない .dvc は別のふつうのファイルなので重ならない）
  if (fs.existsSync(dest) || readFileTag(project.filesDir, to)) throw new Error(t('同じ名前のファイルがあります: files/{path}', { path: to }));
  fs.renameSync(abs, dest);
  rewriteSteps(project, isUpload, (s) => {
    if (normRel(s.file) !== from) return false;
    s.file = to;
    return true;
  });
  return to;
}
