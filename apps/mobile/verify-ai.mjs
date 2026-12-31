// AI をつなぐ画面を、アプリのふりをしたブラウザと偽の OpenAI で通す。先に build.mjs を回す（配信は自分で立てる）
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, devices } from 'playwright';

process.chdir(new URL('.', import.meta.url).pathname.split('/').map(decodeURIComponent).join('/'));
const PORT = 47141, TYPES = { html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', png: 'image/png' };
const web = createServer(async (req, res) => {
  const file = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  try { const body = await readFile('dist/' + file); res.writeHead(200, { 'content-type': TYPES[file.split('.').pop()] ?? 'text/plain' }).end(body); } catch { res.writeHead(404).end(); }
}).listen(PORT, '127.0.0.1');
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] };
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
function idToken(nonce) {
  const text = b64({ alg: 'RS256', kid: 'k1' }) + '.' + b64({ iss: 'https://auth.openai.com', aud: 'oaiapp_1', sub: 'user-1', email: 'taro@example.com', exp: Date.now() / 1000 + 3600, nonce });
  return text + '.' + crypto.sign('sha256', Buffer.from(text), privateKey).toString('base64url');
}
try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext(devices[engine === chromium ? 'Pixel 5' : 'iPhone 15']);
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', console.error);
      // 偽の OpenAI。how: ログインの画面で人がすること、scope・models: 返すもの
      const ai = { how: 'ok', plan: true, models: 200, asked: [], posts: [] };
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type' };
      await context.route(/^https:\/\/(auth|api)\.openai\.com\//, async route => {
        const req = route.request(), json = (status, body) => route.fulfill({ status, headers: cors, json: body });
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
        if (req.url().endsWith('/v1/models')) return json(ai.models, ai.models === 200 ? { models: [{ slug: 'gpt-a', visibility: 'list' }] } : {});
        const form = new URLSearchParams(req.postData());
        ai.posts.push([req.url().split('/').pop(), form]);
        if (req.url().endsWith('/revoke')) return json(200, {});
        json(200, { access_token: 'at-SECRET', refresh_token: 'rt-SECRET', expires_in: 3600, scope: 'openid' + (ai.plan ? ' chatgpt.tokens.use.direct' : ''), id_token: idToken(ai.asked.at(-1).searchParams.get('nonce')) });
      });
      await context.exposeFunction('testLogin', url => { const u = new URL(url); ai.asked.push(u); return { how: ai.how, first: u.searchParams.get('client_id') === 'dynamic_agent_client' }; });
      await context.exposeFunction('testJwks', () => jwks);
      await context.addInitScript(() => {
        const on = {}, keep = k => 'native:' + k;
        const listen = name => async (event, f) => { on[event] = f; return { remove: () => { if (on[event] === f) delete on[event]; } }; };
        window.testKey = Number(localStorage.getItem('test:key') ?? 7);
        window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {
          EchoStore: { get: async ({ key }) => ({ value: localStorage.getItem(keep(key)) }), set: async ({ key, value }) => localStorage.setItem(keep(key), value), remove: async ({ key }) => localStorage.removeItem(keep(key)) },
          EchoKeys: { key: async () => ({ key: btoa(String.fromCharCode(...new Uint8Array(32).fill(window.testKey))) }) },
          EchoLoopback: { addListener: listen(), start: async o => { window.testOpen = o; return { port: 1455 }; }, stop: async () => { window.testOpen = null; } },
          CapacitorHttp: { request: async () => ({ status: 200, data: await window.testJwks() }) },
          Browser: {
            addListener: listen(), close: async () => {},
            open: async ({ url }) => {
              const { how, first } = await window.testLogin(url);
              if (how === 'cancel') return on.browserFinished();
              const q = new URLSearchParams({ state: window.testOpen.state, code: 'c', ...(first ? { client_id: 'oaiapp_1' } : {}) });
              window.testBack = () => { on.callback({ query: q.toString() }); on.browserFinished?.(); };
              if (how !== 'wait') setTimeout(window.testBack, 300);
            },
          },
        } };
        if (!localStorage.getItem('native:echo.account.v1')) localStorage.setItem('native:echo.account.v1', JSON.stringify({ id: 'u', name: 'テスト', email: '' }));
      });
      const row = page.locator('#chatgpt'), text = async s => page.locator('#chatgpt-state', { hasText: s }).waitFor();
      const shot = name => page.screenshot({ path: join(tmpdir(), `echo-${engine.name()}-ai-${name}.png`) });
      const openAi = async () => { await page.goto(`http://127.0.0.1:${PORT}/`); await page.click('#ai-open'); await page.getByRole('heading', { name: 'AI をつなぐ' }).waitFor(); };
      await openAi();
      await text('Plus・Pro のプラン');
      await shot('connect');
      // やめたら、元のまま
      ai.how = 'cancel';
      await row.click();
      await text('ログインを待っています');
      assert.equal(await row.isDisabled(), true);
      await text('Plus・Pro のプラン');
      assert.equal(await page.textContent('#notice'), '');
      assert.equal(await page.evaluate(() => window.testOpen), null, '受け取り口を閉じる');
      // プランの利用を許可しなかった → 許可し直す（同じ登録で、許可の画面を出す）
      ai.how = 'ok'; ai.plan = false;
      await row.click();
      await text('プランの利用が許可されていません');
      ai.plan = true;
      await row.click();
      await text('taro@example.com');
      assert.equal(ai.asked.at(-1).searchParams.get('client_id'), 'oaiapp_1');
      assert.equal(ai.asked.at(-1).searchParams.get('prompt'), 'consent');
      assert.match(await row.getAttribute('class'), /\bon\b/);
      await shot('connected');
      const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
      assert(!/SECRET|taro@/.test(stored), '鍵もメールも、暗号化せずに置かない');
      // 開き直しても使える。もう一度押してもログインの画面は開かない
      const asked = ai.asked.length;
      await openAi();
      await text('taro@example.com');
      await row.click();
      assert.equal(ai.asked.length, asked);
      // 切る: 鍵を取り消して消す
      await page.click('#chatgpt-off');
      await text('Plus・Pro のプラン');
      assert.deepEqual([ai.posts.at(-1)[0], ai.posts.at(-1)[1].get('token')], ['revoke', 'rt-SECRET']);
      assert.equal(await page.evaluate(() => localStorage.getItem('native:echo.ai.v1')), null);
      // ログインできてもプランで呼べなければ、つながったことにしない。もう一度押すと、呼べるかだけを確かめ直す
      ai.models = 403;
      await row.click();
      await text('まだ使えません');
      assert.doesNotMatch(await row.getAttribute('class') ?? '', /\bon\b/);
      // 開き直しても、成功には見せずに確かめ直す
      await openAi();
      await text('まだ使えません');
      assert.doesNotMatch(await row.getAttribute('class') ?? '', /\bon\b/);
      ai.models = 200;
      const again = ai.asked.length;
      await row.click();
      await text('taro@example.com');
      assert.equal(ai.asked.length, again);
      // サインアウトすると、ChatGPT も切る
      await page.click('#ai-back');
      await page.click('#signout');
      await page.waitForSelector('#signin:not([hidden])');
      assert.equal(await page.evaluate(() => localStorage.getItem('native:echo.ai.v1')), null);
      assert.equal(ai.posts.filter(p => p[0] === 'revoke').length, 2);
      // ログインに 1 分以上かかってロックしても、終わったら AI の画面に戻っている
      ai.how = 'wait';
      await openAi();
      await row.click();
      await page.waitForFunction(() => window.testBack);
      await page.evaluate(() => {
        const hide = v => { Object.defineProperty(document, 'hidden', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); };
        const now = Date.now;
        hide(true);
        Date.now = () => now() + 61000;
        hide(false);
        Date.now = now;
        window.testBack();
      });
      await text('taro@example.com');
      await page.waitForTimeout(300);
      assert.deepEqual([await page.isVisible('#ai'), await page.isVisible('#home')], [true, false]);
      // 端末の鍵が変わったら、つないでいないのと同じ（AI の鍵のせいで画面は止まらない）
      await page.evaluate(() => { const v = JSON.parse(localStorage.getItem('native:echo.ai.v1')); v.body[0] ^= 1; localStorage.setItem('native:echo.ai.v1', JSON.stringify(v)); });
      await openAi();
      await text('Plus・Pro のプラン');
      await page.click('#ai-back');
      await page.waitForSelector('#home:not([hidden])');
      console.log(engine.name(), 'ai OK');
    } finally { await browser.close(); }
  }
} finally { web.close(); }
