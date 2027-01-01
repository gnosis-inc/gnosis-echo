// `npm test -w @gnosis-echo/desktop`。ペインが複数のセッション（BrowserHost）をタブの 1 列にまとめる動き（BrowserHost は偽物）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_TAB_IDLE_MS, DEFAULT_TAB_IDLE_HOURS, SessionPane } from './browser-pane.ts';
import { idleTabIds, type IdleTabView } from './idle-tabs.ts';
import type { BrowserHost, BrowserHostDeps, BrowserOpenArgs, BrowserState, ReviewTabMark } from './browser-host.ts';

let seq = 0;
function fakeHost(deps: BrowserHostDeps, log: string[]): BrowserHost {
  const tabs: Array<{ id: string; active: boolean; url: string; favorite?: string; ai?: { id: string; row: string; seen?: boolean; keep?: boolean }; group?: string; kept?: boolean; review?: ReviewTabMark; autoReview?: { working: boolean; seen: boolean }; usedAt?: number }> = [];
  let args: BrowserOpenArgs | null = null;
  let visible = true;
  const state = (): BrowserState => ({
    open: tabs.length > 0,
    account: args?.account ?? '',
    device: args?.device ?? 'pc',
    url: `http://x/${args?.account ?? ''}`,
    title: '',
    favicon: null,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    consoleErrors: 0,
    failedRequests: 0,
    verify: null,
    conditions: {},
    autoLogin: null,
    savedLogin: null, codeNeed: false,
    savePrompt: null,
    passkey: null,
    netRules: 0,
    zoom: 100,
    find: null,
    tabs: tabs.map((t) => ({ id: t.id, title: t.id, url: t.url, loading: false, active: t.active, account: args?.account ?? '', device: args?.device ?? 'pc', ...(args?.fresh ? { fresh: args.fresh } : {}), ...(args?.login ? { login: true } : {}), ...(args?.common ? { common: true } : {}), ...(t.favorite ? { favorite: t.favorite } : {}), ...(t.ai ? { ai: t.ai.row } : {}), ...(t.group ? { aiGroup: t.group } : {}), ...(t.review ? { review: t.review } : {}) })),
  });
  const activate = (id: string) => {
    for (const t of tabs) t.active = t.id === id;
  };
  const h = {
    tabState(id: string) {
      const t = tabs.find((x) => x.id === id);
      return t ? { ...state(), url: t.url } : null;
    },
    get isOpen() {
      return tabs.length > 0;
    },
    get onlyAiTabs() {
      return tabs.length > 0 && tabs.every((t) => t.ai);
    },
    get identity() {
      return args ? { account: args.account, device: args.device, ...(args.fresh ? { fresh: args.fresh } : {}), ...(args.common ? { common: true } : args.projectRoot ? { root: args.projectRoot } : {}) } : null;
    },
    get activeTabId() {
      return tabs.find((t) => t.active)?.id ?? null;
    },
    get waitingLogin() {
      return false;
    },
    get stash() {
      return (args?.fresh && args.stash) || null;
    },
    get openArgs() {
      return args;
    },
    async open(a: BrowserOpenArgs) {
      args = a;
      if (tabs.length === 0) {
        tabs.push({ id: `t${++seq}`, active: true, url: a.url ?? a.baseUrl, ...(a.favorite ? { favorite: a.favorite } : {}), ...(a.ai ? { ai: a.ai } : {}), ...(a.group ? { group: a.group } : {}) });
        log.push(a.fresh ? `open:new-${a.fresh}` : `open:${a.account}`);
      }
      deps.emitState(state());
      deps.onFavicon?.(a, a.baseUrl, `${a.baseUrl}/icon.png`);
    },
    async saveAs(account: string, storagePath: string) {
      if (!args?.fresh) return false;
      const { fresh: _f, ...rest } = args;
      args = { ...rest, account, storagePath };
      log.push(`saveAs:${account}`);
      deps.emitState(state());
      return true;
    },
    async close(opts: { forget?: boolean } = {}) {
      tabs.length = 0;
      log.push(`close:${args?.account}${opts.forget && args?.fresh && args.stash ? `:forget:${args.stash}` : ''}`);
      deps.emitState(state());
    },
    state,
    async showsLogin() {
      return (tabs.find((t) => t.active)?.url ?? '').includes('/login');
    },
    newTab(url?: string, group?: string) {
      const id = `t${++seq}`;
      tabs.push({ id, active: false, url: url ?? args?.baseUrl ?? '', ...(group ? { group } : {}) });
      activate(id);
      log.push(`newTab:${url ?? ''}`);
      deps.emitState(state());
    },
    backgroundTab(url?: string) {
      const id = `t${++seq}`;
      tabs.push({ id, active: false, url: url ?? args?.baseUrl ?? '' });
      log.push(`bgTab:${url ?? ''}`);
      deps.emitState(state());
      return id;
    },
    siblingTab(beside: string, url: string) {
      const from = tabs.find((x) => x.id === beside);
      if (!from) return null;
      const id = `t${++seq}`;
      tabs.push({ id, active: false, url, ...(from.ai ? { ai: from.ai } : {}) });
      return id;
    },
    ungroup(group: string) {
      for (const t of tabs) if (t.group === group) delete t.group;
      deps.emitState(state());
    },
    showFavorite(id: string, url: string) {
      let t = tabs.find((x) => x.favorite === id);
      if (!t) {
        t = { id: `t${++seq}`, active: false, url, favorite: id };
        tabs.push(t);
        log.push(`favorite:${id}`);
      }
      activate(t.id);
      deps.emitState(state());
    },
    favoriteUrl(id: string) {
      return tabs.find((x) => x.favorite === id)?.url ?? null;
    },
    markFavorite(tabId: string, id: string) {
      const t = tabs.find((x) => x.id === tabId);
      if (t) t.favorite = id;
    },
    markReview(id: string, mark: ReviewTabMark) {
      for (const t of tabs) if (t.review?.key === mark.key) delete t.review;
      const tab = tabs.find((t) => t.id === id);
      if (tab) tab.review = mark;
    },
    beginAutoReview(id: string) {
      const t = tabs.find((x) => x.id === id);
      if (t) t.autoReview = { working: true, seen: false };
    },
    endAutoReview(id: string) {
      const mark = tabs.find((x) => x.id === id)?.autoReview;
      if (!mark) return false;
      mark.working = false;
      return !mark.seen;
    },
    activateTab(id: string) {
      activate(id);
      deps.emitState(state());
    },
    closeTab(id: string) {
      const i = tabs.findIndex((t) => t.id === id);
      if (i >= 0) tabs.splice(i, 1);
      if (tabs.length === 0) tabs.push({ id: `t${++seq}`, active: true, url: args?.baseUrl ?? '' });
      else if (!tabs.some((t) => t.active)) tabs[0].active = true;
      deps.emitState(state());
    },
    moveTab(id: string, target: string | null, after?: boolean) {
      const i = tabs.findIndex((t) => t.id === id);
      if (i < 0 || id === target) return false;
      if (target !== null && !tabs.some((x) => x.id === target)) return false;
      const [t] = tabs.splice(i, 1);
      if (target === null) tabs.push(t);
      else tabs.splice(tabs.findIndex((x) => x.id === target) + (after ? 1 : 0), 0, t);
      deps.emitState(state());
      return true;
    },
    setBounds() {},
    // テスト先の接続（project.yaml の net）を開いているセッションに合わせる（この偽物では控えるだけ）
    async useNet(net: string | undefined) {
      log.push(`useNet:${net ?? ''}`);
    },
    openAiTab(url: string, ai: { id: string; row: string }) {
      const id = `t${++seq}`;
      tabs.push({ id, active: false, url, ai, group: ai.row });
      log.push(`aiTab:${args?.account}`);
      deps.emitState(state());
      return { tabId: id, wc: { id } };
    },
    aiTabs(id: string) {
      return tabs.filter((t) => t.ai?.id === id).map((t) => t.id);
    },
    webContentsOf(tabId: string) {
      return tabs.some((t) => t.id === tabId) ? { id: tabId } : null;
    },
    async flushState() {
      log.push(`flush:${args?.account}`);
    },
    endAi(id: string) {
      const mine = tabs.filter((t) => t.ai?.id === id);
      const drop = mine.filter((t) => !(t.ai?.seen || t.ai?.keep));
      for (const t of mine) {
        if (!(t.ai?.seen || t.ai?.keep)) continue;
        if (t.ai?.keep) t.kept = true;
        delete t.ai;
      }
      if (drop.length > 0 && drop.length === tabs.length) return 'last';
      for (const t of drop) tabs.splice(tabs.indexOf(t), 1);
      if (!tabs.some((t) => t.active) && tabs[0]) tabs[0].active = true;
      return 'done';
    },
    idleTabs(before: number, aiBefore: number) {
      const views = tabs.map((t): IdleTabView => ({ id: t.id, usedAt: t.usedAt ?? 0, shown: visible && t.active, pinned: Boolean(t.ai || t.favorite || (t.review && (!t.autoReview || t.autoReview.working))), by: t.kept ? 'run' : t.group ? 'ai' : 'human' }));
      return idleTabIds(views, before, aiBefore);
    },
    /** 偽物だけ: そのタブを最後に使った時刻 */
    use(tabId: string, at: number) {
      const t = tabs.find((x) => x.id === tabId);
      if (t) t.usedAt = at;
    },
    /** 偽物だけ: 人がそのタブを前に出した */
    see(tabId: string) {
      const t = tabs.find((x) => x.id === tabId);
      if (t?.ai) t.ai.seen = true;
      if (t?.autoReview) t.autoReview.seen = true;
    },
    moveTo(projectRoot: string, projectKey: string) {
      if (args?.common) args = { ...args, projectRoot, projectKey };
    },
    setVisible(v: boolean) {
      visible = v;
      log.push(`visible:${args?.account}:${v}`);
    },
    owns: () => false,
    logs: () => [],
    navigate() {},
    go: async (url: string) => {
      log.push(`go:${url}`);
    },
    goTab: async (id: string, url: string) => {
      log.push(`goTab:${id}:${url}`);
    },
    // 偽物の決まり: 保存したログインで入れるのは member 以外
    get loggedIn() {
      return Boolean(args?.login && args.login.account !== 'member');
    },
    screenshot: async () => `shot:${args?.account}`,
    get visibleNow() {
      return visible;
    },
  };
  return h as unknown as BrowserHost;
}

function setup(onFavicon?: BrowserHostDeps['onFavicon']) {
  const log: string[] = [];
  const emitted: BrowserState[] = [];
  const pane = new SessionPane({
    win: () => null,
    preload: '',
    emitHistory: () => {},
    onFavicon,
    log: () => {},
    emitState: (s) => emitted.push(s),
    makeHost: (deps) => fakeHost(deps, log),
    newStash: () => `/u/fresh-sessions/f-${++seq}.json`,
  });
  const args = (account: string, device = 'pc'): BrowserOpenArgs => ({ projectRoot: '/p', projectKey: 'k', baseUrl: 'http://x', account, device: device as never, storagePath: '/s' });
  return { pane, log, emitted, args };
}

