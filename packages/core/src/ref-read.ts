/**
 * 参照の読み取り — 対象サービスの「中身」（ソース・ドキュメント）を読む。
 *
 * なぜツールの機能なのか: テストの設計には対象の仕様・実装の知識が要るが、
 * 書き手（人でも LLM でも）が対象リポジトリを勝手に覗くのはガバナンス違反になる。
 * project.yaml の references に宣言された範囲だけを、このコマンド越しに
 * **読み取り専用**で確認する。書き込み系の操作は提供しない。
 *
 * 参照先はこの PC に無いこともある（path は環境依存）。その場合は
 * 「利用不可」と表示するだけで、エラーにはしない。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { editionHome } from './edition';
import { Project } from './workspace';
import { t, tc } from './i18n';
import { Reference } from './schema';
import {
  ReferenceService,
  isSyncableReference,
  referenceService,
  syncReference,
} from './refs';
// 検索から除外するディレクトリ。ビルド生成物と依存はテスト設計の根拠にならない。
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  'out',
  'coverage',
  '.turbo',
  '.cache',
  'vendor',
  '.venv',
  '__pycache__',
]);
/**
 * 参照の中でも読まない名前（鍵・認証情報の置き場）。人が許可したフォルダの中でも読まない。
 * テスト設計に鍵や認証の値は要らない。参照の外へ広く許可されたときの最後の守り（#1368）
 */
const SECRET_DIRS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.azure',
  '.gcloud',
  'Keychains',
  '.password-store',
  '.gnosis-echo',
  '.gnosis-echo-dev',
]);
const SECRET_FILES = new Set(['.netrc', '.npmrc', '.pypirc', '.git-credentials', '.pgpass']);
const SECRET_EXT = /\.(?:pem|key|p12|pfx|p8)$/i;
const SSH_KEY = /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:\.pub)?$/;

/** 読まない名前か（.env* もここ） */
export function isSecretName(name: string, dir = false): boolean {
  if (dir) return SECRET_DIRS.has(name);
  return name.startsWith('.env') || SECRET_FILES.has(name) || SECRET_EXT.test(name) || SSH_KEY.test(name) || SECRET_DIRS.has(name);
}

/** 場所のどこかに読まない名前を含むか（区切りごとに見る。最後はファイル名として見る） */
function secretSegment(rel: string): string | null {
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    if (i === parts.length - 1 ? isSecretName(parts[i]) : isSecretName(parts[i], true)) return parts[i];
  }
  return null;
}

/**
 * この PC で人が「参照として読んでよい」と許可したフォルダの一覧の置き場。
 * テスト先のフォルダ（project.yaml・_local）には置かない — 受け取ったテスト先が自分で自分を許可できないように（#1368）
 */
export function refAllowFile(): string {
  return path.join(editionHome(), 'ref-allowed.json');
}

/** ホーム・ディスクの全体（とその上）を指すか */
function tooBroad(real: string): boolean {
  return inside(realpath(os.homedir()), real) || path.dirname(real) === real;
}

/** 鍵・認証情報の置き場の名前を含むか */
function secretPlace(real: string): boolean {
  return Boolean(secretSegment(path.relative(path.parse(real).root, real)));
}

/** 人が許可したフォルダ（実体のパス）。広すぎるもの・鍵の置き場は書かれていても使わない */
export function allowedRefDirs(): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(refAllowFile(), 'utf8')) as { dirs?: unknown };
    return Array.isArray(j.dirs)
      ? j.dirs.filter((d): d is string => typeof d === 'string' && path.isAbsolute(d) && !tooBroad(d) && !secretPlace(d))
      : [];
  } catch {
    return [];
  }
}

/**
 * フォルダを参照として読んでよいと覚える。人が画面・CLI で選んだときだけ呼ぶ（AI の道具からは呼ばない）。
 * ホーム・ディスクの全体や鍵の置き場は覚えない（その下が全部許可になるため）。覚えなかったら null
 */
export function allowRefDir(dir: string): string | null {
  const real = realpath(dir);
  if (tooBroad(real) || secretPlace(real)) return null;
  const dirs = allowedRefDirs();
  if (!dirs.includes(real)) {
    const file = refAllowFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ dirs: [...dirs, real] }, null, 2) + '\n', { mode: 0o600 });
  }
  return real;
}

/** 参照が読めない理由（実体はあるのに読ませないもの） */
export type RefBlocked = 'needs-allow' | 'too-broad' | 'secret';

