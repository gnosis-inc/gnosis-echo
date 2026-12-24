// テスト先の接続（project.yaml の net。#1141）を、アプリのタブ・AI の探検・遷移図の探検と移し替えが通るかを、Electron を開かずに確かめる。
// 中継口（net-relays）と electron は差し替え、ランナーは起動せずに spawn に渡した環境変数を見る。
// 本物の WireGuard の相手まで通すのは packages/cli/test/run-net.test.mjs（CLI の run）と packages/core/test/net.test.mjs
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Project } from '@gnosis-echo/core';

const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(fileURLToPath(new URL('./.net-paths-test-', import.meta.url)));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

type Relay = { name: string; host: '127.0.0.1'; port: number; username: string; password: string; server: string };
const relay: Relay = { name: 'customer-vpn', host: '127.0.0.1', port: 4567, username: 'echo', password: 'pass-word', server: 'http://127.0.0.1:4567' };
const hooks: { relay: (name: string) => Promise<Relay>; proxies: Array<{ mode: string; proxyRules?: string }> } = {
  relay: async () => relay,
  proxies: [],
};
// 差し替えたモジュールが読む口（束ねたコードの外から中身を替える）
const g = globalThis as unknown as { __netHooks: typeof hooks; __electron: unknown };
g.__netHooks = hooks;
// どの名前・どの呼び方にも答える代役（セッションの webRequest・cookies などは使われるだけで、中身は見ない）
const anything = (): unknown =>
  new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : anything()),
    apply: () => anything(),
  });
const fakeSession = () =>
  new Proxy(
    {
      setProxy: async (config: { mode: string; proxyRules?: string }) => void hooks.proxies.push(config),
      getUserAgent: () => 'Mozilla/5.0',
      setUserAgent: () => undefined,
      cookies: { set: async () => undefined, get: async () => [], on: () => undefined },
    },
    { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : anything()) },
  );
g.__electron = {
  app: { getVersion: () => '0.0.0-test', getPath: () => dir, isPackaged: false, getAppPath: () => dir, on: () => undefined },
  session: { fromPartition: () => fakeSession() },
};

const stubs: Record<string, string> = {
  electron: 'module.exports = globalThis.__electron;',
  'net-relays': 'module.exports = { netRelay: (n) => globalThis.__netHooks.relay(n), netEnvFor: async (p) => { const n = p.readConfig().net; if (!n) return {}; const r = await globalThis.__netHooks.relay(n); return { GNOSIS_ECHO_NET_PROXY: JSON.stringify({ server: r.server, username: r.username, password: r.password }) }; }, installNetProxyLogin() {} };',
  'runner-path': "module.exports = { resolveRunnerEntry: () => 'runner.js', runnerEnv: () => ({}), resolvePlaywrightCli: () => null };",
};
await build({
  entryPoints: {
    host: fileURLToPath(new URL('./browser-host.ts', import.meta.url)),
    map: fileURLToPath(new URL('../map/map-controller.ts', import.meta.url)),
    explore: fileURLToPath(new URL('./explore-session.ts', import.meta.url)),
  },
  outdir: dir, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /^electron$|(^|\/)(net-relays|runner-path)(\.ts)?$/ }, (a) => ({ path: a.path.replace(/^.*\//, '').replace(/\.ts$/, ''), namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path] }));
  } }],
});
const { BrowserHost } = require(path.join(dir, 'host.cjs'));
const { MapController } = require(path.join(dir, 'map.cjs'));
const { ExploreSession } = require(path.join(dir, 'explore.cjs'));

/** spawn を差し替えて、ランナーに渡した環境変数を控える（起動はしない。すぐ失敗で閉じる） */
const childProcess = require('node:child_process') as typeof import('node:child_process');
const realSpawn = childProcess.spawn;
const spawned: Array<NodeJS.ProcessEnv> = [];
after(() => { (childProcess as { spawn: unknown }).spawn = realSpawn; });
(childProcess as { spawn: unknown }).spawn = (_cmd: string, _args: string[], opts: { env: NodeJS.ProcessEnv }) => {
  spawned.push(opts.env);
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: Object.assign(new EventEmitter(), { write: () => true, end: () => undefined }), kill: () => true, pid: 1 });
  setImmediate(() => child.emit('error', new Error('not started in this test')));
  return child;
};

