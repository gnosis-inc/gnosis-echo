// 開発版（gnosis-echo-dev）と配布版（gnosis-echo）を、この Mac で別々のアプリとして入れる・空にする（#1704）。
//
//   npm run edition -- switch                                    最初の 1 回: 今の echo を開発版に引き継ぎ、配布版を空で入れ直して両方開く
//   npm run edition -- status                                    両方の状態
//   npm run edition -- install dev [--from <.app>]                この checkout から開発版を作って入れる
//   npm run edition -- copy-data [--replace] [--without-keys]     配布版のデータを開発版へ写す（配布版の側は変えない）
//   npm run edition -- install release [--channel rc|dev] [--from <.app>]  配布中の版を入れる（--from は手元で作った配布版）
//   npm run edition -- reset release [--full] [--open]            配布版のデータをよけて、初回と同じ空の状態にする
//   npm run edition -- restore release                            よけたデータを戻す
//
// 分けているもの（置き場・鍵の名前）は packages/core/src/edition.ts。データは消さず、同じディスクの隣のフォルダへ移すだけ。
// 鍵が変わる操作（--full・--replace）では、前の鍵もキーチェーンの別の名前に残し、restore でデータと一緒に戻す。
// --full は mac の許可（通知など）も消す。これは戻らず、次に使うときに mac が聞き直す。
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FEED = 'https://gnosis-echo.com/update';
const TEAM = 'anchor apple generic and certificate leaf[subject.OU] = "YDVYGLKK89"';
/** 試すとき用のアプリの置き場。HOME と一緒に使い捨ての場所へ向ける。HOME を見ない mac の設定（defaults・tccutil）には触らない */
const trialApps = process.env.ECHO_EDITION_APPLICATIONS;
const LABEL = { release: '配布版', dev: '開発版' };

export class Stop extends Error {}
const stop = (message) => {
  throw new Stop(message);
};

/** 版ごとの置き場。試験は home と applications を使い捨ての場所に向ける */
export function placesOf(edition, { home = os.homedir(), applications = '/Applications' } = {}) {
  const dev = edition === 'dev';
  const support = path.join(home, 'Library', 'Application Support', '@gnosis-echo');
  const id = dev ? 'jp.gnosis.echo.dev' : 'jp.gnosis.echo';
  const own = path.join(home, dev ? '.gnosis-echo-dev' : '.gnosis-echo');
  return {
    edition,
    id,
    support,
    app: path.join(applications, dev ? 'gnosis-echo-dev.app' : 'gnosis-echo.app'),
    userData: path.join(support, dev ? 'desktop-dev' : 'desktop'),
    vault: path.join(own, 'secrets.sealed'),
    refAllowed: path.join(own, 'ref-allowed.json'),
    /** mac がアプリの ID ごとに置くもの（窓の位置・通信のキャッシュ） */
    system: [
      path.join(home, 'Library', 'Saved Application State', `${id}.savedState`),
      path.join(home, 'Library', 'HTTPStorages', id),
      path.join(home, 'Library', 'Caches', id),
    ],
    /** キーチェーンの鍵（service, account）。1 つ目はログイン状態と秘密の鍵、2 つ目は Electron の safeStorage の鍵 */
    keys: [
      [dev ? 'gnosis-echo-dev' : 'gnosis-echo', 'GNOSIS_ECHO_SESSION_KEY'],
      [`@gnosis-echo/desktop${dev ? '-dev' : ''} Safe Storage`, `@gnosis-echo/desktop${dev ? '-dev' : ''} Key`],
    ],
  };
}

const realRun = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });

