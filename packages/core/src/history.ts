import fs from 'node:fs';
import path from 'node:path';
import { ensureLocalIgnored, projectLocalDir } from './local-dir';
import type { Step } from './schema';

/**
 * 操作の履歴: アプリの中のブラウザで人がした操作を、全部そのまま残す。
 *
 * 置き場は手元だけ（`<project>/_local/history/<日>.jsonl`、写しは `shots/<日>/<id>.jpg`）。
 * 入力した値も入る（パスワード欄は記録スクリプトが最初から落とす）ので、git には入れない。
 * 遷移図やテストに上げるのは、ここから人か AI が選んだ分だけ。
 */

type HistoryBase = {
  id: string;
  /** ISO 8601 */
  t: string;
  account: string;
  device: string;
};

export type HistoryEntry =
  /** 人の操作（記録スクリプトが捕まえた手）。shot はその直前の写し */
  | (HistoryBase & {
      kind: 'step';
      url: string;
      title?: string;
      step: Step;
      shot?: string;
      /** この手で画面が変わった（移動）なら、着いた先 */
      moved?: { url: string; title?: string };
      /** この手のあとに起きた通信の失敗の数 */
      fails?: number;
      /** 確認（expect〜）を置いたときの、その場での結果 */
      ok?: boolean;
    })
  /** 手に伴わない画面の移動（URL を打った・戻る・進む・再読み込み・開いた） */
  | (HistoryBase & {
      kind: 'nav';
      url: string;
      title?: string;
      shot?: string;
      how: 'open' | 'typed' | 'back' | 'forward' | 'reload' | 'link';
    })
  /** 区切り（人が付ける見出し） */
  | (HistoryBase & { kind: 'mark'; title: string });

/** 履歴の置き場（`_local/history`）。無ければ作り、`_local/` が git に入らないようにする */
export function historyDir(projectRoot: string): string {
  const dir = projectLocalDir(projectRoot, 'history');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    ensureLocalIgnored(dir);
  }
  return dir;
}

/** その PC の時刻での日付（YYYY-MM-DD）。履歴は日ごとのファイルに分ける */
export function localDay(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function newHistoryId(now: Date = new Date()): string {
  return `h-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function dayFile(dir: string, day: string): string {
  return path.join(dir, `${day}.jsonl`);
}

/** 写しの置き場。拡張子込みのファイルパスを返す（書くのは呼ぶ側） */
export function historyShotPath(projectRoot: string, day: string, id: string, ext = 'jpg'): string {
  const dir = path.join(historyDir(projectRoot), 'shots', day);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${id}.${ext}`);
}

/** 1 件を今日のファイルの末尾に足す（追記のみ。書き換えない） */
export function appendHistory(projectRoot: string, entry: HistoryEntry): void {
  const day = localDay(new Date(entry.t));
  fs.appendFileSync(dayFile(historyDir(projectRoot), day), `${JSON.stringify(entry)}\n`, 'utf8');
}

const HISTORY_FILE_MAX = 64 * 1024 * 1024;

/** ある日の履歴を古い順に読む。壊れた行は飛ばす */
export function readHistory(projectRoot: string, day: string = localDay()): HistoryEntry[] {
  const file = dayFile(historyDir(projectRoot), day);
  if (!fs.existsSync(file)) return [];
  // ふつうのファイルだけ読む（プロジェクトのフォルダは相手が配りうる。FIFO・リンク・巨大なファイルで固まらない）
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > HISTORY_FILE_MAX) return [];
  const out: HistoryEntry[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as HistoryEntry;
      if (e && typeof e.id === 'string' && typeof e.t === 'string' && typeof e.kind === 'string') out.push(e);
    } catch {
      // 途中で落ちた行などは飛ばす
    }
  }
  return out;
}

/** 履歴のある日（新しい順） */
export function listHistoryDays(projectRoot: string): string[] {
  const dir = historyDir(projectRoot);
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
    .map((f) => f.slice(0, 10))
    .sort()
    .reverse();
}

/**
 * 古い日の履歴と写しを消す。keepDays 日より前のもの。
 * 履歴は値や画面の写しを含む手元の情報なので、溜め続けない。
 */
export function pruneHistory(projectRoot: string, keepDays = 14, now: Date = new Date()): { removed: string[] } {
  const dir = historyDir(projectRoot);
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - keepDays);
  const limit = localDay(cutoff);
  const removed: string[] = [];
  for (const day of listHistoryDays(projectRoot)) {
    if (day >= limit) continue;
    fs.rmSync(dayFile(dir, day), { force: true });
    fs.rmSync(path.join(dir, 'shots', day), { recursive: true, force: true });
    removed.push(day);
  }
  return { removed };
}
