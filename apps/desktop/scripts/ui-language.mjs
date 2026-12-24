// #621: 実際の画面で、通常表示・詳しい情報・編集への入口を日英と狭幅で確かめる。
import assert from 'node:assert/strict';
import { openMap } from './open-map.mjs';

export async function verifyUiLanguage(page, url, lang, width, shot, baseline = false) {
  const ja = lang === 'ja';
  await page.addInitScript(({ lang, width }) => {
    localStorage.setItem('echo.toolWindow', JSON.stringify({ width, height: 560, spot: null }));
    const target = 'https://example.test/';
    const state = { open: true, account: 'default', device: 'pc', url: target, title: 'Example', loading: false, tabs: [{ id: 't1', account: 'default', device: 'pc', url: target, title: 'Example', active: true }], conditions: {}, zoom: 100 };
    const cookie = { name: 'session', value: 'test-secret', domain: 'example.test', path: '/', expires: -1, httpOnly: true, secure: true };
    const screen = { id: 'home', title: 'Home', path: '/', start: true, hands: [], controls: [] };
    const values = {
      getOnboarding: { step: null, pending: [], tutorial: true },
      getSettings: { project: { path: '/test/example', name: 'Example', baseUrl: target } },
      getSession: [{ id: 'default', label: '共通', implicit: true, saved: false, autoLogin: {}, passkeys: [] }, { id: 'admin', label: '管理者', saved: true, savedAt: '2026-11-04T10:00:00Z', autoLogin: {}, passkeys: [] }],
      sessionTree: [], listRecents: [], listRuns: [], jobList: [], testsList: [],
      aiList: [], aiConnections: [], netRules: [], browserBookmarks: [], browserBookmarkLayout: { folders: [], order: [] }, browserOpen: state, browserHistory: [], originConfirmed: true,
      chatList: [], listRefs: [], connectionsStatus: [], aiUsage: {}, getStorage: { quotaMB: 1024 }, getIdentity: {},
      browserStorage: { origin: target, cookies: [cookie], localStorage: [], sessionStorage: [], passkeys: [] },
      browserAudit: { findings: [{ kind: 'name', label: 'Unnamed button', detail: 'Missing name', target: { role: 'button' } }], counts: { name: 1 }, labels: { name: 'Names' } },
      mapGet: { problems: [], accountId: 'default', model: { screens: [screen] }, local: { screens: { home: { depth: 0, storage: { cookies: [cookie], localStorage: {}, sessionStorage: {} } } }, hands: {}, skipped: [] }, depths: { home: 0 }, shots: {} },
    };
    window.uiCalls = [];
    window.echo = new Proxy({}, { get: (_, name) => {
      if (name === 'lang') return lang;
      if (/^on[A-Z]/.test(name)) return () => () => {};
      return async (...args) => {
        window.uiCalls.push([name, ...args]);
        return name in values ? structuredClone(values[name]) : null;
      };
    } });
  }, { lang, width });
  await page.goto(url);
  // アカウントは道具の窓の「認証」（ブラウザの下の列から出す #1436）
  await page.locator('[data-tool="auth"]').click();
  const cards = page.locator('.side-accounts');
  await cards.locator('.acc').last().waitFor();
  await shot('accounts');
  if (!baseline) {
    assert.equal(await cards.locator('.cid').count(), 0);
    assert.equal(await cards.locator('.acc-label[title="admin"]').count(), 0);
    await cards.getByRole('button', { name: ja ? '編集' : 'Edit', exact: true }).click();
    assert.equal(await page.locator('.modal input:disabled').inputValue(), 'admin');
    await page.locator('.modal').getByRole('button', { name: ja ? 'キャンセル' : 'Cancel', exact: true }).click();
  }
  await page.getByRole('tab', { name: ja ? 'データ' : 'Data', exact: true }).click();
  const panel = page.locator('.stg');
  await panel.waitFor();
  await shot('data');
  if (!baseline) {
    assert.equal(await panel.getByRole('tab').count(), 0, 'サイトのデータは既定で閉じる');
    assert.equal(await panel.getByText(ja ? '保存した状態' : 'Saved states').count(), 0, 'セーブポイントは無い');
    const audit = panel.locator('details').first();
    await audit.locator('summary').click();
    await audit.getByRole('button', { name: 'Unnamed button Missing name' }).click();
    assert.ok(await page.evaluate(() => window.uiCalls.some(([name]) => name === 'browserFlash')));
    await audit.locator('summary').click();
    const data = panel.locator('details').last();
    // summary はキーボードからも開ける。
    await data.locator('summary').focus();
    await page.keyboard.press('Enter');
    assert.equal(await data.getAttribute('open'), '');
    assert.equal(await data.getByText('test-secret', { exact: true }).isVisible(), false);
    await data.locator('td.v .link').click();
    await data.getByText('test-secret', { exact: true }).waitFor();
    await data.getByRole('button', { name: ja ? '変える' : 'Edit', exact: true }).click();
    await data.getByRole('textbox', { name: ja ? '値' : 'Value', exact: true }).fill('changed');
    await data.getByRole('button', { name: ja ? '保存' : 'Save', exact: true }).click();
    assert.ok(await page.evaluate(() => window.uiCalls.some(([name, input]) => name === 'browserCookieSet' && input.value === 'changed')));
    await shot('data-open');
    assert.ok(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth), '欄の外に横にはみ出さない');
  }
  // 道具の窓は遷移図の右側に浮くので、詳しい欄を見る前に閉じる
  await page.locator('.tool-card .side-fold').last().click();
  await openMap(page);
  await page.locator('.mp-side').getByText('Home', { exact: true }).click();
  await page.locator('.mp-detail').waitFor();
  await shot('map');
  if (!baseline) {
    const dev = page.locator('.mp-dev-section');
    assert.equal(await dev.getAttribute('open'), null);
    assert.equal(await dev.locator('.mp-tabs').isVisible(), false);
    await dev.locator('summary').click();
    assert.equal(await dev.locator('code').count(), 0);
    await dev.locator('td.v .link').click();
    await dev.getByText('test-secret', { exact: true }).waitFor();
  }
}
