import fs from 'node:fs';
import path from 'node:path';
import { COMMON_LAYOUT_FILE } from './common-sessions';
import { ensureLocalIgnored, projectLocalDir } from './local-dir';

/**
 * アプリの中のブラウザの並び（どのセッションに・どのタブが・どれが前か、並べた B と入力の同期）。
 * 更新や終了で echo を止めても、次に開いたとき同じ並びで開き直すために、変わるたびに書いておく。
 * 人が「閉じる」をしたときだけ消す。ログイン状態は別（アカウントの保存ファイル）。
 *
 * 置き場は `<project>/_local/browser/layout.json`（git に入れない）。`_local` はブランチ（worktree）をまたいで
 * 1 つなので、プロジェクトの場所ごとに分けて持つ（ブランチごとに別の並び）。
 */
export type BrowserLayoutSession = {
  account: string;
  device: string;
  /** 新しいセッション（保存ファイルを持たない）の番号。開き直すときは振り直す */
  fresh?: number;
  /** 新しいセッションのログイン状態の一時の置き場の id（freshSessionPath）。開き直すときここから読む */
  stash?: string;
  /** 新しいセッションで使うログイン情報を選んである（account がそのアカウントの id） */
  login?: boolean;
  /** echo 共通のセッション（account はその id。ログイン状態は echo 本体の置き場） */
  common?: boolean;
  /** タブの URL（並び順） */
  tabs: string[];
  /** 前に出ていたタブ（tabs の添字） */
  active: number;
};

export type BrowserPaneLayout = {
  sessions: BrowserLayoutSession[];
  /** 見えていたセッション（account@device、新しいセッションは new-<番号>@device、共通は common:<id>@device） */
  active: string;
};

export type BrowserLayout = {
  a: BrowserPaneLayout;
  b?: BrowserPaneLayout;
  sync?: boolean;
  /** ISO 8601 */
  t: string;
};

const file = (projectRoot: string): string => {
  const dir = projectLocalDir(projectRoot, 'browser');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    ensureLocalIgnored(dir);
  }
  return path.join(dir, 'layout.json');
};

function readAll(projectRoot: string): Record<string, BrowserLayout> {
  try {
    const v = JSON.parse(fs.readFileSync(file(projectRoot), 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, BrowserLayout>) : {};
  } catch {
    return {};
  }
}

function isSession(v: unknown): v is BrowserLayoutSession {
  const s = v as BrowserLayoutSession;
  return Boolean(s && typeof s.account === 'string' && typeof s.device === 'string' && Array.isArray(s.tabs) && s.tabs.every((u) => typeof u === 'string') && typeof s.active === 'number' && (s.fresh === undefined || typeof s.fresh === 'number') && (s.common === undefined || typeof s.common === 'boolean') && (s.login === undefined || typeof s.login === 'boolean') && (s.stash === undefined || (typeof s.stash === 'string' && /^f-[a-z0-9]+$/.test(s.stash))));
}

function clean(v: unknown): BrowserPaneLayout | null {
  const p = v as BrowserPaneLayout;
  if (!p || typeof p !== 'object' || !Array.isArray(p.sessions)) return null;
  const sessions = p.sessions.filter(isSession).filter((s) => s.tabs.length > 0);
  if (sessions.length === 0) return null;
  return { sessions, active: typeof p.active === 'string' ? p.active : `${sessions[0].account}@${sessions[0].device}` };
}

/** このプロジェクト（の場所）で前に開いていた並び。無い・壊れていれば null */
export function readBrowserLayout(projectRoot: string): BrowserLayout | null {
  const raw = readAll(projectRoot)[path.resolve(projectRoot)];
  if (!raw || typeof raw !== 'object') return null;
  const a = clean(raw.a);
  if (!a) return null;
  const b = clean(raw.b);
  return { a, ...(b ? { b, sync: raw.sync === true } : {}), t: typeof raw.t === 'string' ? raw.t : '' };
}

/** 書く。null は消す（人が閉じた） */
export function writeBrowserLayout(projectRoot: string, layout: BrowserLayout | null): void {
  const all = readAll(projectRoot);
  const key = path.resolve(projectRoot);
  if (layout) all[key] = layout;
  else if (key in all) delete all[key];
  else return;
  const f = file(projectRoot);
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(all, null, 2), 'utf8');
  fs.renameSync(`${f}.tmp`, f);
}

// ---- 共通のセッションの並び ----

