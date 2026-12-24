/**
 * gnosis-echo CLI の引数の読み方。CLI（packages/cli）と、会話の AI が CLI を呼ぶ前に中身を確かめるアプリ
 *（apps/desktop の chat/echo-cli.ts）が同じものを使う（読み方がずれると、断るはずのコマンドが通ってしまう）
 */
export interface Parsed {
  command: string;
  positional: string[];
  flags: Record<string, string | true>;
}

export function parseArgv(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[a.slice(2)] = next;
        i++;
      } else {
        flags[a.slice(2)] = true;
      }
      continue;
    }
    positional.push(a);
  }
  return { command: positional.shift() ?? '', positional, flags };
}
