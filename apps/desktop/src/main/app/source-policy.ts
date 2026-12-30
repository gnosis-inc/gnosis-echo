/**
 * 「ソースから更新」の判断だけを集めた純粋関数。electron に依存しないので `node --test` で直接試せる
 * （source-policy.test.ts）。git・ビルド・入れ替えの副作用は source-updater.ts が持つ。
 *
 * ソースから更新 = 手元でビルドしたアプリが、ビルド元リポジトリの既定ブランチ（main）の進みを見つけ、
 * この PC でビルドし直して自分を入れ替える。配信先（ECHO_UPDATE_URL）も署名も要らないので、
 * 開発中の「マージ → 再パッケージ → /Applications に差し替え」をアプリの中で済ませられる。
 * macOS（.app）と Windows（フォルダ形式 win-unpacked）が対象。
 */
import { t } from '../i18n.ts';

/** ビルド時に main へ焼き込む、ビルド元の情報（electron.vite.config.ts の define）。 */
export type BuildInfo = {
  /** ビルドした checkout の HEAD。git の外でビルドしたときは null */
  commit: string | null;
  /** 追跡中のファイルに未コミットの変更があったか */
  dirty: boolean;
  /** origin の URL（認証情報は落としてある） */
  repoUrl: string | null;
  /** CI 上のビルドか。CI の成果物はビルド環境を持たない人にも配るので、ソースから更新の対象にしない */
  ci: boolean;
};

export type SourceOrigin = { commit: string; repoUrl: string; dirty: boolean };

/**
 * ビルド元 URL から認証情報（https://user:token@host/…）を落とす。
 * 焼き込んだ値はアプリを渡した相手にも読めるので、トークンを残さない。
 */
export function sanitizeRepoUrl(url: string | null | undefined): string | null {
  const text = url?.trim();
  if (!text) return null;
  return text.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1');
}

/**
 * git に渡してよいリモートか。https / ssh / scp 形式（git@host:path）/ 手元のパスだけを通す。
 * `-` で始まる値（オプションとして解釈される）や `ext::`（任意コマンドを実行できる）は通さない。
 */
export function isAllowedRepoUrl(url: string): boolean {
  if (/[\s\0]/.test(url)) return false;
  return /^(https:\/\/|ssh:\/\/|file:\/\/\/|\/|\w[\w.-]*@[\w.-]+:)[^-]/.test(url);
}

/**
 * このビルドが「ソースから更新」できるか。できるならビルド元を返す。
 * portable = Windows の単体 exe として起動している（一時フォルダに展開されて動くので入れ替えられない）。
 */
export function sourceOrigin(
  build: BuildInfo | undefined,
  platform: NodeJS.Platform,
  opts: { portable?: boolean } = {},
): SourceOrigin | null {
  // 入れ替えの手順を持っているのは macOS（.app）と Windows（フォルダ）だけ
  if (platform !== 'darwin' && platform !== 'win32') return null;
  if (opts.portable) return null;
  if (!build || build.ci) return null;
  if (!build.commit || !/^[0-9a-f]{40}$/.test(build.commit)) return null;
  if (!build.repoUrl || !isAllowedRepoUrl(build.repoUrl)) return null;
  return { commit: build.commit, repoUrl: build.repoUrl, dirty: build.dirty };
}

export function shortCommit(sha: string): string {
  return sha.slice(0, 7);
}

/**
 * アプリの中身になるパス（リポジトリのルートから）。差を数えるのはここに触れたコミットだけにする。
 * サイト（apps/site）・docs・design・CI の設定だけのコミットでは、ビルドし直しても同じアプリになる。
 */
export const APP_SOURCE_PATHS = ['apps/desktop', 'packages', 'package.json', 'package-lock.json', 'tsconfig.base.json'];

/** 既定ブランチとの差。ahead / behind が null = 今の版のコミットがリモートに無い（push していない）。 */
export type SourceDiff = { head: string; behind: number | null; ahead: number | null };

/**
 * 更新があるか、今の版に「main に無い変更」が含まれるか。
 * - behind > 0（main に今の版より先のコミットがある）なら更新あり
 * - 今の版が main より先・未コミットの変更入り・リモートに無いコミットのときは localOnly。
 *   更新すると main の内容に置き換わるので、押す前に知らせる
 */
export function decideSource(
  built: { commit: string; dirty: boolean },
  diff: SourceDiff,
): { available: boolean; localOnly: boolean } {
  if (diff.behind === null || diff.ahead === null) {
    return { available: diff.head !== built.commit, localOnly: true };
  }
  return { available: diff.behind > 0, localOnly: diff.ahead > 0 || built.dirty };
}

/** `git log` に渡す書式。件名と本文を制御文字で区切る（本文に改行が入るため）。 */
export const CHANGE_LOG_FORMAT = '%s%x1f%b%x1e';

/**
 * `git log --first-parent --format=CHANGE_LOG_FORMAT` の出力を、画面に出す見出しにする。
 * GitHub のマージコミットは件名が「Merge pull request #34 from …」で、PR の題は本文の 1 行目にある。
 */
export function changeTitles(log: string, max = 5): string[] {
  const titles: string[] = [];
  for (const record of log.split('\x1e')) {
    const [subject = '', body = ''] = record.split('\x1f');
    const s = subject.trim();
    if (!s) continue;
    const merge = /^Merge pull request #(\d+) from /.exec(s);
    const first = body
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '');
    titles.push(merge && first ? t('{title}（#{n}）', { title: first, n: merge[1] }) : s);
    if (titles.length >= max) break;
  }
  return titles;
}

