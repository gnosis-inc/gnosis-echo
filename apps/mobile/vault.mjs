// 鍵の保管庫。中身はランダムな「中身の鍵」で暗号化し、中身の鍵を合言葉の鍵と（使うなら）生体認証の鍵の両方で包む（#1439 の B）。
// 保存の形 v2: { v: 2, salt?, wrap?: 合言葉で包んだ中身の鍵, bio?: { id, salt, wrap }, device?: { wrap }, iv, body }
// アプリ（iOS・Android）では、中身の鍵を端末の鍵（キーチェーン・Keystore。EchoKeys）で包み、合言葉なしで開く（N2）。
// そのときは合言葉の包みを作らない。合言葉で作ってあった保管庫は、合言葉で一度開いたときに端末の鍵の包みを足す
// 前の版（v1: { salt, iv, body } を合言葉の鍵で直接暗号化）は、合言葉で開いたときに v2 へ移す
import { getItem, setItem, removeItem } from './store.mjs';
const encoder = new TextEncoder();
const random = n => crypto.getRandomValues(new Uint8Array(n));
const name = 'echo.auth.v1';
export const saved = () => getItem(name);
const stored = () => JSON.parse(saved() ?? 'null');
/** 生体認証で開けるようにしてあるか */
export const hasBio = () => !!stored()?.bio;
/** 端末の鍵で開けるようにしてあるか */
export const hasDevice = () => !!stored()?.device;
/** 合言葉で開けるか（合言葉で作ってあった保管庫） */
export const hasPassword = () => { const data = stored(); return !!data && (data.v !== 2 || !!data.wrap); };
/** 保管庫を消す。登録した鍵は戻らない */
export const removeVault = () => removeItem(name);
/** 生体認証が使えないときに投げる（端末やブラウザが PRF に対応していない） */
export class NoBio extends Error {}

async function passwordKey(password, salt) {
  const raw = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
    raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function bioKey(output) {
  const raw = await crypto.subtle.importKey('raw', output, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode('echo.auth.bio') },
    raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const aesKey = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(key, bytes) {
  const iv = random(12);
  return { iv: [...iv], body: [...new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes))] };
}
const unseal = async (key, { iv, body }) =>
  new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(body)));

const bioAvailable = () => !!window.PublicKeyCredential && !!navigator.credentials;
/** 端末の生体認証（パスキーの PRF）で 32 バイトを得る。取り消し・未対応は throw */
async function prf(id, salt) {
  const credential = await navigator.credentials.get({ publicKey: {
    challenge: random(32), timeout: 60000, userVerification: 'required',
    allowCredentials: [{ type: 'public-key', id: new Uint8Array(id) }],
    extensions: { prf: { eval: { first: new Uint8Array(salt) } } },
  } });
  const output = credential?.getClientExtensionResults().prf?.results?.first;
  if (!output) throw new NoBio();
  return output;
}

/** 合言葉で開く。保管庫が無ければ作る */
export async function openVault(password) {
  const snapshot = saved();
  const data = JSON.parse(snapshot);
  if (!data) {
    const salt = random(16);
    const dek = random(32);
    const header = { v: 2, salt: [...salt], wrap: await seal(await passwordKey(password, salt), dek) };
    return ready(header, dek, { items: [], pcs: [] }, snapshot, true);
  }
  if (data.v === 2 && !data.wrap) throw Error('合言葉の包みがありません');
  const key = await passwordKey(password, new Uint8Array(data.salt));
  if (data.v === 2) {
    const dek = await unseal(key, data.wrap);
    return ready(header(data), dek, await content(dek, data), snapshot);
  }
  // 前の版を移す: 中身はそのまま、新しい中身の鍵で包み直す
  const old = JSON.parse(new TextDecoder().decode(await unseal(key, data)));
  const dek = random(32);
  const next = { v: 2, salt: data.salt, wrap: await seal(key, dek) };
  // 前の版は端末で足した鍵の配列だけ。その次は { items, pcs }（pcs = つないだ PC）
  return ready(next, dek, Array.isArray(old) ? { items: old, pcs: [] } : { items: old.items ?? [], pcs: old.pcs ?? [] }, snapshot, true);
}

