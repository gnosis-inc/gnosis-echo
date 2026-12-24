import fs from 'node:fs';
import path from 'node:path';
import { copySavedLogin, dropSavedLogin, forgetSavedLogin, loginAutoPath, loginKeychain, readLoginSecrets, readSavedLogin, savedLoginPath, type LoginSecretStore } from './saved-login';

/**
 * 残した新しいアカウント。新しいアカウント（保存ファイルを持たないセッション）は、人がタブを全部閉じても
 * ログインしていればアカウントごと残す（左の欄にタブの無い節として出し、＋で開き直す）。ログイン状態は
 * echo 本体の一時の置き場（fresh-sessions/<id>.json）のまま、保存したログインもその隣（<id>.login.json）。
 * 台帳は `<baseDir>/fresh-sessions/kept.json`（テスト先のフォルダ → 並び）。プロジェクトのフォルダ（git）には書かない。
 * 消えるのは人が「このアカウントを消す」をしたとき・名前を付けてアカウントにしたときだけ。
 * #1346 で人が閉じた新しいアカウントは残さなくなった（unkeepAllAccounts で前の版の印も外す）
 */
export type KeptAccount = {
  /** 左の欄の番号（新しいアカウント N） */
  fresh: number;
  device: string;
  /** 一時の置き場の id（freshSessionPath） */
  stash: string;
};

/**
 * 台帳の 1 行。新しいアカウントの置き場は作った時点でテスト先・番号・端末に結びつける（claimFreshStash）。
 * 並び（テスト先のフォルダの中 = 信頼できない入力）に書かれた置き場は、ここと照合してから開く（別のテスト先の
 * ログイン状態・保存したログインを読まない、同じ置き場を 2 つの節で開かない）。kept = 人が閉じたあとも残している
 */
type Entry = KeptAccount & { kept: boolean };

const KEPT_FILE = 'kept.json';
const STASH_ID = /^f-[a-z0-9]+$/;

const keptFile = (baseDir: string): string => path.join(baseDir, 'fresh-sessions', KEPT_FILE);

function isKept(v: unknown): v is KeptAccount {
  const k = v as KeptAccount;
  return Boolean(k && Number.isInteger(k.fresh) && k.fresh > 0 && typeof k.device === 'string' && typeof k.stash === 'string' && STASH_ID.test(k.stash));
}

