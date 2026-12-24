// `npm test -w @gnosis-echo/desktop`。ランナー（Playwright）と echo のタブのあいだの CDP の中継
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { CdpRelay, type RelayTab } from './cdp-relay.ts';
import { emulateTouch } from './device-emulation.ts';

/** 偽のタブ: デバッガーに来た命令を覚え、Target.attachToTarget には連番のセッションを返す */
function fakeTab(id: number, url: string) {
  const dbg = new EventEmitter() as EventEmitter & { calls: Array<[string, unknown, string | undefined]> };
  dbg.calls = [];
  let n = 0;
  const events = new EventEmitter();
  let destroyed = false;
  const tab = {
    // 破棄後の WebContents は native の property・method に触ると「Object has been destroyed」を投げる。
    // 実機では debugger で投げた（更新の入れ替え時の diagnostics/crash-log）。id も同じ扱いになりうるので同様に投げる
    get id() {
      if (destroyed) throw new TypeError('Object has been destroyed');
      return id;
    },
    getURL: () => url,
    getTitle: () => `title ${id}`,
    isDestroyed: () => destroyed,
    once: (ev: string, fn: () => void) => events.once(ev, fn),
    removeListener: (ev: string, fn: () => void) => events.removeListener(ev, fn),
    get debugger() {
      if (destroyed) throw new TypeError('Object has been destroyed');
      return dbg_;
    },
  } as unknown as RelayTab;
  const dbg_ = {
      isAttached: () => true,
      attach: () => undefined,
      on: (ev: string, fn: (...a: unknown[]) => void) => dbg.on(ev, fn),
      removeListener: (ev: string, fn: (...a: unknown[]) => void) => dbg.removeListener(ev, fn),
      sendCommand: async (method: string, params?: unknown, sessionId?: string) => {
        dbg.calls.push([method, params, sessionId]);
        if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: `FRAME${id}` } };
        if (method === 'Target.attachToTarget') return { sessionId: `S${id}-${++n}` };
        return { ok: method };
      },
  };
  return {
    tab,
    dbg,
    /** デバッガーの知らせ（from = セッション。空なら持ち主のセッション） */
    emit: (method: string, params: unknown, from?: string) => dbg.emit('message', {}, method, params, from),
    destroy: () => {
      destroyed = true;
      events.emit('destroyed');
    },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

function relay(closed: RelayTab[] = []) {
  const out: Array<Record<string, unknown>> = [];
  const r = new CdpRelay({ send: (d) => out.push(JSON.parse(d)), closeTab: (t) => closed.push(t) });
  return { r, out, closed };
}

test('自動で付ける: 許したタブだけを、本物の targetId と専用のセッションで知らせる', async () => {
  const a = fakeTab(1, 'http://x/a');
  const { r, out } = relay();
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true, flatten: true } }));
  await flush();
  await flush();
  // いまあるタブを知らせてから返事（connectOverCDP は返事の時点のページを持って戻る）
  assert.deepEqual(out.map((m) => m.method ?? `reply ${m.id}`), ['Target.attachedToTarget', 'reply 1']);
  const attached = out.find((m) => m.method === 'Target.attachedToTarget') as { params: { sessionId: string; targetInfo: { targetId: string; url: string } } };
  assert.equal(attached.params.targetInfo.targetId, 'FRAME1');
  assert.equal(attached.params.targetInfo.url, 'http://x/a');
  // 持ち主のセッションとは別に、自分に attach したセッション
  assert.equal(attached.params.sessionId, 'S1-1');
  assert.deepEqual(a.dbg.calls.find((c) => c[0] === 'Target.attachToTarget')?.[1], { targetId: 'FRAME1', flatten: true });
});

test('ページの命令はそのセッションに届け、返事を同じ id で返す。持ち主のセッションの知らせは流さない', async () => {
  const a = fakeTab(1, 'http://x/a');
  const { r, out } = relay();
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: {} }));
  await flush();
  await flush();
  out.length = 0;
  await r.receive(JSON.stringify({ id: 7, sessionId: 'S1-1', method: 'Runtime.evaluate', params: { expression: '1' } }));
  assert.deepEqual(a.dbg.calls.at(-1), ['Runtime.evaluate', { expression: '1' }, 'S1-1']);
  assert.deepEqual(out[0], { id: 7, sessionId: 'S1-1', result: { ok: 'Runtime.evaluate' } });
  a.emit('Network.requestWillBeSent', { requestId: 'host' });
  a.emit('Network.requestWillBeSent', { requestId: 'mine' }, 'S1-1');
  assert.deepEqual(out.slice(1), [{ method: 'Network.requestWillBeSent', params: { requestId: 'mine' }, sessionId: 'S1-1' }]);
});