/** そのアプリ（から動く CLI・ランナーも）か、そのデータを開いているアプリが動いているか */
export function isRunning(p, run = realRun) {
  const comms = (run('ps', ['-axo', 'comm=']).stdout ?? '').split('\n');
  if (comms.some((c) => c.trim().startsWith(`${p.app}/`))) return true;
  try {
    // Chromium が userData に張る「ホスト名-PID」の印。落ちたあとも残るので、生きているかまで見る
    const pid = Number(/-(\d+)$/.exec(fs.readlinkSync(path.join(p.userData, 'SingletonLock')))?.[1]);
    if (!pid) return false;
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

const mustBeQuit = (p, run) => {
  if (isRunning(p, run)) stop(`${LABEL[p.edition]}（${path.basename(p.app, '.app')}）が動いています。終了してから、もう一度実行してください`);
};

const stampOf = (now = new Date()) => now.toISOString().replace(/[:.]/g, '-');
const backupPrefix = (edition) => `backup-${edition}-`;

export function listBackups(p) {
  if (!fs.existsSync(p.support)) return [];
  return fs
    .readdirSync(p.support)
    .filter((n) => n.startsWith(backupPrefix(p.edition)) && fs.existsSync(path.join(p.support, n, 'manifest.json')))
    .sort()
    .map((n) => path.join(p.support, n));
}

const manifestOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const writeManifest = (dir, m) => fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(m, null, 2)}\n`, { mode: 0o600 });
/** よけた鍵の名前。アプリは見ない */
const keptKeys = (p, tag) => p.keys.map(([service, account]) => [`${service} ${tag}`, account]);

/**
 * データを隣のフォルダへ移す。移すものが無ければ null。途中で失敗したら、移した分を戻す。
 * keyring を渡すと（このあと鍵が変わるとき）鍵も残す。鍵を書いていない前のよけたデータも同じ鍵で開くので、同じ印を付ける
 */
export function setAside(p, { now = new Date(), keyring } = {}) {
  const from = [p.userData, p.vault, p.refAllowed, ...p.system].filter((f) => fs.existsSync(f));
  const older = keyring ? listBackups(p).filter((b) => !manifestOf(b).keys) : [];
  if (from.length === 0 && older.length === 0) return null;
  const tag = `${backupPrefix(p.edition)}${stampOf(now)}`;
  const dir = path.join(p.support, tag);
  if (keyring) keyring.copy(p.keys, keptKeys(p, tag));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const items = from.map((f, i) => ({ from: f, name: `${i}-${path.basename(f)}` }));
  const keys = keyring ? { keys: tag } : {};
  writeManifest(dir, { edition: p.edition, items, ...keys });
  for (const b of older) writeManifest(b, { ...manifestOf(b), ...keys });
  const moved = [];
  try {
    for (const it of items) {
      fs.renameSync(it.from, path.join(dir, it.name));
      moved.push(it);
    }
  } catch (e) {
    for (const it of moved.reverse()) fs.renameSync(path.join(dir, it.name), it.from);
    // 鍵の印を付けた前のデータがあるので、よけた鍵は消さない
    fs.rmSync(path.join(dir, 'manifest.json'));
    fs.rmdirSync(dir);
    throw e;
  }
  return dir;
}

/** よけたフォルダの中身を元の場所へ入れる。途中で失敗したら、入れた分をよけたフォルダへ戻す */
function bringBack(p, dir, keyring) {
  const { items, keys } = manifestOf(dir);
  if (keys) keyring?.copy(keptKeys(p, keys), p.keys);
  const moved = [];
  try {
    for (const it of items) {
      fs.mkdirSync(path.dirname(it.from), { recursive: true, mode: 0o700 });
      fs.renameSync(path.join(dir, it.name), it.from);
      moved.push(it);
    }
  } catch (e) {
    for (const it of moved.reverse()) fs.renameSync(it.from, path.join(dir, it.name));
    throw e;
  }
  fs.rmSync(path.join(dir, 'manifest.json'));
  fs.rmdirSync(dir);
  if (keys && !listBackups(p).some((b) => manifestOf(b).keys === keys)) keyring?.remove(keptKeys(p, keys));
}

/** よけたデータを、そのときの鍵と一緒に戻す。今あるデータ（と鍵）は消さずに、入れ替わりでよける。失敗したら今のデータと鍵に戻す */
export function restore(p, backup, { now = new Date(), keyring } = {}) {
  const { edition, items, keys } = manifestOf(backup);
  const allowed = new Set([p.userData, p.vault, p.refAllowed, ...p.system]);
  if (edition !== p.edition || !items.every((it) => allowed.has(it.from) && path.basename(it.name) === it.name)) stop(`戻し先が合いません: ${backup}`);
  const replaced = setAside(p, { now, keyring: keys ? keyring : undefined });
  try {
    bringBack(p, backup, keyring);
  } catch (e) {
    if (!replaced) throw e;
    try {
      // 鍵に何も書いていないと分かっているときは、鍵には触らない（また断られて戻せなくなるのを避ける）
      bringBack(p, replaced, e.keysUntouched ? { copy() {}, remove: keyring.remove } : keyring);
    } catch {
      stop(`${e.message}\n今までのデータも元の場所に戻せませんでした。消えてはいません。ここにあります: ${replaced}`);
    }
    throw e;
  }
  return replaced;
}

/** この PC の普段使いのデータが、まだ配布版の側にあるとき（開発版へ写す前）は、うっかり空にしない */
export function resetProblem(edition, places) {
  if (edition === 'dev') return '開発版は普段使いのデータです。空にするなら --force を付けてください';
  if (!fs.existsSync(places.release.userData) || fs.existsSync(path.join(places.dev.userData, 'settings.json'))) return null;
  return [
    '開発版のデータがまだありません。いま配布版の場所にあるのは、普段使いのデータかもしれません。',
    '先に `npm run edition -- install dev` と `npm run edition -- copy-data` で開発版へ写してください（要らないデータなら --force）',
  ].join('\n');
}

/** データの中の、テスト先のフォルダの絶対パスを新しい置き場に書き換えるファイル（ほかのファイルは相対で持っている） */
const PATH_FILES = ['settings.json', path.join('browser', 'other-targets.json')];

/** 設定が覚えているテスト先のうち、userData の中にあるもの */
export function rootsIn(userData, settings) {
  const all = [settings.currentProject, ...(settings.targets ?? []), ...(settings.recent ?? []), ...Object.keys(settings.targetInfo ?? {})];
  return [...new Set(all)].filter((r) => typeof r === 'string' && r.startsWith(`${userData}/`) && fs.existsSync(r));
}

/**
 * userData を写し、置き場の変わったテスト先が前と同じ鍵（ログイン・記録・証拠のフォルダ名）を使い続けるようにする。
 * できあがるまでは別の名前に置き、最後に rename する。core は packages/core（鍵の決め方はアプリと同じものを使う）
 */
export function copyUserData(from, to, core, copy) {
  const tmp = `${to}.copying`;
  fs.rmSync(tmp, { recursive: true, force: true }); // 前回途中で止まった写し（この名前はここでしか作らない）
  copy(from, tmp);
  for (const n of fs.readdirSync(tmp)) if (n.startsWith('Singleton')) fs.rmSync(path.join(tmp, n), { force: true });
  const settings = JSON.parse(fs.readFileSync(path.join(from, 'settings.json'), 'utf8'));
  const warnings = [];
  for (const root of rootsIn(from, settings)) {
    const rel = path.relative(from, root);
    const key = core.sessionKeys(root).key;
    const id = core.repoIdentitySync(path.join(tmp, rel));
    if (!id) {
      warnings.push(`${rel}: git 管理でないので、保存したログインと過去の記録は引き継げません`);
      continue;
    }
    if (id.relative === '') fs.writeFileSync(path.join(id.repoDir, core.KEY_FILE), `${key}\n`);
    else core.keepKeyAt(id, key);
    if (fs.existsSync(path.join(id.repoDir, 'worktrees'))) warnings.push(`${rel}: 別の作業フォルダ（git worktree）は元のリポジトリにつながったままです`);
  }
  for (const f of PATH_FILES) {
    const file = path.join(tmp, f);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8').replaceAll(`${from}/`, `${to}/`);
    JSON.parse(text);
    fs.writeFileSync(file, text);
  }
  fs.renameSync(tmp, to);
  return [...new Set(warnings)];
}

/** APFS の複製（一瞬で、容量も増えない）。できないディスクではふつうに写す */
function cloneTree(from, to) {
  if (realRun('/bin/cp', ['-cRp', from, to]).status === 0) return;
  fs.rmSync(to, { recursive: true, force: true });
  execFileSync('/usr/bin/ditto', [from, to]);
}

/**
 * キーチェーンの鍵を別の名前に写す。app 自身に読み書きさせるので、できた項目は app のものになり、以後は確認が出ない
 * （ほかの版の鍵を読むときだけ mac が確認を出す）。値は引数にも画面にも出さない。無い鍵は写さず、読めなければ何も書かない
 */
const READ_FAILED = 3; // まだ何も書いていない
const COPY_KEYS = `
const { createRequire } = require('node:module');
const { Entry } = createRequire(process.argv[1])('@napi-rs/keyring');
let pairs;
try {
  pairs = JSON.parse(process.argv[2]).map(([from, to]) => [new Entry(...from).getPassword(), to]);
} catch {
  process.exit(${READ_FAILED});
}
for (const [value, to] of pairs) if (value) new Entry(...to).setPassword(value);
`;
function keyringOf(app) {
  return {
    copy(from, to) {
      const has = ([service, account]) => realRun('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account]).status === 0;
      const pairs = from.map((k, i) => [k, to[i]]).filter(([k]) => has(k));
      if (pairs.length === 0) return;
      const exe = path.join(app, 'Contents', 'MacOS', 'gnosis-echo');
      if (!fs.existsSync(exe)) stop(`鍵を扱うのにアプリが要ります。先に入れてください: ${app}`);
      const r = realRun(exe, ['-e', COPY_KEYS, path.join(app, 'Contents', 'Resources', 'runner', 'cli.cjs'), JSON.stringify(pairs)], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      if (r.status !== 0) {
        const e = new Stop('キーチェーンの鍵を写せませんでした（mac の確認で許可されなかったなど）');
        throw Object.assign(e, { keysUntouched: r.status === READ_FAILED });
      }
    },
    remove(keys) {
      for (const [service, account] of keys) realRun('/usr/bin/security', ['delete-generic-password', '-s', service, '-a', account]);
    },
  };
}

/**
 * まとめた置き場（secrets.sealed）へまだ移っていない、前の版の秘密の数。アプリは読んだときに移すので、一度も使っていないと残る。
 * text は security dump-keychain（-d なし。名前だけで、値は出ず確認も出ない）。前の版のログインは今の版が読まないので数えない
 */
export function oldSecretCount(text) {
  return text.split(/^keychain: /m).filter((item) => {
    const account = /"acct"<blob>="([^"]*)"/.exec(item)?.[1] ?? '';
    return /"svce"<blob>="gnosis-echo"/.test(item) && account !== 'GNOSIS_ECHO_SESSION_KEY' && !account.startsWith('GNOSIS_ECHO_LOGIN_');
  }).length;
}
const oldSecrets = () => oldSecretCount(realRun('/usr/bin/security', ['dump-keychain'], { maxBuffer: 256 * 1024 * 1024 }).stdout ?? '');

/** latest-mac.yml などから、zip の名前と sha512 を読む */
export function zipOfFeed(text) {
  const m = /- url: (\S+\.zip)\n\s+sha512: (\S+)/.exec(text);
  if (!m || path.basename(m[1]) !== m[1]) return null;
  return { file: m[1], sha512: m[2], version: /^version: (\S+)/m.exec(text)?.[1] ?? '?' };
}

async function downloadRelease(channel, work) {
  const feed = `${FEED}/${channel}-mac.yml`;
  const res = await fetch(feed);
  if (!res.ok) stop(`配布中の版を確かめられませんでした（${feed}: ${res.status}）`);
  const zip = zipOfFeed(await res.text());
  if (!zip) stop(`配信の一覧に mac 用の zip がありません: ${feed}`);
  console.log(`gnosis-echo ${zip.version} をダウンロードしています…`);
  const file = path.join(work, zip.file);
  const body = await fetch(`${FEED}/${zip.file}`);
  if (!body.ok || !body.body) stop(`ダウンロードできませんでした（${body.status}）`);
  const hash = createHash('sha512');
  const tee = new Transform({ transform: (chunk, _enc, done) => (hash.update(chunk), done(null, chunk)) });
  await pipeline(Readable.fromWeb(body.body), tee, fs.createWriteStream(file));
  if (hash.digest('base64') !== zip.sha512) stop('ダウンロードした中身が、配信の一覧の sha512 と合いません');
  const out = path.join(work, 'app');
  execFileSync('/usr/bin/ditto', ['-x', '-k', file, out]);
  const app = path.join(out, 'gnosis-echo.app');
  if (realRun('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${TEAM}`, app]).status !== 0) stop('ダウンロードしたアプリの署名が gnosis のものではありません');
  return app;
}