/**
 * ローカルの参照を読んでよいか。読めるのは
 * - テスト先を含むリポジトリの中（git でなければテスト先のフォルダの中）
 * - この PC で人が許可したフォルダの中
 * ただしホーム・ルートそのもの（とその上）と、鍵の置き場の名前を含む場所は許可していても読まない
 */
function localBlocked(real: string, boundary: string, allowed: string[]): RefBlocked | null {
  if (tooBroad(real)) return 'too-broad';
  if (secretPlace(real)) return 'secret';
  if (inside(real, boundary) || allowed.some((a) => inside(real, a))) return null;
  return 'needs-allow';
}

function blockedReason(id: string, blocked: RefBlocked, where: string): string {
  if (blocked === 'too-broad') return t('参照 "{id}" はホームやディスクの全体を指しているので読めません（{path}）。対象のソースのフォルダを指してください', { id, path: where });
  if (blocked === 'secret') return t('参照 "{id}" は鍵や認証情報の置き場を含むので読めません（{path}）', { id, path: where });
  return t('参照 "{id}" はリポジトリの外のフォルダ（{path}）なので、この PC で許可するまで読めません。設定の「参照」で「許可」を押すか、`ref allow {id}` で許可してください', { id, path: where });
}

const MAX_FILE_BYTES = 1024 * 1024; // これ以上のファイルはソースではないとみなす
const MAX_MATCHES = 100;
const MAX_LINE_CHARS = 240;

export type RefEntry = {
  ref: Reference;
  service: ReferenceService;
  /** 読みに行けるローカルの実体。web 参照は持たない。 */
  resolved: string | null;
  available: boolean;
  /**
   * 宣言していないのに付いた参照（プロジェクトが git リポジトリの中にあるとき、そのリポジトリ）。
   * project.yaml には書かれず、設定からも消せない（プロジェクトを外に出せば消える）
   */
  implicit?: boolean;
  /** 参照の中でも読まない場所（echo のプロジェクトフォルダ自身など）。絶対パス */
  excludes?: string[];
  /** 実体はあるのに読ませない理由（リポジトリの外で未許可・広すぎる・鍵の置き場）。あれば available は false */
  blocked?: RefBlocked;
};

/** 自動で付くリポジトリ参照の id。宣言で同じ id を使えば、宣言の方が勝つ。 */
export const REPO_REF_ID = 'repo';

