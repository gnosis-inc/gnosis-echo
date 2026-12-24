// サイトの Worker（worker/index.mjs）の /api/survey・/dl/・/update/・/api/release
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { ORG_SIZES, ROLES, SOURCES, currentRelease, describeAsset, gaIds, parseFeed, pickDownloadSection } from '../worker/index.mjs';
import { SURVEY_ORG_SIZES, SURVEY_ROLES, SURVEY_SOURCES } from '../../../packages/core/src/survey.ts';

/** D1 の代わり。INSERT の bind を覚える */
function fakeEnv() {
  const rows = [];
  return {
    rows,
    DB: { prepare: (sql) => ({ bind: (...args) => ({ run: async () => rows.push({ sql, args }) }) }) },
    ASSETS: { fetch: async () => new Response('asset') },
  };
}

const post = (body) =>
  new Request('https://gnosis-echo.com/api/survey', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('worker: 選択肢はアプリ（core）と同じ', () => {
  assert.deepEqual(ROLES, [...SURVEY_ROLES]);
  assert.deepEqual(ORG_SIZES, [...SURVEY_ORG_SIZES]);
  assert.deepEqual(SOURCES, [...SURVEY_SOURCES]);
});

test('worker: アンケートを受け取り、選択肢に無い値は NULL にして残す', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(post({ role: 'qa', orgSize: 'huge', source: 'sns', appVersion: '0.1.0', os: 'darwin', lang: 'ja', email: 'x@example.com' }), env);
  assert.equal(res.status, 204);
  assert.equal(env.rows.length, 1);
  const [role, orgSize, source, appVersion, os, lang] = env.rows[0].args;
  assert.deepEqual([role, orgSize, source, appVersion, os, lang], ['qa', null, 'sns', '0.1.0', 'darwin', 'ja']);
  assert.ok(!JSON.stringify(env.rows).includes('example.com'));
});

test('worker: 何も答えていない・壊れた・大きすぎる・POST 以外は断る', async () => {
  const env = fakeEnv();
  assert.equal((await worker.fetch(post({ role: 'nope' }), env)).status, 400);
  assert.equal((await worker.fetch(post('{'), env)).status, 400);
  assert.equal((await worker.fetch(post({ role: 'qa', pad: 'x'.repeat(3000) }), env)).status, 413);
  assert.equal((await worker.fetch(new Request('https://gnosis-echo.com/api/survey'), env)).status, 405);
  assert.equal((await worker.fetch(new Request('https://gnosis-echo.com/api/other'), env)).status, 404);
  assert.equal(env.rows.length, 0);
});

test('worker: /api/ 以外は静的配信に回す', async () => {
  const res = await worker.fetch(new Request('https://gnosis-echo.com/help/'), fakeEnv());
  assert.equal(await res.text(), 'asset');
});

/** R2 の代わり。Range と一覧だけ真似る */
function releaseEnv(files) {
  const env = fakeEnv();
  env.RELEASES = {
    get: async (key, opts) => {
      if (!(key in files)) return null;
      const data = new TextEncoder().encode(files[key]);
      const m = opts?.range?.get?.('range')?.match(/^bytes=(\d+)-(\d*)$/);
      const offset = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Number(m[2]) + 1 : data.length;
      return {
        size: data.length,
        httpEtag: '"e"',
        customMetadata: { sha512: `sha-of-${key}` },
        writeHttpMetadata: () => {},
        range: { offset, length: end - offset },
        body: data.slice(offset, end),
        text: async () => files[key],
      };
    },
    head: async (key) => (key in files ? { size: files[key].length } : null),
  };
  return env;
}
const getFile = (path, init) => new Request(`https://gnosis-echo.com${path}`, init);

