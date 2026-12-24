/**
 * CLI で流したテスト先を、アプリの左の一覧に必ず出す（#1339）。
 *
 * CLI は実行の始めにテスト先の場所を userData/cli-targets/ に書き残すだけ。アプリの一覧（settings.json の targets）は
 * アプリだけが書く（CLI が settings.json を直接書くと、アプリの書き込みと取り合いになる）。アプリは起動したときと、
 * CLI から知らせ（control の cli-run）が来たときにこれを読み、一覧に足してから空にする。
 * アプリが閉じていても、次に起動したときに一覧に出る。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_RUNS_QUOTA_MB } from './retention';

/** 待ち行列の置き場。テスト先 1 つ = ファイル 1 つ（中身は場所）。1 つのファイルを読み書きし直さないので、CLI が同時に書いても、アプリが受け取っている最中に書いても、ほかの依頼を消さない */
export const CLI_TARGETS_DIR = 'cli-targets';

const entryName = (dir: string) => `${crypto.createHash('sha1').update(dir).digest('hex').slice(0, 16)}.txt`;

/** CLI: このテスト先を一覧に足してほしいと書き残す（同じ場所は同じファイルなので 1 つにまとまる） */
export function noteCliTarget(userDataDir: string, projectRoot: string): void {
  const dir = path.resolve(projectRoot);
  const base = path.join(userDataDir, CLI_TARGETS_DIR);
  fs.mkdirSync(base, { recursive: true });
  // 途中で読まれても書きかけを見せないよう、別名に書いてから置き換える
  const file = path.join(base, entryName(dir));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, dir, 'utf8');
  fs.renameSync(tmp, file);
}

/** アプリ: 書き残されたテスト先を受け取り、受け取ったものだけ消す（古い順） */
export function takeCliTargets(userDataDir: string): string[] {
  const base = path.join(userDataDir, CLI_TARGETS_DIR);
  let names: string[];
  try {
    names = fs.readdirSync(base).filter((n) => n.endsWith('.txt'));
  } catch {
    return [];
  }
  const got: Array<{ dir: string; at: number }> = [];
  for (const name of names) {
    const file = path.join(base, name);
    try {
      const dir = fs.readFileSync(file, 'utf8').trim();
      const at = fs.statSync(file).mtimeMs;
      fs.rmSync(file, { force: true });
      if (path.isAbsolute(dir) && !got.some((g) => g.dir === dir)) got.push({ dir, at });
    } catch {
      /* 読めない・消せないものは次に回す */
    }
  }
  return got.sort((a, b) => a.at - b.at).map((g) => g.dir);
}

/**
 * CLI が残す証拠の容量（MB。0 は消さない）。環境変数 GNOSIS_ECHO_RUNS_QUOTA_MB が先、無ければアプリの設定
 * （settings.json の runsQuotaMB。画面の「設定 → 保存容量」）、それも無ければ既定。
 * アプリで容量を増やしても CLI が既定の容量で消していたので、1 回の録画が大きいと最新の 1 回分しか残らなかった（#1339）
 */
export function cliRunsQuotaMB(userDataDir: string, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.GNOSIS_ECHO_RUNS_QUOTA_MB;
  if (raw !== undefined && raw !== '') return Number(raw);
  try {
    const v = (JSON.parse(fs.readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')) as { runsQuotaMB?: unknown }).runsQuotaMB;
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  } catch {
    /* 設定が無い・読めないなら既定 */
  }
  return DEFAULT_RUNS_QUOTA_MB;
}
