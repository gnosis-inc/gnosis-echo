// 結果の保存先: 4 つとも同じ決まり（新しく置くだけ・無ければ null・一覧の続き）で動き、鍵を外に出さない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { ResultPlace, ResultStoreError, openResultStore, signS3 } from '../dist/index.js';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const PAGE = 2;

/** 各社の応答のまねをする置き場。1 ページ 2 件。calls に来た要求を残す */
function fake(kind) {
  const held = new Map();
  const calls = [];
  const xml = (s, status = 200) => new Response(s, { status });
  const page = (prefix, from) => {
    const all = [...held].filter(([n]) => n.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1));
    const start = Number(from ?? 0);
    return { items: all.slice(start, start + PAGE), next: start + PAGE < all.length ? String(start + PAGE) : undefined };
  };
  const put = (name, body, exists) => (held.has(name) ? exists() : (held.set(name, Buffer.from(body)), Response.json({ generation: '1' }, { status: 200 })));
  const fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ url, ...init });
    const q = u.searchParams;
    if (kind === 's3') {
      if (init.method === 'PUT') return put(u.pathname.slice(1), init.body, () => xml('<Error><Code>PreconditionFailed</Code></Error>', 412));
      if (q.has('list-type')) {
        const p = page(q.get('prefix'), q.get('continuation-token'));
        return xml(`<?xml version="1.0"?><ListBucketResult xmlns="x"><IsTruncated>${!!p.next}</IsTruncated>${p.items.map(([n, d]) => `<Contents><Key>${n}</Key><Size>${d.length}</Size></Contents>`).join('')}${p.next ? `<NextContinuationToken>${p.next}</NextContinuationToken>` : ''}</ListBucketResult>`);
      }
      const d = held.get(u.pathname.slice(1));
      return d ? new Response(d) : xml('<Error><Code>NoSuchKey</Code></Error>', 404);
    }
    if (kind === 'azure') {
      const name = u.pathname.replace(/^\/box\/?/, '');
      if (init.method === 'PUT') return put(name, init.body, () => new Response('', { status: 409, headers: { 'x-ms-error-code': 'BlobAlreadyExists' } }));
      if (q.get('comp') === 'list') {
        const p = page(q.get('prefix'), q.get('marker'));
        return xml(`<EnumerationResults><Blobs>${p.items.map(([n, d]) => `<Blob><Name>${n}</Name><Properties><Content-Length>${d.length}</Content-Length></Properties></Blob>`).join('')}</Blobs>${p.next ? `<NextMarker>${p.next}</NextMarker>` : '<NextMarker />'}</EnumerationResults>`);
      }
      const d = held.get(name);
      return d ? new Response(d) : new Response('', { status: 404, headers: { 'x-ms-error-code': 'BlobNotFound' } });
    }
    if (kind === 'gcs') {
      if (u.host === 'oauth2.googleapis.com') return Response.json({ access_token: 'tok', expires_in: 3600 });
      if (init.method === 'POST') return put(q.get('name'), init.body, () => new Response('', { status: 412 }));
      if (q.get('alt') !== 'media') {
        const p = page(q.get('prefix'), q.get('pageToken'));
        return Response.json({ items: p.items.map(([name, d]) => ({ name, size: String(d.length) })), ...(p.next ? { nextPageToken: p.next } : {}) });
      }
      const d = held.get(decodeURIComponent(u.pathname.split('/o/')[1]));
      return d ? new Response(d) : new Response('', { status: 404 });
    }
    const name = u.pathname.replace(/^\/v1\/workspaces\/org_1\/blobs\/?/, '');
    if (init.method === 'PUT') return put(name, init.body, () => Response.json({ error: 'conflict' }, { status: 412 }));
    if (!name) {
      const p = page(q.get('prefix'), q.get('after'));
      return Response.json({ items: p.items.map(([n, d]) => ({ name: n, size: d.length, generation: '1', updated: '', by: 'u' })), ...(p.next ? { next: p.next } : {}) });
    }
    const d = held.get(name);
    return d ? new Response(d) : Response.json({ error: 'not_found' }, { status: 404 });
  };
  return { held, calls, fetch };
}

