// 配布物を R2 のバケット gnosis-echo-releases に置く（Cut Release と release ブランチの Package の publish が流す。docs/release.md「毎日の版出し」）。
//
//   CLOUDFLARE_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… node apps/site/scripts/upload-release.mjs apps/desktop/release [--dry-run]
//   … node apps/site/scripts/upload-release.mjs apps/desktop/release --restore   # 置き換える前の latest*.yml に戻す（無かった OS は消して無い状態に）
//   … node apps/site/scripts/upload-release.mjs apps/desktop/release --channel rc   # 先行版（rc）: 更新フィードを rc-mac.yml / rc.yml の名前で置く
//   … node apps/site/scripts/upload-release.mjs apps/desktop/release --channel dev  # 開発版（毎晩の Dev Build）: dev-mac.yml / dev.yml
//
// 版は apps/desktop/package.json、Cut Release の回は ECHO_RELEASE_VERSION（ビルドのときに差し込んだ版）。
// --channel rc / dev は、その種類を選んだアプリだけに届く（latest*.yml・サイトのダウンロード欄は変えない）。控えも作らない（次の回で置き換わる）。
//
// - wrangler（r2 object put）は 300 MiB までしか置けないので、S3 互換 API を aws CLI（brew install awscli）で叩く。
//   R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY は R2 の API トークン（Object Read & Write、バケットは gnosis-echo-releases だけ）。
// - 置く前に、latest*.yml の版が apps/desktop/package.json と同じで、yml が指すファイルが全部そろい、大きさと sha512 が
//   yml と同じことを確かめる（違うと自動更新が落とした後に検証で失敗する）。
// - 版入りのファイル（dmg / zip / exe / blockmap と Linux の CLI の tar.gz / .sha256）は一度置いたら変えない（Worker が 1 年間変わらないものとして返す）。
//   すでに同じ名前があれば、置いたときに付けた sha512（Worker の x-echo-sha512）と照らし、同じならそのまま、違えば止める（版を上げて出し直す）。
// - 最初に、今公開している latest*.yml（この版より前のもの）を <release>/previous/<版>/ に残す。やり直しても最初の控えは上書きしない。
//   manifest.json には OS ごとに「控えた（saved）」か「公開前は無かった（absent）」かを書く。--restore は控えを置き直し、無かったものは消す。
//   次に版入りのファイルを置いてサイト経由（/update/）で sha512 を確かめ、最後に latest*.yml を置く（先に置くと、配った版がまだ無いファイルを取りに行く）。
// - 途中で止まったらそのままやり直す（置いてあるファイルは照らして飛ばす）。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../site.config.mjs';
import { compareVersions } from './release-version-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BUCKET = 'gnosis-echo-releases';
const FEEDS = ['latest-mac.yml', 'latest.yml'];
// Linux 向けの CLI（packages/cli/scripts/pack-linux.mjs）も同じ版で一緒に置く。更新フィードには載らない
const CLI_RE = /^gnosis-echo-cli-.+-linux-x64\.tar\.gz(\.sha256)?$/;
const FILE_RE = /\.(dmg|zip|exe|blockmap)$|^gnosis-echo-cli-.+-linux-x64\.tar\.gz(\.sha256)?$/i;
const CONTENT_TYPES = {
  '.dmg': 'application/x-apple-diskimage',
  '.zip': 'application/zip',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.blockmap': 'application/octet-stream',
  '.gz': 'application/gzip',
  '.sha256': 'text/plain; charset=utf-8',
  '.yml': 'text/yaml',
};