function bundleId(app) {
  return (realRun('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(app, 'Contents', 'Info.plist')]).stdout ?? '').trim();
}

/** アプリを置く。前からあるものはゴミ箱へ（ID の違うアプリは置かない） */
function place(p, app, home = os.homedir()) {
  if (bundleId(app) !== p.id) stop(`${LABEL[p.edition]}ではないアプリです（${bundleId(app) || 'ID が読めません'}）: ${app}`);
  const next = `${p.app}.new`;
  fs.rmSync(next, { recursive: true, force: true }); // 前回途中で止まった写し
  cloneTree(app, next);
  if (fs.existsSync(p.app)) {
    const trash = path.join(home, '.Trash', `${path.basename(p.app, '.app')} ${stampOf()}.app`);
    fs.renameSync(p.app, trash);
    console.log(`前のアプリはゴミ箱に移しました: ${trash}`);
  }
  fs.renameSync(next, p.app);
  console.log(`入れました: ${p.app}`);
}

function buildDev(places) {
  const seed = [places.dev.app, places.release.app].find((a) => fs.existsSync(a));
  const args = [path.join(repoRoot, 'apps/desktop/scripts/build-local.mjs'), '--edition', 'dev', ...(seed ? ['--seed-from', seed] : [])];
  const r = spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 256 * 1024 * 1024 });
  const app = /^::app::(.+)$/m.exec(r.stdout ?? '')?.[1];
  if (r.status !== 0 || !app) stop(`開発版を作れませんでした\n${(r.stdout ?? '').split('\n').slice(-15).join('\n')}`);
  return app;
}

