// BrowserHost の表示制御を、Electron のウィンドウを開かずに確かめる。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(fileURLToPath(new URL('./.host-test-', import.meta.url)));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
await build({
  entryPoints: [fileURLToPath(new URL('./browser-host.ts', import.meta.url))],
  outfile: path.join(dir, 'host.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'electron', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = {};' }));
  } }],
});
const { BrowserHost } = require(path.join(dir, 'host.cjs'));

function setup() {
  const tab = (id: string) => ({
    id, view: {
      visible: false, bounds: { x: 0, y: 0, width: 1280, height: 800 },
      setVisible(v: boolean) { this.visible = v; },
      setBounds(r: { x: number; y: number; width: number; height: number }) { this.bounds = r; },
    },
  });
  const a = tab('a');
  const b = tab('b');
  const host = new BrowserHost({ win: () => ({}) });
  host.tabs = [a, b];
  host.activeId = a.id;
  return { host, a, b };
}
const rect = { x: 250, y: 100, width: 700, height: 500 };

test('ログイン画面: 枠が届くまでは隠す。正→0→正でページサイズを保ち、選んだタブだけ復帰する', () => {
  const { host, a, b } = setup();
  host.tabs[0].ai = { seen: false };
  host.setVisible(true);
  assert.equal(a.view.visible, false, '代わりの1280×800の枠でechoを覆わない');
  assert.equal(host.tabs[0].ai.seen, false, '未表示のAIタブは閲覧済みにしない');
  host.setBounds(rect);
  assert.equal(a.view.visible, true);
  assert.equal(host.tabs[0].ai.seen, true);
  assert.equal(b.view.visible, false);
  host.setBounds({ ...rect, width: 0 });
  assert.equal(a.view.visible, false);
  assert.deepEqual(a.view.bounds, rect, '裏の操作に使うページサイズは保つ');
  host.activeId = b.id;
  host.setVisible(true);
  assert.equal(b.view.visible, false);
  host.setBounds(rect);
  assert.equal(a.view.visible, false);
  assert.equal(b.view.visible, true);
  host.setVisible(false);
  host.setBounds({ ...rect, height: 600 });
  assert.equal(b.view.visible, false, '非表示の指示は枠の変更で戻さない');
});

test('枠の復帰でも、パスキーQR・パスワード保存の確認中はページを隠す', () => {
  const { host, a, b } = setup();
  for (const modal of ['prompt', 'savePromptAt']) {
    host[modal] = { tab: a };
    host.setBounds(rect);
    assert.equal(a.view.visible, false);
    host[modal] = null;
    host.setBounds(rect);
    assert.equal(a.view.visible, true);
    assert.equal(b.view.visible, false);
  }
});

test('ログイン待ちで同じセッションを開き直しても、ペインの非表示指示を上書きしない', async () => {
  const { host, a } = setup();
  host.setBounds(rect);
  host.setVisible(false);
  const args = { projectRoot: '/project', projectKey: 'project', account: 'admin', device: 'pc', baseUrl: 'https://example.test', storagePath: '/session.json' };
  host.args = args;
  host.emit = () => {};
  await host.open(args);
  assert.equal(a.view.visible, false);
});

test('echo の窓が消えたあとに最後のタブが壊れても、開き直さず例外を出さない (#1102)', () => {
  const args = { projectRoot: '/project', projectKey: 'project', account: 'admin', device: 'pc', baseUrl: 'https://example.test', storagePath: '/session.json' };
  for (const win of [null, { isDestroyed: () => true }]) {
    const { host, a, b } = setup();
    host.deps = { win: () => win };
    host.args = args;
    host.ses = {};
    host.emit = () => {};
    host.destroyView = () => {};
    let reopened = 0;
    host.addTab = () => { reopened += 1; };
    host.closeTab(a.id);
    assert.doesNotThrow(() => host.closeTab(b.id));
    assert.equal(reopened, 0, '窓が無いので開き直さない');
    assert.equal(host.tabs.length, 0);
  }
});