const fail = (message) => {
  throw new Error(`[upload-release] ${message}`);
};

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const restore = args.includes('--restore');
const channelArg = args.indexOf('--channel');
const channel = channelArg >= 0 ? args[channelArg + 1] : 'latest';
if (!['latest', 'rc', 'dev'].includes(channel)) fail(`--channel は latest・rc・dev のどれかです: ${channel}`);
if (channel !== 'latest' && restore) fail('--restore は latest だけです');
/** 手元の latest*.yml を置く名前（rc は rc-mac.yml / rc.yml。electron-updater の channel の名前の決まり） */
const feedKey = (name, ch = channel) => (ch === 'latest' ? name : name.replace(/^latest/, ch));
const dir = path.resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--channel') ?? 'apps/desktop/release');
const env = process.env;
if (!dryRun) {
  for (const k of ['CLOUDFLARE_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) if (!env[k]?.trim()) fail(`環境変数 ${k} が要ります`);
}
const endpoint = `https://${env.CLOUDFLARE_ACCOUNT_ID ?? 'ACCOUNT'}.r2.cloudflarestorage.com`;

/** latest*.yml の版と、指すファイル（url・sha512・size）。electron-builder が書く形だけ読む */
function parseFeed(text) {
  const version = /^version:\s*['"]?([\w.+-]+)['"]?\s*$/m.exec(text)?.[1];
  const files = [];
  for (const m of text.matchAll(/^\s+- url:\s*(.+?)\s*\n\s+sha512:\s*(\S+)\s*\n\s+size:\s*(\d+)/gm)) {
    files.push({ url: m[1].replace(/^['"]|['"]$/g, ''), sha512: m[2].replace(/^['"]|['"]$/g, ''), size: Number(m[3]) });
  }
  return { version, files };
}
const sha512 = (file) => createHash('sha512').update(readFileSync(file)).digest('base64');

// ---- 置く・読む ----
const awsEnv = () => ({
  ...env,
  AWS_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID,
  AWS_SECRET_ACCESS_KEY: env.R2_SECRET_ACCESS_KEY,
  AWS_EC2_METADATA_DISABLED: 'true',
});
/** バケットから 1 つ消す。終了コードを返す（呼ぶ側で扱う） */
const awsDelete = (key) =>
  spawnSync('aws', ['s3api', 'delete-object', '--bucket', BUCKET, '--key', key, '--endpoint-url', endpoint, '--region', 'auto'], { stdio: 'inherit', env: awsEnv() });
function aws(file, key, meta, createOnly = false) {
  const r = spawnSync(
    'aws',
    [
      ...(createOnly
        ? ['s3api', 'put-object', '--bucket', BUCKET, '--key', key, '--body', file, '--if-none-match', '*']
        : ['s3', 'cp', file, `s3://${BUCKET}/${key}`, '--no-progress']),
      '--endpoint-url', endpoint, '--region', 'auto',
      '--content-type', CONTENT_TYPES[path.extname(key).toLowerCase()] ?? 'application/octet-stream',
      '--metadata', `sha512=${meta}`,
    ],
    {
      stdio: 'inherit',
      env: {
        ...awsEnv(),
        // 新しい aws CLI は CRC のチェックサムを常に付けるが、R2 はそれを受け付けないことがある
        AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
        AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
      },
    },
  );
  if (r.error) fail(`aws を起動できませんでした（brew install awscli）: ${r.error.message}`);
  if (r.status !== 0) fail(`${key} を置けませんでした（終了コード ${r.status}）`);
}
/** サイト経由で見える大きさと sha512（HEAD は数えない）。無ければ null */
async function remoteInfo(key) {
  // 圧縮を受け付けると、Cloudflare が小さい文字のファイル（.sha256 など）を圧縮して content-length を外し、大きさが 0 に見える（0.2.3 の回で発生）
  const res = await fetch(`${config.origin}/update/${encodeURIComponent(key)}`, { method: 'HEAD', cache: 'no-store', headers: { 'accept-encoding': 'identity' } });
  if (res.status === 404) return null;
  if (!res.ok) fail(`${key} を確かめられませんでした（HTTP ${res.status}）。何も置き換えず止めます`);
  return { size: Number(res.headers.get('content-length')), sha512: res.headers.get('x-echo-sha512') };
}
const remoteText = async (key) => {
  const res = await fetch(`${config.origin}/update/${encodeURIComponent(key)}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) fail(`${key} を読めませんでした（HTTP ${res.status}）`);
  return res.text();
};
async function putFeed(file, name) {
  aws(file, name, sha512(file));
  const got = await remoteText(name);
  if (got !== readFileSync(file, 'utf8')) fail(`${name} を置いたのに ${config.origin}/update/${name} の中身が違います`);
}

async function publish() {
  const appVersion = env.ECHO_RELEASE_VERSION?.trim() || JSON.parse(readFileSync(path.join(here, '../../desktop/package.json'), 'utf8')).version;
  const previousDir = path.join(dir, 'previous', appVersion);
  const manifest = path.join(previousDir, 'manifest.json');

  // ---- 戻す（--restore）----
  if (restore) {
    if (!existsSync(manifest)) fail(`${previousDir} に控えの一覧がありません。復旧に必要な控えを確認してください`);
    const listed = JSON.parse(readFileSync(manifest, 'utf8'));
    const saved = Array.isArray(listed?.saved) ? listed.saved : null;
    const absent = Array.isArray(listed?.absent) ? listed.absent : null;
    // 両 OS がちょうど一度ずつ「控えた」か「無かった」に載っていること（載っていない OS があると、その OS だけ新しい版を配り続ける）
    if (!saved || !absent || [...saved, ...absent].sort().join() !== [...FEEDS].sort().join()) fail('控えの一覧が不正です（両 OS の「控えた / 無かった」がそろっていない）。何も戻さず止めます');
    for (const name of saved) if (!existsSync(path.join(previousDir, name))) fail(`${name} の控えが欠けています。何も戻さず止めます`);
    for (const name of saved) {
      const { version } = parseFeed(readFileSync(path.join(previousDir, name), 'utf8'));
      if (!version || version === appVersion) fail(`${name} の控えが前の版ではありません`);
    }
    for (const name of saved) {
      const { version } = parseFeed(readFileSync(path.join(previousDir, name), 'utf8'));
      console.log(`[upload-release] ${dryRun ? '戻す予定' : '戻す'}: ${name} → 版 ${version}`);
      if (!dryRun) await putFeed(path.join(previousDir, name), name);
    }
    for (const name of absent) {
      console.log(`[upload-release] ${dryRun ? '消す予定' : '消す'}: ${name}（この版を置く前は無かった）`);
      if (dryRun) continue;
      const r = awsDelete(name);
      if (r.error || r.status !== 0) fail(`${name} を消せませんでした（終了コード ${r.status}）`);
      if ((await remoteText(name)) !== null) fail(`${name} を消したのに ${config.origin}/update/${name} がまだ見えます`);
    }
    console.log(dryRun ? '[upload-release] --dry-run なので戻していません' : '[upload-release] 戻しました（配った版の「最新」が前の版に戻る。入れ替え済みの人は戻らない）');
    return;
  }

  // ---- 確かめる ----
  const names = readdirSync(dir);
  const feeds = FEEDS.filter((f) => names.includes(f));
  if (feeds.length !== FEEDS.length) fail(`${dir} に ${FEEDS.join(' と ')} の両方が要ります（mac と Windows を同じコミットから作る。片方だけでは出さない）`);
  const sizeOf = (name) => statSync(path.join(dir, name)).size;
  for (const feed of feeds) {
    const { version, files } = parseFeed(readFileSync(path.join(dir, feed), 'utf8'));
    if (version !== appVersion) fail(`${feed} の version（${version}）が apps/desktop/package.json（${appVersion}）と違います`);
    if (!files.length) fail(`${feed} にファイルの一覧がありません`);
    for (const f of files) {
      if (!names.includes(f.url)) fail(`${feed} が指す ${f.url} が ${dir} にありません`);
      if (sizeOf(f.url) !== f.size) fail(`${f.url} の大きさが ${feed} と違います（${sizeOf(f.url)} / ${f.size}）`);
      if (sha512(path.join(dir, f.url)) !== f.sha512) fail(`${f.url} の sha512 が ${feed} と違います（別の回のビルドが混ざっている。release/ を空にして作り直す）`);
    }
  }
  const files = names.filter((n) => FILE_RE.test(n) && n.includes(appVersion));
  const stray = names.filter((n) => FILE_RE.test(n) && !n.includes(appVersion));
  if (stray.length) fail(`版（${appVersion}）の入っていないファイルがあります。release/ を空にして作り直してください: ${stray.join(', ')}`);
  if (!files.some((n) => /\.dmg$/i.test(n)) || !files.some((n) => /setup.*\.exe$/i.test(n))) fail('dmg と Setup.exe の両方が要ります');
  // Linux の CLI はこの版の名前ちょうどの 2 つ（tar.gz と .sha256）で、.sha256 が tar.gz と合っていること
  const cliTarball = `gnosis-echo-cli-${appVersion}-linux-x64.tar.gz`;
  const cliFiles = files.filter((n) => CLI_RE.test(n));
  if (cliFiles.sort().join() !== [cliTarball, `${cliTarball}.sha256`].join()) fail(`Linux の CLI は ${cliTarball} と .sha256 の 2 つちょうどが要ります（今あるもの: ${cliFiles.join(', ') || 'なし'}。npm run pack:linux -w @gnosis-echo/cli）`);
  const cliSum = createHash('sha256').update(readFileSync(path.join(dir, cliTarball))).digest('hex');
  if (readFileSync(path.join(dir, `${cliTarball}.sha256`), 'utf8') !== `${cliSum}  ${cliTarball}\n`) fail(`${cliTarball}.sha256 が ${cliTarball} と合いません（別の回のものが混ざっている。release/ を空にして作り直す）`);

  // ---- 今公開している latest*.yml を控える（この版より前のものだけ。最初の控えは上書きしない）----
  const saved = [];
  const absent = [];
  for (const name of feeds) {
    if (channel !== 'latest') {
      // 先行版は控えを作らない。古い rc で新しい rc を上書きしないことだけ見る
      const current = await remoteText(feedKey(name));
      const version = current ? parseFeed(current).version : null;
      if (version && compareVersions(version, appVersion) > 0) fail(`${feedKey(name)} はもう ${version} を配っています。それより古い ${appVersion} は置きません`);
      continue;
    }
    const current = await remoteText(name);
    const version = current ? parseFeed(current).version : null;
    if (current && !version) fail(`${name} の公開中の版を読めません。控えを作れないので止めます`);
    // 公開ロックを取った後に見る: 他の人（手元・別の run）が先に新しい版を置いていたら、古い版で上書きしない
    if (version && compareVersions(version, appVersion) > 0) fail(`${name} はもう ${version} を配っています。それより古い ${appVersion} は置きません（配った版への更新が巻き戻る）`);
    if (!current) {
      // 公開前に無かった。戻すときは消して無い状態に（一覧に書かないと、戻した後もこの版を配り続ける）
      absent.push(name);
      continue;
    }
    if (version === appVersion) {
      if (!existsSync(manifest)) fail('今回の版は公開済みですが控えの一覧がありません。公開前の控えを確認してください');
      continue;
    }
    saved.push(name);
    const backup = path.join(previousDir, name);
    if (existsSync(backup)) {
      console.log(`[upload-release] 控えあり: ${backup}（版 ${parseFeed(readFileSync(backup, 'utf8')).version}。上書きしない）`);
      continue;
    }
    if (dryRun) {
      console.log(`[upload-release] 控える予定: ${name}（版 ${version}）→ ${backup}`);
      continue;
    }
    mkdirSync(previousDir, { recursive: true });
    writeFileSync(backup, current, { flag: 'wx' });
    console.log(`[upload-release] 控えた: ${name}（版 ${version}）→ ${backup}`);
  }

  if (channel === 'latest' && !dryRun && !existsSync(manifest)) {
    mkdirSync(previousDir, { recursive: true });
    writeFileSync(manifest, JSON.stringify({ saved, absent }), { flag: 'wx' });
  }

  // ---- 全ファイルを先に照合してから、版入りのファイルを置く ----
  const pending = [];
  for (const name of files.sort()) {
    const file = path.join(dir, name);
    const size = sizeOf(name);
    const hash = sha512(file);
    const before = await remoteInfo(name);
    if (before) {
      if (before.sha512 === hash && before.size === size) {
        console.log(`[upload-release] ある: ${name}（同じ中身。そのまま）`);
        continue;
      }
      fail(`${name} はすでに公開されていて、中身が違います（公開済み ${before.size} bytes sha512 ${before.sha512 ?? '不明'} / 手元 ${size} bytes）。版入りのファイルは置き換えない。apps/desktop/package.json の version を上げて出し直してください`);
    }
    console.log(`[upload-release] ${dryRun ? '置く予定' : '置く'}: ${name}（${size} bytes）`);
    pending.push({ name, file, hash, size });
  }
  for (const { name, file, hash, size } of pending) {
    if (dryRun) continue;
    aws(file, name, hash, true);
    const after = await remoteInfo(name);
    if (!after || after.size !== size || after.sha512 !== hash) fail(`${name} を置いたのに ${config.origin}/update/ から見えるものが違います（${JSON.stringify(after)} / ${size} bytes）`);
  }

  // ---- 最後に latest*.yml ----
  for (const name of feeds) {
    console.log(`[upload-release] ${dryRun ? '置く予定' : '置く'}: ${feedKey(name)}`);
    if (!dryRun) await putFeed(path.join(dir, name), feedKey(name));
  }
  if (dryRun) {
    console.log('[upload-release] --dry-run なので置いていません');
  } else if (channel !== 'latest') {
    console.log(`[upload-release] 先行版（${channel}）として置きました: ${feeds.map((n) => `${config.origin}/update/${feedKey(n)}`).join(' ')}`);
  } else {
    const info = await (await fetch(`${config.origin}/api/release`, { cache: 'no-store' })).json();
    console.log(`[upload-release] 置きました。サイトから見える版: ${info.version}`);
    for (const [kind, a] of Object.entries(info.assets)) console.log(`  ${config.origin}/dl/latest/${kind} → ${a.name}（${a.size} bytes）`);
    console.log('サイトのダウンロード欄は Worker が R2 を見て出す（1 分ほどで反映）。戻すときは --restore（docs/release.md「前の版に戻す」）');
  }

}

// 公開と復旧はバケット全体で一つずつ。異常終了で残ったロックは手順書に従って確認してから消す。
const lockKey = '.publish.lock';
let locked = false;
try {
  if (!dryRun) {
    const lockBody = path.join(here, '../../desktop/package.json');
    aws(lockBody, lockKey, sha512(lockBody), true);
    locked = true;
  }
  await publish();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (locked) {
    const result = awsDelete(lockKey);
    if (result.error || result.status !== 0) {
      console.error('[upload-release] 公開ロックを消せませんでした。docs/release.md を確認してください');
      process.exitCode = 1;
    }
  }
}
