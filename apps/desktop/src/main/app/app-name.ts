import { createHash } from 'node:crypto';
import path from 'node:path';
import type { App } from 'electron';

/** 配布版の内部名は保存先・暗号鍵の識別に使うため変えず、表示だけ製品名にする。 */
export function appDisplayName(app: Pick<App, 'isPackaged' | 'getName'>): string {
  return app.isPackaged ? 'gnosis-echo' : app.getName();
}

/**
 * 開発起動の保存先。チェックアウト（worktree）ごとに分ける。
 * 同じ場所を共有すると、新しい worktree で起こしたアプリに、手元の本番のテスト先・記録・ログインが丸ごと見える。
 * `--user-data-dir` と GNOSIS_ECHO_USER_DATA（CLI と同じ変数）で明示したときはそちらが勝つ。
 */
export function devUserDataDir(shared: string, appPath: string): string {
  const root = path.resolve(appPath);
  const id = createHash('sha256').update(root).digest('hex').slice(0, 8);
  return path.join(path.dirname(shared), `desktop-dev-${id}`);
}

/** 開発版の名前と保存先。ready より前に呼ぶ。 */
export function configureAppName(
  app: Pick<App, 'isPackaged' | 'getPath' | 'setPath' | 'setName'> & { getAppPath?: () => string },
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = process.argv,
): void {
  if (app.isPackaged) return;
  const userData = app.getPath('userData');
  app.setName('gnosis-echo-dev');
  const explicit = argv.some((a) => a === '--user-data-dir' || a.startsWith('--user-data-dir='));
  if (explicit) app.setPath('userData', userData);
  else if (env.GNOSIS_ECHO_USER_DATA) app.setPath('userData', env.GNOSIS_ECHO_USER_DATA);
  else app.setPath('userData', devUserDataDir(userData, app.getAppPath?.() ?? process.cwd()));
}