test('ページのアイコンの知らせを対象の識別情報とともに渡す', async () => {
  const seen: unknown[] = [];
  const { pane, args } = setup((...event) => seen.push(event));
  const input = args('admin');
  await pane.open(input);
  assert.deepEqual(seen, [[input, 'http://x', 'http://x/icon.png']]);
});

test('タブはドラッグ＆ドロップで同じセッションの中だけ並べ替える（別のセッションへは移さない）', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  await pane.openTab(args('admin'));
  await pane.openTab(args('member'));
  const [a1, a2, m1] = pane.state().tabs.map((t) => t.id);
  assert.equal(pane.moveTab(a2, a1), true);
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [a2, a1, m1]);
  assert.equal(pane.moveTab(m1, a1), false);
  assert.equal(pane.moveTab(a1, m1, true), false);
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [a2, a1, m1]);
  // 節の最後へ
  assert.equal(pane.moveTab(a2, null), true);
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [a1, a2, m1]);
});

test('ログインを頼むとき、開いたままのブラウザがログイン画面でなければ、最初の URL を新しいタブで開く（#1674）', async () => {
  const { pane, args } = setup();
  // 開いていなければ、開くだけ
  await pane.openForLogin(args('admin'));
  assert.equal(pane.state().tabs.length, 1);
  // ログインが切れる前のページが見えている: そのタブは残し、新しいタブで開く
  await pane.openForLogin(args('admin'));
  assert.deepEqual(pane.state().tabs.map((t) => [t.url, t.active]), [['http://x', false], ['http://x', true]]);
  // もうログイン画面が見えている: 足さない
  pane.host!.newTab('http://x/login');
  await pane.openForLogin(args('admin'));
  assert.equal(pane.state().tabs.length, 3);
});

test('ブラウザ（節）ごと並べ替える。共通のブラウザは動かさず先頭のまま', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  await pane.open(args('member'));
  await pane.open(args('guest'));
  const tab = (account: string) => pane.state().tabs.find((t) => t.account === account)!.id;
  assert.equal(pane.moveSession(tab('guest'), tab('admin')), true);
  assert.deepEqual(pane.state().tabs.map((t) => t.account), ['guest', 'admin', 'member']);
  assert.equal(pane.moveSession(tab('guest'), null), true);
  assert.deepEqual(pane.state().tabs.map((t) => t.account), ['admin', 'member', 'guest']);
  assert.equal(pane.moveSession(tab('admin'), tab('member'), true), true);
  assert.deepEqual(pane.state().tabs.map((t) => t.account), ['member', 'admin', 'guest']);
  assert.equal(pane.moveSession(tab('admin'), tab('admin')), false);
  assert.equal(pane.moveSession('zz', tab('admin')), false);
});

test('アカウントを替えると別のセッションが増え、前のは隠れたまま残る。タブは 1 列に、見出し用にアカウントが付く', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  await pane.open(args('member'));
  const s = pane.state();
  assert.equal(s.account, 'member');
  assert.deepEqual(s.tabs.map((t) => `${t.account}${t.active ? '*' : ''}`), ['admin', 'member*']);
  assert.ok(log.includes('visible:admin:false'), '前のセッションは隠す');
  // 戻る: 同じセッションを開き直さない
  await pane.open(args('admin'));
  assert.equal(log.filter((l) => l === 'open:admin').length, 1);
  assert.equal(pane.state().account, 'admin');
});

test('タブを押すとそのセッションへ移る。セッションの最後のタブを閉じるとセッションごと閉じる', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  await pane.openTab(args('admin'));
  await pane.openTab(args('member'));
  let tabs = pane.state().tabs;
  assert.equal(tabs.length, 3);
  pane.activateTab(tabs[0].id);
  assert.equal(pane.state().account, 'admin');
  assert.equal(pane.state().tabs[0].active, true);
  // member の唯一のタブを閉じる → member のセッションが閉じる
  pane.closeTab(tabs[2].id);
  assert.ok(log.includes('close:member'));
  tabs = pane.state().tabs;
  assert.deepEqual(tabs.map((t) => t.account), ['admin', 'admin']);
  // ほかにブラウザが無くても、最後のタブを閉じればセッションごと閉じる（開き直さない #1320）。画面に開き直させない印が立つ
  pane.closeTab(tabs[0].id);
  assert.equal(pane.state().closed, undefined);
  pane.closeTab(pane.state().tabs[0].id);
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(log.includes('close:admin'));
  assert.equal(pane.state().open, false);
  assert.equal(pane.state().closed, true);
  // 開き直せば印は消える
  await pane.open(args('admin'));
  assert.equal(pane.state().open, true);
  assert.equal(pane.state().closed, undefined);
});

test('人の最後のタブを閉じても AI のタブ（探検など）が残っていれば、AI が終わってセッションが閉じたときに閉じたままにする（#1320）', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  const human = pane.state().tabs[0].id;
  await pane.openAi(args('admin'), { id: 'explore:1#1', row: 'explore:1', onPopup: () => {} });
  pane.closeTab(human);
  assert.ok(!log.includes('close:admin'), 'AI が使っている間はセッションを閉じない');
  assert.equal(pane.state().closed, undefined);
  await pane.endAi('explore:1#1');
  assert.ok(log.includes('close:admin'));
  assert.equal(pane.state().open, false);
  assert.equal(pane.state().closed, true, '画面に開き直させない');
});

test('次のタブはセッションをまたいで回る。閉じれば全部閉じて open:false', async () => {
  const { pane, args, emitted } = setup();
  await pane.open(args('admin'));
  await pane.openTab(args('member', 'iPhone 15'));
  pane.nextTab(1);
  assert.equal(pane.state().account, 'admin');
  pane.nextTab(-1);
  assert.equal(pane.state().account, 'member');
  assert.equal(pane.state().device, 'iPhone 15');
  await pane.close();
  assert.equal(pane.state().open, false);
  assert.equal(emitted.at(-1)?.open, false);
});

test('お気に入り: 押すと共通のセッションに常駐のタブを作り、2 度目はそのタブへ切り替えるだけ（増えない）', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  const d = { ...args('default'), common: true, baseUrl: 'https://www.google.test/' };
  // 共通のセッションがまだ無い → 最初のタブをお気に入りにして開く
  await pane.openFavorite(d, 'bm-1', 'https://mail.example.test/');
  let s = pane.state();
  assert.equal(pane.identity?.common, true);
  assert.deepEqual(s.tabs.filter((t) => t.favorite).map((t) => `${t.favorite}:${t.url}${t.active ? '*' : ''}`), ['bm-1:https://mail.example.test/*']);
  // 別のお気に入り → 同じ共通のセッションにもう 1 つ常駐のタブ
  await pane.openFavorite(d, 'bm-2', 'https://chat.example.test/');
  assert.ok(log.includes('favorite:bm-2'));
  // 管理者へ戻ってから bm-1 → 作らずにそのタブへ
  pane.activateTab(pane.state().tabs.find((t) => t.account === 'admin')!.id);
  await pane.openFavorite(d, 'bm-1', 'https://mail.example.test/');
  s = pane.state();
  assert.equal(s.tabs.filter((t) => t.favorite === 'bm-1').length, 1);
  assert.equal(s.tabs.find((t) => t.active)?.favorite, 'bm-1');
  assert.equal(pane.favoriteUrl('bm-1'), 'https://mail.example.test/');
  assert.equal(pane.favoriteUrl('bm-9'), null);
});

test('お気に入り: 並びには残さない（押したときに開く）・次のタブで回らない・閉じても（お気に入りは呼ぶ側に残る）タブだけ消える', async () => {
  const { pane, args } = setup();
  await pane.open({ ...args('admin'), url: 'http://x/a' });
  const d = { ...args('default'), common: true, baseUrl: 'https://www.google.test/' };
  await pane.openFavorite(d, 'bm-1', 'https://mail.example.test/');
  pane.newTab('https://www.google.test/q');
  assert.deepEqual(
    pane.layout()?.sessions.map((s) => `${s.common ? 'common:' : ''}${s.account}:${s.tabs.join(',')}`),
    ['admin:http://x/a', 'common:default:https://www.google.test/q'],
  );
  // 次のタブ: お気に入りのタブを飛ばす（見ているときだけ数える）
  pane.nextTab(1);
  assert.equal(pane.state().account, 'admin');
  pane.nextTab(1);
  assert.equal(pane.state().tabs.find((t) => t.active)?.url, 'https://www.google.test/q');
  pane.unloadFavorite('bm-1');
  assert.equal(pane.favoriteUrl('bm-1'), null);
});

test('お気に入り: 共通のセッションのタブをお気に入りにすると、そのタブが常駐のタブになる', async () => {
  const { pane, args } = setup();
  await pane.open({ ...args('default'), common: true, baseUrl: 'https://www.google.test/', url: 'https://mail.example.test/' });
  const tab = pane.state().tabs[0];
  pane.markFavorite(tab.id, 'bm-1');
  assert.equal(pane.favoriteUrl('bm-1'), 'https://mail.example.test/');
  assert.equal(pane.state().tabs[0].favorite, 'bm-1');
});

test('並び: セッション・タブ・前に出ていたものを書き出し、別のペインでその並びに開き直せる', async () => {
  const { pane, args } = setup();
  await pane.open({ ...args('admin'), url: 'http://x/a' });
  pane.newTab('http://x/b');
  pane.newTab('about:blank');
  pane.activateTab(pane.state().tabs[1].id);
  await pane.openTab(args('member', 'iPhone 15'));
  pane.activateTab(pane.state().tabs[0].id);
  const layout = pane.layout();
  assert.deepEqual(layout, {
    sessions: [
      { account: 'admin', device: 'pc', tabs: ['http://x/a', 'http://x/b'], active: 0 },
      { account: 'member', device: 'iPhone 15', tabs: ['http://x'], active: 0 },
    ],
    active: 'admin@pc',
  });

  const other = setup();
  // 消したアカウント（gone）は飛ばす
  const restored = await other.pane.restore(
    { ...layout!, sessions: [{ account: 'gone', device: 'pc', tabs: ['http://x/z'], active: 0 }, ...layout!.sessions] },
    (s) => (s.account === 'gone' ? null : { ...other.args(s.account, s.device), url: s.url }),
  );
  assert.equal(restored, true);
  const s = other.pane.state();
  assert.deepEqual(s.tabs.map((t) => `${t.account}:${t.url}${t.active ? '*' : ''}`), ['admin:http://x/a*', 'admin:http://x/b', 'member:http://x']);
  assert.equal(s.account, 'admin');
  assert.equal(other.pane.layout()?.active, 'admin@pc');
});

test('並び: 開いていなければ null', async () => {
  const { pane } = setup();
  assert.equal(pane.layout(), null);
});

test('新しいセッション: 押すたびに別のセッション。番号でタブを足せ、アカウントのセッションとは別に並ぶ', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  await pane.openFresh(args('default'));
  await pane.openFresh(args('default'));
  let tabs = pane.state().tabs;
  assert.deepEqual(tabs.map((t) => t.fresh ?? t.account), ['admin', 1, 2]);
  assert.deepEqual(pane.sessions().map((s) => s.fresh ?? s.account), ['admin', 1, 2]);
  // 1 番に新しいタブ（2 番や admin には足さない）
  await pane.openTab({ ...args('default'), fresh: 1 });
  tabs = pane.state().tabs;
  assert.deepEqual(tabs.map((t) => t.fresh ?? t.account), ['admin', 1, 1, 2]);
  assert.equal(log.filter((l) => l === 'open:new-1').length, 1);
});