test('worker: 配布物を返して入口とファイルごとに数え、IP や UA は残さない', async () => {
  const env = releaseEnv({ 'a-0.1.0.dmg': 'hello' });
  const res = await worker.fetch(getFile('/dl/a-0.1.0.dmg', { headers: { 'user-agent': 'UA-X' } }), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'hello');
  assert.match(res.headers.get('content-disposition'), /a-0\.1\.0\.dmg/);
  assert.equal(res.headers.get('content-length'), '5');
  assert.equal(res.headers.get('x-echo-sha512'), 'sha-of-a-0.1.0.dmg');
  assert.deepEqual(env.rows[0].args.slice(1), ['dl', 'a-0.1.0.dmg']);
  assert.ok(!JSON.stringify(env.rows).includes('UA-X'));
  await worker.fetch(getFile('/update/a-0.1.0.dmg'), env);
  assert.equal(env.rows[1].args[1], 'update');
});

test('worker: 続きの Range・HEAD・latest.yml は数えず、Range は 206 で返す', async () => {
  const env = releaseEnv({ 'a.zip': 'hello', 'latest-mac.yml': 'v' });
  const part = await worker.fetch(getFile('/update/a.zip', { headers: { range: 'bytes=1-2' } }), env);
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 1-2/5');
  assert.equal(await part.text(), 'el');
  const head = await worker.fetch(getFile('/update/a.zip', { method: 'HEAD' }), env);
  // 経路で圧縮させない（content-length が外れて大きさが 0 に見える）
  assert.equal(head.headers.get('cache-control'), 'public, max-age=31536000, immutable, no-transform');
  assert.equal(head.headers.get('content-length'), '5');
  const yml = await worker.fetch(getFile('/update/latest-mac.yml'), env);
  assert.equal(yml.headers.get('cache-control'), 'no-cache, no-transform');
  assert.equal(env.rows.length, 0);
  await worker.fetch(getFile('/update/a.zip', { headers: { range: 'bytes=0-' } }), env);
  assert.equal(env.rows.length, 1);
});

test('worker: 無いファイル・おかしな名前・書き込みは断り、数え損ねても返す', async () => {
  const env = releaseEnv({ 'a.dmg': 'x' });
  assert.equal((await worker.fetch(getFile('/dl/none.dmg'), env)).status, 404);
  assert.equal((await worker.fetch(getFile('/dl/..%2Fa.dmg'), env)).status, 404);
  assert.equal((await worker.fetch(getFile('/dl/a/b.dmg'), env)).status, 404);
  assert.equal((await worker.fetch(getFile('/dl/a.dmg', { method: 'POST' }), env)).status, 405);
  env.DB = { prepare: () => { throw new Error('down'); } };
  assert.equal((await worker.fetch(getFile('/dl/a.dmg'), env)).status, 200);
});

test('worker: 空白入りの名前を返し、条件付きの再確認は種類に応じて 304 / 412 にする', async () => {
  const env = releaseEnv({ 'gnosis-echo Setup 0.1.0.exe': 'x' });
  assert.equal((await worker.fetch(getFile('/update/gnosis-echo%20Setup%200.1.0.exe'), env)).status, 200);
  assert.equal(env.rows[0].args[2], 'gnosis-echo Setup 0.1.0.exe');
  assert.equal((await worker.fetch(getFile('/dl/%E0%A4%A'), env)).status, 404);
  const noBody = { size: 1, httpEtag: '"e"', writeHttpMetadata: () => {} };
  env.RELEASES = { get: async () => noBody };
  const statusWith = async (headers) => (await worker.fetch(getFile('/dl/a.dmg', { headers }), env)).status;
  assert.equal(await statusWith({ 'if-modified-since': 'Mon, 02 Nov 2026 00:00:00 GMT' }), 304);
  assert.equal(await statusWith({ 'if-none-match': '"e"' }), 304);
  assert.equal(await statusWith({ 'if-match': '"z"' }), 412);
  assert.equal(await statusWith({ 'if-unmodified-since': 'Mon, 02 Nov 2020 00:00:00 GMT' }), 412);
});

