// 本物の renderer で「テストに → 接続 → 会話」の往復を確かめる。
// 保存・送信の口だけを置き換え、キーを保存せず外部 AI にも送らない。
import assert from 'node:assert/strict';

export async function verifyHistoryAiSetup(page, url, lang, screenshot) {
  await page.addInitScript(({ lang }) => {
    const target = 'https://gnosis-echo.com/try/#form';
    const history = [{ id: 'h1', t: new Date().toISOString(), account: 'default', device: 'pc', kind: 'step', url: target, step: { action: 'click', describe: 'Send', role: 'button', name: 'Send' } }];
    const state = { open: true, account: 'default', device: 'pc', url: target, title: 'Try echo', loading: false, tabs: [{ id: 't1', account: 'default', device: 'pc', url: target, title: 'Try echo', active: true }], conditions: {}, zoom: 100 };
    const values = {
      getOnboarding: { step: null, pending: [], tutorial: true },
      getSettings: { project: { path: '/test/try', name: 'Try echo', baseUrl: target } },
      getSession: [], sessionTree: [], listRecents: [], listRuns: [], jobList: [], testsList: [],
      aiList: [], browserBookmarks: [], browserBookmarkLayout: { folders: [], order: [] }, browserOpen: state, browserHistory: history, originConfirmed: true,
      chatList: [], listRefs: [], connectionsStatus: [], issueDests: [], aiUsage: {}, getStorage: { quotaMB: 1024 }, getIdentity: {},
    };
    window.probe = { connections: [], failSave: true, failRead: false, sends: 0, history };
    window.echo = new Proxy({}, { get: (_, name) => {
      if (name === 'lang') return lang;
      if (/^on[A-Z]/.test(name)) return () => () => {};
      return async () => {
        if (name === 'aiConnections') {
          if (window.probe.failRead) throw new Error('Connection lookup failed');
          return window.probe.connections;
        }
        if (name === 'saveAiConnection') {
          if (window.probe.failSave) throw new Error('Connection save failed');
          window.probe.connections = [{ id: 'test-ai', kind: 'anthropic', label: 'Test AI', model: 'test-model', hasKey: true, isDefault: true }];
          return window.probe.connections;
        }
        if (name === 'chatSend') window.probe.sends++;
        return name in values ? structuredClone(values[name]) : null;
      };
    } });
  }, { lang });
  await page.goto(url);
  const button = page.getByRole('button', { name: lang === 'ja' ? 'テストに' : 'Make Test', exact: true });
  await button.click();
  const setup = page.locator('.settings-win');
  await setup.waitFor();
  await page.getByText(lang === 'ja' ? '記録した操作をテストにするため、AI を接続しましょう' : 'Connect an AI to turn your recorded actions into a test').waitFor();
  await page.screenshot({ path: screenshot });
  const seed = await page.locator('.chat-text').inputValue();
  assert.ok(seed.length > 0, '依頼文を保持する');
  // キャンセルしても依頼文と履歴を残し、もう一度接続を始められる。
  await setup.locator('.settings-close').click();
  await setup.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.chat-text').inputValue(), seed);
  await page.locator('.chat-text').fill(`My note\n${seed}`);
  await button.click();
  await setup.waitFor();
  await setup.getByRole('button', { name: lang === 'ja' ? '保存' : 'Save', exact: true }).click();
  await page.getByText('Connection save failed', { exact: true }).waitFor();
  assert.equal(await setup.isVisible(), true, '保存失敗では接続設定を閉じない');
  await page.evaluate(() => { window.probe.failSave = false; });
  await setup.getByRole('button', { name: lang === 'ja' ? '保存' : 'Save', exact: true }).click();
  await setup.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.chat-text').inputValue(), `My note\n${seed}`);
  await page.getByText('test-model', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.probe.sends), 0, '接続を保存しただけでは AI に送らない');
  assert.equal(await page.evaluate(() => window.probe.history.length), 1, '操作の記録を消さない');
  // 接続済みの場合は設定を開かず、会話に進む。
  await button.click();
  await page.waitForTimeout(100);
  assert.equal(await setup.count(), 0);
  await page.evaluate(() => { window.probe.failRead = true; });
  await button.click();
  await page.getByText('Connection lookup failed', { exact: false }).waitFor();
  assert.equal(await setup.count(), 0, '一覧取得失敗を未接続扱いにしない');
}