test('新しいセッションを保存: そのアカウントのセッションになり、同じアカウントで開いていた方は先に閉じる', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  await pane.openFresh(args('default'));
  assert.equal(await pane.saveAs('/p|new-1@pc', 'admin', '/s/admin'), true);
  assert.ok(log.indexOf('close:admin') < log.indexOf('saveAs:admin'), '古い方の書き戻しで上書きされないよう先に閉じる');
  const s = pane.state();
  assert.deepEqual(s.tabs.map((t) => `${t.account}${t.fresh ?? ''}`), ['admin']);
  assert.equal(pane.identity?.account, 'admin');
  // もう新しいセッションではないので、もう一度は保存しない
  assert.equal(await pane.saveAs('/p|admin@pc', 'member', '/s/member'), false);
  // 以後 admin で開くとこのセッション
  await pane.openTab(args('admin'));
  assert.equal(pane.state().tabs.length, 2);
});

test('並び: 新しいセッションは番号と一時の置き場を書き、開き直すと置き場ごと戻る（ログインが残る）', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  await pane.openFresh({ ...args('default'), url: 'http://x/n' });
  const layout = pane.layout();
  assert.deepEqual(layout?.sessions.map((s) => s.fresh ?? s.account), ['admin', 1]);
  assert.match(layout?.sessions[1].stash ?? '', /^f-\d+$/);
  assert.equal(layout?.sessions[0].stash, undefined);
  assert.equal(layout?.active, 'new-1@pc');

  const other = setup();
  const seen: Array<string | number | undefined> = [];
  await other.pane.restore(layout!, (s) => {
    seen.push(s.fresh, s.stash);
    return { ...other.args(s.account, s.device), url: s.url, ...(s.stash ? { stash: `/u/fresh-sessions/${s.stash}.json` } : {}) };
  });
  assert.deepEqual(seen, [undefined, undefined, 1, layout?.sessions[1].stash]);
  // 開き直した置き場をそのまま使う（新しく作らない）
  assert.equal(other.pane.layout()?.sessions[1].stash, layout?.sessions[1].stash);
  assert.equal(other.pane.identity?.fresh, 1);
  assert.deepEqual(other.pane.state().tabs.map((t) => `${t.fresh ?? t.account}:${t.url}`), ['admin:http://x', '1:http://x/n']);
});

test('新しいセッションの一時の置き場: 人が閉じたら消す、終了（全部閉じる）では残す', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  await pane.openFresh(args('default'));
  const stash = pane.layout()?.sessions[1].stash;
  await pane.closeSession('/p|new-1@pc');
  assert.ok(log.includes(`close:default:forget:/u/fresh-sessions/${stash}.json`));

  await pane.openFresh(args('default'));
  await pane.close();
  assert.equal(log.filter((l) => l.includes(':forget:')).length, 1, '終了では消さない');
});

test('共通のセッション: 同じ id のアカウントとも別のセッション。並びに common が付き、閉じればそれだけ閉じる', async () => {
  const { pane, args } = setup();
  await pane.open(args('default'));
  await pane.open({ ...args('default'), common: true, baseUrl: 'https://www.google.test/' });
  assert.equal(pane.sessions().length, 2, 'プロジェクトの default と共通の default は別');
  assert.equal(pane.identity?.common, true);
  assert.deepEqual(
    pane.layout()?.sessions.map((s) => `${s.common ? 'common:' : ''}${s.account}`),
    ['default', 'common:default'],
  );
  assert.equal(pane.layout()?.active, 'common:default@pc');
  await pane.closeSession('common:default@pc');
  assert.deepEqual(pane.sessions().map((s) => `${s.common ? 'common:' : ''}${s.account}`), ['default']);
});

test('閉じ終わるのが遅い前のセッションの知らせで、同じ鍵で開き直した新しいセッションを外さない（プロジェクトの切り替え）', async () => {
  const log: string[] = [];
  let release: () => void = () => {};
  const closed = new Promise<void>((ok) => (release = ok));
  let reopened = false;
  const pane = new SessionPane({
    win: () => null,
    preload: '',
    emitHistory: () => {},
    log: () => {},
    emitState: () => {},
    makeHost: (deps) => {
      const h = fakeHost(deps, log);
      const { open, close } = h;
      if (reopened) {
        // 前のセッションの書き戻しを待ってから開く
        h.open = async (a) => {
          await closed;
          await new Promise((ok) => setTimeout(ok, 10));
          await open.call(h, a);
        };
      } else {
        // 書き戻しに時間がかかる（重いページ）
        h.close = async (opts) => {
          await closed;
          await close.call(h, opts);
        };
      }
      return h;
    },
  });
  const args = (common: boolean): BrowserOpenArgs => ({ projectRoot: '/p', projectKey: 'k', baseUrl: 'http://x', account: 'default', device: 'pc', storagePath: '/s', ...(common ? { common: true } : {}) });
  await pane.open(args(false));
  await pane.open(args(true));
  const closing = pane.close();
  reopened = true;
  const opening = Promise.all([pane.open(args(false)), pane.open(args(true))]);
  release();
  await closing;
  await opening;
  assert.deepEqual(pane.sessions().map((s) => `${s.common ? 'common:' : ''}${s.account}`), ['default', 'common:default'], '共通のセッションが外れていない');
  assert.equal(pane.allHosts().length, 2, '外れたまま裏で開いているセッションが無い');
});

test('プロジェクトの切り替え: 共通のセッションはタブごと残し、前の並びで開き直しても二重に足さない', async () => {
  const { pane, log, args } = setup();
  const common = { ...args('default'), common: true, baseUrl: 'https://www.google.test/' };
  await pane.open(args('admin'));
  await pane.open(common);
  pane.host?.newTab('https://mail.test/');
  const layout = pane.layout();
  assert.ok(layout);
  await pane.close({ keepCommon: true });
  assert.ok(log.includes('close:admin'));
  assert.ok(!log.includes('close:default'), '共通のセッションは閉じない');
  assert.equal(pane.hasProjectSession, false);
  assert.deepEqual(pane.state().tabs.map((t) => t.url), ['https://www.google.test/', 'https://mail.test/'], 'タブもそのまま');
  pane.moveCommonTo('/q', 'k2');
  assert.equal(pane.allHosts()[0].openArgs?.projectRoot, '/q');
  // 替えた先の並び（前に開いたときの共通のタブも入っている）で開き直す
  await pane.restore(layout, (s) => (s.common ? { ...common, projectRoot: '/q' } : { ...args(s.account), projectRoot: '/q' }));
  assert.deepEqual(pane.sessions().map((s) => `${s.common ? 'common:' : ''}${s.account}`), ['common:default', 'admin']);
  assert.equal(pane.state().tabs.filter((t) => t.common).length, 2, '共通のタブを足し直さない');
  assert.equal(pane.layout()?.active, 'common:default@pc', '前に出ていた共通のセッションに戻る');
});

test('前の版の並びにある「新しい共通のセッション」（番号つきの共通）は、本物の共通のセッションとして開き直す', async () => {
  const { pane, log, args } = setup();
  const common = { ...args('default'), common: true, storagePath: '/common.json' };
  const stashes: string[] = [];
  // 前の版は共通のセッションにも番号（fresh）と一時の置き場（stash）を付けて並びに残していた
  const layout = { sessions: [{ account: 'default', device: 'pc', fresh: 1, stash: 'f-old', common: true, tabs: ['https://mail.test/'], active: 0 }], active: 'new-1@pc' };
  await pane.restore(layout, (s) => {
    if (s.stash) stashes.push(s.stash);
    return s.common ? { ...common, url: s.url } : null;
  });
  const opened = pane.allHosts()[0].openArgs;
  assert.equal(opened?.common, true);
  assert.equal(opened?.fresh, undefined, '番号を付けない（付けると共通の置き場でなく一時の置き場に読み書きする）');
  assert.equal(opened?.stash, undefined);
  assert.equal(opened?.storagePath, '/common.json');
  assert.deepEqual(stashes, []);
  assert.ok(log.includes('open:default'));
  const saved = pane.layout()?.sessions[0];
  assert.equal(saved?.common, true);
  assert.equal(saved?.fresh, undefined, '並びにも番号を残さない');
  assert.equal(saved?.stash, undefined);
  // 共通のセッションのタブを足しても、同じセッション（同じログイン状態）に入る
  await pane.openTab(common);
  assert.equal(pane.allHosts().length, 1);
});

test('閉じたタブを開き直す: セッションが残っていればそこに、セッションごと閉じていれば開き直す。新しい順', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  await pane.openTab(args('admin'));
  await pane.openTab(args('member'));
  const tabs = pane.state().tabs;
  pane.closeTab(tabs[1].id); // admin の 2 つ目
  pane.closeTab(tabs[2].id); // member の唯一 → セッションごと閉じる
  assert.ok(log.includes('close:member'));
  await pane.reopenClosed();
  assert.equal(pane.state().account, 'member');
  assert.equal(log.filter((l) => l === 'open:member').length, 2);
  await pane.reopenClosed();
  assert.equal(pane.state().account, 'admin');
  assert.deepEqual(pane.state().tabs.map((t) => t.account), ['admin', 'admin', 'member']);
  // もう無い
  await pane.reopenClosed();
  assert.equal(pane.state().tabs.length, 3);
});

test('n 番目のタブ: 左の欄の並び（共通が先、お気に入りの常駐タブは数えない）。9 は最後', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  await pane.openTab(args('member'));
  const d = { ...args('default'), common: true, baseUrl: 'https://www.google.test/' };
  await pane.openFavorite(d, 'bm-1', 'https://mail.example.test/');
  await pane.openTab(d);
  pane.selectTab(1);
  let s = pane.state();
  assert.equal(s.tabs.find((t) => t.active)?.common, true);
  assert.equal(s.tabs.find((t) => t.active)?.favorite, undefined);
  pane.selectTab(2);
  assert.equal(pane.state().account, 'admin');
  pane.selectTab(9);
  assert.equal(pane.state().account, 'member');
  pane.selectTab(5);
  assert.equal(pane.state().account, 'member');
  s = pane.state();
  assert.equal(s.tabs.length, 4);
});

test('cover: 写しを返してページを隠す。隠している間は見せる指示が来ても隠したまま、外すと戻る', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  assert.equal(await pane.cover(true), 'shot:admin');
  assert.equal(log.at(-1), 'visible:admin:false');
  pane.setVisible(true);
  assert.equal(log.at(-1), 'visible:admin:false');
  assert.equal(await pane.cover(false), null);
  assert.equal(log.at(-1), 'visible:admin:true');
});

