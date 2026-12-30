import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * echo の版。同じ PC に並べて入れても、データ・秘密・キーチェーンの鍵が混ざらないように分ける（#1704）。
 *
 * - release = 配布版（gnosis-echo）。置き場は最初の版から変えない
 * - dev = 開発版（gnosis-echo-dev）。`npm run package:local -- --edition dev` で作り、普段の開発に使う
 *
 * 分けるのは userData・~/.gnosis-echo-dev（秘密と許可の一覧）・キーチェーンのサービス名。
 * 動いているアプリの口（apps）と、作り直せる道具・写し（appium・ref-cache）は、今までどおり ~/.gnosis-echo を両方で使う
 */
export type Edition = 'release' | 'dev';

/** アプリ本体と同梱のランチャーが、自分の版を子（ランナー・CLI）に伝える環境変数 */
export const EDITION_ENV = 'GNOSIS_ECHO_EDITION';

/** 開発版の package.json の name。Electron はここから userData の場所と safeStorage の鍵の名前を決める（electron-builder.config.cjs と揃える） */
export const DEV_PACKAGE_NAME = '@gnosis-echo/desktop-dev';

/** その版のアプリの userData。env の GNOSIS_ECHO_USER_DATA は見ない（見るのは identity の appUserDataDir） */
export function editionUserData(edition: Edition, env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME ?? env.USERPROFILE ?? '';
  const base =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? (env.APPDATA ?? path.join(home, 'AppData', 'Roaming'))
        : (env.XDG_CONFIG_HOME ?? path.join(home, '.config'));
  return path.join(base, '@gnosis-echo', edition === 'dev' ? 'desktop-dev' : 'desktop');
}

/**
 * いま動いているものの版。アプリと同梱の CLI は環境変数で決まる。
 * ソースから動かすもの（npm run dev・リポジトリの CLI）は、この PC に開発版のデータがあれば開発版に付く
 * （配布版のデータを消して確かめているときに、開発の作業が配布版へ書き込まないように）。無ければ今までどおり
 */
export function currentEdition(env: NodeJS.ProcessEnv = process.env): Edition {
  const named = env[EDITION_ENV];
  if (named === 'dev' || named === 'release') return named;
  if (env.GNOSIS_ECHO_BUNDLED) return 'release';
  return fs.existsSync(editionUserData('dev', env)) ? 'dev' : 'release';
}

/** 版ごとに分けて持つものの置き場（秘密・許可の一覧） */
export function editionHome(edition: Edition = currentEdition()): string {
  return path.join(os.homedir(), edition === 'dev' ? '.gnosis-echo-dev' : '.gnosis-echo');
}

/** OS のキーチェーンのサービス名。gnosis-echo → gnosis-echo-dev、gnosis-echo-origins → gnosis-echo-dev-origins */
export function editionService(service: string, edition: Edition = currentEdition()): string {
  return edition === 'dev' ? service.replace(/^gnosis-echo(?=$|-)/, 'gnosis-echo-dev') : service;
}