function readAll(baseDir: string): Record<string, Entry[]> {
  try {
    const v = JSON.parse(fs.readFileSync(keptFile(baseDir), 'utf8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, Entry[]> = {};
    for (const [root, list] of Object.entries(v as Record<string, unknown>)) {
      if (Array.isArray(list)) out[root] = list.filter(isKept).map((k) => ({ fresh: k.fresh, device: k.device, stash: k.stash, kept: (k as Partial<Entry>).kept !== false }));
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(baseDir: string, all: Record<string, Entry[]>): void {
  const f = keptFile(baseDir);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(all, null, 2), 'utf8');
  fs.renameSync(`${f}.tmp`, f);
}

/** そのテスト先で残した新しいアカウント（番号順。人が閉じたあとも残しているものだけ） */
export function listKeptAccounts(baseDir: string, projectRoot: string): KeptAccount[] {
  return (readAll(baseDir)[path.resolve(projectRoot)] ?? [])
    .filter((k) => k.kept)
    .map(({ fresh, device, stash }) => ({ fresh, device, stash }))
    .sort((a, b) => a.fresh - b.fresh);
}

/** 残す（人が閉じたあとも。同じ置き場・同じ番号×端末のものは置き換える） */
export function keepAccount(baseDir: string, projectRoot: string, account: KeptAccount): void {
  if (!isKept(account)) return;
  const all = readAll(baseDir);
  const key = path.resolve(projectRoot);
  const rest = (all[key] ?? []).filter((k) => k.stash !== account.stash && !(k.fresh === account.fresh && k.device === account.device));
  all[key] = [...rest, { ...account, kept: true }];
  writeAll(baseDir, all);
}

/**
 * 新しいアカウントの置き場を、このテスト先・番号・端末のものとして使ってよいか（まだ誰のものでもなければ、ここで結びつける）。
 * 別のテスト先のもの・同じテスト先の別の番号×端末のものは false（その置き場では開かない）
 */
export function claimFreshStash(baseDir: string, projectRoot: string, account: KeptAccount): boolean {
  if (!isKept(account)) return false;
  const all = readAll(baseDir);
  const key = path.resolve(projectRoot);
  for (const [root, list] of Object.entries(all)) {
    const mine = list.find((k) => k.stash === account.stash);
    if (mine) return root === key && mine.fresh === account.fresh && mine.device === account.device;
  }
  // 同じ番号×端末に別の置き場が結びついていれば、そちらが本物
  if ((all[key] ?? []).some((k) => k.fresh === account.fresh && k.device === account.device)) return false;
  all[key] = [...(all[key] ?? []), { ...account, kept: false }];
  writeAll(baseDir, all);
  return true;
}

/** 置き場が無くなった行を台帳から外す（落ちた・掃除で消えた）。残しているものも置き場が無ければ外す */
export function tidyKeptAccounts(baseDir: string): void {
  const all = readAll(baseDir);
  const dir = path.join(baseDir, 'fresh-sessions');
  let changed = false;
  for (const [root, list] of Object.entries(all)) {
    const rest = list.filter((k) => fs.existsSync(path.join(dir, `${k.stash}.json`)));
    if (rest.length === list.length) continue;
    changed = true;
    if (rest.length > 0) all[root] = rest;
    else delete all[root];
  }
  if (changed) writeAll(baseDir, all);
}

/**
 * 「残した」印を全部外す（#1346 で名前の無いブラウザを残すのをやめた。前の版で残したものを左の欄から消す）。
 * 台帳の結びつき（どのテスト先・番号・端末の置き場か）は残すので、並びにある開いていたブラウザはそのまま開き直せる。
 * 置き場は古い置き場の掃除（pruneFreshSessions）が日数で消す
 */
export function unkeepAllAccounts(baseDir: string): void {
  const all = readAll(baseDir);
  let changed = false;
  for (const list of Object.values(all)) {
    for (const k of list) {
      if (!k.kept) continue;
      k.kept = false;
      changed = true;
    }
  }
  if (changed) writeAll(baseDir, all);
}

/** 台帳から外す（置き場は消さない。消すのは forgetFreshStash） */
export function dropKeptAccount(baseDir: string, projectRoot: string, stash: string): void {
  const all = readAll(baseDir);
  const key = path.resolve(projectRoot);
  const list = all[key];
  if (!list || !list.some((k) => k.stash === stash)) return;
  const rest = list.filter((k) => k.stash !== stash);
  if (rest.length > 0) all[key] = rest;
  else delete all[key];
  writeAll(baseDir, all);
}

/** どのテスト先かを問わず、残している置き場の id（古い置き場の掃除で消さない） */
export function keptStashIds(baseDir: string): Set<string> {
  return new Set(Object.values(readAll(baseDir)).flatMap((l) => l.filter((k) => k.kept).map((k) => k.stash)));
}

/**
 * 新しいアカウントの置き場を全部消す（ログイン状態・保存したログイン・キーチェーンの値）。
 * 保存したログインが無ければキーチェーンには触らない（OS の確認を出さない）
 */
export function forgetFreshStash(stashFile: string, store: LoginSecretStore = loginKeychain): void {
  if (fs.existsSync(savedLoginPath(stashFile))) forgetSavedLogin(stashFile, store);
  fs.rmSync(stashFile, { force: true });
  fs.rmSync(stashFile.replace(/\.json$/, '.meta.json'), { force: true });
  fs.rmSync(loginAutoPath(stashFile), { force: true });
}

/**
 * 新しいアカウントを名前付きのアカウントにしたとき: 保存したログイン（とキーチェーンの値）をそのアカウントの保存の隣へ移す。
 * 置き換えるアカウントの前のログインは、先に必ず忘れる（ログイン状態は新しい人のものなので、前の人で自動ログインしない）。
 * 移せなければ（キーチェーンを読めない等）残さない（次に人がログインしたときに保存し直す）
 */
export function moveSavedLogin(fromStorage: string, toStorage: string, store: LoginSecretStore = loginKeychain): void {
  dropSavedLogin(toStorage, store);
  const login = readSavedLogin(fromStorage);
  if (!login) return;
  try {
    const secrets = readLoginSecrets(fromStorage, store);
    if (secrets) copySavedLogin(toStorage, login, secrets, store);
  } finally {
    dropSavedLogin(fromStorage, store);
  }
}