/** ログインシェルに PATH を出させるときの目印。rc ファイルが何か表示しても PATH だけを取り出せるようにする。 */
export const PATH_MARK = '__ECHO_PATH__';

export function parseMarkedPath(stdout: string): string | null {
  const m = new RegExp(`${PATH_MARK}([^\\n]*?)${PATH_MARK}`).exec(stdout);
  const value = m?.[1].trim();
  return value ? value : null;
}

/** Finder から起動したアプリの PATH は最小限なので、ログインシェルから取れなかったときの足し分。 */
export function fallbackPath(current: string | undefined): string {
  const parts = (current ?? '').split(':').filter(Boolean);
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']) {
    if (!parts.includes(dir)) parts.push(dir);
  }
  return parts.join(':');
}

/** ビルドスクリプト（scripts/build-local.mjs）が標準出力に書く行の目印。 */
export const STEP_MARK = '::step::';
export const APP_MARK = '::app::';

/** ビルドスクリプトの出力 1 行から、進み具合（工程名）か出来上がった .app の場所を拾う。 */
export function parseBuildLine(line: string): { step: string } | { app: string } | null {
  const text = line.trim();
  if (text.startsWith(STEP_MARK)) return { step: text.slice(STEP_MARK.length).trim() };
  if (text.startsWith(APP_MARK)) return { app: text.slice(APP_MARK.length).trim() };
  return null;
}

/** git の失敗を、次に何を確かめればよいか分かる文にする。 */
export function gitErrorMessage(stderr: string): string {
  const text = stderr.trim();
  if (/Repository not found|Authentication failed|could not read Username|Permission denied|terminal prompts disabled/i.test(text)) {
    return t('ビルド元のリポジトリを読めませんでした（認証）。ターミナルで git fetch が通るアカウントか確かめてください');
  }
  if (/Could not resolve host|unable to access|Connection (refused|timed out)|Network is unreachable/i.test(text)) {
    return t('ビルド元のリポジトリに接続できませんでした（ネットワーク）');
  }
  const last = text.split('\n').filter(Boolean).pop() ?? t('git の実行に失敗しました');
  return last.slice(0, 300);
}

/**
 * アプリの実行ファイルから、入れ替える単位（macOS は .app、Windows は exe の入ったフォルダ）を求める。
 *   macOS   …/gnosis-echo.app/Contents/MacOS/gnosis-echo → …/gnosis-echo.app
 *   Windows D:\\gnosis\\gnosis-echo-app\\gnosis-echo.exe → D:\\gnosis\\gnosis-echo-app
 */
export function bundleFromExecPath(execPath: string, platform: NodeJS.Platform = 'darwin'): string | null {
  if (platform === 'win32') {
    const m = /^([a-zA-Z]:\\.*)\\[^\\]+\.exe$/i.exec(execPath);
    if (!m) return null;
    // ドライブ直下（D:\\gnosis-echo.exe）はフォルダごと入れ替えられない
    if (/^[a-zA-Z]:\\?$/.test(m[1])) return null;
    return m[1];
  }
  const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  if (!m) return null;
  // ダウンロードしたまま開いたアプリは読み取り専用の仮置き場（App Translocation）で動いていて、入れ替えられない
  if (m[1].includes('/AppTranslocation/')) return null;
  return m[1];
}

/**
 * Windows で 2 つのパスが同じドライブにあるか。別のドライブへの移動は rename でなくコピーになる（1GB 近いアプリでは数分）ので、
 * 入れ替えの前に新しい版をアプリの隣へ写しておくかの判断に使う。ドライブ文字で始まらないパス（UNC など）は「別」とみなす。
 */
export function sameWindowsDrive(a: string, b: string): boolean {
  const drive = (p: string) => /^([a-zA-Z]):[\\/]/.exec(p)?.[1].toLowerCase() ?? null;
  const da = drive(a);
  return da !== null && da === drive(b);
}

/**
 * 作業フォルダ（clone・node_modules・ビルド結果・前の版）の既定の置き場。どれも作り直せるのでキャッシュ扱い。
 *   macOS   ~/Library/Caches/jp.gnosis.echo.source-update
 *   Windows %LOCALAPPDATA%\\gnosis-echo\\source-update（Roaming に入れない。数百 MB をプロファイルと一緒に同期させないため）
 * 開発版（dev）は別の置き場にして、配布版の側に残った clone や前の版と混ざらないようにする。
 */
export function defaultWorkDir(platform: NodeJS.Platform, home: string, localAppData?: string, dev = false): string {
  if (platform === 'win32') {
    const local = localAppData?.trim() || `${home}\\AppData\\Local`;
    return `${local}\\${dev ? 'gnosis-echo-dev' : 'gnosis-echo'}\\source-update`;
  }
  const name = `jp.gnosis.echo${dev ? '.dev' : ''}.source-update`;
  return platform === 'darwin' ? `${home}/Library/Caches/${name}` : `${home}/.cache/${name}`;
}

/**
 * 入れ替える単位が作業フォルダの中（= これから消して作り直す場所）に無いか。
 * clone の release/ から直接起動していると、ビルドが動いているアプリ自身を消してしまう。
 */
export function isInside(dir: string, target: string, platform: NodeJS.Platform = 'darwin'): boolean {
  const norm = (p: string) => (platform === 'win32' ? p.replace(/\//g, '\\').toLowerCase() : p).replace(/[\\/]+$/, '');
  const sep = platform === 'win32' ? '\\' : '/';
  const a = norm(dir);
  const b = norm(target);
  return b === a || b.startsWith(a + sep);
}
