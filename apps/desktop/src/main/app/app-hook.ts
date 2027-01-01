import crypto from 'node:crypto';
import net from 'node:net';
import { APP_STAY_BACK } from '@gnosis-echo/core';

/**
 * 対象のアプリの main で、アプリより先に動かす小さなフック（electron -r <このファイル> で読み込む）。
 * echo の中に映している間、アプリの窓を「見えない・クリックを通す・前に出ない」にして、描画だけは続けさせる
 * （CDP からは窓を出し入れできないので、アプリの中から窓を扱う）。「窓で触る」で元の窓に戻す。
 *
 * echo とは 127.0.0.1 の使い捨てのポートと合言葉でつなぐ。届くのは { shown: boolean } だけ。
 * アプリが自分で窓を出し直しても（show・新しい窓）、今の向きに合わせ直す
 */
export const APP_HOOK_SOURCE = `'use strict';
(() => {
  const spec = process.env.GNOSIS_ECHO_APP_HOOK || '';
  delete process.env.GNOSIS_ECHO_APP_HOOK;
  // 窓はこのフックが扱う、という印（試しているのが echo なら、--background-window で自分から隠れない）
  process.env.GNOSIS_ECHO_IN_ECHO = '1';
  const [port, token] = spec.split(':');
  if (!port || !token) return;
  const { app, BrowserWindow } = require('electron');
  const net = require('net');
  let shown = false;
${APP_STAY_BACK}
  stayBack(true);
  const fit = (w) => {
    if (!w || w.isDestroyed()) return;
    try {
      w.webContents.setBackgroundThrottling(false);
      w.setOpacity(shown ? 1 : 0);
      w.setIgnoreMouseEvents(!shown);
      w.setFocusable(shown);
      if (process.platform !== 'linux') w.setSkipTaskbar(!shown);
    } catch {}
  };
  // 窓ごとの本体のページと、その上に重ねた埋め込みのページ（WebContentsView・BrowserView）の場所。echo が重ねて映す
  const page = (wc) => ({ url: wc.getURL(), title: wc.getTitle() });
  const views = (view, out) => {
    for (const child of (view && view.children) || []) {
      const visible = typeof child.getVisible === 'function' ? child.getVisible() : true;
      if (!visible) continue;
      if (child.webContents && !child.webContents.isDestroyed()) out.push({ ...page(child.webContents), bounds: child.getBounds() });
      views(child, out);
    }
    return out;
  };
  const layout = () => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.webContents).map((w) => {
    const out = views(w.contentView, []);
    for (const bv of typeof w.getBrowserViews === 'function' ? w.getBrowserViews() : []) out.push({ ...page(bv.webContents), bounds: bv.getBounds() });
    return { title: w.getTitle(), ...page(w.webContents), views: out };
  });
  app.on('browser-window-created', (_e, w) => {
    fit(w);
    w.on('show', () => fit(w));
    w.once('ready-to-show', () => fit(w));
  });
  const socket = net.connect(Number(port), '127.0.0.1', () => socket.write(token + '\\n'));
  socket.setEncoding('utf8');
  let rest = '';
  socket.on('data', (chunk) => {
    const lines = (rest + chunk).split('\\n');
    rest = lines.pop() || '';
    for (const line of lines) {
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.ask === 'layout') {
        socket.write(JSON.stringify({ id: m.id, layout: layout() }) + '\\n');
        continue;
      }
      if (typeof m.shown !== 'boolean') continue;
      shown = m.shown;
      // 「窓で触る」の間だけ、ふつうのアプリとして前に出られるようにする
      stayBack(!shown);
      for (const w of BrowserWindow.getAllWindows()) fit(w);
      if (shown) {
        const w = BrowserWindow.getAllWindows().find((x) => x.isVisible()) || BrowserWindow.getAllWindows()[0];
        if (w) { w.show(); w.focus(); }
        try { app.focus({ steal: true }); } catch {}
      }
    }
  });
  socket.on('error', () => {});
})();
`;

/** echo 側の受け口。アプリ 1 つにつき 1 つ。合言葉の合わない相手は切る */
export class AppHookLink {
  readonly token = crypto.randomBytes(24).toString('hex');
  private server = net.createServer();
  private peer: net.Socket | null = null;
  private shown = false;

  async listen(): Promise<number> {
    this.server.on('connection', (s) => {
      let head = '';
      s.setEncoding('utf8');
      const onData = (chunk: string) => {
        head += chunk;
        const nl = head.indexOf('\n');
        if (nl < 0) {
          if (head.length > 200) s.destroy();
          return;
        }
        s.off('data', onData);
        if (head.slice(0, nl) !== this.token || this.peer) return void s.destroy();
        this.peer = s;
        let rest = head.slice(nl + 1);
        s.on('data', (chunk: string) => {
          const lines = (rest + chunk).split('\n');
          rest = lines.pop() ?? '';
          // 際限なく溜めない（相手はアプリの中で動くので、信じすぎない）
          if (rest.length > 1_000_000) return void s.destroy();
          for (const line of lines) {
            try {
              const m = JSON.parse(line) as { id?: unknown; layout?: unknown };
              if (typeof m.id === 'number') this.asks.get(m.id)?.(m.layout);
              if (typeof m.id === 'number') this.asks.delete(m.id);
            } catch {
              // 壊れた行は捨てる
            }
          }
        });
        s.on('close', () => {
          if (this.peer === s) this.peer = null;
        });
        // つながる前に頼まれていた向きを伝える
        if (this.shown) this.send();
      };
      s.on('data', onData);
      s.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return (this.server.address() as net.AddressInfo).port;
  }

  private asks = new Map<number, (layout: unknown) => void>();
  private askSeq = 0;

  /** 窓ごとの本体と埋め込みのページの場所を聞く。フックがつながっていない・答えないときは null */
  layout(timeoutMs = 1000): Promise<unknown> {
    const peer = this.peer;
    if (!peer) return Promise.resolve(null);
    const id = ++this.askSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.asks.delete(id);
        resolve(null);
      }, timeoutMs);
      this.asks.set(id, (v) => {
        clearTimeout(timer);
        resolve(v);
      });
      peer.write(`${JSON.stringify({ ask: 'layout', id })}\n`);
    });
  }

  /** 窓を人に見せる（窓で触る）か、echo の中に映す（見えなくする）か */
  setShown(shown: boolean): void {
    this.shown = shown;
    this.send();
  }

  get isShown(): boolean {
    return this.shown;
  }

  private send(): void {
    this.peer?.write(`${JSON.stringify({ shown: this.shown })}\n`);
  }

  close(): void {
    this.peer?.destroy();
    this.server.close();
  }
}
