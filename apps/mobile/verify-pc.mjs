// PC の echo とつなぐ（#1439）を、手元の偽サーバー（protocol の vault-tokens scope: mobile と CORS のとおり）と実ブラウザで通す。
//   ECHO_MOBILE_SERVERS=http://127.0.0.1:47128 node apps/mobile/build.mjs
//   python3 -m http.server 47127 --bind 127.0.0.1 --directory apps/mobile/dist
//   (cd apps/mobile && node verify-pc.mjs [chromium|webkit])
// PC の側は box.mjs で同じ形を作る（PC の実装 mobile-link.ts と同じ形であることは apps/desktop の mobile-link.test.ts で確かめている）。
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { chromium, webkit, devices } from 'playwright';
import QRCode from 'qrcode';
import { SCHEME, toB64u, fromB64u, seal, open } from './box.mjs';
import { code, parse } from './otp.mjs';
import protocol from '../../packages/protocol/dist/index.js';

const APP = 'http://127.0.0.1:47127';
const PORT = 47128;
const SERVER = `http://127.0.0.1:${PORT}`;
const RFC_SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

const blobs = new Map();
const tokens = new Map();
let gen = 0;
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
  const vt = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
  if (!vt || !protocol.vaultTokenAllows(req.method, u.pathname, u.searchParams.get('prefix'), vt.box, 'mobile')) return send(401);
  if (u.pathname === '/v1/blobs') {
    const prefix = u.searchParams.get('prefix') + '/';
    return send(200, JSON.stringify({ items: [...blobs.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({ name: k, generation: String(v.gen) })) }), { 'content-type': 'application/json' });
  }
  const name = decodeURIComponent(u.pathname.slice('/v1/blobs/'.length));
  const cur = blobs.get(name);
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
      blobs.set(`mobile/${main.box}/calls/${later.id}.json`, { data: await seal(main, `calls/${later.id}.json`, { v: 1, ...later }), gen: ++gen });
      const consult = page.locator('.calls li', { hasText: '会員登録: 住所の欄' });
      await consult.waitFor({ timeout: 15000 });
      await q.getByText('送りました').waitFor();
      await consult.locator('textarea').fill('100-0001 を使ってください');
      await consult.getByRole('button', { name: '送る' }).click();
      await consult.getByText('送りました').waitFor();
      assert.deepEqual(await answerOf('c.consult'), { v: 1, id: 'c.consult', text: '100-0001 を使ってください' });
      // PC が受けて呼び出しを消すと、スマホからも消える
      for (const c of [...calls, later]) blobs.delete(`mobile/${main.box}/calls/${c.id}.json`);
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
      console.log(engine.name(), 'OK');
    } finally { await browser.close(); }
  }
} finally { server.close(); }
