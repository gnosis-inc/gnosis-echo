// テスト先の結果の保存先: 場所は project.yaml・鍵はこの PC。人がつなぐまで、場所が変わったらつなぎ直すまで開かない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.GNOSIS_ECHO_USER_DATA = fs.mkdtempSync(`${os.tmpdir()}/echo-userdata-`);
const { Project, clearResultPlace, connectResults, disconnectResults, openResults, resultKeyFrom, resultsStatus, setResultPhotos, setResultPlace, useMemoryKeyring } = await import('../dist/index.js');
useMemoryKeyring();

const S3 = { kind: 's3', bucket: 'team-results', region: 'ap-northeast-1', folder: 'echo' };
const KEY = { kind: 's3', accessKeyId: 'id', secretAccessKey: 'himitsu-no-kagi' };
const target = () => {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-results-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599' });
  return p;
};
const yaml = (p) => fs.readFileSync(path.join(p.root, 'project.yaml'), 'utf8');
/** S3 のまね */
function s3() {
  const held = new Map();
  return {
    held,
    fetch: async (url, init) => {
      const u = new URL(url);
      if (init.method === 'PUT') return held.set(u.pathname.slice(1), Buffer.from(init.body)), new Response('');
      if (!u.searchParams.has('list-type')) return new Response(held.get(u.pathname.slice(1)));
      const found = [...held].filter(([n]) => n.startsWith(u.searchParams.get('prefix')));
      return new Response(`<ListBucketResult>${found.map(([n, d]) => `<Contents><Key>${n}</Key><Size>${d.length}</Size></Contents>`).join('')}</ListBucketResult>`);
    },
  };
}

test('場所を決めただけでは開かず、つなぐと開く。鍵は project.yaml に出ない', async () => {
  const p = target();
  assert.equal(resultsStatus(p).state, 'none');
  const place = setResultPlace(p, S3);
  assert.equal(resultsStatus(p).state, 'waiting');
  assert.equal(openResults(p), null);

  const f = s3();
  await connectResults(p, place, KEY, { fetch: f.fetch });
  assert.equal(resultsStatus(p).state, 'ready');
  assert.match([...f.held.keys()][0], /^echo\/echo-check\//);
  assert.ok(openResults(p).store);
  assert.ok(!yaml(p).includes('himitsu'));

  disconnectResults(p);
  assert.equal(resultsStatus(p).state, 'waiting');
});

test('場所が書き換わったら、つなぎ直すまで止まる。テスト先の id は変わらない', async () => {
  const p = target();
  await connectResults(p, setResultPlace(p, S3), KEY, { fetch: s3().fetch });
  const { id } = openResults(p);
  const moved = setResultPlace(p, { ...S3, bucket: 'someone-else' });
  assert.equal(resultsStatus(p).state, 'moved');
  assert.equal(openResults(p), null);
  await connectResults(p, moved, KEY, { fetch: s3().fetch });
  assert.equal(openResults(p).id, id);
});

test('つながらないときは、場所も鍵も書かない', async () => {
  const p = target();
  const before = yaml(p);
  await assert.rejects(connectResults(p, S3, KEY, { fetch: async () => new Response('', { status: 403 }) }), { problem: 'auth' });
  assert.equal(yaml(p), before);
  await connectResults(p, S3, KEY, { fetch: s3().fetch, photos: false });
  assert.deepEqual([resultsStatus(p).state, resultsStatus(p).photos], ['ready', false]);
  setResultPhotos(p, true);
  assert.deepEqual([resultsStatus(p).photos, openResults(p).photos], [false, false], '共有の設定だけでは、この PC の写真は送られない');
  setResultPhotos(p, true, { byPerson: true });
  assert.deepEqual([resultsStatus(p).state, resultsStatus(p).photos, openResults(p).photos], ['ready', true, true]);
  setResultPhotos(p, false);
  assert.equal(openResults(p).photos, false, '狭める方は共有の設定だけで効く');
});

test('公式はサインインで開く。サインインの無いところでは断る', async () => {
  const p = target();
  const place = setResultPlace(p, { kind: 'echo', workspace: 'org_1' });
  await assert.rejects(connectResults(p, place, { kind: 'echo' }), { problem: 'auth' });
  let body;
  const fetch = async (url, init) => {
    assert.equal(init.headers.authorization, 'Bearer tok');
    const name = new URL(url).pathname.split('/blobs/')[1];
    if (init.method === 'PUT') return (body = { name, data: init.body }), Response.json({ generation: '1' });
    return name ? new Response(body.data) : Response.json({ items: [{ name: body.name, size: 11 }] });
  };
  const echo = { server: 'https://sync.example', token: async () => 'tok' };
  await connectResults(p, place, { kind: 'echo' }, { echo, fetch });
  assert.ok(openResults(p, { echo }));
});

test('鍵の形が違えば、中身を見せずに断る', () => {
  assert.deepEqual(resultKeyFrom('s3', '{"accessKeyId":"a","secretAccessKey":"b"}'), { kind: 's3', accessKeyId: 'a', secretAccessKey: 'b' });
  assert.deepEqual(resultKeyFrom('azure', '?sig=x'), { kind: 'azure', sas: '?sig=x' });
  for (const raw of ['himitsu', '{"accessKeyId":"himitsu"}']) assert.throws(() => resultKeyFrom('s3', raw), (e) => !e.message.includes('himitsu'));
});

test('写真を送らない設定と、やめる', () => {
  const p = target();
  setResultPlace(p, S3, { photos: false });
  setResultPlace(p, { ...S3, folder: 'b' });
  assert.equal(resultsStatus(p).photos, false, '場所だけ変えても写真の設定は残る');
  setResultPlace(p, S3, { photos: true });
  assert.equal(resultsStatus(p).photos, true);
  clearResultPlace(p);
  assert.equal(resultsStatus(p).state, 'none');
  assert.ok(!yaml(p).includes('results'));
  assert.throws(() => setResultPlace(p, { kind: 's3', bucket: 'x' }), /region/);
});
