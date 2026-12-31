// 保管庫とサインインした人の置き場（#1439）。アプリ（iOS・Android）では OS 側にその場で書く（EchoStore）。
// WebView の localStorage は書き込みが遅れ、直後にアプリが止められると消えるため。ブラウザでは localStorage のまま。
// 読むのは同期で使いたいので、起動のときに load で読んでおき、書くときは OS 側に書けてから手元を替える。
const native = () => window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins.EchoStore : null;
const cache = new Map();

/** 起動のときに読む。前の版が localStorage に置いていたものは OS 側へ移す */
export async function load(keys) {
  const store = native();
  if (!store) return;
  for (const key of keys) {
    let { value } = await store.get({ key });
    const old = localStorage.getItem(key);
    if (value == null && old != null) {
      await store.set({ key, value: old });
      value = old;
    }
    if (old != null) localStorage.removeItem(key);
    cache.set(key, value ?? null);
  }
}
export const getItem = key => native() ? cache.get(key) ?? null : localStorage.getItem(key);
export async function setItem(key, value) {
  const store = native();
  if (!store) return localStorage.setItem(key, value);
  await store.set({ key, value });
  cache.set(key, value);
}
export async function removeItem(key) {
  const store = native();
  if (!store) return localStorage.removeItem(key);
  await store.remove({ key });
  cache.set(key, null);
}