test('cover: 写しを撮り終える前に外したら、遅れて撮れてもページを隠さない', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  const shots: Array<(v: string) => void> = [];
  pane.screenshot = () => new Promise((r) => shots.push(r));
  // URL 欄に打って一覧が出た直後に、Enter・更新で閉じる
  const first = pane.cover(true);
  await pane.cover(false);
  shots[0]('shot:late');
  await first;
  assert.equal(log.at(-1), 'visible:admin:true');
  // 閉じてすぐ開き直したら、前の頼みの写しでは隠さず、新しい頼みの写しが撮れてから隠す
  const old = pane.cover(true);
  await pane.cover(false);
  const again = pane.cover(true);
  shots[1]('shot:old');
  await old;
  assert.equal(log.at(-1), 'visible:admin:true');
  shots[2]('shot:new');
  assert.equal(await again, 'shot:new');
  assert.equal(log.at(-1), 'visible:admin:false');
  await pane.cover(false);
  assert.equal(log.at(-1), 'visible:admin:true');
});

test('AI のタブ: 開いていないセッションは隠したまま作り、見えているセッションは替えない。並びの保存には入れない', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('member'));
  const lease = { id: 'job:1#1', row: 'job:1', onPopup: () => {} };
  const { tabId } = await pane.openAi(args('admin'), lease);
  const s = pane.state();
  assert.equal(s.account, 'member', '見えているのは人のセッションのまま');
  assert.deepEqual(s.tabs.map((t) => `${t.account}:${t.ai ?? ''}`), ['member:', 'admin:job:1']);
  assert.equal(s.tabs.find((t) => t.id === tabId)?.ai, 'job:1');
  assert.ok(log.indexOf('visible:undefined:false') < log.indexOf('open:admin'), '開く前に隠す');
  assert.deepEqual(pane.layout()?.sessions.map((x) => x.account), ['member'], 'AI のタブだけのセッションは戻さない');
  // 開いているセッションには足すだけ
  await pane.openAi(args('member'), { id: 'look:2#2', row: 'look:2', onPopup: () => {} });
  assert.ok(log.includes('aiTab:member'));
  assert.deepEqual(pane.layout()?.sessions.map((x) => x.tabs.length), [1]);
});

test('AI のタブ: 終わったら人が見なかったタブは閉じ、AI のタブしか無かったセッションは閉じる。見たタブは残す', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('member'));
  await pane.openAi(args('admin'), { id: 'job:1#1', row: 'job:1', onPopup: () => {} });
  const seen = await pane.openAi(args('member'), { id: 'job:2#2', row: 'job:2', onPopup: () => {} });
  await pane.openAi(args('member'), { id: 'job:3#3', row: 'job:3', onPopup: () => {} });
  await pane.endAi('job:1#1');
  assert.ok(log.includes('close:admin'), 'AI のタブだけのセッションは閉じる');
  assert.ok(log.indexOf('flush:admin') >= 0 && log.indexOf('flush:admin') < log.indexOf('close:admin'), '閉じる前にログイン状態を保存へ');
  ((pane as unknown as { hosts: Map<string, { see: (id: string) => void }> }).hosts.get('/p|member@pc'))?.see(seen.tabId);
  await pane.endAi('job:2#2');
  await pane.endAi('job:3#3');
  const tabs = pane.state().tabs;
  assert.deepEqual(tabs.map((t) => `${t.id === seen.tabId ? 'seen' : 'human'}:${t.ai ?? ''}`), ['human:', 'seen:'], '見たタブはふつうのタブとして残る');
});

test('放ってあるタブ: AI・CLI のタブは 30 分、人のタブは設定の時間（0 は閉じない）使わなかったら閉じる。見えているタブは残し、⌘⇧T で開き直せる', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('member'));
  const lastHuman = pane.state().tabs[0].id;
  await pane.openTab({ ...args('member'), url: 'http://x/human' });
  const human = pane.state().tabs.find((t) => t.id !== lastHuman)!.id;
  const humanUrl = 'http://x/human';
  await pane.openTab({ ...args('member'), url: 'http://x/old' }, 'cli');
  await pane.openTab({ ...args('member'), url: 'http://x/new' }, 'cli');
  await pane.openTab({ ...args('admin'), url: 'http://x/admin' }, 'cli');
  const [, , oldTab, newTab, adminTab] = pane.state().tabs.map((t) => t.id);
  pane.activateTab(newTab);
  const hours = DEFAULT_TAB_IDLE_HOURS;
  const idle = hours * 60 * 60 * 1000;
  const now = idle * 10;
  const hosts = (pane as unknown as { hosts: Map<string, { use: (id: string, at: number) => void }> }).hosts;
  hosts.get('/p|member@pc')?.use(lastHuman, now - AI_TAB_IDLE_MS);
  hosts.get('/p|member@pc')?.use(human, now - AI_TAB_IDLE_MS - 1);
  hosts.get('/p|member@pc')?.use(oldTab, now - AI_TAB_IDLE_MS - 1);
  hosts.get('/p|member@pc')?.use(newTab, 0);
  hosts.get('/p|admin@pc')?.use(adminTab, now - AI_TAB_IDLE_MS + 1000);
  assert.deepEqual(pane.releaseIdleTabs(hours, now), [oldTab], '人のタブは 30 分では閉じない。見えているタブ（newTab）と使ったばかりのタブ（adminTab）は残す');
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [lastHuman, human, newTab, adminTab]);
  // 0（閉じない）でも AI・CLI のタブは 30 分で閉じる。admin のセッションはそのタブだけなのでセッションごと閉じる
  assert.deepEqual(pane.releaseIdleTabs(0, now + idle), [adminTab]);
  assert.ok(log.includes('close:admin'));
  // 人のタブも設定の時間を過ぎれば閉じる
  assert.deepEqual(pane.releaseIdleTabs(hours, now + idle), [human]);
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [lastHuman, newTab], '見えているタブと、人が最後に使った 1 枚はいくら放っておいても閉じない');
  // 人が閉じたのと同じく開き直せる（新しく閉じた方から）
  await pane.reopenClosed();
  assert.ok(pane.state().tabs.some((t) => t.id !== human && t.url === humanUrl));
  await pane.reopenClosed();
  assert.ok(pane.state().tabs.some((t) => t.url === 'http://x/admin'));
});

test('放ってあるタブ: 裏にあるブラウザも、人が最後に使った 1 枚は残す（目を離した間にテスト先が左の欄から消えない）', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('member'));
  await pane.open(args('admin'));
  const before = pane.state().tabs.map((t) => t.id);
  assert.equal(before.length, 2);
  assert.deepEqual(pane.releaseIdleTabs(DEFAULT_TAB_IDLE_HOURS, Date.now() + 1000 * 60 * 60 * 1000), []);
  assert.deepEqual(pane.state().tabs.map((t) => t.id), before);
  assert.ok(!log.some((l) => l.startsWith('close:')));
});

test('テストの実行が残したタブ（keep）: 終わっても閉じず、30 分では閉じない。設定の時間で閉じる', async () => {
  const { pane, args } = setup();
  await pane.open(args('member'));
  const run = await pane.openAi(args('member'), { id: 'run:1:a#1', row: 'run:1:a', onPopup: () => {}, keep: true });
  await pane.endAi('run:1:a#1');
  assert.ok(pane.state().tabs.some((t) => t.id === run.tabId), '人が見ていなくても残る');
  const hours = DEFAULT_TAB_IDLE_HOURS;
  const now = hours * 60 * 60 * 1000 * 10;
  const hosts = (pane as unknown as { hosts: Map<string, { use: (id: string, at: number) => void }> }).hosts;
  hosts.get('/p|member@pc')?.use(run.tabId, now - AI_TAB_IDLE_MS - 1);
  assert.deepEqual(pane.releaseIdleTabs(hours, now), []);
  assert.deepEqual(pane.releaseIdleTabs(hours, now + hours * 60 * 60 * 1000), [run.tabId]);
});

test('AI のタブ: まだ無いセッションに同時に 2 つ来ても、セッションは 1 つでタブが 2 つ', async () => {
  const { pane, log, args } = setup();
  const [a, b] = await Promise.all([
    pane.openAi(args('admin'), { id: 'job:1#1', row: 'job:1', onPopup: () => {} }),
    pane.openAi(args('admin'), { id: 'job:2#2', row: 'job:2', onPopup: () => {} }),
  ]);
  assert.notEqual(a.tabId, b.tabId);
  assert.equal(log.filter((l) => l === 'open:admin').length, 1);
  assert.deepEqual(pane.state().tabs.map((t) => t.ai), ['job:1', 'job:2']);
});

test('URL を付けた新しいタブ（ヘルプ → echo を試す）: 開いているセッションならその URL の新しいタブ', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  await pane.openTab({ ...args('admin'), url: 'https://gnosis-echo.test/try/' });
  assert.ok(log.includes('newTab:https://gnosis-echo.test/try/'));
  assert.equal(pane.state().tabs.at(-1)?.url, 'https://gnosis-echo.test/try/');
});

test('左の欄でほかのテスト先のタブを先に前に出してから替えると、そのタブのまま（替えた先の別のセッションを挟まない）', async () => {
  const { pane, args } = setup();
  const at = (root: string, account: string): BrowserOpenArgs => ({ ...args(account), projectRoot: root });
  pane.switchProject(null, '/p1');
  await pane.open(at('/p1', 'admin'));
  pane.switchProject('/p1', '/p2');
  await pane.open(at('/p2', 'admin'));
  await pane.open(at('/p2', 'viewer'));
  pane.switchProject('/p2', '/p1');
  // p2 で最後に前に出ていたのは viewer。左の欄で p2 の admin のタブを押す → 先に前に出してから p2 へ替える
  const adminTab = pane.state().tabs.find((t) => t.root === '/p2' && t.account === 'admin')!;
  pane.activateTab(adminTab.id);
  assert.equal(pane.switchProject('/p1', '/p2'), true);
  assert.equal(pane.state().tabs.find((t) => t.active)?.id, adminTab.id);
  // p1 へ戻る（見出しから）: p1 で最後に前に出ていた admin
  pane.switchProject('/p2', '/p1');
  assert.equal(pane.state().tabs.find((t) => t.active)?.root, '/p1');
});

test('テスト先を替えても、どのテスト先のタブも 1 列に残る（閉じない・隠さない）。戻ったらそのテスト先で最後に前に出ていたセッションを前に出す', async () => {
  const { pane, log, args } = setup();
  const at = (root: string, account: string): BrowserOpenArgs => ({ ...args(account), projectRoot: root });
  await pane.open({ ...args('common'), common: true });
  pane.switchProject(null, '/p1');
  await pane.open(at('/p1', 'admin'));
  // p1 → p2: p1 の admin は閉じずに列に残る。p2 のセッションが無いので、いったん共通のセッションを前に
  assert.equal(pane.switchProject('/p1', '/p2'), false);
  assert.ok(!log.includes('close:admin'), '閉じない');
  assert.deepEqual(pane.state().tabs.map((t) => t.account), ['common', 'admin']);
  assert.equal(pane.state().tabs.find((t) => t.active)?.common, true);
  assert.equal(pane.hasProjectSession, false, 'p2 のセッションはまだ無い');
  // p2 で同じアカウント名のセッションを開いても、p1 のものとは別のセッション
  await pane.open(at('/p2', 'admin'));
  assert.equal(pane.state().tabs.filter((t) => t.account === 'admin').length, 2);
  assert.deepEqual(pane.state().tabs.filter((t) => t.account === 'admin').map((t) => t.root), ['/p1', '/p2']);
  // p1 へ戻る: p1 の admin が前に出る（開き直さない）
  assert.equal(pane.switchProject('/p2', '/p1'), true);
  assert.equal(pane.state().tabs.find((t) => t.active)?.root, '/p1');
  assert.equal(log.filter((l) => l === 'open:admin').length, 2);
  // いまのテスト先のセッションだけを扱うもの（CLI の通信の一覧など）は p1 と共通だけ
  assert.deepEqual(pane.allHosts().map((h) => h.openArgs?.projectRoot), ['/p', '/p1']);
  assert.equal(pane.everyHost().length, 3);
  // 全部閉じる（終了・人が閉じた）ときは、ほかのテスト先のセッションも閉じる
  await pane.close();
  assert.equal(log.filter((l) => l === 'close:admin').length, 2);
});