/**
 * 共通のセッションのタブの並び。共通のセッションはプロジェクトに属さないので、プロジェクトの並びとは別に echo 本体の
 * `<baseDir>/common-sessions/layout.json` に置き、どのプロジェクトで開いても・⋯の「閉じる」のあとも再開する。
 * 消えるのは人が共通のセッションのタブを全部閉じたとき（空の並びを書く）だけ
 */
const commonLayoutFile = (baseDir: string): string => path.join(baseDir, 'common-sessions', COMMON_LAYOUT_FILE);

/** 共通のセッションの並び。一度も書いていなければ null（前の版でプロジェクトの並びに入れていた分を使う） */
export function readCommonLayout(baseDir: string): BrowserLayoutSession[] | null {
  try {
    const v = JSON.parse(fs.readFileSync(commonLayoutFile(baseDir), 'utf8')) as { sessions?: unknown };
    if (!v || !Array.isArray(v.sessions)) return null;
    return v.sessions.filter(isSession).filter((s) => s.common === true && s.tabs.length > 0);
  } catch {
    return null;
  }
}

/** 書く（変わっていなければ書かない）。空 = 人が共通のタブを全部閉じた */
export function writeCommonLayout(baseDir: string, sessions: BrowserLayoutSession[]): void {
  const f = commonLayoutFile(baseDir);
  const text = JSON.stringify({ sessions }, null, 2);
  try {
    if (fs.readFileSync(f, 'utf8') === text) return;
  } catch {
    // まだ無い
  }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, text, 'utf8');
  fs.renameSync(`${f}.tmp`, f);
}

// ---- ほかのテスト先の並び ----

/**
 * 見ていないテスト先（裏に回したテスト先）のタブの並び（#1513）。どのテスト先のタブも左の欄に 1 列に並ぶので（#1346）、
 * 終了したときに開いていたほかのテスト先のタブも、次に起動したとき裏で開き直す。
 * 見ているテスト先の並びは今までどおりそのテスト先の layout.json。こちらは echo 本体の `<baseDir>/browser/other-targets.json` に、
 * 書くたびに全部を書き直す（並びに無いテスト先 = タブを全部閉じた）
 */
export type OtherTargetLayout = { root: string; a: BrowserPaneLayout };

const otherTargetsFile = (baseDir: string): string => path.join(baseDir, 'browser', 'other-targets.json');

/** 前に書いたほかのテスト先の並び（無い・壊れていれば空） */
export function readOtherTargetLayouts(baseDir: string): OtherTargetLayout[] {
  try {
    const v = JSON.parse(fs.readFileSync(otherTargetsFile(baseDir), 'utf8')) as { targets?: unknown };
    if (!v || !Array.isArray(v.targets)) return [];
    const out: OtherTargetLayout[] = [];
    for (const t of v.targets as Array<{ root?: unknown; a?: unknown }>) {
      if (!t || typeof t.root !== 'string' || !path.isAbsolute(t.root) || out.some((o) => o.root === t.root)) continue;
      const a = clean(t.a);
      if (a) out.push({ root: t.root, a });
    }
    return out;
  } catch {
    return [];
  }
}

/** 書く（変わっていなければ書かない）。空 = ほかのテスト先のタブは無い */
export function writeOtherTargetLayouts(baseDir: string, targets: OtherTargetLayout[]): void {
  const f = otherTargetsFile(baseDir);
  const text = JSON.stringify({ targets }, null, 2);
  try {
    if (fs.readFileSync(f, 'utf8') === text) return;
  } catch {
    if (targets.length === 0) return;
  }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, text, 'utf8');
  fs.renameSync(`${f}.tmp`, f);
}

/**
 * 開き直す並び = 共通のセッション（先頭）＋プロジェクトのセッション。共通の並びが無ければ（前の版）プロジェクトの並びの中の共通を使う。
 * どちらも無ければ null
 */
export function withCommonLayout(project: BrowserLayout | null, common: BrowserLayoutSession[] | null): BrowserLayout | null {
  const commons = common ?? project?.a.sessions.filter((s) => s.common) ?? [];
  const sessions = [...commons, ...(project?.a.sessions.filter((s) => !s.common) ?? [])];
  if (sessions.length === 0) return null;
  const first = sessions[0];
  const active = project?.a.active ?? `${first.common ? `common:${first.account}` : first.account}@${first.device}`;
  return { ...(project ?? { t: '' }), a: { sessions, active } };
}

/** 開き直すタブの URL として残すもの（http(s) だけ。about:blank や devtools は残さない） */
export function keepTabUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}