/** プロジェクトを含む git リポジトリの最上位。git 管理外・git 無しは null。 */
export function gitToplevelSync(projectRoot: string): string | null {
  try {
    const out = execFileSync('git', ['-C', projectRoot, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      timeout: 5_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trim();
    return out ? fs.realpathSync.native(out) : null;
  } catch {
    return null;
  }
}

function inside(file: string, dir: string): boolean {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function entries(project: Project): RefEntry[] {
  const config = project.readConfig();
  const toplevel = gitToplevelSync(project.root);
  // 許可なしで読める範囲: テスト先を含むリポジトリ（git でなければテスト先のフォルダ）
  const boundary = toplevel ?? realpath(project.root);
  const allowed = allowedRefDirs();
  const declared: RefEntry[] = config.references.map((ref) => {
    const service = referenceService(ref);
    const resolved = project.resolveReferencePath(ref);
    // web は「導線」なので登録されていれば常に有効。local / git は実体があるか
    const exists = resolved ? fs.existsSync(resolved) : service === 'notion' || service === 'web';
    // ローカルの参照は、読んでよい範囲かも見る（git / Notion / Drive は echo の取得先なので見ない）
    const blocked = exists && ref.path && resolved ? localBlocked(realpath(resolved), boundary, allowed) : null;
    return { ref, service, resolved, available: exists && !blocked, ...(blocked ? { blocked } : {}) };
  });
  // プロジェクトが git リポジトリの中にあるなら、そのリポジトリを自動の参照にする（読み取り専用）。
  // テストを対象リポジトリの中に置く運用で、宣言なしに対象の中身を根拠にできるようにするため。
  // echo のプロジェクトフォルダ自身は読まない（テスト定義はソースではない）。.env 等は従来どおり読まない
  if (toplevel && !declared.some((e) => e.ref.id === REPO_REF_ID || (e.resolved && samePath(e.resolved, toplevel)))) {
    // ホームを丸ごと git にしている（dotfiles）なら、広すぎるので読まない
    const blocked = localBlocked(toplevel, toplevel, []);
    declared.push({
      ref: {
        id: REPO_REF_ID,
        path: toplevel,
        note: t('このリポジトリ（自動）。プロジェクトが git リポジトリの中にあるので、対象サービスのソースや設計書として読み取り専用で参照する'),
      },
      service: 'local',
      resolved: toplevel,
      available: !blocked,
      implicit: true,
      excludes: [realpath(project.root)],
      ...(blocked ? { blocked } : {}),
    });
  }
  return declared;
}

function realpath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}
function samePath(a: string, b: string): boolean {
  return realpath(a) === realpath(b);
}

/** 検索・閲覧の対象にできる参照を取り出す。読めない理由は人が直せる形で返す。 */
function pick(project: Project, id: string): RefEntry & { resolved: string } {
  const all = entries(project);
  const found = all.find((e) => e.ref.id === id);
  if (!found) {
    const known = all.map((e) => e.ref.id).join(', ') || t('（未登録）');
    throw new Error(t('参照 "{id}" は project.yaml の references にありません。登録済み: {known}', { id, known }));
  }
  if (!found.resolved) {
    throw new Error(
      t('参照 "{id}" は Web ページ（{url}）です。中身の検索・閲覧はできません。ブラウザで開いてください', { id, url: String(found.ref.url) }),
    );
  }
  if (found.blocked) throw new Error(blockedReason(id, found.blocked, found.resolved));
  if (!found.available) {
    throw new Error(
      isSyncableReference(found.ref)
        ? t('参照 "{id}" はまだ取得していません。`ref sync {id}` で取得してください', { id })
        : t('参照 "{id}" の実体（{path}）がこの PC にありません。path を確認するか、参照元を取得してください', { id, path: found.resolved }),
    );
  }
  return found as RefEntry & { resolved: string };
}

export async function syncRefs(
  project: Project,
  onlyId?: string,
): Promise<Array<{ id: string; action: string }>> {
  const targets = entries(project).filter(
    (e) => isSyncableReference(e.ref) && (!onlyId || e.ref.id === onlyId),
  );
  if (onlyId && targets.length === 0) {
    throw new Error(t('参照 "{id}" は取得できる参照（git / Notion / Google Drive）ではないか、登録されていません', { id: onlyId }));
  }
  const results: Array<{ id: string; action: string }> = [];
  for (const tg of targets) {
    const r = await syncReference(tg.ref, project.root);
    results.push({ id: tg.ref.id, action: r.action === 'cloned' ? tc('sync', '取得') : tc('sync', '更新') });
  }
  return results;
}

/** NUL を含むならバイナリとみなす（Git と同じ簡易判定）。 */
function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function* walkFiles(root: string, excludes: string[] = []): Generator<string> {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of names) {
      const full = path.join(dir, d.name);
      // リンクは辿らない（Dirent はリンクを isDirectory / isFile にしない）。参照の外へ出ないため
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name) && !isSecretName(d.name, true) && !excludes.some((ex) => inside(realpath(full), ex))) stack.push(full);
      } else if (d.isFile()) {
        // 対象サービスの秘密を吸い上げない。テスト設計に .env・鍵の値は不要
        if (isSecretName(d.name)) continue;
        yield full;
      }
    }
  }
}

export type RefMatch = { ref: string; file: string; line: number; text: string };

export function searchReferences(
  project: Project,
  query: string,
  onlyRef?: string,
  /** 参照内の相対パスの前方一致で絞る（例: apps/nextjs/features）。件数上限に無関係なヒットが埋まるのを防ぐ。 */
  pathPrefix?: string,
): { matches: RefMatch[]; truncated: boolean; unavailable: Array<{ id: string; reason: string }> } {
  const targets = onlyRef
    ? [pick(project, onlyRef)]
    : entries(project).filter((e): e is RefEntry & { resolved: string } =>
        Boolean(e.resolved && e.available),
      );
  // 検索できない参照も黙って落とさず理由付きで返す（web は対象外、git 未取得は sync 案内）
  const unavailable = entries(project)
    .filter((e) => !e.resolved || !e.available)
    .map((e) => ({
      id: e.ref.id,
      reason: !e.resolved
        ? t('Web ページ参照（ブラウザで開く）')
        : e.blocked
          ? blockedReason(e.ref.id, e.blocked, e.resolved)
          : isSyncableReference(e.ref)
          ? t('未取得（`ref sync {id}` で取得する）', { id: e.ref.id })
          : t('この PC に実体が無い'),
    }));
  const needle = query.toLowerCase();
  const matches: RefMatch[] = [];
  let truncated = false;

  outer: for (const t of targets) {
    const base = fs.statSync(t.resolved).isDirectory() ? t.resolved : path.dirname(t.resolved);
    const files = fs.statSync(t.resolved).isDirectory() ? walkFiles(t.resolved, t.excludes ?? []) : [t.resolved];
    for (const file of files) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      if (stat.size > MAX_FILE_BYTES) continue;
      // 参照の中の場所は OS を問わず / 区切りで返す（AI が指す形・Windows でも同じ）
      const rel = path.relative(base, file).split(path.sep).join('/');
      if (pathPrefix && !rel.startsWith(pathPrefix)) continue;
      const buf = fs.readFileSync(file);
      if (isBinary(buf)) continue;
      const text = buf.toString('utf8');
      if (!text.toLowerCase().includes(needle)) continue;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].toLowerCase().includes(needle)) continue;
        matches.push({
          ref: t.ref.id,
          file: rel,
          line: i + 1,
          text: lines[i].trim().slice(0, MAX_LINE_CHARS),
        });
        if (matches.length >= MAX_MATCHES) {
          truncated = true;
          break outer;
        }
      }
    }
  }
  return { matches, truncated, unavailable };
}

