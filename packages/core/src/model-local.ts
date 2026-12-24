import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import { ensureLocalIgnored, projectLocalDir } from './local-dir';
import type { ModelControl } from './model';

/**
 * 遷移図の手元だけの情報（`<project>/_local/model/`。git に入れない）。
 *
 * 共有の遷移図（`model/screens/*.yaml`）には画面と手だけを置き、ここには探検で分かった「その時の様子」を置く:
 * 画面の写し（`shots/<画面 id>.jpg`）、アカウントごとの読み取り・クッキー・ストレージ・深さ・探検日時（`<account>.json`）。
 * クッキーは資格情報なので共有しない。写しは探検し直せば作れるので git を重くしない。
 */

export type Box = { x: number; y: number; w: number; h: number };

export type ModelLocalStorage = {
  cookies: Array<{ name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean }>;
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
};

export type ModelLocalScreen = {
  url: string;
  /** 開始画面からの深さ（並べる用。0 = 開始画面） */
  depth: number;
  /** 画面の読み取り（先頭だけ。AI に見せる用） */
  ariaExcerpt: string;
  storage: ModelLocalStorage;
  /** 最後にこの画面を見た日時 */
  seenAt: string;
  /** 行き方を辿り直して通らなかった（遷移図が古いかもしれない） */
  broken?: { at: string; jobId?: string; error: string };
};

export type ModelLocal = {
  version: 1;
  accountId: string;
  /** 最後の全体の探検 */
  explored?: { at: string; durationMs: number; partial: boolean; viewport?: { width: number; height: number } };
  screens: Record<string, ModelLocalScreen>;
  /** 手ごと: 押した要素の写しの上の位置 */
  hands: Record<string, { box?: Box }>;
  /** 探検で押さなかった要素とその理由 */
  skipped: Array<{ screen: string; control: ModelControl; reason: string }>;
};

export function modelLocalDir(projectRoot: string): string {
  return projectLocalDir(projectRoot, 'model');
}

export function emptyModelLocal(accountId: string): ModelLocal {
  return { version: 1, accountId, screens: {}, hands: {}, skipped: [] };
}

const safeId = (id: string): string => {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error(t('id が不正です: {id}', { id }));
  return id;
};

function localFile(projectRoot: string, accountId: string): string {
  return path.join(modelLocalDir(projectRoot), `${safeId(accountId)}.json`);
}

/** 無ければ空（壊れていても落とさない） */
export function readModelLocal(projectRoot: string, accountId: string): ModelLocal {
  try {
    const raw = JSON.parse(fs.readFileSync(localFile(projectRoot, accountId), 'utf8')) as ModelLocal;
    if (raw && raw.version === 1 && raw.screens && typeof raw.screens === 'object') {
      return { ...emptyModelLocal(accountId), ...raw, accountId };
    }
  } catch {
    /* 無い・壊れている */
  }
  return emptyModelLocal(accountId);
}

export function writeModelLocal(projectRoot: string, local: ModelLocal): void {
  const file = localFile(projectRoot, local.accountId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ensureLocalIgnored(modelLocalDir(projectRoot));
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(local), 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}

/** 探検の記録があるアカウント */
export function listModelLocals(projectRoot: string): string[] {
  const dir = modelLocalDir(projectRoot);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();
}

export function shotPath(projectRoot: string, screenId: string): string {
  return path.join(modelLocalDir(projectRoot), 'shots', `${safeId(screenId)}.jpg`);
}

/** 写し（JPEG の base64）を置く */
export function writeShot(projectRoot: string, screenId: string, base64: string): void {
  const file = shotPath(projectRoot, screenId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(base64, 'base64'));
}

export function readShot(projectRoot: string, screenId: string): string | null {
  try {
    return fs.readFileSync(shotPath(projectRoot, screenId)).toString('base64');
  } catch {
    return null;
  }
}

/** 画面 id → 写し（base64）。無い画面は入らない */
export function readShots(projectRoot: string, screenIds: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of screenIds) {
    const b = readShot(projectRoot, id);
    if (b) out[id] = b;
  }
  return out;
}

/** 遷移図から消えた画面の写し・手元の情報を落とす */
export function pruneModelLocal(local: ModelLocal, screenIds: Set<string>, handIds: Set<string>): ModelLocal {
  const screens = Object.fromEntries(Object.entries(local.screens).filter(([id]) => screenIds.has(id)));
  const hands = Object.fromEntries(Object.entries(local.hands).filter(([id]) => handIds.has(id)));
  return { ...local, screens, hands, skipped: local.skipped.filter((s) => screenIds.has(s.screen)) };
}
