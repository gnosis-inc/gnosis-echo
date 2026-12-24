import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import YAML, { type Document, isMap, isNode, isSeq, visit, YAMLMap } from 'yaml';

/**
 * 人も書く YAML（project.yaml・テスト・遷移図）を、コメント・並び・書き方を残したまま書き換える。
 * 読んだ値（既定値を埋めた形）と書きたい値を比べ、変わったところだけを今のファイルの文書に当てる。
 * ファイルに無い項目は、既定値のままなら足さない（人が変えたものだけが増える）
 */

type Plain = Record<string, unknown>;

/** undefined の項目を落とした、ただのデータ（比べるため） */
function plain(v: unknown): unknown {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

function isPlain(v: unknown): v is Plain {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 並びの中の同じものか（id があれば id で、無ければ中身で） */
function sameItem(a: unknown, b: unknown): boolean {
  if (isPlain(a) && isPlain(b) && typeof a.id === 'string') return a.id === b.id;
  return isDeepStrictEqual(a, b);
}

/** 中身の変わった同じ位置の要素か（id の違うものは別物）。数が同じ並びの中で一部を直したとき、その要素のコメントを残す */
function samePlace(a: unknown, b: unknown): boolean {
  return !(isPlain(a) && isPlain(b) && typeof a.id === 'string' && a.id !== b.id);
}

/** lean = 新しく作る map の中でも、既定値と同じ項目を書かない（中の項目に既定値が無いと読めなくなるので、読み直しで確かめる） */
function merge(doc: Document, node: unknown, before: unknown, after: unknown, lean: boolean): unknown {
  if (node !== undefined && isDeepStrictEqual(before, after)) return node;
  if (isPlain(before) && isPlain(after) && (node === undefined || isMap(node))) {
    const map = node ?? new YAMLMap();
    for (const key of Object.keys(before)) if (!(key in after)) map.delete(key);
    for (const [key, value] of Object.entries(after)) {
      const child = map.get(key, true);
      // ファイルに無く、読んだ値（既定値）と同じなら書かない
      if (child === undefined && (node !== undefined || lean) && isDeepStrictEqual(before[key], value)) continue;
      map.set(key, merge(doc, child, before[key], value, lean));
    }
    return map;
  }
  if (Array.isArray(before) && Array.isArray(after) && isSeq(node) && node.items.length === before.length) {
    const used = new Set<number>();
    const same = before.length === after.length;
    node.items = after.map((value, i) => {
      let at = before.findIndex((b, j) => !used.has(j) && sameItem(b, value));
      if (at < 0 && same && !used.has(i) && samePlace(before[i], value) && !after.some((a, k) => k !== i && sameItem(before[i], a))) at = i;
      if (at < 0) return doc.createNode(value);
      used.add(at);
      return merge(doc, node.items[at], before[at], value, lean);
    });
    return node;
  }
  // 値を差し替えても、その値に付いたコメント（行末・前の行）は引き継ぐ
  const created = doc.createNode(after);
  if (isNode(node)) {
    created.comment = node.comment;
    created.commentBefore = node.commentBefore;
    created.spaceBefore = node.spaceBefore;
  }
  return created;
}

/**
 * text を before → after の差分だけ書き換えた YAML。text が読めない・一番上が map でない・別名（&a と *a）を使っているときは
 * null（呼ぶ側で丸ごと書く）。別名の元を書き換えると、変えていない側まで変わるため
 */
export function rewriteYaml(text: string, before: unknown, after: unknown, lean = true): string | null {
  const doc = YAML.parseDocument(text);
  if (doc.errors.length > 0 || !isMap(doc.contents)) return null;
  let aliased = false;
  visit(doc, { Alias: () => { aliased = true; return visit.BREAK; } });
  if (aliased) return null;
  doc.contents = merge(doc, doc.contents, plain(before), plain(after), lean) as typeof doc.contents;
  return doc.toString();
}

/**
 * file を書き換える。今のファイルがあれば diff（ファイルの中身 → [読んだ値, 書きたい値]）の差分だけを当てる。
 * 書いた結果は読み直して書きたい値になるものだけを使い（読めない・違うなら、残すより正しさを取る）、
 * 無い・読めない・どの書き方も合わないときは fresh を丸ごと書く
 */
export function writeYamlKeeping(file: string, fresh: unknown, diff: (raw: unknown) => [before: unknown, after: unknown]): void {
  const reads = (text: string) => {
    try {
      return diff(YAML.parse(text));
    } catch {
      return null;
    }
  };
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const now = text === null ? null : reads(text);
  let out: string | null = null;
  if (text !== null && now) {
    const [before, after] = now;
    const fits = (candidate: string | null) => {
      const back = candidate === null ? null : reads(candidate);
      return back !== null && isDeepStrictEqual(plain(back[0]), plain(after));
    };
    // まず既定値をなるべく書かない形、合わなければ新しく作る項目は全部書く形
    out = [true, false].map((lean) => rewriteYaml(text, before, after, lean)).find(fits) ?? null;
  }
  fs.writeFileSync(file, out ?? YAML.stringify(fresh), 'utf8');
}
