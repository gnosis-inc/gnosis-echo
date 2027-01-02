// PC の echo とつなぐ（#1439）を、手元の偽サーバー（protocol の vault-tokens scope: mobile と CORS のとおり）と実ブラウザで通す。
//   ECHO_MOBILE_SERVERS=http://127.0.0.1:47128 node apps/mobile/build.mjs
//   python3 -m http.server 47127 --bind 127.0.0.1 --directory apps/mobile/dist
//   (cd apps/mobile && node verify-pc.mjs [chromium|webkit])
// PC の側は box.mjs で同じ形を作る（PC の実装 mobile-link.ts と同じ形であることは apps/desktop の mobile-link.test.ts で確かめている）。
// 1 台の PC に 2 台をつなぐところ（#1820）だけは、PC の実装（MobileLink）をそのまま動かす。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { chromium, webkit, devices } from 'playwright';
import QRCode from 'qrcode';
import { SCHEME, toB64u, fromB64u, seal, open } from './box.mjs';
import { code, parse } from './otp.mjs';
import { approvalText } from './approve.mjs';
import protocol from '../../packages/protocol/dist/index.js';
import { SyncClient } from '../desktop/src/main/app/account-sync.ts';
import { MobileLink } from '../desktop/src/main/app/mobile-link.ts';

const APP = 'http://127.0.0.1:47127';
const PORT = 47128;
// 書き込みを断るファイル（送り損ねの確かめ）と、断った回数
let refuse = '', refused = 0;
const SERVER = `http://127.0.0.1:${PORT}`;
const SIGNED_IN = 'signed-in';
const RFC_SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

const blobs = new Map();
const tokens = new Map();
let gen = 0;
/** 次の 1 回だけ読み取りを失敗させる箱の名前（電波が切れたのと同じ） */
const failOnce = new Set();
const server = http.createServer(async (req, res) => {
  const cors = req.headers.origin === APP ? {
    'access-control-allow-origin': APP,
    'access-control-allow-methods': 'GET, PUT, DELETE',
    'access-control-allow-headers': 'authorization, content-type, if-match, if-none-match',
    'access-control-expose-headers': 'etag',
  } : {};
  const send = (status, body = '', headers = {}) => { res.writeHead(status, { ...cors, ...headers }); res.end(body); };
  if (req.method === 'OPTIONS') return send(204);
  const u = new URL(req.url, SERVER);
  // サインインした PC（MobileLink）の要求
  const signedIn = req.headers.authorization === `Bearer ${SIGNED_IN}`;
  if (signedIn && u.pathname === '/v1/vault-tokens' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    const { box } = JSON.parse(body);
    const made = { id: toB64u(randomBytes(6)), token: 'echo_vault_' + toB64u(randomBytes(32)), box };
    tokens.set(made.token, { box, id: made.id });
    return send(201, JSON.stringify(made));
  }
  if (signedIn && u.pathname.startsWith('/v1/vault-tokens/') && req.method === 'DELETE') {
    for (const [k, v] of tokens) if (v.id === u.pathname.split('/').pop()) tokens.delete(k);
    return send(204);
  }
  const vt = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
  if (!signedIn && (!vt || !protocol.vaultTokenAllows(req.method, u.pathname, u.searchParams.get('prefix'), vt.box, 'mobile'))) return send(401);
  if (u.pathname === '/v1/blobs') {
    const prefix = u.searchParams.get('prefix') + '/';
    return send(200, JSON.stringify({ items: [...blobs.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({ name: k, generation: String(v.gen) })) }), { 'content-type': 'application/json' });
  }
  const name = decodeURIComponent(u.pathname.slice('/v1/blobs/'.length));
  if (refuse && req.method === 'PUT' && name.endsWith(refuse)) { refused++; return send(503); }
  const cur = blobs.get(name);
  if (req.method === 'GET' && failOnce.delete(name)) return send(503);
  if (req.method === 'GET') return cur ? send(200, cur.data, { etag: `"${cur.gen}"` }) : send(404);
  const want = req.headers['if-none-match'] === '*' ? 0 : Number(/\d+/.exec(req.headers['if-match'] ?? '')?.[0]);
  if ((cur?.gen ?? 0) !== want) return send(412);
  if (req.method === 'DELETE') { blobs.delete(name); return send(204); }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  blobs.set(name, { data: Buffer.concat(chunks).toString(), gen: ++gen });
  return send(200, JSON.stringify({ generation: String(gen) }), { etag: `"${gen}"` });
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));

