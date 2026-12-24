import type { StorageCookie, StorageOrigin, StorageState } from '@gnosis-echo/core';

/**
 * 同じ保存ファイルを 2 つのブラウザが使うとき（同じリポジトリのブランチ同士 #1346）の書き戻し。
 * base = このブラウザが最後に読んだ・書いた保存、mine = このブラウザの今、theirs = ファイルの今（ほかのブラウザが書いた）。
 * このブラウザが変えた Cookie・origin だけを mine から取り、ほかは theirs のまま残す（古い方が新しいログイン状態を上書きしない）
 */
export function mergeStorageState(base: StorageState, mine: StorageState, theirs: StorageState): StorageState {
  const cookieKey = (c: StorageCookie) => `${c.name}\0${c.domain}\0${c.path}`;
  return {
    cookies: mergeBy(base.cookies, mine.cookies, theirs.cookies, cookieKey),
    origins: mergeOrigins(base.origins, mine.origins, theirs.origins),
  };
}

/**
 * origin は丸ごとでなく、localStorage はキーごと・IndexedDB はデータベースごとに混ぜる。表示の設定を 1 つ変えただけの
 * 古いブラウザが、同じ origin の古いトークンまで書き戻して、ほかのブラウザの新しい Cookie と組み合わさらないように
 */
function mergeOrigins(base: StorageOrigin[], mine: StorageOrigin[], theirs: StorageOrigin[]): StorageOrigin[] {
  const at = (list: StorageOrigin[], origin: string) => list.find((o) => o.origin === origin);
  const origins = [...new Set([...theirs, ...base, ...mine].map((o) => o.origin))];
  const out: StorageOrigin[] = [];
  for (const origin of origins) {
    const b = at(base, origin);
    const m = at(mine, origin);
    const t = at(theirs, origin);
    const localStorage = mergeBy(b?.localStorage ?? [], m?.localStorage ?? [], t?.localStorage ?? [], (x) => x.name);
    const indexedDB = mergeBy(b?.indexedDB ?? [], m?.indexedDB ?? [], t?.indexedDB ?? [], (x) => x.name);
    // 中身が無くなった origin は、このブラウザが消した・どちらにも無いなら書かない（空のまま置かれていたものは残す）
    if (localStorage.length === 0 && indexedDB.length === 0 && (!(t ?? m) || (b && !m))) continue;
    out.push({ origin, localStorage, ...(indexedDB.length > 0 || (m ?? t)?.indexedDB ? { indexedDB } : {}) });
  }
  return out;
}

function mergeBy<T>(base: T[], mine: T[], theirs: T[], key: (x: T) => string): T[] {
  const b = new Map(base.map((x) => [key(x), x]));
  const m = new Map(mine.map((x) => [key(x), x]));
  const out = new Map(theirs.map((x) => [key(x), x]));
  for (const k of new Set([...b.keys(), ...m.keys()])) {
    const before = b.get(k);
    const now = m.get(k);
    // このブラウザが変えていないものは、ファイルの今のまま
    if (JSON.stringify(before) === JSON.stringify(now)) continue;
    if (now === undefined) out.delete(k);
    else out.set(k, now);
  }
  return [...out.values()];
}
