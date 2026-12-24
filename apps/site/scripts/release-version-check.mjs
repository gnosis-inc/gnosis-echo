// 出す版（Cut Release・release ブランチ）が、いま配っている版（両 OS）より新しいかを確かめる（.github/workflows/package.yml）。
//
//   node apps/site/scripts/release-version-check.mjs <出す版> [--allow-same]
//
// --allow-same は公開ジョブの再実行用（途中まで置いた同じ版が既に見えている）。同じ版は通し、古い版だけ止める。
// 同じ版・古い版なら 1 で終わる（latest*.yml を古い版で置き換えると、配った版への更新が巻き戻る）。
// /api/release が 404 のときは、まだ何も配っていない（最初の版）。それ以外で読めなければ、確かめられないので止める。
import { fileURLToPath } from 'node:url';
import { config } from '../site.config.mjs';

/** semver の大小（-1 / 0 / 1）。pre-release（1.0.0-beta）は同じ版の正式より小さい */
export function compareVersions(a, b) {
  const parse = (v) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim());
    if (!m) throw new Error(`版の形が読めません: ${v}`);
    return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn && Number(p) !== Number(q)) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/** /api/release の中身から、配っている版（両 OS の一番新しいもの）。何も無ければ null */
export function liveVersion(info) {
  if (!info) return null;
  const versions = [info.version, ...Object.values(info.assets ?? {}).map((a) => a?.version)].filter((v) => typeof v === 'string' && v);
  return versions.reduce((max, v) => (max === null || compareVersions(v, max) > 0 ? v : max), null);
}

/** 出してよいか。理由つき */
export function checkNewer(version, info, { allowSame = false } = {}) {
  const live = liveVersion(info);
  if (live === null) return { ok: true, live, why: 'まだ何も配っていません（最初の版）' };
  const c = compareVersions(version, live);
  if (c > 0) return { ok: true, live, why: `${live} → ${version}` };
  if (c === 0 && allowSame) return { ok: true, live, why: `${version} は置いてある途中か置き終えています（再実行。置いた分は照らして飛ばす）` };
  return { ok: false, live, why: c === 0 ? `${version} はもう配っています。apps/desktop/package.json の version を上げてから release に入れてください` : `いま配っている ${live} より古い ${version} は出せません（配った版への更新が巻き戻る）` };
}

async function readLive(origin) {
  const res = await fetch(`${origin}/api/release`, { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${origin}/api/release が ${res.status} を返しました。配っている版を確かめられないので止めます`);
  return res.json();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = process.argv[2];
  if (!version) {
    console.error('使い方: node apps/site/scripts/release-version-check.mjs <出す版>');
    process.exit(2);
  }
  try {
    const r = checkNewer(version, await readLive(config.origin), { allowSame: process.argv.includes('--allow-same') });
    console.log(r.why);
    if (!r.ok) {
      console.log(`::error::${r.why}`);
      process.exit(1);
    }
  } catch (e) {
    console.log(`::error::${e.message}`);
    process.exit(1);
  }
}