test('iframe の子のセッションと、写しのために開いたセッションの知らせも流す', async () => {
  const a = fakeTab(1, 'http://x/a');
  const { r, out } = relay();
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: {} }));
  await flush();
  await flush();
  a.emit('Target.attachedToTarget', { sessionId: 'CHILD', targetInfo: { type: 'iframe' } }, 'S1-1');
  await r.receive(JSON.stringify({ id: 2, method: 'Target.attachToTarget', params: { targetId: 'FRAME1', flatten: true } }));
  const screencast = (out.find((m) => m.id === 2) as { result: { sessionId: string } }).result.sessionId;
  out.length = 0;
  a.emit('Page.frameNavigated', { x: 1 }, 'CHILD');
  a.emit('Page.screencastFrame', { data: 'jpg' }, screencast);
  a.emit('Page.frameNavigated', { x: 2 }, 'SOMEONE-ELSE');
  assert.deepEqual(out.map((m) => m.sessionId), ['CHILD', screencast]);
  await r.receive(JSON.stringify({ id: 3, sessionId: 'CHILD', method: 'Runtime.enable' }));
  assert.deepEqual(a.dbg.calls.at(-1), ['Runtime.enable', {}, 'CHILD']);
});

test('見せていないタブには付けられない・新しいタブは作れない・知らない命令は断る', async () => {
  const a = fakeTab(1, 'http://x/a');
  const { r, out } = relay();
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.attachToTarget', params: { targetId: 'FRAME9' } }));
  await r.receive(JSON.stringify({ id: 2, method: 'Target.createTarget', params: { url: 'about:blank' } }));
  await r.receive(JSON.stringify({ id: 3, method: 'Storage.getCookies', params: {} }));
  await r.receive(JSON.stringify({ id: 4, sessionId: 'NOPE', method: 'Runtime.evaluate' }));
  assert.deepEqual(
    out.map((m) => [m.id, Boolean(m.error)]),
    [
      [1, true],
      [2, true],
      [3, true],
      [4, true],
    ],
  );
});

test('別窓を足すと付けて知らせる。閉じられたら外れたと知らせ、Playwright が閉じたらタブを閉じてもらう', async () => {
  const a = fakeTab(1, 'http://x/a');
  const b = fakeTab(2, 'http://x/pop');
  const closed: RelayTab[] = [];
  const { r, out } = relay(closed);
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: {} }));
  await flush();
  await flush();
  r.add(b.tab);
  await flush();
  await flush();
  const pop = out.filter((m) => m.method === 'Target.attachedToTarget').map((m) => (m.params as { targetInfo: { targetId: string } }).targetInfo.targetId);
  assert.deepEqual(pop, ['FRAME1', 'FRAME2']);
  await r.receive(JSON.stringify({ id: 5, method: 'Target.closeTarget', params: { targetId: 'FRAME2' } }));
  assert.deepEqual(closed, [b.tab]);
  out.length = 0;
  b.destroy();
  assert.deepEqual(
    out.map((m) => m.method),
    ['Target.detachedFromTarget', 'Target.targetDestroyed'],
  );
});

test('切ったら何も流さず、自分のセッションを外す', async () => {
  const a = fakeTab(1, 'http://x/a');
  const { r, out } = relay();
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: {} }));
  await flush();
  await flush();
  r.close();
  out.length = 0;
  a.emit('Page.loadEventFired', {}, 'S1-1');
  assert.equal(out.length, 0);
  assert.ok(a.dbg.calls.some((c) => c[0] === 'Target.detachFromTarget' && (c[1] as { sessionId: string }).sessionId === 'S1-1'));
});

