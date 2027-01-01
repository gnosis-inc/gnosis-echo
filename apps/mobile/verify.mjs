import assert from 'node:assert/strict';
import { chromium, webkit, devices } from 'playwright';
import QRCode from 'qrcode';
import { parse, code } from './otp.mjs';
import { parseTotp, totpCode } from '../../packages/core/dist/saved-login.js';

const RFC_SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // RFC 6238
const uri = 'otpauth://totp/Example:demo?secret=' + RFC_SEED;
assert.equal(await code(parse(uri + '&digits=8'), 59000), '94287082');
for (const algorithm of ['SHA1','SHA256','SHA512']) {
  for (const digits of [6,7,8]) {
    const input = uri + '&period=45&algorithm=' + algorithm + '&digits=' + digits;
    for (const t of [44999,45000,1234567890000]) assert.equal(await code(parse(input), t), totpCode(parseTotp(input), t));
  }
}
for (const invalid of ['!', uri.replace('totp','hotp'), uri + '&period=0']) assert.throws(() => parse(invalid));
// アプリは、サインインしていなければ最初に echo のサインインを出す。押すと PC の echo と同じ発行元へ PKCE つきで行く（#1439）。
// ブラウザは戻り先を受け取れないので、サインインを求めず合言葉で開く
{
  const browser = await chromium.launch();
  try {
    const web = await browser.newPage();
    web.setDefaultTimeout(8000);
    await web.goto('http://127.0.0.1:47127/');
    await web.waitForSelector('#unlock:not([hidden])');
    assert(await web.isHidden('#signin'));
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {
        EchoStore: { get: async () => ({ value: null }), set: async () => {}, remove: async () => {} },
        Browser: { open: async ({ url }) => { window.opened = url; }, close: async () => {} },
      } };
    });
    await page.goto('http://127.0.0.1:47127/');
    await page.getByRole('heading', { name: 'echo にサインイン' }).waitFor();
    assert(await page.isHidden('#unlock'));
    await page.click('#signin-go');
    const url = new URL(await (await page.waitForFunction(() => window.opened)).jsonValue());
    assert.equal(url.origin + url.pathname, 'https://clerk.gnosis-echo.com/oauth/authorize');
    const q = url.searchParams;
    assert.equal(q.get('client_id'), 'WaR1SyaL8zamQJBX');
    assert.equal(q.get('redirect_uri'), 'gnosis-echo://auth/callback');
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert(q.get('code_challenge') && q.get('state'));
  } finally { await browser.close(); }
}
for (const engine of [chromium, webkit]) {
  if (process.argv[2] && process.argv[2] !== engine.name()) continue;
  const browser = await engine.launch(engine === webkit ? { executablePath: process.env.WEBKIT_PATH } : {});
  try {
    const context = await browser.newContext(devices[engine === webkit ? 'iPhone 13' : 'Pixel 5']);
    if (engine === chromium) await context.grantPermissions(['clipboard-read','clipboard-write']);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', console.error);
    const pass = 'demo-only-1427';
    await page.clock.install({ time: new Date('2026-01-01T00:00:02Z') });
    await page.goto('http://127.0.0.1:47127/');
    await page.fill('#password', pass);
    await page.fill('#confirm', pass);
    await page.click('#enter');
    await page.click('#add');
    await page.setInputFiles('#image', { name:'test.png', mimeType:'image/png', buffer:await QRCode.toBuffer(uri) });
    await page.waitForFunction(() => document.querySelector('#site').value === 'Example');
    await page.click('#register button');
    await page.waitForSelector('output:not(:empty)');
    assert.equal(await page.textContent('.key .who small'), 'demo');
    assert(!/Example|GEZDG/.test(await page.evaluate(() => JSON.stringify(localStorage))));
    await page.getByText('オフラインで利用できます').waitFor();
    // 行を押すとコピー（ほかの認証アプリと同じ）。残り 5 秒からは次のコードも出す
    if (engine === chromium) {
      await page.click('.key output');
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), (await page.textContent('output')).replace(' ',''));
      await page.getByText('コピーしました').waitFor();
    }
    await page.waitForFunction(() => document.querySelector('.key .next').textContent === '');
    const wait = await page.evaluate(() => (57000 - Date.now() % 30000) % 30000);
    await page.clock.fastForward(wait);
    await page.waitForFunction(() => document.querySelector('.key .next').textContent.startsWith('次 '));
    const t = await page.evaluate(() => Date.now());
    assert.equal(await page.textContent('.key .next'), '次 ' + (await code(parse(uri), t + 30000)).replace(/^(...)/, '$1 '));
    assert.equal(await page.locator('.key.soon').count(), 1);
    const before = await page.textContent('output');
    await page.clock.fastForward(4000);
    await page.waitForFunction(previous => {
      const current = document.querySelector('output').textContent;
      return current && current !== previous;
    }, before);
    await page.click('#lock');
    assert.equal(await page.locator('output').count(), 0);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    await page.reload();
    await page.fill('#password', pass + 'x');
    await page.click('#enter');
    await page.locator('#notice', { hasText: '開けません' }).waitFor();
    await page.fill('#password', pass);
    await page.click('#enter');
    await page.waitForSelector('output:not(:empty)');
    await page.screenshot({ path:'../../docs/screenshots/1427/' + engine.name() + '.png' });
    await page.click('#add');
    await page.fill('#secret', RFC_SEED);
    await page.fill('#site', 'Second');
    await page.click('#register button');
    await page.waitForSelector('article:nth-child(2)');
    // 名前を変えられる（自分で足した鍵）。同じサービスと ID にはできない
    await page.locator('.key', { hasText: 'Second' }).getByText('編集').click();
    await page.fill('.editor input >> nth=0', 'Example');
    await page.fill('.editor input >> nth=1', 'demo');
    await page.click('.editor .primary');
    await page.getByText('同じサービスと ID が登録済みです').waitFor();
    await page.fill('.editor input >> nth=0', 'Renamed');
    await page.fill('.editor input >> nth=1', 'me');
    await page.click('.editor .primary');
    await page.waitForSelector('.editor', { state: 'detached' });
    assert.equal(await page.textContent('.key:nth-child(2) h2'), 'Renamed');
    assert.equal(await page.textContent('.key:nth-child(2) .who small'), 'me');
    // 5 件からは検索欄で絞れる
    assert.equal(await page.isHidden('#search'), true);
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      await page.click('#add');
      await page.fill('#secret', RFC_SEED);
      await page.fill('#site', name);
      await page.click('#register button');
      await page.waitForSelector('.key >> text=' + name);
    }
    await page.fill('#search', 'ren');
    assert.deepEqual(await page.locator('.key:visible h2').allTextContents(), ['Renamed']);
    await page.fill('#search', 'DEMO');
    assert.deepEqual(await page.locator('.key:visible h2').allTextContents(), ['Example']);
    await page.fill('#search', '');
    await page.screenshot({ path:'../../docs/screenshots/1427/' + engine.name() + '-list.png' });
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      await page.locator('.key', { hasText: name }).getByText('編集').click();
      page.once('dialog', d => d.accept());
      await page.locator('.editor').getByText('削除').click();
      await page.waitForSelector('.key >> text=' + name, { state: 'detached' });
    }
    // 暗号化を止め、削除が保存される前の二重操作を再現する。
    await page.evaluate(() => {
      const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
      crypto.subtle.encrypt = (...args) => new Promise(resolve => {
        window.finishSave = () => {
          crypto.subtle.encrypt = encrypt;
          resolve(encrypt(...args));
        };
      });
      window.confirm = () => true;
      for (const button of document.querySelectorAll('.key .edit')) button.click();
      for (const form of document.querySelectorAll('.editor')) form.querySelectorAll('button')[1].click();
    });
    assert.equal(await page.locator('#home').evaluate(home => home.inert), true);
    await page.evaluate(() => window.finishSave());
    await page.waitForSelector('article:nth-child(2)', { state: 'detached' });
    assert.equal(await page.textContent('article h2'), 'Renamed');
    await page.getByText('編集').click();
    await page.getByText('削除').click();
    await page.waitForSelector('#empty');
    console.log(engine.name(), 'OK');
  } finally { await browser.close(); }
}

