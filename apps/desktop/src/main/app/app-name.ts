import { createHash } from 'node:crypto';
import path from 'node:path';
import type { App } from 'electron';
import { DEV_PACKAGE_NAME } from '@gnosis-echo/core';

/**
 * 入れて使う開発版（gnosis-echo-dev.app）か。`package:local -- --edition dev` が package.json の name を変えて作る（core の edition.ts）。
 * npm run dev は false（isPackaged でない）
 */
export function isDevEdition(app: Pick<App, 'isPackaged' | 'getName'>): boolean {
  return app.isPackaged && app.getName() === DEV_PACKAGE_NAME;
}

/** 配布版の内部名は保存先・暗号鍵の識別に使うため変えず、表示だけ製品名にする。 */
export function appDisplayName(app: Pick<App, 'isPackaged' | 'getName'>): string {
  if (isDevEdition(app)) return 'gnosis-echo-dev';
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

/**
 * 開発起動で、mac の HOME が差し替えられているか（試験・測定・エージェントのスクリプトが使い捨ての HOME で起こしたとき）。
 * そこにはログインキーチェーンが無く、Chromium がクッキーの鍵（gnosis-echo-dev Key）を作るところで
 * 「キーチェーンが見つかりません」の窓が人の画面に出て止まる。真なら Chromium の仮のキーチェーンを使う。
 */
export function needsMockKeychain(isPackaged: boolean, platform: NodeJS.Platform, home: string, accountHome: string): boolean {
  return !isPackaged && platform === 'darwin' && path.resolve(home) !== path.resolve(accountHome);
}
