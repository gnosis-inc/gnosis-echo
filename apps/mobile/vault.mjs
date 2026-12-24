const encoder = new TextEncoder();
const random = n => crypto.getRandomValues(new Uint8Array(n));
const name = 'echo.auth.v1';
export const saved = () => localStorage.getItem(name);

export async function openVault(password) {
  const snapshot = saved();
  const data = JSON.parse(snapshot);
  const salt = data ? new Uint8Array(data.salt) : random(16);
  const raw = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
    raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const stored = data ? JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(data.iv) }, key, new Uint8Array(data.body)))) : [];
  // 前の版は端末で足した鍵の配列だけ。今は { items, pcs }（pcs = つないだ PC。#1439）
  const items = Array.isArray(stored) ? stored : stored.items ?? [];
  const pcs = Array.isArray(stored) ? [] : stored.pcs ?? [];
  let last = snapshot;
  async function save(next) {
    const iv = random(12);
    const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(next)));
    if (last !== saved()) throw Error();
    const value = JSON.stringify({ salt: [...salt], iv: [...iv], body: [...new Uint8Array(body)] });
    localStorage.setItem(name, value);
    last = value;
  }
  if (!data) await save({ items: [], pcs: [] });
  return { items, pcs, save };
}
