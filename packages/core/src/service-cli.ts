import fs from 'node:fs';
import path from 'node:path';

/** Finder 起動でも Homebrew の認証 CLI を探す。プロジェクト内の相対 PATH は使わない。 */
export function findServiceCli(name: 'gh' | 'glab'): string | null {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => path.isAbsolute(dir));
  if (process.platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  const filename = process.platform === 'win32' ? `${name}.exe` : name;
  for (const dir of new Set(dirs)) {
    const candidate = path.join(dir, filename);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // 未インストール・実行不可なら、次の置き場を探す。
    }
  }
  return null;
}
