import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { Device, RunnerCommand, RunnerEvent } from '@gnosis-echo/core';
import { t } from '../i18n';

/**
 * echo のタブ（アプリの中のブラウザ）を Playwright で操作する（--attach）。
 *
 * タブを作るのも Cookie を持つのもアプリ（main）。ランナーは CDP の言葉をそのまま標準入出力で main とやり取りし、
 * main がそのタブ（と、そのタブが開いた別窓）だけに届ける（main の cdp-relay）。Playwright は ws でしか
 * CDP をしゃべらないので、このプロセスの中に 127.0.0.1・使い捨ての鍵つきの小さな口を開けて、そこにつながせる。
 * 口はこのプロセスの間だけで、見えるのは main が許したタブだけ（echo の画面や他のタブは見えない）。
 *
 * つないだ先のコンテキストは 1 つで、新しいコンテキストは作れない（storageState・baseURL・端末の大きさは
 * アプリのセッション・タブが持つ）。相対の goto は contextBase で対象の URL に足す。
 */

type WsSocket = { readyState: number; send: (data: string) => void; on: (ev: string, fn: (...a: unknown[]) => void) => void; close: () => void };
type WsServerCtor = new (opts: { server: http.Server; path: string }) => { on: (ev: 'connection', fn: (ws: WsSocket) => void) => void; close: () => void };

/** Playwright が中に持っている ws（依存を増やさない） */
function wsServer(): WsServerCtor {
  const require = createRequire(__filename);
  const playwrightDir = require.resolve('playwright/package.json');
  const core = createRequire(playwrightDir).resolve('playwright-core/lib/utilsBundle');
  return (require(core) as { wsServer: WsServerCtor }).wsServer;
}

export type EchoTab = { browser: Browser; context: BrowserContext; page: Page };

export async function attachEchoTab(opts: {
  emit: (event: RunnerEvent) => void;
  onCommand: (handler: (cmd: RunnerCommand) => void) => void;
  timeoutMs?: number;
  /**
   * テストの実行: このアカウント×端末のタブをアプリに頼んでからつなぐ（tab:open → tab:ready）。
   * ブラウザごとに channel を分け、CDP の言葉にも付ける（1 つのランナーが何枚もつなぐ）
   */
  request?: { channel: string; account: string; device: Device };
}): Promise<EchoTab> {
  const channel = opts.request?.channel;
  try {
    return await connect(opts);
  } catch (e) {
    // 頼んだタブは要らない（アプリが借りていれば返す）。開き直すときは別の channel で頼む
    if (channel) opts.emit({ type: 'tab:close', channel });
    throw e;
  }
}

/** 新しいブラウザでログインしているという知らせが途切れてから諦めるまで */
const LOGIN_WAIT_MS = 60_000;

async function connect(opts: Parameters<typeof attachEchoTab>[0]): Promise<EchoTab> {
  const channel = opts.request?.channel;
  if (opts.request) {
    const { channel: ch } = opts.request;
    const answer = new Promise<void>((resolve, reject) => {
      const late = () => reject(new Error(t('echo のタブが開きません')));
      let timer = setTimeout(late, opts.timeoutMs ?? 30_000);
      opts.onCommand((cmd) => {
        // 新しいブラウザでログインしている（認証コードの切り替わりや、同じアカウントの前のログインを待つこともある。待つ間は何度も届く）
        if (cmd.type === 'tab:waiting' && cmd.channel === ch) {
          clearTimeout(timer);
          timer = setTimeout(late, LOGIN_WAIT_MS);
          return;
        }
        if ((cmd.type !== 'tab:ready' && cmd.type !== 'tab:failed') || cmd.channel !== ch) return;
        clearTimeout(timer);
        if (cmd.type === 'tab:failed') return reject(new Error(cmd.error));
        if (cmd.note) opts.emit({ type: 'log', message: cmd.note });
        resolve();
      });
    });
    opts.emit({ type: 'tab:open', ...opts.request });
    await answer;
  }
  const token = crypto.randomBytes(16).toString('hex');
  const server = http.createServer((q, r) => {
    if (q.url === `/${token}/json/version` || q.url === `/${token}/json/version/`) {
      const { port } = server.address() as AddressInfo;
      r.setHeader('content-type', 'application/json');
      r.end(JSON.stringify({ Browser: 'gnosis-echo', 'Protocol-Version': '1.3', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/${token}/devtools/browser` }));
      return;
    }
    r.statusCode = 404;
    r.end();
  });
  const Wss = wsServer();
  const wss = new Wss({ server, path: `/${token}/devtools/browser` });
  let socket: WsSocket | null = null;
  wss.on('connection', (ws) => {
    // つなぐのは Playwright 1 本だけ
    if (socket) {
      ws.close();
      return;
    }
    socket = ws;
    ws.on('message', (raw) => opts.emit({ type: 'cdp:out', data: String(raw), ...(channel ? { channel } : {}) }));
    ws.on('close', () => {
      socket = null;
    });
  });
  opts.onCommand((cmd) => {
    if (cmd.type === 'cdp:in' && cmd.channel === channel && socket?.readyState === 1) socket.send(cmd.data);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}/${token}`, { timeout: opts.timeoutMs ?? 30_000 });
  browser.on('disconnected', () => {
    wss.close();
    server.close();
    if (channel) opts.emit({ type: 'tab:close', channel });
  });
  const context = browser.contexts()[0];
  // タブはつないだ時点で知らされているはずだが、念のため少し待つ
  const page = context?.pages()[0] ?? (await context?.waitForEvent('page', { timeout: 10_000 }).catch(() => undefined));
  if (!context || !page) {
    await browser.close().catch(() => undefined);
    throw new Error(t('echo のタブが見つかりません'));
  }
  return { browser, context, page };
}

/** コンテキストの baseURL の代わり（つないだ先のコンテキストには baseURL を付けられない） */
const bases = new WeakMap<BrowserContext, string>();
export function setContextBase(context: BrowserContext, baseUrl: string): void {
  bases.set(context, baseUrl);
}
/** 相対の行き先を対象の URL に足す（baseURL のあるコンテキストではそのまま） */
export function resolveGoto(page: Page, target: string): string {
  const base = bases.get(page.context());
  if (!base || /^[a-z][a-z0-9+.-]*:/i.test(target)) return target;
  return new URL(target, base).toString();
}