const SECRET = 'himitsu-no-kagi';
const KINDS = {
  echo: [{ kind: 'echo', workspace: 'org_1' }, { kind: 'echo', server: 'https://sync.example/', token: async () => SECRET }, ''],
  gcs: [{ kind: 'gcs', bucket: 'team-results', folder: 'echo/a' }, { kind: 'gcs', json: JSON.stringify({ client_email: 'a@b.example', private_key: privateKey, token_uri: 'https://evil.example/' }) }, 'echo/a/'],
  s3: [{ kind: 's3', bucket: 'team-results', region: 'ap-northeast-1', folder: 'echo/a' }, { kind: 's3', accessKeyId: 'id', secretAccessKey: SECRET }, 'echo/a/'],
  azure: [{ kind: 'azure', container: 'https://acct.blob.core.windows.net/box', folder: 'echo/a' }, { kind: 'azure', sas: `?sv=1&sig=${SECRET}` }, 'echo/a/'],
};
for (const v of Object.values(KINDS)) v[1].for = v[0];

for (const [kind, [place, key, folder]] of Object.entries(KINDS)) {
  const open = (f) => openResultStore(ResultPlace.parse(place), key, { fetch: f });

  test(`${kind}: 置く・読む・一覧の続き。もうあるものは書き換えない`, async () => {
    const s = fake(kind);
    const store = open(s.fetch);
    for (const n of ['1', '2', '3']) assert.equal(await store.put(`runs/a-${n}/run.json`, Buffer.from(`body${n}`), 'application/json'), 'created');
    await store.put('runs/b-1/run.json', Buffer.from('x'));
    assert.equal(await store.put('runs/a-1/run.json', Buffer.from('changed')), 'exists');
    assert.equal((await store.get('runs/a-1/run.json')).toString(), 'body1');
    assert.equal(await store.get('runs/a-9/run.json'), null);
    assert.ok(s.held.has(`${folder}runs/a-1/run.json`), '決めたフォルダの下に置く');

    s.held.set(`${folder}runs/a-1/人が置いた.txt`, Buffer.from('?'));
    const items = [];
    let next;
    do {
      const p = await store.list('runs/a-', next);
      items.push(...p.items);
      next = p.next;
    } while (next);
    assert.deepEqual(items, ['1', '2', '3'].map((n) => ({ name: `runs/a-${n}/run.json`, size: 5 })));
    assert.ok(s.calls.every((c) => c.redirect === 'error'), '転送を追わない');
    assert.ok(!s.calls.some((c) => c.url.includes('evil.example')), '鍵の JSON が指す場所には送らない');
  });

  test(`${kind}: 失敗の理由を分け、鍵と URL を文に出さない`, async () => {
    const problem = async (f, want) => {
      await assert.rejects(open(f).list('runs/'), (e) => {
        assert.ok(e instanceof ResultStoreError);
        assert.equal(e.problem, want);
        assert.ok(!e.message.includes(SECRET) && !e.message.includes('://'), e.message);
        return true;
      });
    };
    await problem(async (url) => new Response(`no ${url}`, { status: 403 }), 'auth');
    await problem(async (url) => new Response(`no ${url}`, { status: 500 }), 'failed');
    await problem(async (url) => new Response(`<html>${url}</html>`), 'failed');
    await problem(async (url) => {
      throw new Error(`connect ${url} ${SECRET}`);
    }, 'network');
  });

  test(`${kind}: 置き場の外へ出る名前は送る前に断る`, async () => {
    const s = fake(kind);
    for (const n of ['../x', 'runs/../../x', '/x', 'runs//x', 'runs/a?b', 'runs/日本語', '', '.hidden'])
      await assert.rejects(open(s.fetch).put(n, Buffer.from('x')), ResultStoreError, n);
    assert.equal(s.calls.length, 0);
  });
}