test('テスト先を開いたら、前に出ているのが共通のセッションでもテスト先のセッションを前に出す', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  await pane.open({ ...args('common'), common: true });
  assert.equal(pane.state().tabs.find((t) => t.active)?.common, true);
  assert.equal(pane.showProjectSession(), true);
  assert.equal(pane.state().account, 'admin');
});

test('テスト先を替える: ログイン状態の保存を共有するテスト先（同じリポジトリのブランチ）のセッションも閉じず、列に残す', async () => {
  const { pane, log, args } = setup();
  const at = (root: string, account: string): BrowserOpenArgs => ({ ...args(account), projectRoot: root });
  pane.switchProject(null, '/repo/main');
  await pane.open(at('/repo/main', 'admin'));
  assert.equal(pane.switchProject('/repo/main', '/repo/feature'), false);
  await pane.open(at('/repo/feature', 'admin'));
  assert.ok(!log.includes('close:admin'));
  assert.equal(pane.state().tabs.filter((t) => t.account === 'admin').length, 2, '両方のブランチの admin が列にある');
  // 戻ると /repo/main の admin が前に出る（開き直さない）
  assert.equal(pane.switchProject('/repo/feature', '/repo/main'), true);
  assert.equal(log.filter((l) => l === 'open:admin').length, 2);
});

test('テスト先を替える: いくつのテスト先を行き来しても、どのテスト先のセッションも閉じない（上限を付けない）', async () => {
  const { pane, log, args } = setup();
  const dirs = ['/a', '/b', '/c', '/d', '/e', '/f'];
  let from: string | null = null;
  for (const [i, d] of dirs.entries()) {
    pane.switchProject(from, d);
    await pane.open({ ...args(`u${i}`), projectRoot: d });
    from = d;
  }
  assert.equal(pane.switchProject('/f', '/a'), true);
  assert.equal(pane.state().account, 'u0');
  assert.ok(!log.some((l) => l.startsWith('close:')), `どれも閉じない: ${log.filter((l) => l.startsWith('close:')).join(' ')}`);
  assert.equal(pane.state().tabs.length, dirs.length);
});

test('裏に回したテスト先: 設定の当て直し（allHosts）に入る。そこで AI の仕事が終われば AI のタブだけのセッションを閉じる', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('member'));
  await pane.openAi(args('admin'), { id: 'job:9#9', row: 'job:9', onPopup: () => {} });
  pane.switchProject('/p1', '/p2');
  assert.equal(pane.everyHost().length, 2, '裏のセッションも設定の当て直しの対象');
  assert.equal(pane.allHosts().length, 0, 'いまのテスト先の一覧（CLI の通信など）には入れない');
  await pane.endAi('job:9#9');
  assert.ok(log.includes('close:admin'), '裏でも AI のタブだけのセッションは閉じる');
  assert.ok(!log.includes('close:member'));
});

test('並び: 新しいセッションは前と同じ番号で開き直す（行き来・更新のたびに番号が増えない）。使われていれば次の番号', async () => {
  const { pane, args } = setup();
  const layout = { sessions: [{ account: 'default', device: 'pc', fresh: 3, stash: 'f-x', tabs: ['http://x/n'], active: 0 }], active: 'new-3@pc' };
  const argsFor = (s: { account: string; device: string; url: string; stash?: string }) => ({ ...args(s.account, s.device), url: s.url, ...(s.stash ? { stash: `/u/fresh-sessions/${s.stash}.json` } : {}) });
  for (let i = 0; i < 3; i++) {
    await pane.close();
    await pane.restore(layout, argsFor);
    assert.equal(pane.identity?.fresh, 3, `${i + 1} 回目も 3 のまま`);
  }
  // 3 が開いているところへ、別の新しいセッション（置き場が違う）の 3 を戻すと、次の番号
  await pane.restore({ ...layout, sessions: [{ ...layout.sessions[0], stash: 'f-y' }] }, argsFor);
  assert.equal(pane.identity?.fresh, 4, '使われている番号は避ける');
  await pane.openFresh(args('default'));
  assert.equal(pane.identity?.fresh, 5, '新しく作るのは次の番号');
});

test('並び: 前の番号がおかしい（大きすぎる・整数でない）新しいセッションは、次の番号で開く', async () => {
  const { pane, args } = setup();
  const argsFor = (s: { account: string; device: string; url: string; stash?: string }) => ({ ...args(s.account, s.device), url: s.url, ...(s.stash ? { stash: `/u/fresh-sessions/${s.stash}.json` } : {}) });
  for (const bad of [9007199254740992, 1.5, 1000, -2]) {
    await pane.close();
    await pane.restore({ sessions: [{ account: 'default', device: 'pc', fresh: bad, stash: 'f-x', tabs: ['http://x/n'], active: 0 }], active: `new-${bad}@pc` }, argsFor);
    assert.ok(Number.isInteger(pane.identity?.fresh) && (pane.identity?.fresh ?? 0) < 1000, `${bad} は使わない: ${pane.identity?.fresh}`);
  }
  await pane.openFresh(args('default'));
  assert.ok((pane.identity?.fresh ?? 0) < 1000, '番号の振り出しは止まらない');
});

test('全部閉じる（テスト先の切り替え）と、閉じたセッションの「閉じたタブ」も忘れる。共通のセッションの分は残す', async () => {
  const { pane, log, args } = setup();
  await pane.open({ ...args('common'), common: true });
  pane.newTab('http://x/c2');
  await pane.open(args('admin'));
  pane.newTab('http://x/a2');
  const adminTab = pane.state().tabs.find((t) => t.url === 'http://x/a2')!;
  pane.closeTab(adminTab.id);
  await pane.close({ keepCommon: true });
  await pane.open(args('admin'));
  const before = log.filter((l) => l.startsWith('newTab:')).length;
  await pane.reopenClosed();
  assert.equal(log.filter((l) => l.startsWith('newTab:')).length, before, '前のテスト先の閉じたタブを開き直さない');
});

test('テスト先を替える: 書き戻しを待つ間にもう一度替わったら、前のテスト先の開く頼みは捨てる', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  pane.switchProject('/repo/main', '/repo/feature');
  const opening = pane.open(args('admin'));
  pane.switchProject('/repo/feature', '/other');
  await opening;
  assert.equal(log.filter((l) => l === 'open:admin').length, 1, '最初の 1 回だけ（替わった後の頼みは開かない）');
});

test('ペインごと裏へ回す（B を置いてくる）: 見せず、ページの履歴はそのテスト先へ流す', async () => {
  const log: string[] = [];
  const history: string[] = [];
  const parked: string[] = [];
  let hostDeps: import('./browser-host.ts').BrowserHostDeps | null = null;
  const pane = new SessionPane({
    win: () => null,
    preload: '',
    emitHistory: (e) => history.push('url' in e ? e.url : ''),
    emitParkedHistory: (e, root) => parked.push(`${root}:${'url' in e ? e.url : ''}`),
    log: () => {},
    emitState: () => {},
    makeHost: (deps) => ((hostDeps = deps), fakeHost(deps, log)),
  });
  await pane.open({ projectRoot: '/p1', projectKey: 'k', baseUrl: 'http://x', account: 'admin', device: 'pc', storagePath: '/s' });
  const entry = { kind: 'nav', url: 'http://x/a', at: '', account: 'admin', device: 'pc' } as never;
  hostDeps!.emitHistory(entry);
  pane.setSuspended(true);
  assert.ok(log.includes('visible:admin:false'));
  hostDeps!.emitHistory(entry);
  assert.deepEqual(history, ['http://x/a']);
  assert.deepEqual(parked, ['/p1:http://x/a']);
});

test('履歴はページが属するテスト先で振り分ける: 裏から閉じている途中のページの履歴も、いまのテスト先に流さない', async () => {
  const log: string[] = [];
  const history: string[] = [];
  const parked: string[] = [];
  const hosts: Array<import('./browser-host.ts').BrowserHostDeps> = [];
  const pane = new SessionPane({
    win: () => null,
    preload: '',
    emitHistory: () => history.push('here'),
    emitParkedHistory: (_e, root) => parked.push(root),
    log: () => {},
    emitState: () => {},
    makeHost: (deps) => (hosts.push(deps), fakeHost(deps, log)),
  });
  const open = (root: string) => pane.open({ projectRoot: root, projectKey: root, baseUrl: 'http://x', account: 'admin', device: 'pc', storagePath: '/s' + root });
  pane.switchProject(null, '/p1');
  await open('/p1');
  const p1 = hosts[0]!;
  // /p1 → /p2: 列に残った /p1 のページの履歴は /p1 へ
  pane.switchProject('/p1', '/p2');
  p1.emitHistory({ kind: 'nav', url: 'http://x/a', at: '', account: 'admin', device: 'pc' } as never);
  assert.deepEqual(history, []);
  assert.deepEqual(parked, ['/p1']);
});

test('テスト先を替えても前に出たままの別のテスト先のページの手は、記録へ流さず入力の同期だけに回す（並べた右 #1346）', async () => {
  const log: string[] = [];
  const observed: string[] = [];
  const mirrored: string[] = [];
  const hosts: Array<import('./browser-host.ts').BrowserHostDeps> = [];
  const pane = new SessionPane({
    win: () => null,
    preload: '',
    emitHistory: () => {},
    log: () => {},
    emitState: () => {},
    onStep: (step) => observed.push(step.describe),
    mirrorStep: (step) => mirrored.push(step.describe),
    makeHost: (deps) => (hosts.push(deps), fakeHost(deps, log)),
  });
  pane.switchProject(null, '/p1');
  await pane.open({ projectRoot: '/p1', projectKey: '/p1', baseUrl: 'http://x', account: 'admin', device: 'pc', storagePath: '/s/p1' });
  const step = (describe: string) => ({ action: 'click', describe }) as never;
  hosts[0]!.onStep?.(step('a'), null as never, 't');
  // /p2 にこのペインのセッションは無い: /p1 のページが前に出たまま
  pane.switchProject('/p1', '/p2');
  hosts[0]!.onStep?.(step('b'), null as never, 't');
  assert.deepEqual(observed, ['a']);
  assert.deepEqual(mirrored, ['b']);
});