function project(net?: string): Project {
  const root = fs.mkdtempSync(path.join(dir, 'p-'));
  const p = new Project(root);
  const baseUrl = 'http://site.echo-vpn.test/';
  p.writeConfig({ name: 'vpn', baseUrl, target: { kind: 'web', baseUrl }, browser: 'chromium', headed: false, viewport: { width: 1280, height: 800 }, devices: ['pc'], stepTimeoutMs: 1000, trackers: { hosts: [] }, accounts: [], references: [], ...(net ? { net } : {}) });
  return p;
}

const openArgs = (net?: string) => ({ projectRoot: dir, projectKey: 'k', baseUrl: 'http://site.echo-vpn.test/', account: 'default', device: 'pc', storagePath: '', ...(net ? { net } : {}) });

test('タブ: 接続を書いたテスト先のセッションは、通信を全部その中継口に通す（setProxy）', async () => {
  hooks.proxies = [];
  const host = new BrowserHost({ win: () => ({}), log: () => undefined });
  const { ses } = await host.initializeSessionNow(openArgs('customer-vpn'), relay);
  assert.ok(ses);
  assert.deepEqual(hooks.proxies, [{ mode: 'fixed_servers', proxyRules: relay.server }]);
  clearInterval(host.netTimer);
  // 接続を書いていないテスト先は何もしない
  hooks.proxies = [];
  await host.initializeSessionNow(openArgs(), null);
  assert.deepEqual(hooks.proxies, []);
});

test('タブ: 中継口を開けなければ、開いているセッションを閉じる前に理由を言って断る', async () => {
  hooks.relay = async (name) => { throw new Error(`接続「${name}」がこの PC にありません`); };
  try {
    const host = new BrowserHost({ win: () => ({}), log: () => undefined });
    const open = { id: 'a', view: { setVisible: () => undefined } };
    host.tabs = [open];
    host.args = { ...openArgs(), account: 'someone-else' };
    await assert.rejects(host.open(openArgs('customer-vpn')), /接続「customer-vpn」がこの PC にありません/);
    assert.deepEqual(host.tabs, [open], '今のタブは閉じていない');
  } finally {
    hooks.relay = async () => relay;
  }
});

test('遷移図: 移し替えと探検のランナーにも中継口を渡し、開けなければランナーを起動しない', async () => {
  const map = new MapController({});
  spawned.length = 0;
  await assert.rejects(map.importCases(project('customer-vpn'), {}));
  assert.equal(spawned.length, 1);
  assert.deepEqual(JSON.parse(String(spawned[0].GNOSIS_ECHO_NET_PROXY)), { server: relay.server, username: 'echo', password: 'pass-word' });

  // 接続を書いていないテスト先には渡さない
  spawned.length = 0;
  await assert.rejects(map.importCases(project(), {}));
  assert.equal(spawned[0].GNOSIS_ECHO_NET_PROXY, undefined);

  // 探検（遷移図の探検）も同じ。開けなければ起動せずに理由を返す
  hooks.relay = async (name) => { throw new Error(`接続「${name}」の相手から返事がありません`); };
  try {
    spawned.length = 0;
    const r = await map.runExplore(project('customer-vpn'), 'default', undefined, { depth: 1, budgetMs: 1000 });
    assert.match(String(r.error), /接続「customer-vpn」の相手から返事がありません/);
    assert.equal(spawned.length, 0, 'ランナーを起動していない');
    await assert.rejects(map.importCases(project('customer-vpn'), {}), /返事がありません/);
    assert.equal(spawned.length, 0);
  } finally {
    hooks.relay = async () => relay;
  }
});

