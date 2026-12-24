// CLI の名乗り（#1438）。アプリへの頼みに添え、アプリは名乗りごとに操作先のタブとタブのグループ（左の欄の「CLI-名前」）を分ける。
// いくつものエージェントが同時に CLI を使っても、誰がどのタブを触っているかが分かり、互いの操作先を奪わない
import fs from 'node:fs';
import path from 'node:path';
import { cleanCaller } from '@gnosis-echo/core';

/** 名乗りを入れる環境変数 */
export const CALLER_ENV = 'GNOSIS_ECHO_CALLER';

/** 今いる所の git のリポジトリ（worktree）の一番上。git の外なら null（git を起動せず .git を探す） */
function repoTop(cwd: string): string | null {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * 名乗り: --caller <名前> → GNOSIS_ECHO_CALLER → 名乗らなければ今いるフォルダの名前（git の中ならリポジトリの一番上のフォルダ）。
 * Orca などで worktree ごとにエージェントを起こしていれば、名乗らなくてもエージェントごとに分かれる
 */
export function resolveCaller(flags: Record<string, string | true>, env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  const given = typeof flags.caller === 'string' ? cleanCaller(flags.caller) : '';
  if (given) return given;
  const fromEnv = cleanCaller(env[CALLER_ENV]);
  if (fromEnv) return fromEnv;
  return cleanCaller(path.basename(repoTop(cwd) ?? cwd));
}
