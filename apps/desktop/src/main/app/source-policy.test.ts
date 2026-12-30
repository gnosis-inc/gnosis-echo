// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PATH_MARK,
  bundleFromExecPath,
  changeTitles,
  decideSource,
  defaultWorkDir,
  fallbackPath,
  gitErrorMessage,
  isAllowedRepoUrl,
  isInside,
  parseBuildLine,
  parseMarkedPath,
  sameWindowsDrive,
  sanitizeRepoUrl,
  sourceOrigin,
  type BuildInfo,
} from './source-policy.ts';

const sha = (c: string) => c.repeat(40);
const build: BuildInfo = {
  commit: sha('a'),
  dirty: false,
  repoUrl: 'https://github.com/example/echo.git',
  ci: false,
};

test('sanitizeRepoUrl: URL に埋まった認証情報は焼き込まない', () => {
  assert.equal(sanitizeRepoUrl('https://user:tok@github.com/example/echo.git'), 'https://github.com/example/echo.git');
  assert.equal(sanitizeRepoUrl('https://tok@github.com/example/echo.git'), 'https://github.com/example/echo.git');
  assert.equal(sanitizeRepoUrl('https://github.com/example/echo.git'), 'https://github.com/example/echo.git');
  // scp 形式の git@ はユーザー名であって秘密ではないので残す
  assert.equal(sanitizeRepoUrl('git@github.com:example/echo.git'), 'git@github.com:example/echo.git');
  assert.equal(sanitizeRepoUrl('  '), null);
  assert.equal(sanitizeRepoUrl(null), null);
});

test('isAllowedRepoUrl: git にオプションやコマンドとして解釈される値を通さない', () => {
  assert.equal(isAllowedRepoUrl('https://github.com/example/echo.git'), true);
  assert.equal(isAllowedRepoUrl('git@github.com:example/echo.git'), true);
  assert.equal(isAllowedRepoUrl('ssh://git@github.com/example/echo.git'), true);
  assert.equal(isAllowedRepoUrl('/Users/me/src/echo.git'), true);
  assert.equal(isAllowedRepoUrl('--upload-pack=touch /tmp/x'), false);
  assert.equal(isAllowedRepoUrl('ext::sh -c "touch /tmp/x"'), false);
  assert.equal(isAllowedRepoUrl('http://github.com/example/echo.git'), false);
  assert.equal(isAllowedRepoUrl('https://github.com/a b'), false);
});

test('sourceOrigin: 手元でビルドした mac 版・Windows 版（フォルダ形式）だけが対象', () => {
  assert.deepEqual(sourceOrigin(build, 'darwin'), { commit: sha('a'), repoUrl: build.repoUrl, dirty: false });
  assert.deepEqual(sourceOrigin(build, 'win32'), { commit: sha('a'), repoUrl: build.repoUrl, dirty: false });
  assert.equal(sourceOrigin(build, 'linux'), null);
  // portable 版（単体 exe）は一時フォルダに展開されて動くので入れ替えられない
  assert.equal(sourceOrigin(build, 'win32', { portable: true }), null);
  assert.equal(sourceOrigin({ ...build, ci: true }, 'darwin'), null);
  assert.equal(sourceOrigin({ ...build, commit: null }, 'darwin'), null);
  assert.equal(sourceOrigin({ ...build, commit: 'main' }, 'darwin'), null);
  assert.equal(sourceOrigin({ ...build, repoUrl: null }, 'darwin'), null);
  assert.equal(sourceOrigin({ ...build, repoUrl: 'ext::sh' }, 'darwin'), null);
  assert.equal(sourceOrigin(undefined, 'darwin'), null);
});

test('decideSource: main が先に進んでいれば更新あり', () => {
  const built = { commit: sha('a'), dirty: false };
  assert.deepEqual(decideSource(built, { head: sha('b'), behind: 3, ahead: 0 }), { available: true, localOnly: false });
  assert.deepEqual(decideSource(built, { head: sha('a'), behind: 0, ahead: 0 }), { available: false, localOnly: false });
});

