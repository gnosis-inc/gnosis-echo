// PC の echo とつなぐ箱（#1439）。PC の apps/desktop/src/main/app/mobile-link.ts と同じ形:
//   QR の文字 = 'gnosis-echo-mobile:1:' + base64url(JSON { v: 1, s: サーバー, t: 受付のトークン, b: 受付の箱, k: 受付の箱の鍵, p: PC の公開鍵, n: PC の名前 })
//   箱の中身 = { v: 1, iv, data }（AES-256-GCM。追加データは箱の中の名前 mobile/<箱>/<名前>）
//   受け渡し = 受付の箱の grant.json。ECDH（P-256。スマホの秘密鍵 × PC の公開鍵）→ HKDF-SHA256 の鍵で包んだ { t, b, k }（本当の箱）
export const SCHEME = 'gnosis-echo-mobile:1:';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const toB64u = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64u = text => {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw Error('base64url');
  const s = text.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
};

/** QR の文字を読む。形が違えば throw */
export function parseLink(text, allowed) {
  if (typeof text !== 'string' || !text.startsWith(SCHEME)) throw Error('scheme');
  const p = JSON.parse(decoder.decode(fromB64u(text.slice(SCHEME.length))));
  const key = fromB64u(p.k ?? '');
  const pub = fromB64u(p.p ?? '');
  if (p.v !== 1 || typeof p.s !== 'string' || !/^echo_vault_/.test(p.t) || !/^[A-Za-z0-9_-]{22}$/.test(p.b) || key.length !== 32 || pub.length !== 65 || pub[0] !== 4) throw Error('link');
  const server = new URL(p.s).origin;
  if (allowed && !allowed.includes(server)) throw Error('server');
  return { server, token: p.t, box: p.b, key: p.k, pcPub: p.p, pc: String(p.n ?? '').slice(0, 100) };
}

/** この回だけのスマホの鍵の組。pub = 非圧縮の公開鍵（base64url）、priv = JWK（合言葉で暗号化して保存する） */
export async function newPhoneKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return { pub: toB64u(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), priv: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}

/** 受付の箱の grant.json を開いて、本当の箱（つないだあとの link）を返す。開けなければ null */
export async function openGrant(pairing, priv, text) {
  try {
    const mine = await crypto.subtle.importKey('jwk', priv, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const pc = await crypto.subtle.importKey('raw', fromB64u(pairing.pcPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pc }, mine, 256);
    const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode('gnosis-echo-mobile-grant') }, hkdf, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const env = JSON.parse(text);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(env.iv), additionalData: encoder.encode(blobName(pairing, 'grant.json')) }, key, fromB64u(env.data));
    const g = JSON.parse(decoder.decode(plain));
    if (g.v !== 1 || !/^echo_vault_/.test(g.t) || !/^[A-Za-z0-9_-]{22}$/.test(g.b) || fromB64u(g.k).length !== 32) return null;
    return { server: pairing.server, token: g.t, box: g.b, key: g.k, pc: pairing.pc };
  } catch { return null; }
}

const blobName = (link, name) => `mobile/${link.box}/${name}`;
const aesKey = link => crypto.subtle.importKey('raw', fromB64u(link.key), 'AES-GCM', false, ['encrypt', 'decrypt']);

export async function seal(link, name, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const full = blobName(link, name);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(full) }, await aesKey(link), encoder.encode(JSON.stringify(value)));
  return JSON.stringify({ v: 1, iv: toB64u(iv), data: toB64u(new Uint8Array(data)) });
}

/** 開けなければ null */
export async function open(link, name, text) {
  try {
    const env = JSON.parse(text);
    if (env.v !== 1) return null;
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(env.iv), additionalData: encoder.encode(blobName(link, name)) }, await aesKey(link), fromB64u(env.data));
    return JSON.parse(decoder.decode(plain));
  } catch { return null; }
}

/** サーバーに外された（トークンが効かない） */
export class Gone extends Error {}

async function call(link, name, init = {}) {
  const url = `${link.server}/v1/blobs/${blobName(link, name).split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${link.token}`, ...init.headers }, cache: 'no-store', credentials: 'omit' });
  if (res.status === 401) throw new Gone();
  return res;
}

/** 生のまま読む（grant.json）。無ければ null */
export async function readRaw(link, name) {
  const res = await call(link, name);
  if (res.status === 404) return null;
  if (!res.ok) throw Error(String(res.status));
  return { text: await res.text(), generation: /^"?(\d+)"?$/.exec(res.headers.get('etag') ?? '')?.[1] };
}

/** 箱の dir の下の一覧（dir を省けば全部）。name は箱の中での名前（例 calls/q.xxx.json） */
export async function list(link, dir) {
  const root = `mobile/${link.box}`;
  // prefix は「a/b」の形（末尾の / を付けない。protocol の blobs）
  const url = `${link.server}/v1/blobs?prefix=${encodeURIComponent(dir ? `${root}/${dir}` : root)}`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${link.token}` }, cache: 'no-store', credentials: 'omit' });
  if (res.status === 401) throw new Gone();
  if (!res.ok) throw Error(String(res.status));
  const { items } = await res.json();
  return items.map(item => ({ name: item.name.slice(root.length + 1), generation: item.generation }));
}

/** 箱の中身を全部消す（スマホの側で外すとき。PC が止まっていても秘密を残さない） */
export async function clear(link) {
  const items = await list(link);
  // 名乗り（phone.json）は最後に消す（PC はそれを見て外されたと分かり、トークンを消す）
  const order = [...items].sort((a, b) => (a.name === 'phone.json' ? 1 : 0) - (b.name === 'phone.json' ? 1 : 0));
  for (const item of order) await remove(link, item.name, item.generation);
}

/** 読んで開く。無ければ null。開けなければ throw */
export async function read(link, name) {
  const res = await call(link, name);
  if (res.status === 404) return null;
  if (!res.ok) throw Error(String(res.status));
  const value = await open(link, name, await res.text());
  if (value === null) throw Error('open');
  return { value, generation: /^"?(\d+)"?$/.exec(res.headers.get('etag') ?? '')?.[1] };
}

/** 包んで置く。generation が無ければ「まだ無いはず」。先に誰かが置いていれば 'conflict' */
export async function write(link, name, value, generation) {
  const res = await call(link, name, {
    method: 'PUT',
    body: await seal(link, name, value),
    headers: { 'content-type': 'application/octet-stream', ...(generation ? { 'if-match': `"${generation}"` } : { 'if-none-match': '*' }) },
  });
  if (res.status === 412) return 'conflict';
  if (!res.ok) throw Error(String(res.status));
  return 'ok';
}

export async function remove(link, name, generation) {
  const res = await call(link, name, { method: 'DELETE', headers: { 'if-match': `"${generation}"` } });
  if (!res.ok && res.status !== 404) throw Error(String(res.status));
}