const FEED_MAC = "version: 0.1.0\nfiles:\n  - url: gnosis-echo-0.1.0-arm64-mac.zip\n    sha512: x\n    size: 5\n  - url: gnosis-echo-0.1.0-arm64.dmg\n    sha512: y\n    size: 8\npath: gnosis-echo-0.1.0-arm64-mac.zip\nsha512: x\nreleaseDate: '2026-11-10T01:02:03.000Z'\n";
const FEED_WIN = "version: 0.1.0\nfiles:\n  - url: gnosis-echo Setup 0.1.0.exe\n    sha512: x\n    size: 7\npath: gnosis-echo Setup 0.1.0.exe\nsha512: x\nreleaseDate: '2026-11-10T01:02:03.000Z'\n";
const RELEASE_FILES = {
  'latest-mac.yml': FEED_MAC,
  'latest.yml': FEED_WIN,
  'gnosis-echo-0.1.0-arm64.dmg': 'dmg-file',
  'gnosis-echo-0.1.0-arm64-mac.zip': 'zip-f',
  'gnosis-echo-0.1.0-arm64-mac.zip.blockmap': 'b',
  'gnosis-echo Setup 0.1.0.exe': 'setup-f',
  'gnosis-echo Setup 0.1.0.exe.blockmap': 'b',
  'gnosis-echo 0.1.0.exe': 'portable',
  // 置いている途中の次の版や、版の文字を含むだけの別の版は、latest*.yml に書かれるまで当てない
  'gnosis-echo-0.2.0-arm64.dmg': 'next',
  'gnosis-echo-0.1.0-beta.1-arm64.dmg': 'beta',
  'gnosis-echo 10.1.0.exe': 'ten',
};

test('parseFeed: latest*.yml から版・公開日・ファイルの名前を読む', () => {
  assert.deepEqual(parseFeed(FEED_MAC), { version: '0.1.0', releaseDate: '2026-11-10T01:02:03.000Z', files: ['gnosis-echo-0.1.0-arm64-mac.zip', 'gnosis-echo-0.1.0-arm64.dmg'] });
  assert.deepEqual(parseFeed(FEED_WIN).files, ['gnosis-echo Setup 0.1.0.exe']);
  assert.deepEqual(parseFeed('version: 1.2.3-beta.1\n'), { version: '1.2.3-beta.1', releaseDate: undefined, files: [] });
  assert.equal(parseFeed('files: []\n'), null);
});