test('別のテスト先のセッションだけが開いているペインは、替えた先のセッションを持たない扱い（並べた右の並びを戻す #1346）', async () => {
  const { pane, args } = setup();
  pane.switchProject(null, '/p1');
  await pane.open({ ...args('admin'), projectRoot: '/p1' });
  assert.equal(pane.hasProjectSession, true);
  pane.switchProject('/p1', '/p2');
  assert.equal(pane.isOpen, true, '/p1 のセッションは閉じずに開いたまま');
  assert.equal(pane.hasProjectSession, false, '/p2 のセッションは無い（BrowserPanes は /p2 の右の並びを戻す）');
  pane.switchProject('/p2', '/p1');
  assert.equal(pane.hasProjectSession, true);
});

test('ペインを裏へ回すと、戻している途中の残りのセッションは開かず、表にも出さない', async () => {
  const { pane, log, args } = setup();
  const layout = { sessions: [{ account: 'admin', device: 'pc', tabs: ['http://x/a'], active: 0 }, { account: 'member', device: 'pc', tabs: ['http://x/m'], active: 0 }], active: 'member@pc' };
  const restoring = pane.restore(layout, (s) => ({ ...args(s.account, s.device), url: s.url }));
  pane.setSuspended(true);
  await restoring;
  assert.ok(!log.includes('open:member'), '残りは開かない');
  assert.ok(!log.some((l) => l.endsWith(':true')), '表に出さない');
});

test('B を裏へ置いてくる前に共通のセッションを閉じる（共通は 1 つ）', async () => {
  const { pane, log, args } = setup();
  await pane.open(args('admin'));
  await pane.open({ ...args('common'), common: true });
  await pane.closeCommon();
  assert.ok(log.includes('close:common'));
  assert.deepEqual(pane.state().tabs.map((t) => t.account), ['admin']);
});

test('開く途中でテスト先が替わったら、タブを足さず false（呼び出し元もやめる）', async () => {
  const { pane, log, args } = setup();
  pane.switchProject(null, '/p');
  await pane.open(args('admin'));
  const opening = pane.openTab({ ...args('admin'), url: 'http://x/new' });
  pane.switchProject('/p', '/q');
  assert.equal(await opening, false);
  assert.ok(!log.some((l) => l.startsWith('newTab:')), '替えた先にタブを足さない');
});

test('裏に回したページのログは、いまのテスト先の実行ログに出さない', async () => {
  const logs: string[] = [];
  let hostDeps: import('./browser-host.ts').BrowserHostDeps | null = null;
  const pane = new SessionPane({
    win: () => null,
    preload: '',
    emitHistory: () => {},
    log: (m) => logs.push(m),
    emitState: () => {},
    makeHost: (deps) => ((hostDeps = deps), fakeHost(deps, [])),
  });
  pane.switchProject(null, '/p1');
  await pane.open({ projectRoot: '/p1', projectKey: 'k', baseUrl: 'http://x', account: 'admin', device: 'pc', storagePath: '/s' });
  hostDeps!.log('here');
  pane.switchProject('/p1', '/p2');
  hostDeps!.log('parked');
  assert.deepEqual(logs, ['here']);
});

test('並びを戻す途中で替わって戻ってきたら、まだ開いていない扱いにし、戻し直すと残りだけ開く', async () => {
  const { pane, log, args } = setup();
  pane.switchProject(null, '/p');
  const layout = { sessions: [{ account: 'admin', device: 'pc', tabs: ['http://x/a'], active: 0 }, { account: 'member', device: 'pc', tabs: ['http://x/m'], active: 0 }], active: 'member@pc' };
  const argsFor = (s: { account: string; device: string; url: string }) => ({ ...args(s.account, s.device), url: s.url });
  const restoring = pane.restore(layout, argsFor);
  while (!log.includes('open:admin')) await Promise.resolve();
  pane.switchProject('/p', '/q');
  pane.switchProject('/q', '/p');
  await restoring;
  assert.ok(!log.includes('open:member'));
  assert.equal(pane.hasProjectSession, false, '戻し切れていない（前の並びを途中の並びで上書きしない）');
  assert.equal(await pane.restore(layout, argsFor), true);
  assert.equal(log.filter((l) => l === 'open:admin').length, 1, '戻してあったセッションは開き直さない');
  assert.ok(log.includes('open:member'));
  assert.equal(pane.hasProjectSession, true);
});

test('並びを戻す途中、複数タブのセッションの最初のタブを開いたところで替わって戻ってきたら、残りのタブも戻す', async () => {
  const { pane, log, args } = setup();
  pane.switchProject(null, '/p');
  const layout = { sessions: [{ account: 'admin', device: 'pc', tabs: ['http://x/a', 'http://x/a2', 'http://x/a3'], active: 0 }], active: 'admin@pc' };
  const argsFor = (s: { account: string; device: string; url: string }) => ({ ...args(s.account, s.device), url: s.url });
  const restoring = pane.restore(layout, argsFor);
  while (!log.includes('open:admin')) await Promise.resolve();
  pane.switchProject('/p', '/q');
  pane.switchProject('/q', '/p');
  await restoring;
  assert.equal(pane.state().tabs.length, 1, '最初のタブだけ');
  assert.equal(pane.hasProjectSession, false);
  await pane.restore(layout, argsFor);
  assert.deepEqual(pane.state().tabs.map((t) => t.url), ['http://x/a', 'http://x/a2', 'http://x/a3']);
  assert.equal(log.filter((l) => l === 'open:admin').length, 1);
  assert.equal(pane.hasProjectSession, true);
});

test('並びを戻す途中、新しいセッションを開いた直後に替わって戻ってきても、同じ置き場のセッションを 2 つ作らない', async () => {
  const { pane, log, args } = setup();
  pane.switchProject(null, '/p');
  const layout = { sessions: [{ account: 'default', device: 'pc', fresh: 2, stash: 'f-x', tabs: ['http://x/n', 'http://x/n2'], active: 0 }], active: 'new-2@pc' };
  const argsFor = (s: { account: string; device: string; url: string; stash?: string }) => ({ ...args(s.account, s.device), url: s.url, ...(s.stash ? { stash: `/u/fresh-sessions/${s.stash}.json` } : {}) });
  const restoring = pane.restore(layout, argsFor);
  while (!log.includes('open:new-2')) await Promise.resolve();
  pane.switchProject('/p', '/q');
  pane.switchProject('/q', '/p');
  await restoring;
  await pane.restore(layout, argsFor);
  assert.equal(log.filter((l) => l.startsWith('open:new-')).length, 1, '開き直さない（別の番号で同じ置き場を開かない）');
  assert.deepEqual(pane.state().tabs.map((t) => t.url), ['http://x/n', 'http://x/n2']);
  assert.equal(pane.identity?.fresh, 2);
});

test('残りを戻す（resume）: もう開いているセッションは開き直さず、タブも足さない', async () => {
  const { pane, log, args } = setup();
  const layout = { sessions: [{ account: 'member', device: 'pc', tabs: ['http://x/m', 'http://x/m2'], active: 0 }], active: 'member@pc' };
  const argsFor = (s: { account: string; device: string; url: string }) => ({ ...args(s.account, s.device), url: s.url });
  await pane.restore(layout, argsFor);
  const tabs = pane.state().tabs.length;
  assert.equal(await pane.restore(layout, argsFor, true), true);
  assert.equal(pane.state().tabs.length, tabs);
  assert.equal(log.filter((l) => l === 'open:member').length, 1);
});

