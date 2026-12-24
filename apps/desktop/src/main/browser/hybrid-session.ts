import path from 'node:path';
import { app, utilityProcess } from 'electron';
import QRCode from 'qrcode';
import {
  HYBRID_ADVERT_UUIDS,
  HYBRID_WS_PROTOCOL,
  PasskeyRequestError,
  hybridConnectUrl,
  hybridFrame,
  makeHybridQr,
  openHybridAdvert,
  readHybridFrame,
  readHybridHello,
  startHybridHandshake,
  type HybridAdvert,
} from '@gnosis-echo/core';
import { t } from '../i18n.ts';

/**
 * スマホのパスキーを使う 1 回分（hybrid のパソコン側の通信）。QR を出す → Bluetooth でスマホの合図を待つ →
 * 中継サーバーに WebSocket でつなぐ → 握手 → CTAP2 の頼みを 1 通送り、返事を 1 通受け取る。
 * 暗号と形は core の hybrid.ts、ここは Bluetooth（ble-scanner.ts の utilityProcess）と WebSocket と時間切れ。
 */
export type HybridStep = 'scan' | 'connecting' | 'phone';

/** QR を出してからスマホが読むまで */
const SCAN_TIMEOUT_MS = 3 * 60_000;
/** つないでからスマホで確認が済むまで */
const PHONE_TIMEOUT_MS = 3 * 60_000;

export async function runHybrid(
  kind: 'create' | 'get',
  ctapRequest: Buffer,
  onStep: (step: HybridStep, qrDataUrl: string) => void,
  signal: AbortSignal,
): Promise<Buffer> {
  const qr = makeHybridQr(kind);
  const qrDataUrl = await QRCode.toDataURL(qr.text, { errorCorrectionLevel: 'L', margin: 1, width: 320 });
  onStep('scan', qrDataUrl);
  const advert = await waitForAdvert((data) => openHybridAdvert(data, qr), signal);
  onStep('connecting', qrDataUrl);
  const ws = new WebSocket(hybridConnectUrl(advert, qr), [HYBRID_WS_PROTOCOL]);
  ws.binaryType = 'arraybuffer';
  const inbox = messages(ws, signal);
  try {
    await inbox.opened;
    const hs = startHybridHandshake(qr, advert);
    ws.send(new Uint8Array(hs.first));
    let first = await inbox.next(SCAN_TIMEOUT_MS);
    // 中継サーバーが「スマホがつながった」を先に知らせることがある
    if (first.length === 1 && first[0] === 0) first = await inbox.next(SCAN_TIMEOUT_MS);
    const crypter = hs.finish(first);
    const hello = readHybridHello(crypter.decrypt(await inbox.next(PHONE_TIMEOUT_MS)));
    if (!hello || !hello.features.includes('ctap')) throw new PasskeyRequestError('NotAllowedError', t('このスマホはパスキーに使えません'));
    onStep('phone', qrDataUrl);
    ws.send(new Uint8Array(crypter.encrypt(hybridFrame('ctap', ctapRequest))));
    for (;;) {
      const frame = readHybridFrame(crypter.decrypt(await inbox.next(PHONE_TIMEOUT_MS)));
      if (!frame || frame.type === 'shutdown') throw new PasskeyRequestError('NotAllowedError', t('スマホが途中で閉じました'));
      if (frame.type !== 'ctap') continue;
      try {
        ws.send(new Uint8Array(crypter.encrypt(hybridFrame('shutdown', Buffer.alloc(0)))));
      } catch {
        // 閉じる知らせが届かなくても返事は使える
      }
      return frame.payload;
    }
  } finally {
    inbox.dispose();
    try {
      ws.close();
    } catch {
      // もう閉じている
    }
  }
}