/** PC が「スマホとつなぐ」を押したのと同じ: 受付の箱・トークン・鍵と PC の鍵の組を作って pc.json を置き、QR の文字を返す */
async function pcStart() {
  const box = toB64u(randomBytes(16));
  const token = 'echo_vault_' + toB64u(randomBytes(32));
  tokens.set(token, { box });
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = toB64u(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const link = { server: SERVER, token, box, key: toB64u(randomBytes(32)), pc: '仕事の Mac' };
  blobs.set(`mobile/${box}/pc.json`, { data: await seal(link, 'pc.json', { v: 1, name: link.pc }), gen: ++gen });
  const text = SCHEME + toB64u(new TextEncoder().encode(JSON.stringify({ v: 1, s: SERVER, t: token, b: box, k: link.key, p: pub, n: link.pc })));
  return { link, text, priv: pair.privateKey };
}

/** PC で「このスマホを認める」と同じ: 本当の箱を作り、スマホの公開鍵に宛てて受付の箱の grant.json に置く */
async function pcConfirm(start) {
  const phone = await open(start.link, 'phone.json', blobs.get(`mobile/${start.link.box}/phone.json`).data);
  const box = toB64u(randomBytes(16));
  const token = 'echo_vault_' + toB64u(randomBytes(32));
  tokens.set(token, { box });
  const main = { server: SERVER, token, box, key: toB64u(randomBytes(32)), pc: start.link.pc };
  const peer = await crypto.subtle.importKey('raw', fromB64u(phone.pub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, start.priv, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('gnosis-echo-mobile-grant') }, hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = randomBytes(12);
  const name = `mobile/${start.link.box}/grant.json`;
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) }, key, new TextEncoder().encode(JSON.stringify({ v: 1, t: token, b: box, k: main.key })));
  blobs.set(name, { data: JSON.stringify({ v: 1, iv: toB64u(iv), data: toB64u(new Uint8Array(data)) }), gen: ++gen });
  return { main, phone };
}

