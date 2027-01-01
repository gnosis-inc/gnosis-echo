import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppPageLink, AppPageTab } from './app-page.ts';
import type { AppPage } from './app-mirror.ts';

/** CDP の相手の代わり。送られた命令を控え、決めた返事をする */
class FakeSocket extends EventTarget {
  static all: FakeSocket[] = [];
  static silent = new Set<string>();
  sent: { method: string; params: Record<string, unknown> }[] = [];
  worlds = 0;
  constructor() {
    super();
    FakeSocket.all.push(this);
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }
  event(method: string, params: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method, params }) }));
  }
  send(raw: string): void {
    const m = JSON.parse(raw) as { id: number; method: string; params: Record<string, unknown> };
    this.sent.push(m);
    if (FakeSocket.silent.has(m.method)) return;
    const reply = (result: unknown) => queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id: m.id, result }) })));
    if (m.method === 'Page.getFrameTree') return reply({ frameTree: { frame: { id: 'main', url: 'file:///app/index.html' } } });
    if (m.method === 'Page.createIsolatedWorld') return reply({ executionContextId: ++this.worlds });
    const code = String(m.params.expression ?? '');
    if (code === 'document.title') return reply({ result: { value: 'メモ' } });
    if (code.includes('__echoOutline(')) return reply({ result: { value: '- button "追加"' } });
    if (code.includes('getBoundingClientRect') && code.includes('covered')) return reply({ result: { value: { x: 40, y: 12, covered: false, disabled: false } } });
    reply({});
  }
  close(): void {
    this.dispatchEvent(new Event('close'));
  }
}

const page = (id: string): AppPage => ({ id, title: '', url: '', ws: `ws://127.0.0.1/${id}` });

async function withFake(fn: () => Promise<void>): Promise<void> {
  const real = globalThis.WebSocket;
  FakeSocket.all = [];
  FakeSocket.silent = new Set();
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  try {
    await fn();
  } finally {
    globalThis.WebSocket = real;
  }
}

test('映しているアプリを読み、名前で指した要素の真ん中を本物の入力で押す。文書が替わったら道具を入れ直す', () =>
  withFake(async () => {
    const tab = await AppPageTab.connect(page('a'));
    assert.deepEqual(await tab.read(), { url: 'app:index.html', title: 'メモ', outline: '- button "追加"' });
    const s = FakeSocket.all[0];
    assert.deepEqual(await tab.act({ action: 'click', role: 'button', name: '追加', describe: '追加を押す' } as never, () => false), { ok: true });
    const mouse = s.sent.filter((m) => m.method === 'Input.dispatchMouseEvent').map((m) => [m.params.type, m.params.x, m.params.y]);
    assert.deepEqual(mouse, [['mouseMoved', 40, 12], ['mousePressed', 40, 12], ['mouseReleased', 40, 12]]);
    assert.equal(s.worlds, 1);
    s.event('Page.frameNavigated', { frame: { id: 'main', url: 'file:///app/next.html' } });
    await tab.read();
    assert.equal(s.worlds, 2);
    tab.close();
  }));

test('アプリに無い手は起こさず、応えないアプリは待ち続けない', () =>
  withFake(async () => {
    const tab = await AppPageTab.connect(page('a'), 50);
    const goto = await tab.act({ action: 'goto', path: '/', describe: '開く' } as never, () => false);
    assert.equal(goto.ok, false);
    FakeSocket.silent.add('Input.dispatchMouseEvent');
    const stuck = await tab.act({ action: 'click', text: '消す', describe: '消す' } as never, () => false);
    assert.match(stuck.ok ? '' : stuck.reason, /応えませんでした/);
    tab.close();
    await assert.rejects(tab.read(), /閉じました/);
  }));

test('読んだ後に窓が替わったら、読み直すまで押さず、写しも渡さない', () =>
  withFake(async () => {
    let now = page('a');
    const link = new AppPageLink(async () => now);
    const click = { action: 'click', text: '消す', describe: '消す' } as never;
    await link.read();
    now = page('b');
    const r = await link.act(click, () => false);
    assert.match(r.ok ? '' : r.reason, /替わりました/);
    assert.equal(await link.shot(), null);
    assert.equal(FakeSocket.all.some((s) => s.sent.some((m) => m.method === 'Input.dispatchMouseEvent')), false);
    await link.read();
    assert.deepEqual(await link.act(click, () => false), { ok: true });
    link.close();
  }));

test('窓が替わったらつなぎ直し、閉じていれば null', () =>
  withFake(async () => {
    let now: AppPage | null = page('a');
    const link = new AppPageLink(async () => now);
    const a = await link.current();
    assert.equal(await link.current(), a);
    now = page('b');
    assert.equal((await link.current())?.id, 'b');
    assert.equal(a?.isDestroyed(), true);
    now = null;
    assert.equal(await link.current(), null);
  }));