test('AI の探検: 自前のブラウザのランナーに中継口を渡し、開けなければタブを借りずに理由を言って止まる', async () => {
  const borrowed: string[] = [];
  ExploreSession.echoTabs = async (o: { key: string }) => { borrowed.push(o.key); throw new Error('このテストではタブを貸さない'); };
  try {
    spawned.length = 0;
    // 中継口を渡す（ランナーは起こさないので、始まらずに失敗で返る）
    await assert.rejects(ExploreSession.start(project('customer-vpn'), {}));
    assert.equal(spawned.length, 1);
    assert.equal(JSON.parse(String(spawned[0].GNOSIS_ECHO_NET_PROXY)).server, relay.server);

    // 開けない: ランナーを起こさず、タブも借りずに理由を返す
    hooks.relay = async (name) => { throw new Error(`接続「${name}」がこの PC にありません`); };
    spawned.length = 0;
    await assert.rejects(ExploreSession.start(project('customer-vpn'), {}, { key: 'k', kind: 'explore', title: 't', account: 'default' }), /接続「customer-vpn」がこの PC にありません/);
    assert.equal(spawned.length, 0, 'ランナーを起動していない');
    assert.deepEqual(borrowed, [], 'タブを借りていない');
  } finally {
    hooks.relay = async () => relay;
    ExploreSession.echoTabs = null;
  }
});

test('タブを開いた後に「VPN 接続」を選び直す・外すと、開いているセッションに効く。開けなければ通常の道に出さずに止める', async () => {
  const logs: string[] = [];
  const host = new BrowserHost({ win: () => ({}), log: (m: string) => logs.push(m), emitState: () => undefined });
  const { ses } = await host.initializeSessionNow(openArgs(), null);
  host.ses = ses;
  host.args = openArgs();
  hooks.proxies = [];

  // 選ぶ: その中継口に通す
  await host.useNet('customer-vpn');
  assert.deepEqual(hooks.proxies.at(-1), { mode: 'fixed_servers', proxyRules: relay.server });
  // 同じなら何もしない
  await host.useNet('customer-vpn');
  assert.equal(hooks.proxies.length, 1);
  // 外す: OS の道に戻す
  await host.useNet(undefined);
  assert.deepEqual(hooks.proxies.at(-1), { mode: 'system' });

  // 開けない: 理由を言って断り、届かない中継口にする（黙って通常の道を通らない）
  hooks.relay = async (name) => { throw new Error(`接続「${name}」の相手から返事がありません`); };
  try {
    await assert.rejects(host.useNet('customer-vpn'), /返事がありません/);
    assert.deepEqual(hooks.proxies.at(-1), { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:9' });
    assert.ok(logs.some((l) => l.includes('customer-vpn')), '理由をログに出す');
  } finally {
    hooks.relay = async () => relay;
    clearInterval(host.netTimer);
  }
});

test('応答しない接続を選んですぐ通常の接続に戻すと、前の切り替えの遅れた結果で上書きしない。切り替え中の同じ接続は終わりを待つ', async () => {
  const host = new BrowserHost({ win: () => ({}), log: () => undefined, emitState: () => undefined });
  const { ses } = await host.initializeSessionNow(openArgs(), null);
  host.ses = ses;
  host.args = openArgs();
  hooks.proxies = [];
  let fail!: (e: Error) => void;
  hooks.relay = () => new Promise<Relay>((_resolve, reject) => { fail = reject; });
  try {
    const slow = host.useNet('customer-vpn');
    // 切り替え中の同じ接続は、終わるまで待ってから返る（テストに貸す前に通り道が決まる）
    let waited = false;
    const same = host.useNet('customer-vpn').then(() => { waited = true; }, () => { waited = true; });
    await new Promise((r) => setImmediate(r));
    assert.equal(waited, false, '切り替えの途中では返らない');
    // すぐ通常の接続に戻す
    await host.useNet(undefined);
    assert.deepEqual(hooks.proxies.at(-1), { mode: 'system' });
    // 前の切り替えが遅れて失敗しても、届かない中継口で上書きしない（理由も投げない）
    fail(new Error('返事がありません'));
    await slow;
    await same;
    assert.deepEqual(hooks.proxies.at(-1), { mode: 'system' }, '通常の接続のまま');
  } finally {
    hooks.relay = async () => relay;
    clearInterval(host.netTimer);
  }
});
