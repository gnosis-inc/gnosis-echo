/**
 * 引数パース。CLI フレームワークを足さないのは、依存を増やさない方針
 * （配布物に同梱するものを最小に保つ）と、LLM が読む出力を完全に自分で
 * 制御したいため。
 */
import type { Parsed } from '@gnosis-echo/core';

export { parseArgv, type Parsed } from '@gnosis-echo/core';

export function flagString(flags: Parsed['flags'], name: string): string | undefined {
  const v = flags[name];
  return typeof v === 'string' ? v : undefined;
}

export function flagBool(flags: Parsed['flags'], name: string): boolean {
  const v = flags[name];
  return v === true || v === 'true' || v === '1';
}

/** 同じフラグを複数回渡せるようにする（--case a --case b）。単発でも配列で返す。 */
export function flagList(argv: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}`) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) out.push(next);
    } else if (argv[i].startsWith(`--${name}=`)) {
      out.push(argv[i].slice(name.length + 3));
    }
  }
  return out;
}