/** WebSocket の受け取りを 1 通ずつ待てるようにする */
function messages(ws: WebSocket, signal: AbortSignal) {
  const queue: Buffer[] = [];
  let waiter: { resolve: (b: Buffer) => void; reject: (e: Error) => void } | null = null;
  let failed: Error | null = null;
  const fail = (e: Error) => {
    failed ??= e;
    waiter?.reject(failed);
    waiter = null;
  };
  const opened = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new PasskeyRequestError('NotAllowedError', t('中継サーバーにつながりませんでした'))), { once: true });
  });
  ws.addEventListener('message', (e) => {
    const data = e.data instanceof ArrayBuffer ? Buffer.from(e.data) : Buffer.from(String(e.data));
    if (waiter) {
      waiter.resolve(data);
      waiter = null;
    } else queue.push(data);
  });
  ws.addEventListener('close', () => fail(new PasskeyRequestError('NotAllowedError', t('スマホとのつながりが切れました'))));
  const onAbort = () => fail(new PasskeyRequestError('AbortError', t('やめました')));
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  return {
    opened: Promise.race([opened, new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new PasskeyRequestError('AbortError', t('やめました'))), { once: true }))]),
    next(timeoutMs: number): Promise<Buffer> {
      const q = queue.shift();
      if (q) return Promise.resolve(q);
      if (failed) return Promise.reject(failed);
      return new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiter = null;
          reject(new PasskeyRequestError('NotAllowedError', t('時間切れになりました')));
        }, timeoutMs);
        waiter = {
          resolve: (b) => {
            clearTimeout(timer);
            resolve(b);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        };
      });
    },
    dispose() {
      signal.removeEventListener('abort', onAbort);
    },
  };
}

// ---- Bluetooth ----

/**
 * スマホの合図を待つ。拾うのは utilityProcess（ble-scanner.ts）で、ここは状態の読み替えと時間切れ。
 * noble は読んだ時点で OS の Bluetooth につなぐ（Mac は初回に許可を聞く）ので、使うときに初めて起こす。
 * 配布物は node_modules を持たないので Resources/ble に置いたものを読む（electron-builder.yml）
 */
async function waitForAdvert(open: (data: Buffer) => HybridAdvert | null, signal: AbortSignal): Promise<HybridAdvert> {
  const why = (s: string) =>
    s === 'unauthorized' ? t('echo に Bluetooth の使用が許可されていません') : s === 'poweredOff' ? t('Bluetooth がオフです') : s === 'unsupported' ? t('この PC は Bluetooth を使えません') : null;
  const from = app.isPackaged ? path.join(process.resourcesPath, 'ble', 'index.js') : __filename;
  const child = utilityProcess.fork(path.join(__dirname, 'ble-scanner.js'), [from, ...HYBRID_ADVERT_UUIDS], { serviceName: 'gnosis-echo Bluetooth' });
  return new Promise<HybridAdvert>((resolve, reject) => {
    let state = 'unknown';
    let finished = false;
    const done = (r: HybridAdvert | Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(powerTimer);
      clearTimeout(scanTimer);
      signal.removeEventListener('abort', onAbort);
      child.kill();
      if (r instanceof Error) reject(r);
      else resolve(r);
    };
    const powerTimer = setTimeout(() => done(new PasskeyRequestError('NotAllowedError', why(state) ?? t('Bluetooth を使えませんでした'))), 10_000);
    const scanTimer = setTimeout(() => done(new PasskeyRequestError('NotAllowedError', t('スマホが QR を読みませんでした'))), SCAN_TIMEOUT_MS);
    const onAbort = () => done(new PasskeyRequestError('AbortError', t('やめました')));
    child.on('message', (m: { state?: string; error?: string; uuid?: string; data?: string }) => {
      if (m.error) return done(new PasskeyRequestError('NotAllowedError', t('Bluetooth で探せませんでした（{error}）', { error: m.error })));
      if (m.state) {
        state = m.state;
        if (state === 'poweredOn') clearTimeout(powerTimer);
        else if (why(state)) done(new PasskeyRequestError('NotAllowedError', why(state)!));
        return;
      }
      if (!m.data) return;
      const advert = open(Buffer.from(m.data, 'base64'));
      if (advert) done(advert);
    });
    child.on('exit', () => done(new PasskeyRequestError('NotAllowedError', t('Bluetooth で探せませんでした'))));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}
