// 終わった実行を結果の保存先へ送る: 送る形・伏せ字・写真を送らないとき・送り直し・二重に送らない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const USER = fs.mkdtempSync(`${os.tmpdir()}/echo-userdata-`);
process.env.GNOSIS_ECHO_USER_DATA = USER;
const core = await import('../dist/index.js');
const { RecordStore, SharedRecord, SharedRun, connectResults, disconnectResults, evidenceOfCaseDir, openProjectWithEvidence, projectKeyOf, queueResults, registerSecret, resultMasker, sendResults, setResultPhotos, unsentResults, useMemoryKeyring } = core;
useMemoryKeyring();

const S3 = { kind: 's3', bucket: 'team-results', region: 'ap-northeast-1' };
const KEY = { kind: 's3', accessKeyId: 'id', secretAccessKey: 'himitsu-no-kagi' };
const runs = RecordStore.open(USER);
/** S3 のまね。fail(置く名前) が状態コードを返せば、そう答える */
function s3() {
  const f = {
    held: new Map(),
    fail: () => 0,
    fetch: async (url, init) => {
      const u = new URL(url);
      const name = u.pathname.slice(1);
      if (init.method === 'PUT') {
        const status = f.fail(name);
        if (status) return new Response('', { status });
        if (f.held.has(name)) return new Response('', { status: 412 });
        return f.held.set(name, Buffer.from(init.body)), new Response('');
      }
      if (!u.searchParams.has('list-type')) return new Response(f.held.get(name));
      const found = [...f.held].filter(([n]) => n.startsWith(u.searchParams.get('prefix')));
      return new Response(`<ListBucketResult>${found.map(([n, d]) => `<Contents><Key>${n}</Key><Size>${d.length}</Size></Contents>`).join('')}</ListBucketResult>`);
    },
  };
  return f;
}
async function target({ connect = true } = {}) {
  const root = fs.mkdtempSync(`${os.tmpdir()}/echo-results-`);
  const { project } = openProjectWithEvidence(root, USER);
  project.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599' });
  const f = s3();
  if (connect) await connectResults(project, S3, KEY, { fetch: f.fetch });
  f.held.clear();
  return { p: project, f };
}
let n = 0;
/** 実行を 1 つ終わらせて控える */
function ran(p, { result = {}, step = {}, as } = {}) {
  const runId = `2027-01-02T00-00-00-${String(++n).padStart(3, '0')}`;
  const at = new Date().toISOString();
  const dir = p.caseResultDir(runId, 'smoke');
  fs.mkdirSync(path.join(dir, 'steps'), { recursive: true });
  for (const name of ['video.webm', 'trace.zip', 'steps/000.png']) fs.writeFileSync(path.join(dir, name), name);
  const r = {
    caseId: 'smoke', title: 'ログイン', status: 'failed', startedAt: at, finishedAt: at, video: 'video.webm', trace: 'trace.zip', values: { name: 'toridashita-atai' },
    steps: [{ index: 0, action: 'fill', describe: '入れる', status: 'failed', tStartMs: 0, tEndMs: 5, screenshot: 'steps/000.png', aria: 'gamen-no-moji', took: { a: 'toridashita-atai' }, ...step }],
    ...result,
  };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(r));
  const run = runs.insertRun({ project: projectKeyOf(p.root), runId, trigger: 'manual', actor: { kind: 'local', id: 'me', name: '花子' }, host: { kind: 'desktop', label: 'PC' }, definition: {}, environment: { baseUrl: 'http://127.0.0.1:4599' }, startedAt: at });
  runs.insertRecord(run, { test: 'smoke', testTitle: 'ログイン', ...(as ? { as } : {}), startedAt: at, status: 'failed', evidence: evidenceOfCaseDir(dir, runId, 'smoke', r) });
  runs.finishRun(run.id, at, false);
  return { id: run.id, dir, queued: queueResults(p, runs, run.id) };
}
const names = (f) => [...f.held.keys()].map((k) => k.replace(/^.*?-(?=[0-9a-f]{8}-)[0-9a-f-]{36}\//, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, '<記録>'));
const record = (f) => SharedRecord.parse(JSON.parse([...f.held].find(([k]) => k.includes('/records/'))[1]));

test('写真 → 記録 → run.json の順に置く。録画・trace・画面の文字・取り出した値は送らない', async () => {
  const { p, f } = await target();
  const r = ran(p);
  assert.deepEqual(await sendResults(p, runs, { fetch: f.fetch }), { sent: 1 });
  assert.deepEqual(names(f), ['evidence/<記録>/000.png', 'records/<記録>.json', 'run.json']);
  const id = p.readProjectConfig().results.id;
  assert.ok([...f.held.keys()].every((k) => k.startsWith(`runs/${id}-${r.id}/`)));
  const run = SharedRun.parse(JSON.parse([...f.held].at(-1)[1]));
  assert.equal(run.project, id);
  assert.deepEqual(run.records, [record(f).id]);
  assert.equal(record(f).result.steps[0].photo, '000.png');
  const all = [...f.held.values()].join('\n');
  for (const no of ['toridashita-atai', 'gamen-no-moji', 'video.webm', 'trace.zip', projectKeyOf(p.root), 'himitsu']) assert.ok(!all.includes(no), no);
  // 2 度は送らない
  assert.deepEqual(await sendResults(p, runs, { fetch: f.fetch }), { sent: 0 });
});

test('登録した秘密・鍵の形・手元のパスを伏せる', async () => {
  const { p, f } = await target();
  registerSecret(p, 'LOGIN_PW', 'p@ss w0rd');
  ran(p, { step: { describe: '「p@ss w0rd」を入れる', url: 'https://a.example/?q=p%40ss%20w0rd&token=abcdefgh', error: `${p.root}/files/a.pdf ${os.homedir()}/b ${['AKIA', 'ABCDEFGHIJKLMNOP'].join('')}` } });
  await sendResults(p, runs, { fetch: f.fetch });
  const s = JSON.stringify(record(f));
  for (const no of ['p@ss', 'p%40ss', 'abcdefgh', 'AKIA', p.root, os.homedir()]) assert.ok(!s.includes(no), no);
  assert.match(s, /~\/files\/a\.pdf/);
});

test('短い秘密は単独の語だけを伏せる', () => {
  const mask = resultMasker(['12'], ['D:\\work\\target']);
  assert.equal(mask('コード 12 を 312 件'), 'コード *** を 312 件');
  assert.equal(mask('D:\\work\\target\\a file:///D:/work/target/b'), '~\\a file:///~/b');
  assert.equal(mask('開けません: /mnt/share/a.pdf "D:\\data\\b.csv" https://a.example/tmp/c /tmp'), '開けません: …/a.pdf "…/b.csv" https://a.example/tmp/c /tmp');
});

test('控えた後に秘密を変えても、前の値は伏せたまま送る', async () => {
  const { p, f } = await target();
  registerSecret(p, 'OLD_PW', 'furui-aikotoba');
  ran(p, { step: { describe: 'furui-aikotoba を入れる' } });
  registerSecret(p, 'OLD_PW', 'atarashii');
  await sendResults(p, runs, { fetch: f.fetch });
  assert.equal(record(f).result.steps[0].describe, '*** を入れる');
});

test('画面の文字に秘密があった写真は送らない', async () => {
  const { p, f } = await target();
  registerSecret(p, 'SHOWN_PW', 'gamen-ni-deta');
  ran(p, { step: { aria: '- text: gamen-ni-deta' } });
  await sendResults(p, runs, { fetch: f.fetch });
  assert.deepEqual(names(f), ['records/<記録>.json', 'run.json']);
  assert.equal(record(f).result.steps[0].noPhoto, 'secret');
});

test('送っている途中で写真を切る・接続を外すと、そこから先は送らない', async () => {
  const a = await target();
  ran(a.p);
  ran(a.p);
  a.f.fail = (name) => (name.endsWith('run.json') && setResultPhotos(a.p, false, { byPerson: true }), 0);
  await sendResults(a.p, runs, { fetch: a.f.fetch });
  assert.deepEqual(names(a.f), ['evidence/<記録>/000.png', 'records/<記録>.json', 'run.json', 'records/<記録>.json', 'run.json']);

  const b = await target();
  ran(b.p);
  b.f.fail = (name) => (name.includes('/evidence/') && disconnectResults(b.p), 0);
  assert.deepEqual(await sendResults(b.p, runs, { fetch: b.f.fetch }), { sent: 0 });
  assert.deepEqual(names(b.f), ['evidence/<記録>/000.png']);
  assert.equal(unsentResults(b.p, runs).count, 1);
});

test('共通のログインを使った記録・写真を切ったときは、写真だけ送らない', async () => {
  for (const o of [{ as: '@common' }, { step: { account: '@common' } }, { result: { checks: [{ title: 'a', expected: 'b', result: 'passed', observed: 'c', shot: 'steps/000.png', common: true }] } }]) {
    const { p, f } = await target();
    ran(p, o);
    await sendResults(p, runs, { fetch: f.fetch });
    assert.deepEqual(names(f), ['records/<記録>.json', 'run.json']);
    assert.ok(!JSON.stringify(record(f)).includes('000.png'));
    assert.equal(record(f).result.steps[0].noPhoto, 'common');
  }
  // 控えた後に切っても、控えた時に切ってあっても送らない
  for (const first of [true, false]) {
    const { p, f } = await target();
    setResultPhotos(p, first, { byPerson: true });
    ran(p);
    setResultPhotos(p, !first, { byPerson: true });
    await sendResults(p, runs, { fetch: f.fetch });
    assert.deepEqual(names(f), ['records/<記録>.json', 'run.json']);
  }
});

test('つなぐ前の実行は控えない。送れなければ残り、理由が見えて、次に続きから送る', async () => {
  const off = await target({ connect: false });
  assert.equal(ran(off.p).queued, false);

  const { p, f } = await target();
  ran(p);
  ran(p);
  let calls = 0;
  f.fail = (name) => (name.endsWith('run.json') ? (calls++, 403) : 0);
  const r = await sendResults(p, runs, { fetch: f.fetch });
  assert.equal(r.sent, 0);
  // 鍵が断られたら、残りは試さない
  assert.equal(calls, 1);
  assert.deepEqual(unsentResults(p, runs), { count: 2, error: r.error });
  f.fail = () => 0;
  assert.deepEqual(await sendResults(p, runs, { fetch: f.fetch }), { sent: 2 });
  assert.deepEqual(unsentResults(p, runs), { count: 0 });
});

test('証拠が上限で消えていても、記録は送る', async () => {
  const { p, f } = await target();
  fs.rmSync(ran(p).dir, { recursive: true });
  assert.equal((await sendResults(p, runs, { fetch: f.fetch })).sent, 1);
  assert.deepEqual(names(f), ['records/<記録>.json', 'run.json']);
  assert.equal(record(f).result.steps[0].noPhoto, 'gone');
});

test('接続を外した・別の保存先に替えたら、前の控えは送らない', async () => {
  const { p, f } = await target();
  ran(p);
  disconnectResults(p);
  assert.deepEqual(await sendResults(p, runs, { fetch: f.fetch }), { sent: 0 });
  await connectResults(p, { ...S3, bucket: 'other-results' }, KEY, { fetch: f.fetch });
  f.held.clear();
  assert.deepEqual(await sendResults(p, runs, { fetch: f.fetch }), { sent: 0 });
  assert.equal(f.held.size, 0);
});

test('同時に頼んでも 1 度だけ送る。送る途中で落ちたプロセスの番は取り直せる', async () => {
  const { p, f } = await target();
  const a = ran(p);
  const both = await Promise.all([sendResults(p, runs, { fetch: f.fetch }), sendResults(p, runs, { fetch: f.fetch })]);
  assert.equal(both[0].sent + both[1].sent, 1);
  assert.equal(runs.claimSend(a.id), false);

  const b = ran(p);
  assert.equal(runs.claimSend(b.id, Date.now() - 60 * 60_000), true);
  assert.equal(runs.claimSend(b.id), true);
  assert.equal(runs.claimSend(b.id), false);
});