test('付けたタブが閉じられたら、破棄済みの WebContents に触らずに外し、ランナーへ targetDestroyed を知らせる', async () => {
  const a = fakeTab(1, 'http://x/a');
  const { r, out } = relay();
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true, flatten: true } }));
  await flush();
  await flush();
  out.length = 0;
  // 実機では 'destroyed' の中で破棄済みの WebContents に触って投げ、main の uncaughtException（エラーのダイアログ）になっていた
  assert.doesNotThrow(() => a.destroy());
  assert.deepEqual(
    out.map((m) => m.method),
    ['Target.detachedFromTarget', 'Target.targetDestroyed'],
  );
  // 閉じたタブのセッション宛ては「閉じられた」で返る（debugger には触らない）
  await r.receive(JSON.stringify({ id: 2, method: 'Runtime.evaluate', sessionId: 'S1-1' }));
  assert.ok(out.at(-1)?.error);
});

test('テストのマウスを通している間を知らせる（人のマウスと見分ける）。ほかの命令では知らせない', async () => {
  const a = fakeTab(1, 'http://x/a');
  const marks: boolean[] = [];
  const texts: string[] = [];
  const r = new CdpRelay({ send: () => undefined, closeTab: () => undefined, onInput: (_t, on, kind) => (kind === 'pointer' ? marks.push(on) : texts.push(kind)) });
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: {} }));
  await flush();
  await flush();
  await r.receive(JSON.stringify({ id: 2, sessionId: 'S1-1', method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 1, y: 1 } }));
  await r.receive(JSON.stringify({ id: 3, sessionId: 'S1-1', method: 'Input.insertText', params: { text: 'a' } }));
  assert.deepEqual(marks, [true], '通している間');
  assert.deepEqual(texts, ['text'], '文字を入れたことも知らせる');
  await new Promise((res) => setTimeout(res, 150));
  assert.deepEqual(marks, [true, false], '少し待ってから外す');
});


test('スマホの撮影を中継した後は、返事までにタッチ設定を戻す', async () => {
  const a = fakeTab(1, 'http://x/a');
  await emulateTouch(a.tab);
  const { r, out } = relay();
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: {} }));
  a.dbg.calls.length = 0;
  await r.receive(JSON.stringify({ id: 2, sessionId: 'S1-1', method: 'Page.captureScreenshot', params: { captureBeyondViewport: true } }));
  assert.deepEqual(a.dbg.calls, [
    ['Page.captureScreenshot', { captureBeyondViewport: true }, 'S1-1'],
    ['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }, undefined],
  ]);
  assert.deepEqual(out.at(-1), { id: 2, sessionId: 'S1-1', result: { ok: 'Page.captureScreenshot' } });
});

/** 押した位置の要素（backendNodeId 42）・フォーカスのある要素（43）を返すようにする */
function withNodes(a: ReturnType<typeof fakeTab>) {
  const dbg = a.tab.debugger as unknown as { sendCommand: (m: string, p?: unknown, s?: string) => Promise<unknown> };
  const base = dbg.sendCommand;
  dbg.sendCommand = async (m, p, s) => {
    const r = await base(m, p, s);
    if (m === 'DOM.getNodeForLocation') return { backendNodeId: 42 };
    if (m === 'Runtime.evaluate' && !s) return { result: { objectId: 'OBJ' } };
    if (m === 'DOM.describeNode') return { node: { backendNodeId: 43 } };
    return r;
  };
}