const deviceKeys = () => window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins.EchoKeys : null;
/** 端末の鍵で開けるか（アプリの中だけ） */
export const deviceAvailable = () => !!deviceKeys();
async function deviceKey() {
  const { key } = await deviceKeys().key();
  return aesKey(Uint8Array.from(atob(key), c => c.charCodeAt(0)));
}
/** 保管庫のほかの秘密（AI の鍵）を、端末の鍵で暗号化する。label は置き場の名前（入れ替えても開かないように混ぜる） */
export async function sealDevice(label, value) {
  const iv = random(12);
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(label) }, await deviceKey(), encoder.encode(JSON.stringify(value)));
  return JSON.stringify({ v: 1, iv: [...iv], body: [...new Uint8Array(body)] });
}
export async function openDevice(label, text) {
  const { iv, body } = JSON.parse(text);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: encoder.encode(label) }, await deviceKey(), new Uint8Array(body));
  return JSON.parse(new TextDecoder().decode(plain));
}
/** 端末の鍵で開く。保管庫が無ければ作る（合言葉なし） */
export async function openVaultDevice() {
  const snapshot = saved();
  const data = JSON.parse(snapshot);
  const key = await deviceKey();
  if (!data) {
    const dek = random(32);
    return ready({ v: 2, device: { wrap: await seal(key, dek) } }, dek, { items: [], pcs: [] }, snapshot, true);
  }
  if (!data.device) throw Error('端末の鍵で包んでいません');
  const dek = await unseal(key, data.device.wrap);
  return ready(header(data), dek, await content(dek, data), snapshot);
}

/** 生体認証で開く */
export async function openVaultBio() {
  if (!bioAvailable()) throw new NoBio();
  const snapshot = saved();
  const data = JSON.parse(snapshot);
  if (!data?.bio) throw new NoBio();
  const dek = await unseal(await bioKey(await prf(data.bio.id, data.bio.salt)), data.bio.wrap);
  return ready(header(data), dek, await content(dek, data), snapshot);
}

const header = data => ({ v: 2, ...(data.wrap ? { salt: data.salt, wrap: data.wrap } : {}), ...(data.bio ? { bio: data.bio } : {}), ...(data.device ? { device: data.device } : {}) });
async function content(dek, data) {
  const value = JSON.parse(new TextDecoder().decode(await unseal(await aesKey(dek), data)));
  return { items: value.items ?? [], pcs: value.pcs ?? [] };
}

async function ready(head, dek, value, snapshot, write = false) {
  const key = await aesKey(dek);
  let last = snapshot;
  let current = value;
  async function save(next) {
    const sealed = await seal(key, encoder.encode(JSON.stringify(next)));
    // ほかのタブが先に書いていたら上書きしない
    if (last !== saved()) throw Error();
    const text = JSON.stringify({ ...head, ...sealed });
    await setItem(name, text);
    last = text;
    current = next;
  }
  if (write) await save(value);
  return {
    items: value.items,
    pcs: value.pcs,
    save,
    get bio() { return !!head.bio; },
    get device() { return !!head.device; },
    /** 端末の鍵でも包む（合言葉で作ってあった保管庫を、次から合言葉なしで開けるようにする） */
    async enableDevice() {
      head.device = { wrap: await seal(await deviceKey(), dek) };
      try { await save(current); }
      catch (e) { delete head.device; throw e; }
    },
    /** この端末の生体認証で開けるようにする（パスキーを 1 つ作り、その PRF で中身の鍵を包む） */
    async enableBio() {
      if (!bioAvailable()) throw new NoBio();
      const salt = random(32);
      const credential = await navigator.credentials.create({ publicKey: {
        rp: { name: 'echo 認証アプリ' },
        user: { id: random(16), name: 'echo', displayName: 'echo 認証アプリ' },
        challenge: random(32), timeout: 60000,
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
        extensions: { prf: { eval: { first: salt } } },
      } });
      const result = credential?.getClientExtensionResults().prf;
      if (!result?.enabled && !result?.results) throw new NoBio();
      const id = [...new Uint8Array(credential.rawId)];
      // 作るときに PRF の値を返さない端末がある。そのときはもう一度だけ生体認証で取る
      const output = result.results?.first ?? await prf(id, salt);
      head.bio = { id, salt: [...salt], wrap: await seal(await bioKey(output), dek) };
      try { await save(current); }
      catch (e) { delete head.bio; throw e; }
    },
    async disableBio() {
      const bio = head.bio;
      delete head.bio;
      try { await save(current); }
      catch (e) { head.bio = bio; throw e; }
    },
  };
}