/** 新しいアカウントの置き場を消す先（forgetKept）を持つペイン。消した置き場の id を log に forgetKept: で残す */
function setupKept() {
  const log: string[] = [];
  const idOf = (file: string) => /(f-[a-z0-9]+)\.json$/.exec(file)?.[1] ?? file;
  const pane = new SessionPane({
    win: () => null,
    preload: '',
    emitHistory: () => {},
    log: () => {},
    emitState: () => {},
    makeHost: (deps) => fakeHost(deps, log),
    newStash: () => `/u/fresh-sessions/f-${++seq}.json`,
    keptAccounts: () => [],
    forgetKept: (_root, stash) => log.push(`forgetKept:${idOf(stash)}`),
    keptStashPath: (id) => (id ? `/u/fresh-sessions/${id}.json` : null),
  });
  const args = (account: string, device = 'pc'): BrowserOpenArgs => ({ projectRoot: '/p', projectKey: 'k', baseUrl: 'http://x', account, device: device as never, storagePath: '/s' });
  const forgotten = () => log.filter((l) => l.startsWith('forgetKept:')).map((l) => l.slice('forgetKept:'.length));
  return { pane, log, args, idOf, forgotten };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

test('名前の無いブラウザ: 最後のタブを閉じたら左の欄から消える。置き場は ⌘⇧T のために残り、開き直すと同じ置き場（ログインのまま）', async () => {
  const { pane, log, args, idOf, forgotten } = setupKept();
  await pane.open(args('admin'));
  await pane.openFresh(args(''));
  const stash = pane.freshStash(1, 'pc')!;
  pane.closeTab(pane.state().tabs.find((t) => t.fresh === 1)!.id);
  await settle();
  assert.ok(log.includes('close:'), '置き場に書き戻して閉じる');
  assert.ok(!log.some((l) => l.includes(':forget:')));
  assert.deepEqual(forgotten(), [], '控えにある間は消さない');
  assert.equal(pane.state().kept, undefined, 'タブの無い節にしない');
  assert.ok(!pane.state().tabs.some((t) => t.fresh === 1));
  await pane.reopenClosed();
  assert.equal(pane.freshStash(1, 'pc'), stash);
  assert.deepEqual(forgotten(), []);
  // 開き直したものをまた閉じて、終えるときに消える
  pane.closeTab(pane.state().tabs.find((t) => t.fresh === 1)!.id);
  await settle();
  assert.deepEqual(forgotten(), []);
  pane.forgetClosed();
  assert.deepEqual(forgotten(), [idOf(stash)]);
});

test('名前の無いブラウザ: 閉じたタブの控えから外れたら（テスト先を替えた・25 件を超えた）置き場を消す。開いているブラウザの置き場は消さない', async () => {
  const { pane, args, idOf, forgotten } = setupKept();
  await pane.open(args('admin'));
  await pane.openFresh(args(''));
  await pane.openTab({ ...args(''), fresh: 1 });
  await pane.openFresh(args(''));
  const one = pane.freshStash(1, 'pc')!;
  const two = pane.freshStash(2, 'pc')!;
  // 1 は 2 枚のうち 1 枚だけ閉じる（ブラウザは開いたまま）、2 は最後のタブを閉じる
  pane.closeTab(pane.state().tabs.find((t) => t.fresh === 1)!.id);
  pane.closeTab(pane.state().tabs.find((t) => t.fresh === 2)!.id);
  await settle();
  pane.switchProject('/p', '/q');
  assert.deepEqual(forgotten(), [idOf(two)]);
  assert.ok(!forgotten().includes(idOf(one)));

  // 25 件を超えて押し出されたら消える
  pane.switchProject('/q', '/p');
  await pane.openFresh(args(''));
  const three = pane.freshStash(3, 'pc')!;
  pane.closeTab(pane.state().tabs.find((t) => t.fresh === 3)!.id);
  await settle();
  assert.ok(!forgotten().includes(idOf(three)));
  for (let i = 0; i < 25; i++) {
    await pane.openTab(args('admin'));
    pane.closeTab(pane.state().tabs.filter((t) => t.account === 'admin').at(-1)!.id);
  }
  assert.ok(forgotten().includes(idOf(three)));
});

test('名前の無いブラウザ: メニューから閉じた・人が全部閉じたものは控えに無いので、その場で置き場を消す', async () => {
  const { pane, args, idOf, forgotten } = setupKept();
  await pane.open(args('admin'));
  await pane.openFresh(args(''));
  const one = pane.freshStash(1, 'pc')!;
  await pane.closeSession('/p|new-1@pc');
  assert.deepEqual(forgotten(), [idOf(one)]);
  await pane.openFresh(args(''));
  const next = pane.state().tabs.find((t) => t.fresh)!;
  const stash = pane.freshStash(next.fresh!, 'pc')!;
  pane.closeTab(pane.state().tabs.find((t) => t.account === 'admin')!.id);
  await pane.close({ forget: true });
  assert.ok(forgotten().includes(idOf(stash)));
});

test('名前の無いブラウザ: 最後のタブを閉じて書き戻している途中に ⌘⇧T を押しても、置き場を消さずに同じ置き場で開き直す', async () => {
  const { pane, args, forgotten } = setupKept();
  await pane.open(args('admin'));
  await pane.openFresh(args(''));
  const stash = pane.freshStash(1, 'pc')!;
  pane.closeTab(pane.state().tabs.find((t) => t.fresh === 1)!.id);
  // 書き戻しが終わる前に開き直す
  await pane.reopenClosed();
  await settle();
  assert.deepEqual(forgotten(), []);
  assert.ok(pane.everyHost().some((h) => h.stash === stash && h.isOpen));
});

test('名前の無いブラウザ: 窓を閉じた（終了・全部閉じる）ら、人が閉じた分の置き場を消す。開いていたブラウザの置き場は残す', async () => {
  const { pane, args, idOf, forgotten } = setupKept();
  await pane.open(args('admin'));
  await pane.openFresh(args(''));
  await pane.openFresh(args(''));
  const one = pane.freshStash(1, 'pc')!;
  const two = pane.freshStash(2, 'pc')!;
  pane.closeTab(pane.state().tabs.find((t) => t.fresh === 1)!.id);
  await settle();
  await pane.close();
  assert.deepEqual(forgotten(), [idOf(one)]);
  assert.ok(!forgotten().includes(idOf(two)), '開いていたブラウザは次に並びから開き直す');
  pane.forgetClosed();
  assert.deepEqual(forgotten(), [idOf(one)]);
});

test('名前の無いブラウザ: ⌘⇧T で開き直す番号がもう別のブラウザに使われていれば、次の番号で前の置き場から開く', async () => {
  const { pane, args } = setupKept();
  await pane.open(args('admin'));
  await pane.openFresh(args(''));
  const stash = pane.freshStash(1, 'pc')!;
  pane.closeTab(pane.state().tabs.find((t) => t.fresh === 1)!.id);
  await settle();
  await pane.openFresh(args(''));
  const taken = pane.state().tabs.find((t) => t.fresh)!.fresh!;
  const other = pane.freshStash(taken, 'pc');
  await pane.reopenClosed();
  const reopened = pane.everyHost().find((h) => h.stash === stash);
  assert.ok(reopened, '前の置き場で開く');
  assert.notEqual(reopened.identity?.fresh, taken);
  assert.equal(pane.freshStash(taken, 'pc'), other, '使っていたブラウザはそのまま');
});

test('新しいアカウントに名前を付けたら、台帳から外す', async () => {
  const { pane, log, args } = setupKept();
  await pane.open(args('admin'));
  await pane.openFresh(args(''));
  assert.equal(await pane.saveAs('/p|new-1@pc', 'member', '/s/member.json'), true);
  assert.ok(log.some((l) => l.startsWith('forgetKept:f-')));
});

test('AI の仕事の後片付けで閉じた新しいアカウントは、置き場ごと消して閉じる', async () => {
  const { pane, log, args } = setupKept();
  await pane.open(args('admin'));
  await pane.openAi({ ...args(''), fresh: 5 }, { id: 'job', row: 'job' } as never);
  await pane.endAi('job');
  assert.ok(log.some((l) => l.startsWith('close:')), '閉じる');
});

test('CLI が立てたタブは、セッションが無ければ最初のタブ・あれば新しいタブに作るときからグループを付ける。解くとタブは残る', async () => {
  const { pane, args } = setup();
  await pane.openTab(args('admin'), 'cli');
  await pane.openTab(args('admin'));
  await pane.openTab(args('admin'), 'cli');
  assert.deepEqual(pane.state().tabs.map((t) => t.aiGroup ?? '-'), ['cli', '-', 'cli']);
  pane.ungroup('cli');
  assert.deepEqual(pane.state().tabs.map((t) => t.aiGroup ?? '-'), ['-', '-', '-']);
});

test('グループを節を指して解くと、その節だけ解く。指さなければ全部の節', async () => {
  const { pane, args } = setup();
  await pane.openTab(args('admin'), 'cli');
  await pane.openTab(args('member'), 'cli');
  pane.ungroup('cli', '/p|member@pc');
  assert.deepEqual(pane.state().tabs.map((t) => `${t.account}:${t.aiGroup ?? '-'}`), ['admin:cli', 'member:-']);
  pane.ungroup('cli');
  assert.deepEqual(pane.state().tabs.map((t) => `${t.account}:${t.aiGroup ?? '-'}`), ['admin:-', 'member:-']);
});

test('共通のログインを入れないのはレビューのセッションだけ（＋ の新しいアカウント・開き直しは入れる。開き直したレビューも入れない）', async () => {
  const { pane, args } = setupKept();
  const isolatedOf = (fresh: number) => pane.everyHost().find((h) => h.openArgs?.fresh === fresh)?.openArgs?.isolated;
  await pane.open(args('admin'));
  await pane.openFresh(args(''));
  assert.ok(!isolatedOf(1));
  // 閉じたブラウザを ⌘⇧T で開き直す: 共通のログインはそのまま入る
  pane.closeTab(pane.state().tabs.find((t) => t.fresh === 1)!.id);
  await new Promise((r) => setTimeout(r, 0));
  await pane.reopenClosed();
  assert.ok(!isolatedOf(1));
  const { fresh } = await pane.openReviewSession(args(''));
  assert.equal(isolatedOf(fresh), true);
  // 同じ番号で開き直しても（PR の確認の画面から）入れない
  await pane.open({ ...args(''), fresh });
  assert.equal(isolatedOf(fresh), true);
});

test('PR 用のタブ: 同じ PR・実行先・アカウントならそのタブへ移るだけ（増やさない）。別の PR は新しいタブ。確認を付け替えられる', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  const mark = (pr: number): ReviewTabMark => ({ key: JSON.stringify(['/p', `https://github.com/o/r/pull/${pr}`, '', 'admin']), url: `https://github.com/o/r/pull/${pr}`, label: `#${pr}` });
  assert.equal(await pane.openReviewTab(args('admin'), mark(1)), true);
  const first = pane.state().tabs.find((t) => t.active)!;
  assert.equal(first.review?.label, '#1');
  assert.equal(pane.state().tabs.length, 2);
  await pane.openReviewTab(args('admin'), mark(2));
  assert.equal(pane.state().tabs.length, 3);
  pane.activateTab(pane.state().tabs[0].id);
  // 同じ PR をもう一度選ぶ: 新しいタブを作らず、ページも動かさない
  assert.equal(await pane.openReviewTab(args('admin'), mark(1)), false);
  assert.equal(pane.state().tabs.length, 3);
  assert.equal(pane.state().tabs.find((t) => t.active)?.id, first.id);
  assert.equal(pane.reviewTab(mark(2).key), pane.state().tabs[2].id);
  pane.markTab(first.id, { ...mark(1), run: 'run-1' });
  assert.equal(pane.state().tabs.find((t) => t.id === first.id)?.review?.run, 'run-1');
});

test('自動の確認のタブ: 終わったら閉じて増えない。人が前に出したものは残り、放置で閉じる。人が開いた確認のタブは残す', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  const human = pane.state().tabs[0].id;
  const mark = (pr: number): ReviewTabMark => ({ key: String(pr), url: `https://github.com/o/r/pull/${pr}`, label: `#${pr}` });
  const auto = async (pr: number) => {
    await pane.openReviewTab(args('admin'), mark(pr));
    const id = pane.reviewTab(String(pr))!;
    pane.activateTab(human);
    pane.beginAutoReview(id);
    return id;
  };
  for (let pr = 1; pr <= 30; pr++) assert.equal(pane.endAutoReview(await auto(pr)), true);
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [human]);

  const byHand = (await pane.openReviewTab(args('admin'), mark(100)), pane.reviewTab('100')!);
  assert.equal(pane.endAutoReview(byHand), false, '人が開いた確認のタブは閉じない');
  const seen = await auto(101);
  (pane.hostOfTab(seen) as unknown as { see(id: string): void }).see(seen);
  const later = Date.now() + 1000 * 60 * 60 * 1000;
  assert.deepEqual(pane.releaseIdleTabs(DEFAULT_TAB_IDLE_HOURS, later), [], '確認が動いている間は放置でも閉じない');
  assert.equal(pane.endAutoReview(seen), false, '人が見たタブは残す');
  assert.deepEqual(pane.releaseIdleTabs(DEFAULT_TAB_IDLE_HOURS, later), [seen]);
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [human, byHand]);
});

test('確認の AI が足したタブ: 同じブラウザに裏で開き、終わったらそのタブだけ閉じる。人が前に出したものは残す（#1797）', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  const first = pane.state().tabs[0].id;
  const extra = pane.reviewTabBeside(first, 'http://x/doc')!;
  assert.equal(pane.activeTabId, first, '人の見ているタブは替わらない');
  assert.equal(pane.hostOfTab(extra), pane.hostOfTab(first), '同じログインのブラウザ');
  assert.equal(pane.endAutoReview(extra), true);
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [first]);
  const seen = pane.reviewTabBeside(first, 'http://x/doc')!;
  (pane.hostOfTab(seen) as unknown as { see(id: string): void }).see(seen);
  assert.equal(pane.endAutoReview(seen), false, '人が前に出したタブは閉じない');
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [first, seen]);
  assert.equal(pane.reviewTabBeside('gone', 'http://x/'), null);
});

test('タブを id で引くと、見えていないセッションのタブでもそのタブの状態が返り、閉じたら null（PR の AI 確認 #733）', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  const [a1] = pane.state().tabs.map((t) => t.id);
  // 人が別のアカウントのタブを開いて見ている（admin のセッションは隠れる）
  await pane.openTab(args('member'));
  const m1 = pane.state().tabs.find((t) => t.active)?.id;
  assert.notEqual(m1, a1);
  assert.notEqual(pane.hostOfTab(a1), pane.host);
  assert.equal(pane.tabState(a1)?.account, 'admin');
  assert.equal(pane.state().account, 'member');
  pane.closeTab(a1);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(pane.tabState(a1), null);
  assert.equal(pane.hostOfTab(a1), null);
});