test('decideSource: main に無い変更が入った版は、更新で失われることを知らせる', () => {
  // 作業ブランチからビルドした版（main より先）。main が進んでいなければ更新は出さない
  assert.deepEqual(decideSource({ commit: sha('a'), dirty: false }, { head: sha('b'), behind: 0, ahead: 2 }), {
    available: false,
    localOnly: true,
  });
  assert.deepEqual(decideSource({ commit: sha('a'), dirty: false }, { head: sha('b'), behind: 1, ahead: 2 }), {
    available: true,
    localOnly: true,
  });
  // 未コミットの変更入り
  assert.deepEqual(decideSource({ commit: sha('a'), dirty: true }, { head: sha('b'), behind: 1, ahead: 0 }), {
    available: true,
    localOnly: true,
  });
  // push していないコミットからビルドした版（リモートに無い）
  assert.deepEqual(decideSource({ commit: sha('a'), dirty: false }, { head: sha('b'), behind: null, ahead: null }), {
    available: true,
    localOnly: true,
  });
});

test('changeTitles: マージコミットは PR の題にする', () => {
  const log = [
    'Merge pull request #34 from example/run-records\x1f実行記録を SQLite に残す\n\n本文\x1e',
    '\n直接入れたコミット\x1f\x1e',
    '\nMerge pull request #32 from example/branch-tabs\x1f\x1e',
  ].join('');
  assert.deepEqual(changeTitles(log), [
    '実行記録を SQLite に残す（#34）',
    '直接入れたコミット',
    'Merge pull request #32 from example/branch-tabs',
  ]);
  assert.deepEqual(changeTitles(log, 1), ['実行記録を SQLite に残す（#34）']);
  assert.deepEqual(changeTitles(''), []);
});

test('parseMarkedPath: rc ファイルの出力に埋もれた PATH を取り出す', () => {
  assert.equal(parseMarkedPath(`welcome!\n${PATH_MARK}/opt/homebrew/bin:/usr/bin${PATH_MARK}\n`), '/opt/homebrew/bin:/usr/bin');
  assert.equal(parseMarkedPath('nothing'), null);
  assert.equal(parseMarkedPath(`${PATH_MARK}${PATH_MARK}`), null);
});

test('fallbackPath: Homebrew などの定番の場所を足す', () => {
  assert.equal(fallbackPath('/usr/bin:/bin'), '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin');
  assert.equal(fallbackPath(undefined), '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin');
});

test('parseBuildLine: 工程名と出来上がりの場所だけを拾う', () => {
  assert.deepEqual(parseBuildLine('::step::依存を入れています\n'), { step: '依存を入れています' });
  assert.deepEqual(parseBuildLine('::app::/tmp/x/gnosis-echo.app'), { app: '/tmp/x/gnosis-echo.app' });
  assert.equal(parseBuildLine('npm warn something'), null);
});

test('gitErrorMessage: 認証とネットワークを見分ける', () => {
  assert.match(gitErrorMessage('remote: Repository not found.\nfatal: repository not found'), /認証/);
  assert.match(gitErrorMessage("fatal: unable to access 'https://x/': Could not resolve host: x"), /ネットワーク/);
  assert.equal(gitErrorMessage('warning: a\nfatal: bad object abc'), 'fatal: bad object abc');
});

test('bundleFromExecPath: 入れ替えられる場所の .app だけを返す', () => {
  assert.equal(
    bundleFromExecPath('/Applications/gnosis-echo.app/Contents/MacOS/gnosis-echo'),
    '/Applications/gnosis-echo.app',
  );
  assert.equal(bundleFromExecPath('/usr/local/bin/electron'), null);
  assert.equal(
    bundleFromExecPath('/private/var/folders/x/AppTranslocation/ABC/d/gnosis-echo.app/Contents/MacOS/gnosis-echo'),
    null,
  );
});

