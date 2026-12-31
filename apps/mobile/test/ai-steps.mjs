// アプリの中で「AI をつなぐ」を通す。ログインの画面・受け取り口・保存・公開鍵の読み取りは本物の部品を使い、OpenAI の答えだけを偽物にする。
// 1 回目: 本物のログインの画面が開く → やめる → 偽の画面から 127.0.0.1 へ戻ってつながる。2 回目（開き直した後）: つながったまま → 切る
import { getItem } from './store.mjs';
const $ = s => document.querySelector(s);
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await wait(100); } return false; };
const text = () => $('#chatgpt-state').textContent;
const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function steps(fake, report) {
  const out = [], check = (name, ok, seen) => out.push([name, !!ok, ...(ok ? [] : [String(seen)])]);
  const real = window.Capacitor.Plugins, { Browser, CapacitorHttp } = real;
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid: 'k1' };
  let finished, asked, faking = false;
  const revoked = [];
  window.Capacitor.Plugins = Object.assign(Object.create(real), {
    Browser: {
      close: () => Browser.close(),
      addListener: (name, f) => { finished = f; return Browser.addListener(name, f); },
      open: ({ url }) => { asked = new URL(url); return Browser.open({ url: faking ? fake + '/authorize' + asked.search : url }); },
    },
    CapacitorHttp: { request: async o => {
      const r = await CapacitorHttp.request(o);
      check('jwks', r.status === 200 && r.data?.keys?.length > 0, JSON.stringify(r).slice(0, 200));
      return { status: 200, data: { keys: [jwk] } };
    } },
  });
  const net = window.fetch;
  window.fetch = async (url, init) => {
    if (!/^https:\/\/(auth|api)\.openai\.com\//.test(url)) return net(url, init);
    if (url.endsWith('/models')) return Response.json({ models: [{ slug: 'gpt-a', visibility: 'list' }] });
    if (url.endsWith('/revoke')) { revoked.push(new URLSearchParams(String(init.body)).get('token')); return Response.json({}); }
    const part = o => b64u(new TextEncoder().encode(JSON.stringify(o)));
    const body = part({ alg: 'RS256', kid: 'k1' }) + '.' + part({ iss: 'https://auth.openai.com', aud: 'oaiapp_1', sub: 'user-1', email: 'taro@example.com', exp: Date.now() / 1000 + 3600, nonce: asked.searchParams.get('nonce') });
    const sign = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(body));
    return Response.json({ access_token: 'at-SECRET', refresh_token: 'rt-SECRET', expires_in: 3600, scope: 'openid chatgpt.tokens.use.direct', id_token: body + '.' + b64u(sign) });
  };

  const again = !!getItem('echo.ai.v1');
  await until(() => !$('#home').hidden);
  $('#ai-open').click();
  if (again) {
    check('still connected', await until(() => text() === 'taro@example.com', 10000), text());
    $('#chatgpt-off').click();
    check('disconnected', await until(() => text() === 'Plus・Pro のプラン', 10000), text());
    check('revoked', await until(() => revoked[0] === 'rt-SECRET', 5000), revoked);
    check('removed', !getItem('echo.ai.v1'), 'まだ残っている');
    return report({ stage: 'ai-reopen', ok: true, steps: out });
  }
  await until(() => text());
  $('#chatgpt').click();
  await until(() => asked);
  await wait(9000);
  await report({ stage: 'ai-login', ok: true, steps: out });
  await Browser.close().catch(() => {});
  finished();
  check('cancel', await until(() => text() === 'Plus・Pro のプラン', 10000) && !$('#notice').textContent, text() + $('#notice').textContent);
  await wait(1500);
  faking = true;
  $('#chatgpt').click();
  check('connected', await until(() => text() === 'taro@example.com'), text() + ' ' + $('#notice').textContent);
  const kept = getItem('echo.ai.v1');
  check('sealed', kept && !/SECRET|taro@/.test(kept) && !localStorage.getItem('echo.ai.v1'), kept);
  await wait(1500);
  await report({ stage: 'ai', ok: true, steps: out });
}
