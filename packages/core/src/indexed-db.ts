/**
 * ログイン状態の保存（storageState）の IndexedDB の分。アプリの中のブラウザの preload からも読むので、
 * node のモジュールに依存しない（fs 等を import しない）。
 */

/**
 * IndexedDB のデータベース 1 つ（Playwright の `storageState({ indexedDB: true })` と同じ形）。
 * Firebase Auth などはログインのトークンをここに置く（Cookie と localStorage だけ戻すと「未ログイン」に見える）。
 * key / value は JSON で表せる値。Playwright は表せない値（Date・バイナリ等）を keyEncoded / valueEncoded に書く
 */
export type StorageIndexedDB = {
  name: string;
  version: number;
  stores: Array<{
    name: string;
    autoIncrement: boolean;
    keyPath?: string;
    keyPathArray?: string[];
    records: Array<{ key?: unknown; keyEncoded?: unknown; value?: unknown; valueEncoded?: unknown }>;
    indexes: Array<{ name: string; keyPath?: string; keyPathArray?: string[]; multiEntry: boolean; unique: boolean }>;
  }>;
};

/** 1 つの origin の IndexedDB で書き出す上限（字数）。これを超えるデータベースは書き出さない（大きなキャッシュで保存が膨らまないよう） */
export const INDEXED_DB_MAX_CHARS = 2_000_000;

/**
 * ページの中で評価する式（Promise）。その origin の IndexedDB を StorageIndexedDB の形で読み、
 * `{ databases, skipped }` を返す。JSON で表せない値（Date・バイナリ等。オブジェクトの undefined のプロパティは落として通す）を含むデータベースと、大きすぎるものは
 * skipped に名前だけ（前に保存した分があれば残す）。IndexedDB が無ければ null
 */
export const indexedDbCollectScript = `(async () => {
  if (!globalThis.indexedDB || !indexedDB.databases) return null;
  const req = (r) => new Promise((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  const plain = (v) => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
    if (typeof v === 'number') return Number.isFinite(v);
    if (Array.isArray(v)) return v.every(plain);
    // 値が undefined のプロパティは JSON にすると落ちるだけ（Firebase Auth のユーザーは displayName 等が undefined）
    if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.values(v).every((x) => x === undefined || plain(x));
    return false;
  };
  const databases = [];
  const skipped = [];
  for (const info of await indexedDB.databases()) {
    if (!info.name || !info.version) continue;
    let db;
    try {
      db = await req(indexedDB.open(info.name));
    } catch {
      skipped.push(info.name);
      continue;
    }
    try {
      const names = [...db.objectStoreNames];
      const stores = [];
      let ok = true;
      if (names.length > 0) {
        const tx = db.transaction(names, 'readonly');
        for (const name of names) {
          const os = tx.objectStore(name);
          const keys = await req(os.getAllKeys());
          const values = await req(os.getAll());
          const records = [];
          for (let i = 0; i < keys.length; i++) {
            if (!plain(values[i]) || (os.keyPath === null && !plain(keys[i]))) { ok = false; break; }
            records.push(os.keyPath === null ? { key: keys[i], value: values[i] } : { value: values[i] });
          }
          if (!ok) break;
          const indexes = [...os.indexNames].map((n) => {
            const ix = os.index(n);
            return { name: ix.name, ...(Array.isArray(ix.keyPath) ? { keyPathArray: ix.keyPath } : { keyPath: ix.keyPath }), multiEntry: ix.multiEntry, unique: ix.unique };
          });
          stores.push({ name, autoIncrement: os.autoIncrement, ...(Array.isArray(os.keyPath) ? { keyPathArray: os.keyPath } : typeof os.keyPath === 'string' ? { keyPath: os.keyPath } : {}), records, indexes });
        }
      }
      const one = { name: info.name, version: info.version, stores };
      if (ok && JSON.stringify(one).length <= ${INDEXED_DB_MAX_CHARS}) databases.push(one);
      else skipped.push(info.name);
    } finally {
      db.close();
    }
  }
  return { databases, skipped };
})()`;

/**
 * 保存してあった IndexedDB をページに入れる（アプリの中のブラウザの preload が、ページのスクリプトより先に呼ぶ）。
 * データベースを作る更新（upgradeneeded）の中でストアとレコードまで入れるので、ページの open はそれが終わるまで待たされ、
 * 空のデータベースを先に読まれない。もうあるデータベースには触らない。valueEncoded / keyEncoded のレコード
 * （Playwright が JSON で表せない値を書いたもの）は戻せないので飛ばす
 */
export function restoreIndexedDB(factory: { open(name: string, version: number): unknown }, databases: StorageIndexedDB[]): void {
  type Req = { result: unknown; onupgradeneeded: (() => void) | null; onsuccess: (() => void) | null; onerror: (() => void) | null };
  type Db = { createObjectStore(name: string, o: { autoIncrement: boolean; keyPath?: string | string[] }): Os; close(): void };
  type Os = { createIndex(n: string, k: string | string[], o: { unique: boolean; multiEntry: boolean }): void; add(v: unknown, k?: unknown): void };
  for (const d of databases) {
    try {
      const r = factory.open(d.name, d.version) as Req;
      r.onupgradeneeded = () => {
        const db = r.result as Db;
        for (const st of d.stores) {
          const os = db.createObjectStore(st.name, { autoIncrement: st.autoIncrement, keyPath: st.keyPathArray ?? st.keyPath });
          for (const ix of st.indexes) os.createIndex(ix.name, ix.keyPathArray ?? ix.keyPath ?? '', { unique: ix.unique, multiEntry: ix.multiEntry });
          for (const rec of st.records) {
            if (rec.valueEncoded !== undefined || rec.keyEncoded !== undefined) continue;
            try {
              if (rec.key === undefined) os.add(rec.value);
              else os.add(rec.value, rec.key);
            } catch {
              // 入らないレコード（キーの重なり等）は飛ばす
            }
          }
        }
      };
      r.onsuccess = () => (r.result as Db).close();
      r.onerror = () => undefined;
    } catch {
      // 開けない（名前や版が不正）
    }
  }
}
