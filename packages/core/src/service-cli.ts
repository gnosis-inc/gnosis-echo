import fs from 'node:fs';
import path from 'node:path';

export type CliLoginService = 'github' | 'gitlab';

/**
 * この PC の gh・glab のログインを使わないサービス（カンマ区切り）。アプリが、本人が選ぶまで使わないために入れる。
 * 環境変数なのは、アプリが起こすランナー・CLI にも同じ扱いが伝わるように。CLI をそのまま使う人・CI では入っていないので、今までどおり使う
 */
export const CLI_LOGIN_OFF_ENV = 'GNOSIS_ECHO_CLI_LOGIN_OFF';

const offServices = (): string[] => (process.env[CLI_LOGIN_OFF_ENV] ?? '').split(',').filter(Boolean);

/** この PC の gh（github）・glab（gitlab）のログインを使ってよいか */
export const cliLoginAllowed = (service: CliLoginService): boolean => !offServices().includes(service);

export function setCliLoginAllowed(service: CliLoginService, allowed: boolean): void {
  const off = offServices().filter((s) => s !== service);
  process.env[CLI_LOGIN_OFF_ENV] = (allowed ? off : [...off, service]).join(',');
}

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