// ---- 生体認証で開く・前の版の移し替え・離れて 1 分でロック（#1439 の B） ----
// 前の版の保存（合言葉の鍵で中身を直接暗号化）を作る
async function oldVault(password, items) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(items)));
  return JSON.stringify({ salt: [...salt], iv: [...iv], body: [...new Uint8Array(body)] });
}
for (const engine of [chromium, webkit]) {
  if (process.argv[2] && process.argv[2] !== engine.name()) continue;
  const browser = await engine.launch(engine === webkit ? { executablePath: process.env.WEBKIT_PATH } : {});
  try {
    const context = await browser.newContext(devices[engine === webkit ? 'iPhone 13' : 'Pixel 5']);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', console.error);
    const pass = 'demo-only-1439b';
    // RP ID に IP は使えないので localhost で開く
    await page.goto('http://localhost:47127/');
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), ['echo.auth.v1', await oldVault(pass, [parse(uri)])]);
    await page.clock.install();
    await page.reload();
    assert.equal(await page.isHidden('#bio'), true);
    await page.fill('#password', pass);
    await page.click('#enter');
    await page.waitForSelector('.key output:not(:empty)');
    const v2 = JSON.parse(await page.evaluate(() => localStorage.getItem('echo.auth.v1')));
    assert.equal(v2.v, 2, '前の版は合言葉で開いたときに新しい形へ移す');
    assert(!/Example|GEZDG/.test(JSON.stringify(v2)));

    // 離れても 1 分まではロックしない。1 分を過ぎるとロックする
    const hide = hidden => page.evaluate(h => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await hide(true);
    await page.clock.fastForward(30000);
    await hide(false);
    assert.equal(await page.isVisible('#home'), true);
    await hide(true);
    await page.clock.fastForward(61000);
    await page.waitForSelector('#unlock:not([hidden])');
    await hide(false);
    // 開いている途中で離れても、離れて 1 分でロックする（開き終えたのが 1 分より前なら、開いた後に）
    await page.fill('#password', pass);
    await hide(true);
    await page.click('#enter');
    await page.waitForSelector('.key output:not(:empty)');
    await page.clock.fastForward(61000);
    await page.waitForSelector('#unlock:not([hidden])');
    // 開き終える前に 1 分が過ぎたら、開かない
    await hide(false);
    await page.fill('#password', pass);
    await hide(true);
    await page.click('#enter');
    await page.clock.fastForward(61000);
    await page.waitForTimeout(3000);
    assert.equal(await page.isVisible('#unlock'), true);
    assert.equal(await page.locator('.key').count(), 0);
    await hide(false);
    assert.equal(await page.isVisible('#unlock'), true);
    await page.fill('#password', pass);
    await page.click('#enter');
    await page.waitForSelector('.key output:not(:empty)');

    if (engine === chromium) {
      // 端末の生体認証（PRF つきのパスキー）を仮想の認証器で試す
      const cdp = await context.newCDPSession(page);
      await cdp.send('WebAuthn.enable');
      await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true } });
      await page.click('#bio-setup');
      await page.getByText('次からは生体認証で開けます').waitFor();
      assert.equal(await page.textContent('#bio-setup'), '生体認証で開くのをやめる');
      const withBio = JSON.parse(await page.evaluate(() => localStorage.getItem('echo.auth.v1')));
      assert(withBio.bio?.wrap && withBio.wrap, '中身の鍵を合言葉と生体認証の両方で包む');
      await page.click('#lock');
      assert.equal(await page.isVisible('#bio'), true);
      await page.click('#bio');
      await page.waitForSelector('.key output:not(:empty)');
      assert.equal(await page.textContent('.key h2'), 'Example');
      await page.screenshot({ path: '../../docs/screenshots/1439/chromium-bio-home.png' });
      // 合言葉でも今までどおり開ける
      await page.click('#lock');
      await page.screenshot({ path: '../../docs/screenshots/1439/chromium-bio-unlock.png' });
      await page.fill('#password', pass);
      await page.click('#enter');
      await page.waitForSelector('.key output:not(:empty)');
      // 生体認証で開くのをやめると、ロック画面に出なくなる
      await page.click('#bio-setup');
      await page.getByText('生体認証で開くのをやめました').waitFor();
      assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('echo.auth.v1'))).bio, undefined);
      await page.click('#lock');
      assert.equal(await page.isHidden('#bio'), true);
    }
    console.log(engine.name(), 'bio OK');
  } finally { await browser.close(); }
}
// アプリ（iOS・Android）の動き（#1439 の N2）を、Capacitor のふりをしたブラウザで確かめる:
// 前の版が localStorage に置いた保管庫とサインインを OS 側の置き場へ移し、合言葉で一度開くと端末の鍵でも包み、次から合言葉なしで開く
{
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext(devices['Pixel 5']);
    await context.addInitScript(() => {
      const keep = k => 'native:' + k;
      window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {
        EchoStore: {
          get: async ({ key }) => ({ value: localStorage.getItem(keep(key)) }),
          set: async ({ key, value }) => localStorage.setItem(keep(key), value),
          remove: async ({ key }) => localStorage.removeItem(keep(key)),
        },
        EchoKeys: { key: async () => {
          const n = localStorage.getItem('test:key') ?? 7;
          if (n === 'none') throw Error('読めません');
          return { key: btoa(String.fromCharCode(...new Uint8Array(32).fill(Number(n)))) };
        } },
      } };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', console.error);
    const pass = 'demo-only-1439n';
    await page.goto('http://localhost:47127/');
    await page.evaluate(([v, a]) => { localStorage.clear(); localStorage.setItem('echo.auth.v1', v); localStorage.setItem('echo.account.v1', a); },
      [await oldVault(pass, [parse(uri)]), JSON.stringify({ id: 'user_test', name: 'テスト', email: '' })]);
    await page.reload();
    await page.waitForSelector('#unlock:not([hidden])');
    assert.equal(await page.evaluate(() => localStorage.getItem('echo.auth.v1')), null, '前の版の置き場から移す');
    await page.fill('#password', pass);
    await page.click('#enter');
    await page.waitForSelector('.key output:not(:empty)');
    const moved = JSON.parse(await page.evaluate(() => localStorage.getItem('native:echo.auth.v1')));
    assert(moved.device && moved.wrap, '端末の鍵でも包む');
    assert.equal(await page.isHidden('#lock'), true);
    await page.reload();
    await page.waitForSelector('.key output:not(:empty)');
    assert.equal(await page.isHidden('#unlock'), true, '次からは合言葉なしで開く');
    // 端末の鍵が変わったら、合言葉で開けて、次からはまた合言葉なしで開く
    const setKey = async n => { await page.evaluate(v => localStorage.setItem('test:key', v), String(n)); await page.reload(); };
    await setKey(8);
    await page.getByRole('heading', { name: 'この端末の鍵で開けません' }).waitFor();
    assert.equal(await page.isHidden('#reset'), true, '合言葉で開けるうちは、消すボタンを出さない');
    assert.equal(await page.isHidden('#again'), true);
    await page.screenshot({ path: '../../docs/screenshots/1439/chromium-stuck-password.png' });
    await page.fill('#password', pass);
    await page.click('#enter');
    await page.waitForSelector('.key output:not(:empty)');
    await page.reload();
    await page.waitForSelector('.key output:not(:empty)');
    assert.equal(await page.isHidden('#unlock'), true, '今の端末の鍵で包み直す');
    // 合言葉の包みが無い保管庫: 一時的に読めないだけなら、もう一度で開く
    await page.evaluate(() => { const k = 'native:echo.auth.v1', v = JSON.parse(localStorage.getItem(k)); delete v.wrap; delete v.salt; localStorage.setItem(k, JSON.stringify(v)); });
    await setKey('none');
    await page.getByRole('heading', { name: 'この端末の鍵で開けません' }).waitFor();
    assert.equal(await page.isHidden('#unlock'), true);
    assert.equal(await page.isHidden('#lock'), true);
    await page.evaluate(() => localStorage.setItem('test:key', '8'));
    await page.click('#retry');
    await page.waitForSelector('.key output:not(:empty)');
    // 鍵を失ったら、2 回押して初めて消える
    await setKey(9);
    await page.click('#reset');
    await page.screenshot({ path: '../../docs/screenshots/1439/chromium-stuck-reset.png' });
    assert(await page.evaluate(() => localStorage.getItem('native:echo.auth.v1')), '1 回では消さない');
    await page.click('#reset');
    await page.waitForSelector('#home:not([hidden])');
    assert.equal(await page.locator('.key').count(), 0);
    await page.reload();
    await page.waitForSelector('#home:not([hidden])');
    await page.click('#signout');
    await page.getByRole('heading', { name: 'echo にサインイン' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('native:echo.account.v1')), null);
    console.log('chromium native OK');
  } finally { await browser.close(); }
}