test('操作位置: テストが押した要素・打った先を、持ち主のセッションから枠で囲む。スクショの間は消して戻す', async () => {
  const a = fakeTab(1, 'http://x/a');
  withNodes(a);
  const out: Array<Record<string, unknown>> = [];
  const r = new CdpRelay({ send: (d) => out.push(JSON.parse(d)), closeTab: () => undefined, pointer: true });
  r.add(a.tab);
  await r.receive(JSON.stringify({ id: 1, method: 'Target.setAutoAttach', params: {} }));
  await flush();
  await flush();
  const owner = () => a.dbg.calls.filter((c) => c[2] === undefined && /^(Overlay|DOM\.getNode|DOM\.describe)/.test(c[0])).map((c) => [c[0], (c[1] as { backendNodeId?: number })?.backendNodeId]);
  await r.receive(JSON.stringify({ id: 2, sessionId: 'S1-1', method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 10, y: 20 } }));
  assert.deepEqual(owner(), []);
  await r.receive(JSON.stringify({ id: 3, sessionId: 'S1-1', method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 10, y: 20 } }));
  // 押す命令をテストのセッションへ通してから囲む（押す前に枠の命令を挟まない）
  const pressed = a.dbg.calls.findIndex((c) => c[0] === 'Input.dispatchMouseEvent' && (c[1] as { type: string }).type === 'mousePressed');
  assert.ok(pressed >= 0 && a.dbg.calls.slice(0, pressed).every((c) => c[2] !== undefined || !c[0].startsWith('Overlay')));
  await flush();
  await flush();
  await flush();
  assert.deepEqual(owner(), [['Overlay.enable', undefined], ['DOM.getNodeForLocation', undefined], ['Overlay.highlightNode', 42]]);
  a.dbg.calls.length = 0;
  await r.receive(JSON.stringify({ id: 4, sessionId: 'S1-1', method: 'Page.captureScreenshot', params: {} }));
  assert.deepEqual(a.dbg.calls.map((c) => c[0]), ['Overlay.hideHighlight', 'Page.captureScreenshot', 'Overlay.highlightNode']);
  a.dbg.calls.length = 0;
  await r.receive(JSON.stringify({ id: 5, sessionId: 'S1-1', method: 'Input.insertText', params: { text: 'abc' } }));
  await flush();
  await flush();
  assert.deepEqual(owner(), [['DOM.describeNode', undefined], ['Overlay.highlightNode', 43]]);
  // 続けて打つと引き直すが、同じ欄なら描き直さない
  a.dbg.calls.length = 0;
  await r.receive(JSON.stringify({ id: 6, sessionId: 'S1-1', method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: 'a' } }));
  await flush();
  await flush();
  await flush();
  assert.deepEqual(owner(), [['DOM.describeNode', undefined]]);
  // 切っても枠は残す（終わった後のタブで最後に触った所が分かる。人が触ったら browser-host が消す）
  a.dbg.calls.length = 0;
  r.close();
  await flush();
  assert.equal(a.dbg.calls.filter((c) => c[0] === 'Overlay.hideHighlight').length, 0);
});

test('操作位置: Tab などで欄が変わったら、打った先の枠を付け替える。1 文字ずつのキーで命令を溜めない', async () => {
  const { pointFocused } = await import('./ai-pointer.ts');
  let focused = 43;
  let describes = 0;
  const highlighted: number[] = [];
  const tab = {
    isDestroyed: () => false,
    debugger: {
      sendCommand: async (m: string, p?: Record<string, unknown>) => {
        if (m === 'Runtime.evaluate') return { result: { objectId: 'OBJ' } };
        if (m === 'DOM.describeNode') {
          describes++;
          await flush();
          return { node: { backendNodeId: focused } };
        }
        if (m === 'Overlay.highlightNode') highlighted.push(p?.backendNodeId as number);
        return {};
      },
    },
  };
  await pointFocused(tab);
  focused = 44;
  // 引いている間に 3 文字届いても、引き直すのは後で 1 回だけ
  const first = pointFocused(tab);
  void pointFocused(tab);
  void pointFocused(tab);
  void pointFocused(tab);
  await first;
  assert.deepEqual(highlighted, [43, 44]);
  assert.equal(describes, 3);
});

test('操作位置: 枠を引いている途中に撮っても、撮っている間は描かず、撮った後に描く', async () => {
  const { pointAt, hideWhile } = await import('./ai-pointer.ts');
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const log: string[] = [];
  const tab = {
    isDestroyed: () => false,
    debugger: {
      sendCommand: async (m: string) => {
        log.push(m);
        if (m === 'DOM.getNodeForLocation') {
          await gate;
          return { backendNodeId: 7 };
        }
        return {};
      },
    },
  };
  const pointing = pointAt(tab, 1, 2);
  await flush();
  await flush();
  await hideWhile(tab, async () => {
    release();
    await pointing;
    log.push('shot');
  });
  assert.deepEqual(log.filter((m) => m === 'shot' || m.startsWith('Overlay.highlight')), ['shot', 'Overlay.highlightNode']);
});
