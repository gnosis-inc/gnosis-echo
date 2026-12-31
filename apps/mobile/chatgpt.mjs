// ChatGPT のプランで AI を使う（アプリだけ）。ログインの流れと鍵の更新は PC の echo と同じ部品（packages/ai の chatgpt-plan-web.ts を束ねた plan.mjs）。
// ここは端末との間: 戻りを受け取る口（EchoLoopback）・ログインの画面（Browser）・公開鍵の読み取り（CapacitorHttp）・保存。
// 鍵は端末の鍵で暗号化して置き、確かめるページ（page.mjs）には渡さない
import { WebPlan } from './plan.mjs';
import { getItem, setItem, removeItem } from './store.mjs';
import { sealDevice, openDevice, deviceAvailable } from './vault.mjs';

const KEY = 'echo.ai.v1', HOST = 'echo.host.v1';
/** 起動のときに読んでおく保存の名前 */
export const AI_KEYS = [KEY, HOST];
/** OpenAI の例と同じ番号。使われていれば空いている番号になる */
const PORT = 1455;
const WAIT_MS = 10 * 60 * 1000;
const PAGE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>echo</title><body style="font-family:system-ui;display:grid;place-items:center;height:90vh;margin:0"><p>echo に戻ってください</p>';
const plugins = () => window.Capacitor?.Plugins ?? {};
export const canPlan = () => deviceAvailable() && !!plugins().EchoLoopback;
/** 人がログインをやめた */
export class Cancelled extends Error {}

async function listen(state) {
  const { EchoLoopback, Browser } = plugins();
  let done, fail;
  const callback = new Promise((ok, no) => { done = ok; fail = no; });
  callback.catch(() => {});
  const handles = [
    await EchoLoopback.addListener('callback', ({ query }) => {
      const q = new URLSearchParams(query);
      const get = name => q.get(name) ?? undefined;
      done({ state: get('state'), code: get('code'), error: get('error'), clientId: get('client_id') });
    }),
    // 戻りを受けたときも画面は閉じるので、戻りが先に届くのを少し待ってから「やめた」にする
    await Browser.addListener('browserFinished', () => setTimeout(() => fail(new Cancelled()), 1000)),
  ];
  const timer = setTimeout(() => fail(Error('ChatGPT のログインが時間切れになりました。')), WAIT_MS);
  const close = async () => {
    clearTimeout(timer);
    for (const h of handles) h.remove();
    await EchoLoopback.stop();
    await Browser.close().catch(() => {});
  };
  try {
    const { port } = await EchoLoopback.start({ state, port: PORT, page: PAGE });
    return { redirectUri: `http://127.0.0.1:${port}/auth/callback`, callback, close };
  } catch (e) { await close(); throw e; }
}

let plan;
export const openPlan = () => plan ??= WebPlan.start({
  // 読めない（端末の鍵が変わった）ときは、つないでいないのと同じ
  load: async () => getItem(KEY) ? openDevice(KEY, getItem(KEY)).catch(() => null) : null,
  save: async c => c ? setItem(KEY, await sealDevice(KEY, c)) : removeItem(KEY),
  hostId: async () => {
    if (!getItem(HOST)) await setItem(HOST, 'urn:uuid:' + crypto.randomUUID());
    return getItem(HOST);
  },
  listen,
  open: url => plugins().Browser.open({ url }),
  fetch: (url, init) => fetch(url, { ...init, credentials: 'omit', cache: 'no-store' }),
  jwks: async () => {
    const { status, data } = await plugins().CapacitorHttp.request({ method: 'GET', url: 'https://auth.openai.com/.well-known/jwks.json', headers: { accept: 'application/json' } });
    if (status !== 200) throw Error('OpenAI の公開鍵を読めませんでした（' + status + '）');
    return typeof data === 'string' ? JSON.parse(data) : data;
  },
});
