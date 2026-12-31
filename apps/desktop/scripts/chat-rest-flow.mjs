// 本物の renderer で、会話の切れ目（#1543）を確かめる。時計だけを進め、口は置き換える（AI には送らない）。
import assert from 'node:assert/strict';

const HOUR = 60 * 60 * 1000;

export async function verifyChatRest(page, url, lang, screenshot) {
  await page.clock.install({ time: new Date('2026-12-23T09:00:00Z') });
  await page.addInitScript(({ lang }) => {
    const at = '2026-12-23T08:59:00.000Z';
    const target = 'https://gnosis-echo.com/try/#form';
    const chat = (id, title, extra = {}) => ({ id, title, createdAt: at, updatedAt: at, accountId: 'default', phase: 'idle', messages: [{ id: `${id}-1`, at, role: 'user', text: title }, { id: `${id}-2`, at, role: 'ai', text: 'OK' }], ...extra });
    const chats = { c1: chat('c1', 'Yesterday topic'), c2: chat('c2', 'Older topic') };
    const history = [{ id: 'h1', t: at, account: 'default', device: 'pc', kind: 'step', url: target, step: { action: 'click', describe: 'Send', role: 'button', name: 'Send' } }];
    const state = { open: true, account: 'default', device: 'pc', url: target, title: 'Try echo', loading: false, tabs: [{ id: 't1', account: 'default', device: 'pc', url: target, title: 'Try echo', active: true }], conditions: {}, zoom: 100 };
    const values = {
      getOnboarding: { step: null, pending: [], tutorial: true },
      getSettings: { project: { path: '/test/try', name: 'Try echo', baseUrl: target } },
      getSession: [], sessionTree: [], listRecents: [], listRuns: [], jobList: [], testsList: [],
      aiList: [], browserBookmarks: [], browserBookmarkLayout: { folders: [], order: [] }, browserOpen: state, browserHistory: history, originConfirmed: true,
      listRefs: [], connectionsStatus: [], issueDests: [], aiUsage: {}, getStorage: { quotaMB: 1024 }, getIdentity: {},
      aiConnections: [{ id: 'test-ai', kind: 'anthropic', label: 'Test AI', model: 'test-model', hasKey: true, isDefault: true }],
    };
    const handlers = {};
    window.probe = { chats, emit: (name, v) => (handlers[name] ?? []).forEach((f) => f(v)) };
    window.echo = new Proxy({}, { get: (_, name) => {
      if (name === 'lang') return lang;
      if (/^on[A-Z]/.test(name)) return (f) => ((handlers[name] ??= []).push(f), () => { handlers[name] = handlers[name].filter((x) => x !== f); });
      return async (arg) => {
        if (name === 'chatList') return Object.values(chats).map((c) => ({ id: c.id, title: c.title, createdAt: at, updatedAt: c.updatedAt, phase: c.phase, asking: false, messageCount: c.messages.length }));
        if (name === 'chatOpen') return structuredClone(chats[arg]);
        return name in values ? structuredClone(values[name]) : null;
      };
    } });
  }, { lang });
  await page.goto(url);
  const pet = page.locator('[data-pet]');
  const pick = page.locator('.chat-pick');
  const text = page.locator('.chat-text');
  const previous = page.locator('.chat-previous');
  const current = () => pick.inputValue();
  /** 閉じて、時間をあけて、開く */
  const comeBack = async (ms) => {
    await pet.click();
    await page.clock.fastForward(ms);
    await pet.click();
    await page.clock.runFor(100);
  };
  const reply = (id, at, extra = {}) => page.evaluate(({ id, at, extra }) => {
    const c = window.probe.chats[id];
    Object.assign(c, extra, { updatedAt: at, messages: [...c.messages, { id: `${id}-${at}`, at, role: 'ai', text: 'News' }] });
    window.probe.emit('onChatUpdate', structuredClone(c));
  }, { id, at, extra });

  await pet.click();
  await pick.selectOption('c1');
  await page.locator('.chat-thread .chat-bubble').first().waitFor();

  await comeBack(HOUR / 2);
  assert.equal(await current(), 'c1', '30 分では同じ会話を続ける');

  await comeBack(HOUR * 20);
  assert.equal(await current(), '__new', '1 時間以上あいたら新しい会話から始める');
  assert.match(await previous.innerText(), /Yesterday topic/, '離れた会話に戻るボタンが出る');
  await page.screenshot({ path: screenshot });

  // 裏で前の会話が動いても、新しい会話から引き戻さない
  await reply('c1', '2026-12-24T06:00:00.000Z');
  await page.clock.runFor(100);
  assert.equal(await current(), '__new', '離れた会話の更新で引き戻さない');
  assert.match(await previous.innerText(), lang === 'ja' ? /返事が来ました: Yesterday topic/ : /New reply .*Yesterday topic/, '返事が来たことを戻るボタンで知らせる');

  await previous.click();
  await page.locator('.chat-thread .chat-bubble').first().waitFor();
  assert.equal(await current(), 'c1', '前の会話に 1 回で戻れる');

  // 書きかけは残す
  await text.fill('half');
  await comeBack(HOUR * 3);
  assert.equal(await current(), 'c1', '書きかけがあれば残す');
  assert.equal(await text.inputValue(), 'half');
  await text.fill('');

  // 閉じている間に来た返事は、見るまで残す
  await pet.click();
  await reply('c1', '2026-12-24T09:00:00.000Z');
  await page.clock.fastForward(HOUR * 5);
  await pet.click();
  await page.clock.runFor(100);
  assert.equal(await current(), 'c1', '見ていない返事があれば残す');

  // 考えている間は残す
  await reply('c1', '2026-12-24T15:00:00.000Z', { phase: 'thinking' });
  await comeBack(HOUR * 2);
  assert.equal(await current(), 'c1', 'AI が考えている間は残す');
  await reply('c1', '2026-12-24T17:00:00.000Z', { phase: 'idle' });

  // 「テストに」は別の用件なので、時間があいていなくても新しい会話に入る
  await page.getByRole('button', { name: lang === 'ja' ? 'テストに' : 'Make Test', exact: true }).click();
  await page.clock.runFor(200);
  assert.equal(await current(), '__new', '「テストに」は新しい会話に入る');
  assert.ok((await text.inputValue()).length > 0, '依頼文が入っている');

  // 開いたままページを触っている間は替えない。ほかのアプリから戻ったときに替わる
  await text.fill('');
  await pick.selectOption('c2');
  await page.locator('.chat-thread .chat-bubble').first().waitFor();
  await page.evaluate(() => window.probe.emit('onAppActive', true));
  await page.clock.runFor(HOUR + 60_000);
  assert.equal(await current(), 'c2', '見えている会話は、使っている間に替えない');
  await page.evaluate(() => window.probe.emit('onAppActive', false));
  await page.evaluate(() => window.probe.emit('onAppActive', true));
  await page.clock.runFor(100);
  assert.equal(await current(), '__new', 'アプリに戻ったら新しい会話から始まる');

  // 前に出したままスリープしても、戻ったら替わる
  await pick.selectOption('c2');
  await page.locator('.chat-thread .chat-bubble').first().waitFor();
  await page.clock.fastForward(HOUR * 8);
  await page.clock.runFor(31_000);
  assert.equal(await current(), '__new', 'スリープから戻っても新しい会話から始まる');
}