/** 1 台の PC（本物の MobileLink）に 2 台をつなぐ（#1820）。前の版でつないだ 1 台も、つなぎ直さずに使える */
async function twoPhones(browser, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pc-'));
  const client = new SyncClient({ serverUrl: SERVER, token: async () => SIGNED_IN, fetch });
  const got = [];
  let waiting = [];
  const pc = () => new MobileLink({
    dir, client: async () => client, user: () => 'user_1', pcName: () => '仕事の Mac',
    crypt: { encrypt: s => Buffer.from(s), decrypt: b => b.toString() },
    totps: () => [{ id: 'a1', site: 'GitHub', user: 'me@example.com', totp: RFC_SEED }],
    calls: () => waiting.map(call => ({ call, answer: a => { got.push(a); } })),
  });
  let link = pc();
  const until = async (what, f) => {
    for (const end = Date.now() + 20_000; Date.now() < end; await new Promise(r => setTimeout(r, 100))) {
      await link.tick();
      if (await f()) return;
    }
    assert.fail(what);
  };
  const open = async device => {
    const page = await (await browser.newContext(devices[device])).newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', console.error);
    await page.goto(APP + '/');
    await page.fill('#password', 'demo-only-1820');
    await page.fill('#confirm', 'demo-only-1820');
    await page.click('#enter');
    return page;
  };
  const join = async (page, phone) => {
    const { link: text, id } = (await link.start()).devices.find(d => d.state === 'pending');
    await page.click('#pair');
    await page.fill('#phone-name', phone);
    await page.fill('#pc-code', text);
    await page.getByRole('button', { name: 'つなぐ', exact: true }).click();
    await until(`${phone} が来る`, () => link.status().devices.find(d => d.id === id)?.state === 'found');
    await link.confirm(id);
    await until(`${phone} が受け取る`, () => !link.status().devices.find(d => d.id === id)?.waiting);
    await page.locator('.pc article output:not(:empty)').waitFor();
    return id;
  };
  const ask = async text => {
    waiting = [{ id: 'q.' + toB64u(randomBytes(6)), kind: 'question', title: text, text, choices: ['本番', '検証'], at: Date.now() }];
    await link.tick();
    return waiting[0].id;
  };
  const call = (page, text) => page.locator('.calls > li', { hasText: text });
  try {
    const phone = await open('iPhone 13');
    const a = await join(phone, 'テストの iPhone');
    // 前の版の保存（1 台だけの形）に戻して PC を起動し直しても、つながったまま
    const file = path.join(dir, 'mobile', 'link.json');
    const { id: _id, ...old } = JSON.parse(fs.readFileSync(file, 'utf8')).devices[0];
    fs.writeFileSync(file, JSON.stringify(old));
    link = pc();
    const [kept] = link.status().devices;
    assert.equal(kept.phone.name, 'テストの iPhone');
    assert.notEqual(kept.id, a);
    const first = await ask('更新の後の質問');
    await call(phone, '更新の後の質問').getByRole('button', { name: '検証' }).click({ timeout: 15000 });
    await until('更新の後も答えが届く', () => got.some(x => x.id === first));
    waiting = [];

    // 2 台目。どちらにも認証コードと呼び出しが出る
    const tablet = await open('iPad (gen 7)');
    await join(tablet, 'テストの iPad');
    assert.deepEqual(link.status().devices.map(d => [d.phone.name, d.state]), [['テストの iPhone', 'linked'], ['テストの iPad', 'linked']]);
    assert.equal(await phone.textContent('.pc article output'), await tablet.textContent('.pc article output'), '同じコード');
    const second = await ask('どちらで確かめますか');
    for (const p of [phone, tablet]) await call(p, 'どちらで確かめますか').waitFor({ timeout: 15000 });
    await tablet.screenshot({ path: `../../docs/screenshots/1820/${name}-tablet.png` });
    // 片方で答えると、もう片方から消える
    await call(tablet, 'どちらで確かめますか').getByRole('button', { name: '本番' }).click();
    await until('答えが届く', () => got.some(x => x.id === second));
    await link.tick();
    await call(phone, 'どちらで確かめますか').waitFor({ state: 'detached', timeout: 15000 });

    // ほぼ同時に答えても、受けるのは 1 つ
    const third = await ask('同時に答える質問');
    for (const p of [phone, tablet]) await call(p, '同時に答える質問').waitFor({ timeout: 15000 });
    await Promise.all([call(phone, '同時に答える質問').getByRole('button', { name: '本番' }).click(), call(tablet, '同時に答える質問').getByRole('button', { name: '検証' }).click()]);
    for (const p of [phone, tablet]) await call(p, '同時に答える質問').getByText('送りました').waitFor();
    await link.tick();
    await link.tick();
    assert.equal(got.filter(x => x.id === third).length, 1);
    waiting = [];

    // 片方を外しても、もう片方はそのまま使える
    await link.remove(kept.id);
    await phone.getByText('仕事の Mac で外されました').waitFor({ timeout: 15000 });
    const last = await ask('外した後の質問');
    await call(tablet, '外した後の質問').getByRole('button', { name: '検証' }).click({ timeout: 15000 });
    await until('残った端末の答えが届く', () => got.some(x => x.id === last));
    await tablet.locator('.pc article output:not(:empty)').waitFor();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

try {
  for (const engine of [chromium, webkit]) {
    if (process.argv[2] && process.argv[2] !== engine.name()) continue;
    const browser = await engine.launch(engine === webkit ? { executablePath: process.env.WEBKIT_PATH } : {});
    try {
      const context = await browser.newContext(devices[engine === webkit ? 'iPhone 13' : 'Pixel 5']);
      // カメラの代わり: window.__qr に置いた画像を映す映像（無ければ白）
      await context.addInitScript(() => {
        MediaDevices.prototype.getUserMedia = async () => {
          const c = document.createElement('canvas');
          c.width = c.height = 480;
          const ctx = c.getContext('2d');
          const draw = () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 480, 480); if (window.__qr) ctx.drawImage(window.__qr, 40, 40, 400, 400); };
          draw();
          setInterval(draw, 100);
          return c.captureStream(10);
        };
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', console.error);
      const pass = 'demo-only-1439';
      await page.goto(APP + '/');
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await page.fill('#password', pass);
      await page.fill('#confirm', pass);
      await page.click('#enter');

      // 開くとすぐカメラが映り、PC の QR を向けるだけでつなぐ（撮る・押すは要らない）
      const start = await pcStart();
      await page.click('#pair');
      await page.locator('#pc-video').waitFor();
      assert(await page.isHidden('#pc-photo'));
      await page.fill('#phone-name', 'テストの iPhone');
      const png = (await QRCode.toBuffer(start.text)).toString('base64');
      await page.evaluate(async png => { window.__qr = await createImageBitmap(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: 'image/png' })); }, png);
      await page.getByText('「このスマホを認める」を押してください').first().waitFor();
      assert(await page.isHidden('#pc-video'));
      await page.evaluate(() => { window.__qr = null; });
      // 手元には合言葉で暗号化して残す（トークン・箱の鍵がそのまま見えない）
      assert(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(start.link.token));

      // 同じ QR で 2 台目はつなげない（同じスマホでは「もうつながっています」、別のスマホは名乗りを置けない）
      const other = await context.newPage();
      await other.goto(APP + '/');
      await other.fill('#password', pass);
      await other.click('#enter');
      await other.click('#pair');
      await other.fill('#pc-code', start.text);
      await other.getByRole('button', { name: 'つなぐ' }).click();
      await other.getByText('この PC とはもうつながっています').waitFor();
      await other.close();

      // PC で認めると、スマホは本当の箱を受け取り、受付の受け渡しを消し、PC の認証アプリの鍵でコードが出る（PC から来た鍵は消せない）
      const { main, phone } = await pcConfirm(start);
      assert.equal(phone.name, 'テストの iPhone');
      blobs.set(`mobile/${main.box}/totp.json`, { data: await seal(main, 'totp.json', { v: 1, items: [{ id: 'a1', site: 'GitHub', user: 'me@example.com', totp: RFC_SEED }] }), gen: ++gen });
      await page.click('#lock');
      await page.fill('#password', pass);
      await page.click('#enter');
      await page.locator('.pc article output:not(:empty)').waitFor();
      assert.equal(blobs.has(`mobile/${start.link.box}/grant.json`), false, '受け取ったら受け渡しを消す');
      assert.deepEqual(await open(main, 'phone.json', blobs.get(`mobile/${main.box}/phone.json`).data), { v: 1, name: 'テストの iPhone' });
      assert.equal(await page.textContent('.pc header h2'), '仕事の Mac');
      assert.equal(await page.textContent('.pc article h2'), 'GitHub');
      assert.equal(await page.textContent('.pc .key .who small'), 'me@example.com');
      await page.waitForFunction(() => /^\d+$/.test(document.querySelector('.pc .key .left').textContent));
      assert.equal(await page.locator('.pc .key .edit').count(), 0);
      await page.screenshot({ path: '../../docs/screenshots/1439/' + engine.name() + '-pc.png' });

      // PC の呼び出し（#1439 の ②④）: PC が calls/ に置いたものが出て、答えると answers/<id>.json に置かれる
      const at = Date.now();
      const calls = [
        { id: 'q.test', kind: 'question', title: 'ログインの確かめ', text: '確かめるのは本番と検証のどちらですか', choices: ['本番', '検証'], at },
        { id: 'r.input', kind: 'input', title: 'GitHub にログイン', text: '認証コードを入れてください', at: at - 1, until: at + 5 * 60_000 },
        { id: 'r.cont', kind: 'continue', title: '注文の確定', text: 'カードの画面で止まっています', at: at - 2 },
        { id: 'e.end', kind: 'notice', title: '実行が終わりました', text: '成功 3・失敗 1', at: at - 3 },
      ];
      for (const c of calls) blobs.set(`mobile/${main.box}/calls/${c.id}.json`, { data: await seal(main, `calls/${c.id}.json`, { v: 1, ...c }), gen: ++gen });
      const answerOf = async id => {
        const b = blobs.get(`mobile/${main.box}/answers/${id}.json`);
        return b ? open(main, `answers/${id}.json`, b.data) : null;
      };
      await page.locator('.calls li').nth(3).waitFor({ timeout: 15000 });
      assert.deepEqual(await page.locator('.calls h3').allTextContents(), calls.map(c => c.title), '新しい順');
      assert.ok(!blobs.get(`mobile/${main.box}/calls/q.test.json`).data.includes('本番'), '箱の中身は暗号化されている');
      await page.screenshot({ path: '../../docs/screenshots/1439/' + engine.name() + '-calls.png' });
      const q = page.locator('.calls li', { hasText: 'ログインの確かめ' });
      await q.getByRole('button', { name: '検証' }).click();
      await q.getByText('送りました').waitFor();
      assert.deepEqual(await answerOf('q.test'), { v: 1, id: 'q.test', choice: '検証' });
      const input = page.locator('.calls li', { hasText: 'GitHub にログイン' });
      await input.getByRole('button', { name: 'GitHub（me@example.com） のコードを送る' }).click();
      await input.getByText('送りました').waitFor();
      const sentCode = (await answerOf('r.input')).value;
      const now = Date.now();
      assert.ok([await code(parse(RFC_SEED), now), await code(parse(RFC_SEED), now - 30_000)].includes(sentCode), 'PC と同じ鍵のコードを送る');
      const cont = page.locator('.calls li', { hasText: '注文の確定' });
      page.once('dialog', d => d.accept());
      await cont.getByRole('button', { name: '実行を止める' }).click();
      await cont.getByText('送りました').waitFor();
      assert.deepEqual(await answerOf('r.cont'), { v: 1, id: 'r.cont', action: 'stop' });
      await page.locator('.calls li', { hasText: '実行が終わりました' }).getByRole('button', { name: '見た' }).click();
      await page.locator('.calls li', { hasText: '実行が終わりました' }).waitFor({ state: 'detached' });
      assert.equal(blobs.has(`mobile/${main.box}/calls/e.end.json`), false, '知らせは見たら消す');
      // 新しい呼び出しが来て描き直しても、答えたものは「送りました」のまま
      const later = { id: 'c.consult', kind: 'consult', title: '会員登録: 住所の欄', text: '郵便番号はどれを使いますか', at: Date.now() };
      // 最初の読み取りが失敗しても、次の見回りで出る
      failOnce.add(`mobile/${main.box}/calls/${later.id}.json`);
      blobs.set(`mobile/${main.box}/calls/${later.id}.json`, { data: await seal(main, `calls/${later.id}.json`, { v: 1, ...later }), gen: ++gen });
      const consult = page.locator('.calls li', { hasText: '会員登録: 住所の欄' });
      await consult.waitFor({ timeout: 15000 });
      assert.equal(failOnce.size, 0, '最初の読み取りは失敗させている');
      await q.getByText('送りました').waitFor();
      await consult.locator('textarea').fill('100-0001 を使ってください');
      await consult.getByRole('button', { name: '送る' }).click();
      await consult.getByText('送りました').waitFor();
      assert.deepEqual(await answerOf('c.consult'), { v: 1, id: 'c.consult', text: '100-0001 を使ってください' });
      // PC が受けて呼び出しを消すと、スマホからも消える
      for (const c of [...calls, later]) blobs.delete(`mobile/${main.box}/calls/${c.id}.json`);
      await page.waitForFunction(() => document.querySelectorAll('.calls li').length === 0, null, { timeout: 15000 });

      // 変更の判断・落ちたテスト・CI の承認（#1440）
      assert.equal(await approvalText({ box: 'box', id: 'a.1', challenge: 'c', plan: '{"env":"本番"}', allowDestroy: true }), 'gnosis-echo-approve:1\nbox\na.1\nc\n7CFaXyvRix3oeQuclz3Skb1Cycze6uggHPz1zqxuEyU\ndestroy', 'PC の mobile-work.test.ts と同じ値');
      const put = async c => blobs.set(`mobile/${main.box}/calls/${c.id}.json`, { data: await seal(main, `calls/${c.id}.json`, { v: 1, ...c }), gen: ++gen });
      const photo = color => page.evaluate(color => {
        const c = document.createElement('canvas');
        c.width = 800; c.height = 500;
        const x = c.getContext('2d');
        x.fillStyle = '#fff'; x.fillRect(0, 0, 800, 500);
        x.fillStyle = color; x.fillRect(40, 40, 300, 60);
        return c.toDataURL('image/jpeg', 0.7);
      }, color);
      const change = { id: 'v.list', kind: 'change', title: '注文の一覧', text: '古い順に並んでいる <b>x</b>', at: Date.now(), change: { label: '#12', title: '一覧の並びを変える', summary: '新しい注文が上に来るようになります。', expected: '新しい順に並ぶ', observed: 'different', before: { image: await photo('#195ac7'), at: Date.UTC(2026, 11, 1, 3) }, after: { image: await photo('#b4441a'), at: Date.now() } } };
      const failed = { id: 'f.save', kind: 'failed', title: 'メモの保存', text: '保存を押す\nボタンが見つかりません', at: Date.now() - 1 };
      const plan = JSON.stringify({ env: 'prod', ref: 'main', commit: 'abcdef1234', job: 'apply', total: 2, counts: { create: 1, update: 0, delete: 1, replace: 0 }, changes: [{ action: 'delete', address: 'db.main' }, { action: 'create', address: 'bucket.logs' }], more: 0, outputs: [], destroy: true });
      const approval = { id: 'a.prod', kind: 'approval', title: 'prod', text: '', at: Date.now() - 2, until: Date.now() + 600_000, plan, challenge: 'once' };
      await put(change);
      await put(failed);
      const changeLi = page.locator('.calls li', { hasText: '注文の一覧' });
      await changeLi.locator('figure').nth(1).waitFor({ timeout: 15000 });
      await page.waitForFunction(() => [...document.querySelectorAll('.calls img')].every(i => i.naturalWidth === 800));
      assert.deepEqual(await changeLi.locator('figcaption').allTextContents(), ['変更前（12/1 撮影）', '変更後']);
      await changeLi.getByText('想定と異なる。古い順に並んでいる <b>x</b>').waitFor();
      await page.screenshot({ path: '../../docs/screenshots/1440/' + engine.name() + '-change.png', fullPage: true });
      await changeLi.locator('.shot').nth(1).click();
      await page.locator('dialog.zoom').click();
      await page.locator('dialog.zoom').waitFor({ state: 'detached' });
      // 書いている途中に別の呼び出しが来ても、書いたものを消さない
      await changeLi.locator('textarea').fill('並びが逆');
      await put(approval);
      const approvalLi = page.locator('.calls > li', { hasText: 'CI の承認' });
      await approvalLi.waitFor({ timeout: 15000 });
      assert.equal(await changeLi.locator('textarea').inputValue(), '並びが逆');
      await changeLi.getByRole('button', { name: '異なる' }).click();
      await changeLi.getByText('送りました').waitFor();
      assert.deepEqual(await answerOf('v.list'), { v: 1, id: 'v.list', verdict: 'different', text: '並びが逆' });
      await page.locator('.calls > li', { hasText: 'メモの保存' }).getByRole('button', { name: 'AI に直しを頼む' }).click();
      await page.locator('.calls > li', { hasText: 'メモの保存' }).getByText('送りました').waitFor();
      assert.deepEqual(await answerOf('f.save'), { v: 1, id: 'f.save', action: 'fix' });
      // ブラウザで開いたスマホ版からは承認できない
      await approvalLi.getByText('アプリからできます').waitFor();
      assert.equal(await approvalLi.getByRole('button', { name: '生体認証で承認' }).count(), 0);
      // アプリの中（端末の鍵は模擬。生体認証を取り消すと何も送らない）
      const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = pair.publicKey.export({ format: 'jwk' });
      const approver = toB64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
      let cancel = true;
      await page.exposeFunction('bioSign', text => cancel ? null : sign('sha256', Buffer.from(text), pair.privateKey).toString('base64url'));
      await page.evaluate(pub => {
        window.Capacitor = { isNativePlatform: () => true, Plugins: { EchoApprove: {
          key: async () => ({ pub: window.testPub ?? pub }),
          sign: async ({ text }) => { const sig = await window.bioSign(text); if (!sig) throw Object.assign(Error('やめた'), { code: 'CANCELLED' }); return { sig }; },
        } } };
      }, approver);
      blobs.delete(`mobile/${main.box}/calls/a.prod.json`);
      await put({ ...approval, id: 'a.prod2' });
      const approve = approvalLi.getByRole('button', { name: '生体認証で承認' });
      await approve.waitFor({ timeout: 15000 });
      assert.deepEqual(await open(main, 'approver.json', blobs.get(`mobile/${main.box}/approver.json`).data), { v: 1, pub: approver });
      await page.screenshot({ path: '../../docs/screenshots/1440/' + engine.name() + '-approval.png', fullPage: true });
      // 指紋・顔の登録が変わって鍵が替わったら置き直す。そのとき通信が切れていても、戻れば届く
      const offered = async () => (await open(main, 'approver.json', blobs.get(`mobile/${main.box}/approver.json`).data)).pub;
      const changed = approver.slice(0, -4) + 'AAAA';
      refuse = 'approver.json';
      refused = 0;
      await page.evaluate(p => { window.testPub = p; }, changed);
      for (let i = 0; !refused && i < 75; i++) await page.waitForTimeout(200);
      assert(refused, '替わった鍵を送ろうとする');
      assert.equal(await offered(), approver);
      refuse = '';
      const end = Date.now() + 15000;
      while (await offered() !== changed && Date.now() < end) await page.waitForTimeout(200);
      assert.equal(await offered(), changed, '次の見回りで届く');
      await page.evaluate(() => { delete window.testPub; });
      await approve.click();
      await page.getByText('認めるなら印を付けてください').waitFor();
      await approvalLi.getByRole('checkbox').check();
      await approve.click();
      await page.waitForTimeout(300);
      assert.equal(await answerOf('a.prod2'), null, '取り消したら送らない');
      cancel = false;
      await approve.click();
      await approvalLi.getByText('送りました').waitFor();
      const got = await answerOf('a.prod2');
      assert.equal(got.action, 'approve');
      assert.equal(got.allowDestroy, true);
      assert.ok(verify('sha256', Buffer.from(await approvalText({ box: main.box, id: 'a.prod2', challenge: 'once', plan, allowDestroy: true })), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(got.sig, 'base64url')));
      await page.evaluate(() => { delete window.Capacitor; });
      for (const id of ['v.list', 'f.save', 'a.prod2']) blobs.delete(`mobile/${main.box}/calls/${id}.json`);
      await page.waitForFunction(() => document.querySelectorAll('.calls li').length === 0, null, { timeout: 15000 });

      // PC で外す（トークンが消える）と、次に読んだとき外れる
      tokens.clear();
      await page.click('#lock');
      await page.fill('#password', pass);
      await page.click('#enter');
      await page.getByText('仕事の Mac で外されました').waitFor();
      assert.equal(await page.locator('.pc').count(), 0);

      // スマホの側で外すと phone.json が消える
      const second = await pcStart();
      await page.click('#pair');
      await page.fill('#pc-code', second.text);
      await page.getByRole('button', { name: 'つなぐ' }).click();
      await page.locator('.pc').waitFor();
      const g2 = await pcConfirm(second);
      blobs.set(`mobile/${g2.main.box}/totp.json`, { data: await seal(g2.main, 'totp.json', { v: 1, items: [] }), gen: ++gen });
      await page.click('#lock');
      await page.fill('#password', pass);
      await page.click('#enter');
      await page.getByText('PC の echo に認証アプリの鍵がありません').waitFor();
      page.once('dialog', d => d.accept());
      await page.locator('.pc header button').click();
      await page.waitForSelector('.pc', { state: 'detached' });
      // PC が止まっていても秘密を残さないよう、スマホが箱の中身を全部消す
      assert.deepEqual([...blobs.keys()].filter(k => k.startsWith(`mobile/${g2.main.box}/`)), []);

      // 決めたサーバー以外の QR は読まない
      await page.click('#pair');
      await page.fill('#pc-code', second.text.replace(SCHEME, '').length ? SCHEME + toB64u(new TextEncoder().encode(JSON.stringify({ ...JSON.parse(new TextDecoder().decode(fromB64u(second.text.slice(SCHEME.length)))), s: 'https://evil.example' }))) : '');
      await page.getByRole('button', { name: 'つなぐ' }).click();
      await page.getByText('設定 → スマホ で出る QR を読んでください').waitFor();
      await twoPhones(browser, engine.name());
      console.log(engine.name(), 'OK');
    } finally { await browser.close(); }
  }
} finally { server.close(); }
