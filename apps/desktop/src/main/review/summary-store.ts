import fs from 'node:fs';
import path from 'node:path';
import { writeLocalFile } from './store.ts';

/** 変更の要約の保存: `_local/changes/<id>.summary.json`（変更の本体 <id>.json とは別。一覧は <id>.json だけを読む） */
export type SavedSummary = { head: string; lang: string; text: string };
const idPattern = /^[a-f0-9-]{36}$/;

export function readSummary(dir: string, id: string): SavedSummary | null {
  if (!idPattern.test(id)) return null;
  const file = path.join(dir, `${id}.summary.json`);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 100_000) return null;
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as SavedSummary;
    return typeof v?.head === 'string' && typeof v.lang === 'string' && typeof v.text === 'string' && v.text.trim() ? v : null;
  } catch { return null; }
}
export function writeSummary(dir: string, id: string, value: SavedSummary): void {
  if (!idPattern.test(id)) return;
  writeLocalFile(dir, `${id}.summary.json`, value);
}
