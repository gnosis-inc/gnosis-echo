// echo のアカウントでサインインする（#1439）。PC の echo と同じ発行元・同じクライアント・同じ戻り先
// （apps/desktop/src/main/app/auth.ts）。OAuth 2.0 の public client + PKCE で、OS のブラウザで開き
// gnosis-echo://auth/callback で戻ってくる（アプリの中の WebView では開かない）。
// トークンはまだ使う機能が無いので保存しない。この端末に残すのは名前・メールなど表示に使うものだけ
// （トークンを OS のキーチェーンに置くのは N2 で、サーバーの機能を使うときに足す）。
import { getItem, setItem, removeItem } from './store.mjs';
const ISSUER = 'https://clerk.gnosis-echo.com';
const CLIENT_ID = 'WaR1SyaL8zamQJBX';
const REDIRECT = 'gnosis-echo://auth/callback';
const KEY = 'echo.account.v1';
const PENDING_MS = 10 * 60 * 1000;

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = n => b64url(crypto.getRandomValues(new Uint8Array(n)));

export function account() {
  try {
    const a = JSON.parse(getItem(KEY));
    return a && typeof a.id === 'string' ? a : null;
  } catch { return null; }
}
export const signOut = () => removeItem(KEY);

let pending = null;
const plugins = () => window.Capacitor?.Plugins ?? {};

/** OS のブラウザでサインインの画面を開く。iOS はサインインした人を返す。ほかは null で、戻りは listen に届く */
export async function signIn() {
  const verifier = random(32);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = random(16);
  pending = { verifier, state, at: Date.now() };
  const url = new URL(ISSUER + '/oauth/authorize');
  for (const [k, v] of Object.entries({
    response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT,
    scope: 'openid profile email', state, code_challenge: challenge, code_challenge_method: 'S256',
  })) url.searchParams.set(k, v);
  // iOS はサインイン用の画面（EchoAuth = ios/App/App/EchoAuth.swift）で開き、戻りの URL をそのまま受け取る。
  // Android は Custom Tabs で開き、戻りは appUrlOpen（listen）に届く
  const { EchoAuth, Browser } = plugins();
  if (EchoAuth) return finish((await EchoAuth.start({ url: url.href })).url);
  await Browser.open({ url: url.href });
  return null;
}

/** 戻りの URL を受け取る。サインインの戻りでなければ null。合わない戻り（待っていない・state 違い）は捨てて throw */
export async function finish(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (u.protocol !== 'gnosis-echo:' || u.host !== 'auth' || u.pathname !== '/callback') return null;
  const p = pending;
  pending = null;
  plugins().Browser?.close().catch(() => {});
  if (!p || Date.now() - p.at > PENDING_MS || u.searchParams.get('state') !== p.state) throw new Error('サインインの戻りが合いません。もう一度サインインしてください。');
  if (u.searchParams.get('error')) throw new Error('サインインできませんでした。');
  const code = u.searchParams.get('code');
  if (!code) throw new Error('サインインできませんでした。');
  const res = await fetch(ISSUER + '/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: p.verifier }),
  });
  if (!res.ok) throw new Error('サインインできませんでした。');
  const tokens = await res.json();
  const info = await fetch(ISSUER + '/oauth/userinfo', { headers: { Authorization: 'Bearer ' + tokens.access_token } });
  if (!info.ok) throw new Error('サインインしたユーザーを読めませんでした。');
  const u2 = await info.json();
  if (typeof u2.sub !== 'string') throw new Error('サインインしたユーザーを読めませんでした。');
  const user = { id: u2.sub, name: String(u2.name || [u2.given_name, u2.family_name].filter(Boolean).join(' ')), email: String(u2.email ?? '') };
  await setItem(KEY, JSON.stringify(user));
  return user;
}

/** アプリに戻ってきた URL（gnosis-echo://…）を待つ */
export function listen(onUrl) {
  plugins().App?.addListener('appUrlOpen', e => onUrl(e.url));
}