function status(places) {
  for (const p of [places.dev, places.release]) {
    const there = fs.existsSync(p.app);
    const version = there ? (realRun('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(p.app, 'Contents', 'Info.plist')]).stdout ?? '').trim() : '';
    const source = there && !fs.existsSync(path.join(p.app, 'Contents', 'Resources', 'app-update.yml')) ? '（手元で作った版）' : '';
    console.log(`${LABEL[p.edition]}  ${path.basename(p.app, '.app')}`);
    console.log(`  アプリ  ${there ? `${version}${source}${isRunning(p) ? ' 動いています' : ''}` : '入っていません'}`);
    console.log(`  データ  ${fs.existsSync(p.userData) ? p.userData : 'ありません（次に開くと初回の画面から）'}`);
    for (const b of listBackups(p)) console.log(`  よけたデータ  ${b}`);
  }
}

/** switch を始めてよいか。開発版のデータがもうあれば、写したものか開いただけかを見分けられないので、人に選んでもらう */
export function switchProblem(places) {
  if (!fs.existsSync(path.join(places.release.userData, 'settings.json'))) return '配布版の側に、開発版へ写すデータがありません';
  if (!fs.existsSync(places.dev.userData)) return null;
  return [
    '開発版のデータがもうあります。',
    '- 開発版を開いてみただけなら: `npm run edition -- copy-data --replace` で今のデータに置き換えてから、下の 2 つ',
    '- もう写してあるなら: `npm run edition -- install release` と `npm run edition -- reset release --open`',
  ].join('\n');
}

/** 今の echo を開発版に引き継ぎ、配布版を空で入れ直す。通信で失敗しうるダウンロードは、データに触る前に済ませる */
async function switchEditions(places) {
  const { release, dev } = places;
  const problem = switchProblem(places);
  if (problem) stop(problem);
  mustBeQuit(release);
  mustBeQuit(dev);
  if (!fs.existsSync(dev.app)) await main(['install', 'dev']);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-edition-'));
  try {
    const app = await downloadRelease('latest', work);
    await main(['copy-data']);
    await main(['install', 'release', '--from', app]);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  await main(['reset', 'release']);
  if (trialApps) return; // 試すときは、本物の HOME で開かないように
  for (const p of [release, dev]) execFileSync('/usr/bin/open', [p.app]);
}

async function main(argv) {
  const [command, target] = argv.filter((a, i) => !a.startsWith('--') && !['--from', '--channel'].includes(argv[i - 1]));
  const flag = (name) => argv.includes(name);
  const option = (name) => (flag(name) ? (argv[argv.indexOf(name) + 1] ?? stop(`${name} の値がありません`)) : undefined);
  if (process.platform !== 'darwin') stop('mac だけで使えます（Windows は docs/development.md の「開発版と配布版を分ける」）');
  const at = trialApps ? { applications: trialApps } : {};
  const places = { dev: placesOf('dev', at), release: placesOf('release', at) };
  const p = places[target];
  if (command === 'status') return status(places);
  if (command === 'switch') return switchEditions(places);

  if (command === 'copy-data') {
    const { release, dev } = places;
    if (!fs.existsSync(path.join(release.userData, 'settings.json'))) stop('配布版の側に、写すデータがありません');
    if (!fs.existsSync(dev.app)) stop('先に `npm run edition -- install dev` で開発版を入れてください');
    mustBeQuit(release);
    mustBeQuit(dev);
    if (fs.existsSync(dev.userData) && !flag('--replace')) stop('開発版のデータがもうあります。置き換えるなら --replace を付けてください（今のデータはよけて残します）');
    const core = createRequire(import.meta.url)(path.join(repoRoot, 'packages/core/dist/index.js'));
    const keys = !flag('--without-keys');
    const keyring = keyringOf(dev.app);
    // 開発版を一度でも開いていれば鍵がある。上書きする前に、データと一緒に残す
    const kept = setAside(dev, { keyring: keys ? keyring : undefined });
    if (kept) console.log(`前の開発版のデータはここに残しました: ${kept}`);
    let warnings;
    try {
      if (keys) {
        console.log('鍵を写します。mac が確認を出したら「許可」を押してください（2 回）');
        keyring.copy(release.keys, dev.keys);
      }
      warnings = copyUserData(release.userData, dev.userData, core, cloneTree);
      fs.mkdirSync(path.dirname(dev.vault), { recursive: true, mode: 0o700 });
      // 鍵が無ければ開けないので、秘密のファイルは鍵と一緒のときだけ写す
      for (const k of keys ? ['vault', 'refAllowed'] : ['refAllowed']) if (fs.existsSync(release[k])) fs.copyFileSync(release[k], dev[k]);
    } catch (e) {
      if (kept) restore(dev, kept, { keyring });
      console.error('写せませんでした。配布版の側は変えていません。ログインし直してよければ --without-keys で写せます');
      throw e;
    }
    for (const w of warnings) console.log(`注意: ${w}`);
    const old = keys ? oldSecrets() : 0;
    if (old) console.log(`注意: 前の版の形でキーチェーンに残っている秘密 ${old} 件は写していません。開発版で使うものは登録し直してください`);
    console.log('注意: 配布版を空にするまで、両方を同時に開かないでください。同じ定期実行が 2 回走り、片方のサインアウトがもう片方にも効くことがあります');
    console.log('写しました。配布版の側は変えていません');
    return;
  }

  if (!p) stop('使い方は scripts/edition.mjs の先頭にあります: switch | status | install dev|release | copy-data | reset release | restore release');
  if (command === 'install') {
    mustBeQuit(p);
    const problem = target === 'release' && fs.existsSync(p.app) && !flag('--force') ? resetProblem('release', places) : null;
    if (problem) stop(problem);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-edition-'));
    try {
      const channel = option('--channel') ?? 'latest';
      if (!['latest', 'rc', 'dev'].includes(channel)) stop(`--channel は latest / rc / dev です: ${channel}`);
      const from = option('--from');
      const app = from ? path.resolve(from) : target === 'dev' ? buildDev(places) : await downloadRelease(channel, work);
      mustBeQuit(p); // 作っている間に開かれていないか
      place(p, app);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  } else if (command === 'reset') {
    mustBeQuit(p);
    const problem = flag('--force') ? null : resetProblem(target, places);
    if (problem) stop(problem);
    const keyring = keyringOf(p.app);
    const kept = setAside(p, { keyring: flag('--full') ? keyring : undefined });
    if (!trialApps) realRun('/usr/bin/defaults', ['delete', p.id]); // 窓の位置など。アプリの設定は userData にある
    if (flag('--full')) {
      keyring.remove(p.keys);
      if (!trialApps) realRun('/usr/bin/tccutil', ['reset', 'All', p.id]);
      console.log('キーチェーンの鍵と mac の許可も、初回と同じにしました');
      const old = target === 'release' ? oldSecrets() : 0;
      if (old) console.log(`注意: 前の版の形でキーチェーンに残っている秘密が ${old} 件あります。消していないので、同じ名前の秘密は配布版から読めます`);
    }
    console.log(kept ? `${LABEL[target]}を空にしました。前のデータはここにあります: ${kept}` : `${LABEL[target]}のデータはもともとありません`);
    if (flag('--open')) execFileSync('/usr/bin/open', [p.app]);
  } else if (command === 'restore') {
    mustBeQuit(p);
    const backup = listBackups(p).at(-1) ?? stop('よけたデータがありません');
    const replaced = restore(p, backup, { keyring: keyringOf(p.app) });
    console.log(`戻しました: ${backup}`);
    if (replaced) console.log(`戻す前のデータはここに残しました: ${replaced}`);
  } else stop(`分からない命令です: ${command}`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Stop ? e.message : e);
    process.exit(1);
  });
}