export function listReferences(project: Project): RefEntry[] {
  return entries(project);
}

export type RefShown =
  | { kind: 'dir'; entries: { name: string; dir: boolean }[] }
  | { kind: 'file'; content: string; totalLines: number; from: number; to: number };

export function showReference(
  project: Project,
  id: string,
  relPath?: string,
  lineRange?: { from: number; to: number },
): RefShown {
  const entry = pick(project, id);
  const target = relPath ? path.resolve(entry.resolved, relPath) : entry.resolved;
  // 参照の外へ ../ で出ない（宣言された範囲だけを読むのがこの機能の約束）。
  // startsWith だと /foo が /foobar を通してしまうので、境界は path.relative で判定する
  const rel = path.relative(path.resolve(entry.resolved), target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(t('参照 "{id}" の外側は読めません: {path}', { id, path: String(relPath) }));
  }
  // search と同じ約束: 対象サービスの秘密（.env*）は直接パス指定でも読まない
  if (path.basename(target).startsWith('.env')) {
    throw new Error(t('.env は参照できません（テスト設計に秘密の値は不要です）: {path}', { path: String(relPath) }));
  }
  if (secretSegment(rel)) {
    throw new Error(t('{path} は鍵や認証情報の置き場なので参照できません', { path: String(relPath) }));
  }
  // 参照の中のリンクで外へ出ない: 実体を取り、参照の実体の中か確かめる（#1368）
  if (fs.existsSync(target)) {
    const realTarget = realpath(target);
    const realRoot = realpath(entry.resolved);
    if (!inside(realTarget, realRoot)) {
      throw new Error(t('参照 "{id}" の外側は読めません: {path}', { id, path: String(relPath) }));
    }
    // 参照の中のリンク（docs/config.txt → ../.env）で秘密の名前を言い換えさせない。実体の名前でも同じ約束
    if (secretSegment(path.relative(realRoot, realTarget))) {
      throw new Error(t('{path} は鍵や認証情報の置き場なので参照できません', { path: String(relPath) }));
    }
  }
  if ((entry.excludes ?? []).some((ex) => fs.existsSync(target) && inside(realpath(target), ex))) {
    throw new Error(t('{path} は echo のプロジェクトフォルダなので参照しません（テスト定義はソースではありません）', { path: String(relPath) }));
  }
  if (!fs.existsSync(target)) {
    throw new Error(t('参照 "{id}" 内に {path} がありません', { id, path: relPath ?? '(root)' }));
  }
  if (fs.statSync(target).isDirectory()) {
    const names = fs
      .readdirSync(target, { withFileTypes: true })
      .filter((d) => !SKIP_DIRS.has(d.name) && !isSecretName(d.name, d.isDirectory()))
      .filter((d) => !(entry.excludes ?? []).some((ex) => inside(realpath(path.join(target, d.name)), ex)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => ({ name: d.name, dir: d.isDirectory() }));
    return { kind: 'dir', entries: names };
  }
  const buf = fs.readFileSync(target);
  if (isBinary(buf)) throw new Error(t('{path} はバイナリファイルです', { path: String(relPath) }));
  const lines = buf.toString('utf8').split('\n');
  const from = Math.max(1, lineRange?.from ?? 1);
  const to = Math.min(lines.length, lineRange?.to ?? Math.min(lines.length, from + 399));
  return {
    kind: 'file',
    content: lines.slice(from - 1, to).join('\n'),
    totalLines: lines.length,
    from,
    to,
  };
}
