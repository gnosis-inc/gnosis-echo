// request の手: 本物の HTTP サーバー（手元）に当てて、送る・取る・守るを確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execRequest, pickJson } from '../dist/drivers/request.js';
import { Step, bindStep } from '@gnosis-echo/core';

const seen = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    if (req.url === '/redirect') return res.writeHead(302, { location: 'http://other.invalid/' }).end();
    if (req.url === '/gone') return res.writeHead(404).end('no');
    res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ data: { items: [{ id: 'abc-1' }], n: 3 } }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const parse = (o) => Step.parse({ action: 'request', describe: 'r', ...o });
const never = () => assert.fail('resolve');

test('pickJson は道筋で値を取る', () => {
  assert.equal(pickJson('{"a":{"b":[{"c":"x"},2]}}', 'a.b.0.c'), 'x');
  assert.equal(pickJson('{"a":{"b":[{"c":"x"},2]}}', 'a.b.1'), '2');
  assert.equal(pickJson('{"a":1}', 'a.b'), null);
  assert.equal(pickJson('not json', 'a'), null);
});

test('POST して応答の値を取り出し、秘密は Authorization に付く', async () => {
  process.env.GNOSIS_ECHO_SECRET_req_token = 'tok-123';
  process.env.GNOSIS_ECHO_ORIGINS_req_token = new URL(base).origin;
  const took = {};
  await execRequest(
    parse({ method: 'POST', url: `${base}/items?x=1`, body: '{"a":1}', headers: { 'content-type': 'application/json', authorization: { valueFrom: 'req_token', prefix: 'Bearer ' } }, take: { name: 'itemId', json: 'data.items.0.id' } }),
    never, 5000, (n, v) => (took[n] = v),
  );
  assert.deepEqual(took, { itemId: 'abc-1' });
  const last = seen.at(-1);
  assert.equal(last.method, 'POST');
  assert.equal(last.auth, 'Bearer tok-123');
  assert.equal(last.body, '{"a":1}');
});

test('許可していない origin へは秘密を送らない', async () => {
  process.env.GNOSIS_ECHO_SECRET_req_other = 'zzz';
  const before = seen.length;
  await assert.rejects(execRequest(parse({ url: `${base}/x`, headers: { authorization: { valueFrom: 'req_other' } } }), never, 5000, () => {}), /使えるページが決まっていない|使えません/);
  assert.equal(seen.length, before);
});

test('状態コードが違えば失敗・status 指定で期待を変えられる', async () => {
  await assert.rejects(execRequest(parse({ url: `${base}/gone` }), never, 5000, () => {}), /404/);
  await execRequest(parse({ url: `${base}/gone`, status: 404 }), never, 5000, () => {});
  await assert.rejects(execRequest(parse({ url: `${base}/redirect` }), never, 5000, () => {}), /302/);
});

test('取り出せなければ失敗・相対 URL は基準から解く', async () => {
  await assert.rejects(execRequest(parse({ url: `${base}/p`, take: { name: 'v', json: 'nope' } }), never, 5000, () => {}), /取り出し先/);
  const took = {};
  await execRequest(parse({ url: '/p', take: { name: 'n', pattern: '"n":(\\d+)' } }), (u) => base + u, 5000, (n, v) => (took[n] = v));
  assert.deepEqual(took, { n: '3' });
});

test('値を差し込める（url・body・headers）', () => {
  const s = bindStep(parse({ url: '/i/{{id}}', body: '{"id":"{{id}}"}', headers: { 'x-id': '{{id}}', a: { valueFrom: 's', prefix: 'P{{id}}' } } }), { id: '7' });
  assert.equal(s.url, '/i/7');
  assert.equal(s.body, '{"id":"7"}');
  assert.equal(s.headers['x-id'], '7');
  assert.equal(s.headers.a.prefix, 'P7');
});

test('take は pattern か json のどちらか 1 つ', () => {
  assert.throws(() => parse({ url: '/a', take: { name: 'v' } }));
  assert.throws(() => parse({ url: '/a', take: { name: 'v', json: 'a', pattern: 'b' } }));
});

test('取れていない {{値}} が残る手は送らない', async () => {
  const before = seen.length;
  await assert.rejects(execRequest(parse({ method: 'DELETE', url: `${base}/items/{{made}}` }), never, 5000, () => {}), /送りません/);
  assert.equal(seen.length, before);
});

test('メールから取った値は、許した origin 以外の送り先へ送らない', async () => {
  const { createMailGuard } = await import('../dist/mail-guard.js');
  const guard = createMailGuard();
  guard.capture('code-9981', ['https://app.example.com']);
  const before = seen.length;
  const step = parse({ method: 'POST', url: `${base}/verify`, body: '{"code":"code-9981"}' });
  await assert.rejects(execRequest(step, never, 5000, () => {}, undefined, (d) => guard.assert(step, d)), /not authorized/);
  assert.equal(seen.length, before);
});

test('secret: true で取った値は、取った送り先の origin だけを許す', async () => {
  const origins = [];
  await execRequest(parse({ url: `${base}/items`, take: { name: 'tok', json: 'data.n', secret: true } }), never, 5000, (n, v, o) => origins.push(o), undefined);
  await execRequest(parse({ url: `${base}/items`, take: { name: 'id', json: 'data.n' } }), never, 5000, (n, v, o) => origins.push(o), undefined);
  assert.deepEqual(origins, [[new URL(base).origin], undefined]);
});

test('クラウドのメタデータの口（リンクローカル）へは送らない。手元・私設アドレスは送れる', async () => {
  const { isLinkLocal, refuseMetadata } = await import('../dist/drivers/request.js');
  assert.equal(isLinkLocal('169.254.169.254'), true);
  assert.equal(isLinkLocal('::ffff:169.254.169.254'), true);
  assert.equal(isLinkLocal('fe80::1'), true);
  assert.equal(isLinkLocal('fd00:ec2::254'), true);
  assert.equal(isLinkLocal('127.0.0.1'), false);
  assert.equal(isLinkLocal('10.0.0.5'), false);
  const noLookup = () => assert.fail('lookup');
  for (const u of ['http://169.254.169.254/latest/meta-data/', 'http://[fe80::1]/', 'http://metadata.google.internal/computeMetadata/v1/', 'http://METADATA.GOOGLE.INTERNAL./']) {
    await assert.rejects(refuseMetadata(new URL(u), noLookup), /メタデータ/, u);
  }
  // 名前を引いた先がメタデータの口でも断る
  await assert.rejects(refuseMetadata(new URL('http://imds.example.test/'), async () => [{ address: '169.254.169.254' }]), /メタデータ/);
  await refuseMetadata(new URL('http://app.example.test/'), async () => [{ address: '10.1.2.3' }]);
  await refuseMetadata(new URL('http://nowhere.example.test/'), async () => { throw new Error('ENOTFOUND'); });
  await refuseMetadata(new URL('http://127.0.0.1:3000/'), noLookup);
  await assert.rejects(execRequest(parse({ method: 'GET', url: 'http://169.254.169.254/latest/meta-data/' }), never, 5000, () => {}), /メタデータ/);
});