test('worker: /api/release は latest*.yml の版と、その版のファイルの名前と大きさを返す', async () => {
  const env = releaseEnv(RELEASE_FILES);
  const res = await worker.fetch(getFile('/api/release'), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  const body = await res.json();
  assert.equal(body.version, '0.1.0');
  assert.equal(body.releaseDate, '2026-11-10T01:02:03.000Z');
  assert.deepEqual(body.assets, {
    dmg: { name: 'gnosis-echo-0.1.0-arm64.dmg', size: 8, version: '0.1.0' },
    'mac-zip': { name: 'gnosis-echo-0.1.0-arm64-mac.zip', size: 5, version: '0.1.0' },
    'win-setup': { name: 'gnosis-echo Setup 0.1.0.exe', size: 7, version: '0.1.0' },
    'win-portable': { name: 'gnosis-echo 0.1.0.exe', size: 8, version: '0.1.0' },
  });
  assert.equal(env.rows.length, 0);
  // 片方の OS だけ置いてあれば、その OS のファイルだけ。yml が指す名前に無いファイル（zip）は出ない
  const macOnly = await currentRelease(releaseEnv({ 'latest-mac.yml': FEED_MAC, 'gnosis-echo-0.1.0-arm64.dmg': 'd' }));
  assert.deepEqual(Object.keys(macOnly.assets), ['dmg']);
  // yml に dmg が載っていなくても zip の名前から導く
  const zipOnlyFeed = FEED_MAC.replace(/  - url: gnosis-echo-0\.1\.0-arm64\.dmg\n    sha512: y\n    size: 8\n/, '');
  const derived = await currentRelease(releaseEnv({ 'latest-mac.yml': zipOnlyFeed, 'gnosis-echo-0.1.0-arm64.dmg': 'd' }));
  assert.equal(derived.assets.dmg.name, 'gnosis-echo-0.1.0-arm64.dmg');
  // 何も無ければ 404
  assert.equal((await worker.fetch(getFile('/api/release'), releaseEnv({}))).status, 404);
  assert.equal((await worker.fetch(getFile('/api/release', { method: 'POST' }), env)).status, 405);
});

test('worker: /dl/latest/<種類> は今の版のファイルへ転送し、ファイル本体の側で数える', async () => {
  const env = releaseEnv(RELEASE_FILES);
  const res = await worker.fetch(getFile('/dl/latest/win-setup'), env);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/dl/gnosis-echo%20Setup%200.1.0.exe');
  assert.equal(env.rows.length, 0);
  const file = await worker.fetch(getFile(res.headers.get('location')), env);
  assert.equal(await file.text(), 'setup-f');
  assert.equal(env.rows[0].args[2], 'gnosis-echo Setup 0.1.0.exe');
  assert.equal((await worker.fetch(getFile('/dl/latest/dmg', { method: 'HEAD' }), env)).status, 302);
  assert.equal((await worker.fetch(getFile('/dl/latest/rpm'), env)).status, 404);
  assert.equal((await worker.fetch(getFile('/dl/latest/constructor'), env)).status, 404);
  assert.equal((await worker.fetch(getFile('/dl/latest/dmg'), releaseEnv({}))).status, 404);
  assert.equal((await worker.fetch(getFile('/dl/latest/dmg', { method: 'POST' }), env)).status, 405);
});

test('worker: Linux の CLI は今の版の名前で引き、/dl/latest/cli-linux-x64 で転送する（ダウンロード欄には出さない）', async () => {
  const cli = 'gnosis-echo-cli-0.1.0-linux-x64.tar.gz';
  const env = releaseEnv({ ...RELEASE_FILES, [cli]: 'cli-tgz', 'gnosis-echo-cli-0.2.0-linux-x64.tar.gz': 'next' });
  const current = await currentRelease(env);
  assert.deepEqual(current.assets['cli-linux-x64'], { name: cli, size: 7, version: '0.1.0' });
  const res = await worker.fetch(getFile('/dl/latest/cli-linux-x64'), env);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `/dl/${cli}`);
  assert.equal(await (await worker.fetch(getFile(res.headers.get('location')), env)).text(), 'cli-tgz');
  assert.equal(env.rows.at(-1).args[2], cli);
  // 置いていない版は 404
  assert.equal((await worker.fetch(getFile('/dl/latest/cli-linux-x64'), releaseEnv(RELEASE_FILES))).status, 404);
  assert.deepEqual(describeAsset(cli), { kind: 'cli-linux-x64', os: 'linux', version: '0.1.0' });
  // CLI だけが置いてあっても、ダウンロード欄は準備中のまま
  assert.doesNotMatch(pickDownloadSection('<!--echo:dl-ready-->DL<!--/echo:dl-ready--><!--echo:dl-soon-->SOON<!--/echo:dl-soon-->', ['cli-linux-x64']), /DL/);
});

test('worker: /update/ と /dl/ そのものは LP のダウンロード欄へ送る（portable 版の「ダウンロードページを開く」の行き先）', async () => {
  const env = releaseEnv({});
  for (const p of ['/update/', '/update', '/dl/', '/dl']) {
    const res = await worker.fetch(getFile(p), env);
    assert.equal(res.status, 302, p);
    assert.equal(res.headers.get('location'), 'https://gnosis-echo.com/#download', p);
  }
  assert.equal((await worker.fetch(getFile('/update/a/b'), env)).status, 404);
});