test('bundleFromExecPath (Windows): exe の入ったフォルダを返す', () => {
  assert.equal(bundleFromExecPath('D:\\gnosis\\gnosis-echo-app\\gnosis-echo.exe', 'win32'), 'D:\\gnosis\\gnosis-echo-app');
  assert.equal(
    bundleFromExecPath('C:\\Users\\me\\AppData\\Local\\Programs\\gnosis-echo\\gnosis-echo.EXE', 'win32'),
    'C:\\Users\\me\\AppData\\Local\\Programs\\gnosis-echo',
  );
  assert.equal(bundleFromExecPath('D:\\gnosis-echo.exe', 'win32'), null);
  assert.equal(bundleFromExecPath('D:\\gnosis\\node', 'win32'), null);
  assert.equal(bundleFromExecPath('/Applications/gnosis-echo.app/Contents/MacOS/gnosis-echo', 'win32'), null);
});

test('sameWindowsDrive: ドライブ文字が同じときだけ同じドライブ', () => {
  assert.equal(sameWindowsDrive('D:\\gnosis\\gnosis-echo-app', 'D:\\gnosis\\gnosis-echo-app.new'), true);
  assert.equal(sameWindowsDrive('d:\\gnosis\\app', 'D:/other'), true);
  assert.equal(sameWindowsDrive('D:\\gnosis\\app', 'C:\\Users\\me\\AppData\\Local\\gnosis-echo\\source-update\\repo'), false);
  // UNC・相対パスはドライブが分からないので「別」として、入れ替えスクリプトのコピーの経路に任せる
  assert.equal(sameWindowsDrive('\\\\server\\share\\app', '\\\\server\\share\\app.new'), false);
  assert.equal(sameWindowsDrive('gnosis-echo-app', 'gnosis-echo-app.new'), false);
});

test('defaultWorkDir: OS ごとのキャッシュの置き場', () => {
  assert.equal(defaultWorkDir('darwin', '/Users/me'), '/Users/me/Library/Caches/jp.gnosis.echo.source-update');
  assert.equal(
    defaultWorkDir('win32', 'C:\\Users\\me', 'C:\\Users\\me\\AppData\\Local'),
    'C:\\Users\\me\\AppData\\Local\\gnosis-echo\\source-update',
  );
  // LOCALAPPDATA が無いときはホームから組む
  assert.equal(defaultWorkDir('win32', 'C:\\Users\\me'), 'C:\\Users\\me\\AppData\\Local\\gnosis-echo\\source-update');
  assert.equal(defaultWorkDir('linux', '/home/me'), '/home/me/.cache/jp.gnosis.echo.source-update');
  // 開発版は別の置き場
  assert.equal(defaultWorkDir('darwin', '/Users/me', undefined, true), '/Users/me/Library/Caches/jp.gnosis.echo.dev.source-update');
  assert.equal(defaultWorkDir('win32', 'C:\\Users\\me', 'D:\\L', true), 'D:\\L\\gnosis-echo-dev\\source-update');
});

test('isInside: 作業フォルダの中から起動していないかを見分ける', () => {
  assert.equal(isInside('/Users/me/Library/Caches/x', '/Users/me/Library/Caches/x/repo/apps/desktop/release/mac-arm64/gnosis-echo.app'), true);
  assert.equal(isInside('/Users/me/Library/Caches/x', '/Applications/gnosis-echo.app'), false);
  assert.equal(isInside('/Users/me/Library/Caches/x', '/Users/me/Library/Caches/xy/app'), false);
  assert.equal(isInside('C:\\Users\\me\\AppData\\Local\\gnosis-echo\\source-update', 'c:\\users\\me\\appdata\\local\\gnosis-echo\\source-update\\repo\\apps\\desktop\\release\\win-unpacked', 'win32'), true);
  assert.equal(isInside('C:\\Users\\me\\AppData\\Local\\gnosis-echo\\source-update', 'D:\\gnosis\\gnosis-echo-app', 'win32'), false);
});
