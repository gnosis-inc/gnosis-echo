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
    await page.getByText(/開けません/).waitFor();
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