test('worker: トップページは R2 に配布物があればダウンロード欄、無ければ準備中を出す（フラグで切り替えない）', async () => {
  const page = '<main>a<!--echo:dl-ready--><section data-download>DL</section><!--/echo:dl-ready-->\n<!--echo:dl-soon--><section class="dl-soon">SOON</section><!--/echo:dl-soon-->b</main>';
  const withAssets = (env) => {
    env.ASSETS = { fetch: async () => new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': String(page.length) } }) };
    return env;
  };
  const feed = 'version: 0.1.0\nfiles:\n  - url: a-0.1.0.dmg\n    sha512: x\n    size: 5\n';
  for (const path of ['/', '/en/']) {
    const ready = await (await worker.fetch(getFile(path), withAssets(releaseEnv({ 'latest-mac.yml': feed, 'a-0.1.0.dmg': 'hello' })))).text();
    assert.match(ready, /DL/);
    assert.doesNotMatch(ready, /SOON|echo:dl-/);
    const soon = await (await worker.fetch(getFile(path), withAssets(releaseEnv({})))).text();
    assert.match(soon, /SOON/);
    assert.doesNotMatch(soon, /DL|echo:dl-/);
  }
  // R2 が読めなければ準備中に倒す
  const broken = withAssets(fakeEnv());
  broken.RELEASES = { get: async () => { throw new Error('r2 down'); }, head: async () => null };
  assert.match(await (await worker.fetch(getFile('/'), broken)).text(), /SOON/);
  // ほかのページはそのまま
  assert.equal(await (await worker.fetch(getFile('/help/'), withAssets(releaseEnv({})))).text(), page);
});

test('worker: portable が GitHub を通って空白が . の名前で置かれていても、今の版として見つける（0.1.0）', async () => {
  const feed = 'version: 0.1.0\nfiles:\n  - url: gnosis-echo Setup 0.1.0.exe\n    sha512: x\n    size: 5\n';
  const env = releaseEnv({ 'latest.yml': feed, 'gnosis-echo Setup 0.1.0.exe': 'setup', 'gnosis-echo.0.1.0.exe': 'portable' });
  const current = await currentRelease(env);
  assert.equal(current.assets['win-portable'].name, 'gnosis-echo.0.1.0.exe');
  assert.equal(current.assets['win-setup'].name, 'gnosis-echo Setup 0.1.0.exe');
});

// ---- GA への app_download ----
/** fetch を差し替えて GA への送信を覚える */
async function withGa(fn) {
  const sent = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(null, { status: 204 });
  };
  try {
    await fn(sent);
  } finally {
    globalThis.fetch = orig;
  }
}
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0 Safari/537.36';
const gaEnv = (files) => Object.assign(releaseEnv(files), { GA_MEASUREMENT_ID: 'G-ABC123', GA_API_SECRET: 's3cret' });

test('describeAsset: ファイル名から種類・OS・版を読む', () => {
  assert.deepEqual(describeAsset('gnosis-echo-0.2.0-arm64.dmg'), { kind: 'dmg', os: 'mac', version: '0.2.0' });
  assert.deepEqual(describeAsset('gnosis-echo-0.2.0-arm64-mac.zip'), { kind: 'mac-zip', os: 'mac', version: '0.2.0' });
  assert.deepEqual(describeAsset('gnosis-echo Setup 0.2.0.exe'), { kind: 'win-setup', os: 'win', version: '0.2.0' });
  assert.deepEqual(describeAsset('gnosis-echo 0.2.0.exe'), { kind: 'win-portable', os: 'win', version: '0.2.0' });
  assert.deepEqual(describeAsset('gnosis-echo-0.3.0-beta.1.AppImage'), { kind: 'other', os: 'linux', version: '0.3.0-beta.1' });
});

