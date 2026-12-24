import assert from 'node:assert/strict';

/** 本物の renderer で、遅れて届く画像・失敗時の頭文字・操作と名前の維持を確かめる。 */
export async function verifyTargetIcons(page, url, lang, values, out) {
  const icon = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="7" fill="#356be8"/><path d="m16 5 10 11-10 11L6 16Z" fill="white"/></svg>').toString('base64');
  await page.addInitScript(({ lang, values }) => {
    let changed;
    window.probe = { opened: null, menu: null };
    window.echo = new Proxy({}, { get: (_, name) => {
      if (name === 'lang') return lang;
      if (name === 'onTargetIcons') return (fn) => { changed = fn; return () => {}; };
      if (/^on[A-Z]/.test(name)) return () => () => {};
      return async (...args) => {
        if (name === 'openProject') window.probe.opened = args[0];
        if (name === 'sessionTargetMenu') window.probe.menu = args[0];
        return structuredClone(values[name] ?? null);
      };
    } });
    window.updateIcon = (icon) => { values.sessionTree[0].icon = icon; changed(); };
  }, { lang, values });
  await page.goto(url);
  // テスト先の一覧は設定 ▸ アプリ ▸ テスト先（#1265 で左端の帯をやめた）
  await page.locator('.trail-account').click();
  await page.locator('.settings-nav-item').filter({ hasText: /^(テスト先|Test Target)$/ }).click();
  const rows = page.locator('.targets-row');
  const target = rows.nth(0);
  await target.waitFor();
  const initials = await target.locator('.targets-icon').textContent();
  await page.screenshot({ path: `${out}/target-icons-before.${lang}.png` });
  await page.evaluate((icon) => window.updateIcon(icon), icon);
  await page.waitForFunction(() => document.querySelector('.trail-icon')?.naturalWidth > 0);
  assert.equal(await target.locator('.targets-name').textContent(), values.sessionTree[0].name);
  assert.equal(await page.locator('.targets-row.on').count(), 0, '「いま開いているテスト先」の印は出さない（#1346 段 5）');
  const box = await target.locator('.targets-icon').boundingBox(), image = await target.locator('img').boundingBox();
  assert.ok(image.width <= box.width && image.height <= box.height);
  assert.equal(await target.locator('.trail-dot').count(), 0, '落ちたテストがあっても印にしない（普通の状態）');
  await page.screenshot({ path: `${out}/target-icons-after.${lang}.png` });
  const openName = (name) => (lang === 'ja' ? `${name}を開く` : `Open ${name}`);
  assert.equal(await target.getByRole('button', { name: openName(values.sessionTree[0].name), exact: true }).count(), 1, 'どのテスト先にも「開く」（そのテスト先のタブを前に出す #1346 段 5）');
  await rows.nth(1).getByRole('button', { name: openName(values.sessionTree[1].name), exact: true }).click();
  assert.equal(await page.evaluate(() => window.probe.opened), values.sessionTree[1].path);
  await page.locator('.trail-account').click();
  await page.locator('.settings-nav-item').filter({ hasText: /^(テスト先|Test Target)$/ }).click();
  await target.click({ button: 'right' });
  assert.equal(await page.evaluate(() => window.probe.menu), values.sessionTree[0].path);
  await page.evaluate(() => window.updateIcon('data:image/png;base64,YmFk'));
  await page.waitForFunction(() => !document.querySelector('.trail-icon'));
  assert.equal(await target.locator('.targets-icon').textContent(), initials);
  await page.evaluate((icon) => window.updateIcon(icon), icon);
  await page.waitForFunction(() => document.querySelector('.trail-icon')?.naturalWidth > 0);
}