test('echo の窓があれば、最後のタブを閉じたら対象の URL で開き直す', () => {
  const { host, a, b } = setup();
  host.args = { projectRoot: '/project', projectKey: 'project', account: 'admin', device: 'pc', baseUrl: 'https://example.test', storagePath: '/session.json' };
  host.ses = {};
  host.emit = () => {};
  host.destroyView = () => {};
  const opened: string[] = [];
  host.addTab = (url: string) => { opened.push(url); };
  host.closeTab(a.id);
  host.closeTab(b.id);
  assert.deepEqual(opened, ['https://example.test']);
});

test('Cookie とキャッシュを消して再読み込み: このホストに送られる Cookie とこの origin の保存データだけ消して読み直す（#1246）', async () => {
  const { host, a } = setup();
  const cookies = [
    { name: 'sid', domain: 'app.example.test', hostOnly: true, path: '/', secure: true },
    { name: 'shared', domain: '.example.test', hostOnly: false, path: '/', secure: true },
    { name: 'other', domain: 'api.example.test', hostOnly: true, path: '/', secure: true },
    { name: 'else', domain: '.another.test', hostOnly: false, path: '/x', secure: false },
  ];
  const removed: string[] = [];
  const calls: string[] = [];
  host.ses = {
    cookies: { get: async () => cookies, remove: async (url: string, name: string) => { removed.push(`${url} ${name}`); } },
    clearStorageData: async (o: { origin: string; storages: string[] }) => { calls.push(`storage ${o.origin} ${o.storages.includes('localstorage')}`); },
    clearCache: async () => { calls.push('cache'); },
  };
  let page = 'https://app.example.test/home';
  Object.assign(a.view, { webContents: { isDestroyed: () => false, getURL: () => page, reloadIgnoringCache: () => calls.push('reload') } });
  await host.clearSiteAndReload();
  assert.deepEqual(removed, ['https://app.example.test/ sid', 'https://example.test/ shared']);
  assert.deepEqual(calls, ['storage https://app.example.test true', 'cache', 'reload']);
  assert.equal(host.tabs[0].pendingHow, 'reload');

  // http(s) 以外のページでは何もしない
  calls.length = 0;
  page = 'about:blank';
  await host.clearSiteAndReload();
  assert.deepEqual(calls, []);
});

test('保存したパスワードの値が消えていたら、ログイン画面で何も入れず、わけを状態に出す', async () => {
  const core = require('@gnosis-echo/core');
  core.useMemoryKeyring();
  const sp = path.join(dir, 'admin.json');
  const site = 'https://app.example.test';
  core.saveLogin(sp, { origin: site, loginUrl: `${site}/`, username: 'a@example.test', password: 'pw-1' });
  core.useMemoryKeyring(); // 空の置き場に替える（印のファイルだけが残る）
  const { host, a } = setup();
  const ran: string[] = [];
  Object.assign(a.view, {
    webContents: {
      isDestroyed: () => false, isLoading: () => false, getURL: () => `${site}/`,
      executeJavaScriptInIsolatedWorld: async (_w: number, [{ code }]: Array<{ code: string }>) => {
        ran.push(code);
        return { pw: true, pwHidden: true, pwEmpty: true, signup: false, user: false, userWeak: true, code: false };
      },
    },
  });
  host.deps = { win: () => ({}), log: () => {} };
  host.args = { projectRoot: dir, projectKey: 'project', account: 'admin', device: 'pc', baseUrl: site, storagePath: sp };
  const lost: unknown[] = [];
  host.emit = () => { lost.push([host.autoLogin, host.loginLost]); };
  await host.maybeAutoLogin();
  assert.deepEqual(lost.at(-1), ['failed', true]);
  assert.equal(ran.some((c) => c.includes('__echoLoginFill')), false);
});