test('gaIds: _ga と _ga_<ストリーム> から client_id と session_id を読む（新旧の形）', () => {
  assert.deepEqual(gaIds('a=1; _ga=GA1.1.123.456; _ga_ABC123=GS2.1.s1762700000$o3$g1$t1762700100', 'G-ABC123'), { clientId: '123.456', sessionId: '1762700000' });
  assert.deepEqual(gaIds('_ga=GA1.1.123.456; _ga_ABC123=GS1.1.1762700000.3.1.1762700100.0.0.0', 'G-ABC123'), { clientId: '123.456', sessionId: '1762700000' });
  assert.deepEqual(gaIds('_ga=GA1.1.123.456; _ga_OTHER=GS1.1.99.1', 'G-ABC123'), { clientId: '123.456', sessionId: null });
  assert.deepEqual(gaIds(null, 'G-ABC123'), { clientId: null, sessionId: null });
});

test('worker: /dl/ で落とされたら GA に app_download を送り、Cookie の識別子で流入元とつなぐ', async () => {
  await withGa(async (sent) => {
    const env = gaEnv({ 'gnosis-echo-0.2.0-arm64.dmg': 'x' });
    const cookie = '_ga=GA1.1.111.222; _ga_ABC123=GS2.1.s333$o1';
    await worker.fetch(getFile('/dl/gnosis-echo-0.2.0-arm64.dmg', { headers: { 'user-agent': BROWSER, cookie } }), env);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'https://www.google-analytics.com/mp/collect?measurement_id=G-ABC123&api_secret=s3cret');
    assert.equal(sent[0].body.client_id, '111.222');
    assert.deepEqual(sent[0].body.events, [{ name: 'app_download', params: { asset: 'dmg', os: 'mac', version: '0.2.0', cookie: 'yes', session_id: '333' } }]);
    // IP・UA は送らない
    assert.ok(!JSON.stringify(sent[0].body).includes('Mozilla'));
  });
});

test('worker: Cookie が無ければ乱数の client_id で送る', async () => {
  await withGa(async (sent) => {
    const env = gaEnv({ 'gnosis-echo Setup 0.2.0.exe': 'x' });
    await worker.fetch(getFile('/dl/gnosis-echo%20Setup%200.2.0.exe', { headers: { 'user-agent': BROWSER } }), env);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.client_id, /^\d+\.\d+$/);
    assert.equal(sent[0].body.events[0].params.cookie, 'no');
    assert.equal(sent[0].body.events[0].params.asset, 'win-setup');
  });
});

test('worker: 自動更新・続きの Range・HEAD・ボット・設定が無いときは GA に送らない（D1 には数える）', async () => {
  await withGa(async (sent) => {
    const files = { 'a-0.2.0.dmg': 'hello' };
    const env = gaEnv(files);
    await worker.fetch(getFile('/update/a-0.2.0.dmg', { headers: { 'user-agent': BROWSER } }), env);
    await worker.fetch(getFile('/dl/a-0.2.0.dmg', { headers: { 'user-agent': BROWSER, range: 'bytes=2-' } }), env);
    await worker.fetch(getFile('/dl/a-0.2.0.dmg', { method: 'HEAD', headers: { 'user-agent': BROWSER } }), env);
    await worker.fetch(getFile('/dl/a-0.2.0.dmg', { headers: { 'user-agent': 'curl/8.7.1' } }), env);
    await worker.fetch(getFile('/dl/a-0.2.0.dmg'), env);
    await worker.fetch(getFile('/dl/a-0.2.0.dmg', { headers: { 'user-agent': BROWSER } }), releaseEnv(files));
    assert.equal(sent.length, 0);
    assert.equal(env.rows.length, 3);
  });
});

test('worker: GA に送れなくてもダウンロードは返す', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('down'); };
  try {
    const res = await worker.fetch(getFile('/dl/a-0.2.0.dmg', { headers: { 'user-agent': BROWSER } }), gaEnv({ 'a-0.2.0.dmg': 'hello' }));
    assert.equal(await res.text(), 'hello');
  } finally {
    globalThis.fetch = orig;
  }
});