test('echo: 容量とプランの不足を分ける', async () => {
  const [place, key] = KINDS.echo;
  for (const [error, problem] of [['over_quota', 'full'], ['not_available', 'auth']])
    await assert.rejects(openResultStore(place, key, { fetch: async () => Response.json({ error }, { status: 403 }) }).put('runs/a/run.json', Buffer.from('x')), { problem });
  await assert.rejects(openResultStore(place, { ...key, token: async () => null }, { fetch: async () => assert.fail('送らない') }).list(''), { problem: 'auth' });
});

test('コンテナ・バケットが無いのを「まだ無い」と取り違えない', async () => {
  const gone = {
    azure: async () => new Response('', { status: 404, headers: { 'x-ms-error-code': 'ContainerNotFound' } }),
    s3: async () => new Response('<Error><Code>NoSuchBucket</Code></Error>', { status: 404 }),
  };
  for (const [kind, f] of Object.entries(gone)) await assert.rejects(openResultStore(KINDS[kind][0], KINDS[kind][1], { fetch: f }).get('runs/a/run.json'), { problem: 'missing' });
  const busy = async () => new Response('', { status: 409, headers: { 'x-ms-error-code': 'ContainerBeingDeleted' } });
  await assert.rejects(openResultStore(KINDS.azure[0], KINDS.azure[1], { fetch: busy }).put('runs/a/run.json', Buffer.from('x')), { problem: 'failed' });
});

test('作るだけの権限の鍵でも、送り直しは済みになる（置いてなければ権限の失敗）', async () => {
  for (const kind of ['azure', 'gcs'])
    for (const there of [true, false]) {
      const f = async (url, init) => {
        if (url.includes('oauth2')) return Response.json({ access_token: 'tok' });
        return init.body ? new Response('', { status: 403 }) : new Response(null, { status: there ? 200 : 404 });
      };
      const put = openResultStore(KINDS[kind][0], KINDS[kind][1], { fetch: f }).put('runs/a/run.json', Buffer.from('x'));
      if (there) assert.equal(await put, 'exists');
      else await assert.rejects(put, { problem: 'auth' });
    }
});

test('場所が鍵を入れたときと違えば、送る前に断る', () => {
  const moved = {
    echo: { workspace: 'org_2' },
    gcs: { bucket: 'someone-else' },
    s3: { endpoint: 'https://other.example' },
    azure: { container: 'https://other.blob.core.windows.net/box' },
  };
  for (const [kind, change] of Object.entries(moved)) {
    const [place, key] = KINDS[kind];
    assert.throws(() => openResultStore({ ...place, ...change }, key, { fetch: async () => assert.fail('送らない') }), { problem: 'auth' }, kind);
  }
});

test('場所に鍵入りの URL や平文の http を書けない', () => {
  const ok = (container) => ResultPlace.safeParse({ kind: 'azure', container }).success;
  assert.equal(ok('https://a.blob.core.windows.net/box'), true);
  for (const bad of ['https://a.blob.core.windows.net/box?sig=x', 'https://u:p@a.example/box', 'http://a.example/box', 'file:///etc']) assert.equal(ok(bad), false, bad);
  assert.equal(ResultPlace.safeParse({ kind: 's3', bucket: 'b/../c', region: 'us-east-1' }).success, false);
  assert.equal(ResultPlace.safeParse({ kind: 'gcs', bucket: 'team', folder: '../x' }).success, false);
});

test('S3 の署名が AWS の資料の例と同じになる', () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html の GET Object の例
  const h = signS3(
    { method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { Range: 'bytes=0-9' } },
    { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
    'us-east-1',
    new Date('2013-05-24T00:00:00Z'),
  );
  assert.match(h.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});