test('再起動（#1513）: 見ていないテスト先の並びを書き出せて、裏で開き直すと見せずに 1 列に戻る。替えたら前に出ていたセッションを前に', async () => {
  const { pane, log, args } = setup();
  const at = (root: string, account: string, url?: string): BrowserOpenArgs => ({ ...args(account), projectRoot: root, ...(url ? { url } : {}) });
  pane.switchProject(null, '/p1');
  await pane.open(at('/p1', 'admin', 'http://x/a'));
  pane.switchProject('/p1', '/p2');
  await pane.open(at('/p2', 'admin', 'http://x/b'));
  await pane.open(at('/p2', 'viewer', 'http://x/c'));
  pane.switchProject('/p2', '/p1');
  // 見ているのは p1。ほかのテスト先は p2 だけで、その並びは p2 のセッションだけ（p1・共通を混ぜない）
  assert.deepEqual(pane.otherRoots(), ['/p2']);
  const p2 = pane.layoutOfRoot('/p2');
  assert.deepEqual(p2?.sessions.map((s) => s.account), ['admin', 'viewer']);
  assert.equal(p2?.active, 'viewer@pc');
  assert.deepEqual(pane.layout()?.sessions.map((s) => s.account), ['admin']);

  // 起動し直した: p1 を戻したあと、p2 を裏で開き直す
  const next = setup();
  next.pane.switchProject(null, '/p1');
  await next.pane.open(at('/p1', 'admin', 'http://x/a'));
  const layout = { sessions: [{ account: 'admin', device: 'pc', tabs: ['http://x/b', 'http://x/b2'], active: 1 }, { account: 'viewer', device: 'pc', tabs: ['http://x/c'], active: 0 }], active: 'viewer@pc' };
  next.log.length = 0;
  assert.equal(await next.pane.restoreParked('/p2', layout, (s) => (s.account === 'gone' ? null : at('/p2', s.account, s.url))), true);
  const tabs = next.pane.state().tabs;
  assert.deepEqual(tabs.map((t) => [t.root, t.account, t.url]), [['/p1', 'admin', 'http://x/a'], ['/p2', 'admin', 'http://x/b'], ['/p2', 'admin', 'http://x/b2'], ['/p2', 'viewer', 'http://x/c']]);
  // 前に出ているのは p1 のまま。裏で開いたものは見せない
  assert.equal(tabs.find((t) => t.active)?.root, '/p1');
  assert.ok(next.log.includes('visible:undefined:false'));
  assert.ok(!next.log.some((l) => /^visible:(admin|viewer):true$/.test(l)));
  // もう一度頼まれても二重に開かない
  assert.equal(await next.pane.restoreParked('/p2', layout, (s) => at('/p2', s.account, s.url)), false);
  assert.equal(next.pane.state().tabs.length, 4);
  // p2 へ替えると、前に出ていた viewer を前に
  assert.equal(next.pane.switchProject('/p1', '/p2'), true);
  assert.equal(next.pane.state().tabs.find((t) => t.active)?.account, 'viewer');
});

test('再起動（#1513）: 裏で開き直している間にそのテスト先へ替えても、残りのセッションも戻す（次の起動にも並びが残る）', async () => {
  const { pane, args } = setup();
  const at = (root: string, account: string): BrowserOpenArgs => ({ ...args(account), projectRoot: root });
  pane.switchProject(null, '/p1');
  await pane.open(at('/p1', 'admin'));
  const layout = { sessions: [{ account: 'admin', device: 'pc', tabs: ['http://x/b'], active: 0 }, { account: 'viewer', device: 'pc', tabs: ['http://x/c'], active: 0 }], active: 'admin@pc' };
  await pane.restoreParked('/p2', layout, (s) => {
    if (s.account === 'viewer') pane.switchProject('/p1', '/p2');
    return at('/p2', s.account);
  });
  assert.deepEqual(pane.state().tabs.filter((t) => t.root === '/p2').map((t) => t.account), ['admin', 'viewer']);
  assert.deepEqual(pane.layout()?.sessions.map((s) => s.account), ['admin', 'viewer']);
});

test('再起動（#1513）: 裏で開き直している間に全部閉じたら、残りは開かない', async () => {
  const { pane, args } = setup();
  const at = (root: string, account: string): BrowserOpenArgs => ({ ...args(account), projectRoot: root });
  pane.switchProject(null, '/p1');
  await pane.open(at('/p1', 'admin'));
  const before = pane.closedTimes;
  const layout = { sessions: [{ account: 'admin', device: 'pc', tabs: ['http://x/b'], active: 0 }, { account: 'viewer', device: 'pc', tabs: ['http://x/c'], active: 0 }], active: 'admin@pc' };
  let closing: Promise<void> | null = null;
  await pane.restoreParked('/p2', layout, (s) => {
    if (s.account === 'viewer') closing = pane.close({ forget: true });
    return at('/p2', s.account);
  });
  await closing;
  assert.equal(pane.closedTimes, before + 1);
  assert.deepEqual(pane.state().tabs.filter((t) => t.root === '/p2'), []);
});

test('再起動（#1513）: 起動したてでいまのテスト先を覚えてから裏で開き直すと、いまのテスト先の並びにほかのテスト先のタブを混ぜない', async () => {
  const { pane, args } = setup();
  const at = (root: string, account: string): BrowserOpenArgs => ({ ...args(account), projectRoot: root });
  // 起動したては switchProject が来ていない（前の並びから開く）
  await pane.open(at('/p1', 'admin'));
  pane.adoptRoot('/p1');
  await pane.restoreParked('/p2', { sessions: [{ account: 'admin', device: 'pc', tabs: ['http://x/b'], active: 0 }], active: 'admin@pc' }, (s) => at('/p2', s.account));
  assert.deepEqual(pane.layout()?.sessions.map((s) => s.tabs), [[pane.state().tabs[0].url]]);
  assert.deepEqual(pane.otherRoots(), ['/p2']);
  // もう覚えていれば替えない
  pane.adoptRoot('/p9');
  assert.equal(pane.root, '/p1');
});

test('再起動（#1513）: 裏で開き直している間にそのテスト先だけ閉じたら（#1555）、そのテスト先の残りは開かない。ほかのテスト先は戻す', async () => {
  const { pane, args } = setup();
  const at = (root: string, account: string): BrowserOpenArgs => ({ ...args(account), projectRoot: root });
  pane.switchProject(null, '/p1');
  await pane.open(at('/p1', 'admin'));
  const layout = { sessions: [{ account: 'admin', device: 'pc', tabs: ['http://x/b'], active: 0 }, { account: 'viewer', device: 'pc', tabs: ['http://x/c'], active: 0 }, { account: 'member', device: 'pc', tabs: ['http://x/d'], active: 0 }], active: 'admin@pc' };
  let closing: Promise<unknown> | null = null;
  await pane.restoreParked('/p2', layout, (s) => {
    if (s.account === 'viewer') closing = pane.closeRoot('/p2');
    return at('/p2', s.account);
  });
  await closing;
  assert.deepEqual(pane.openRoots(), ['/p1']);
  assert.deepEqual(pane.otherRoots(), []);
  await pane.restoreParked('/p3', layout, (s) => at('/p3', s.account));
  assert.equal(pane.state().tabs.filter((t) => t.root === '/p3').length, 3);
});

test('テスト先を 1 つだけ閉じる（#1555）: ほかのテスト先と共通のセッションは残り、新しいアカウントの置き場も消さない', async () => {
  const { pane, log, args } = setup();
  const at = (root: string, account: string): BrowserOpenArgs => ({ ...args(account), projectRoot: root });
  pane.switchProject(null, '/p1');
  await pane.open({ ...args('common'), common: true });
  await pane.open(at('/p1', 'admin'));
  await pane.open({ ...at('/p1', 'default'), fresh: 1, stash: '/tmp/s1' });
  pane.switchProject('/p1', '/p2');
  await pane.open(at('/p2', 'admin'));
  assert.deepEqual(pane.openRoots(), ['/p1', '/p2']);
  await pane.closeRoot('/p1');
  assert.deepEqual(pane.openRoots(), ['/p2']);
  assert.deepEqual(pane.state().tabs.map((x) => x.root ?? 'common'), ['common', '/p2']);
  assert.equal(pane.state().tabs.find((x) => x.active)?.root, '/p2');
  assert.ok(!log.some((l) => l.includes(':forget:')));
});

test('テスト先を閉じて開いているブラウザが無くなったら、画面に開き直させない（#1555）', async () => {
  const { pane, args } = setup();
  pane.switchProject(null, '/p1');
  await pane.open({ ...args('admin'), projectRoot: '/p1' });
  pane.switchProject('/p1', '/p2');
  await pane.closeRoot('/p1');
  assert.equal(pane.state().closed, true);
});

const borrowed = (args: (a: string) => BrowserOpenArgs, account: string) => ({ ...args(account), storagePath: '', login: { account, storagePath: `/s/${account}.json` } });
const quick = { sleep: async () => {} };

test('ログイン情報を借りた新しいブラウザ: 見えているブラウザは替えず、同じアカウントでいくつでも別々に開ける（#1705）', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  const human = pane.state().tabs[0].id;
  const one = await pane.openLoggedIn(borrowed(args, 'admin'), { wait: quick });
  const two = await pane.openLoggedIn(borrowed(args, 'admin'), { wait: quick });
  assert.ok(one && two);
  assert.equal(pane.activeTabId, human);
  const [a, b] = [one, two].map((x) => pane.state().tabs.find((t) => t.id === x.tabId));
  assert.equal(a?.account, 'admin');
  assert.equal(a?.login, true);
  assert.ok(a?.fresh && b?.fresh && a.fresh !== b.fresh);
  // 閉じて開き直しても、選んだログイン情報のまま
  assert.deepEqual(pane.layout()?.sessions.map((s) => s.login), [undefined, true, true]);
});

test('ログイン情報を借りた新しいブラウザ: ログインできなければブラウザごと閉じて null（呼ぶ側はアカウントのブラウザを使う）', async () => {
  const { pane, args, log } = setup();
  await pane.open(args('admin'));
  assert.equal(await pane.openLoggedIn(borrowed(args, 'member'), { loginUrl: 'http://x/login', wait: quick }), null);
  assert.equal(pane.state().tabs.length, 1);
  assert.ok(log.includes('go:http://x/login'), '最初のページでログインを求められなければ、ログイン画面を開いてみる');
});

test('自動の確認が終わったら、そのために開いた新しいブラウザごと閉じる', async () => {
  const { pane, args } = setup();
  await pane.open(args('admin'));
  const human = pane.state().tabs[0].id;
  const opened = await pane.openLoggedIn(borrowed(args, 'admin'), { wait: quick });
  pane.beginAutoReview(opened!.tabId);
  assert.equal(pane.endAutoReview(opened!.tabId), true);
  assert.deepEqual(pane.state().tabs.map((t) => t.id), [human]);
});
