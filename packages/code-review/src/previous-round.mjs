// 回し直しで、前の回の判断を各段へ引き継ぐ（#1396）。毎回ゼロから判断すると、変わっていない箇所で値が振れるため。
// 渡すのは前の回の結論・理由（gitleaks を通して残したもの）と、前の回から PR 自体の差分が変わったファイルの名前だけ。
// 変わったファイルは、版どうしの差分でなく「前の回の PR の差分」と「今の PR の差分」をファイルごとに比べて出す
// （main を取り込んでも main 側の変化が混ざらないように）。
import { sh } from '../runtime.mjs';
import { reviewContext } from './context.mjs';

const MAX_FILES = 100;

/** 差分をファイルごとに分ける（キーは変更後のパス） */
export function splitFiles(diff) {
  const out = new Map();
  let current = null;
  for (const line of String(diff ?? '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = [];
      out.set(line.split(' b/').at(-1), current);
    }
    if (current) current.push(line);
  }
  return out;
}

/** 比べる形。index 行と hunk の行番号は外す（main を取り込んで行番号だけずれたものを変化と見ない） */
const comparable = (lines = []) => lines.filter((l) => !l.startsWith('index ')).map((l) => l.replace(/^@@ [^@]* @@/, '@@')).join('\n');

/** 前の回の PR の差分と今の PR の差分を比べ、変わったファイルと変わっていないファイル */
export function changedFiles(previousDiff, diff) {
  const before = splitFiles(previousDiff);
  const after = splitFiles(diff);
  const all = [...new Set([...before.keys(), ...after.keys()])].sort();
  const changed = all.filter((f) => comparable(before.get(f)) !== comparable(after.get(f)));
  return { changed, same: all.filter((f) => before.has(f) && after.has(f) && !changed.includes(f)) };
}

/** ある版の PR の差分（取り込み先との分岐点から）。版が手元に無ければ null */
export function prDiffAt(head) {
  try {
    const base = sh('git', ['merge-base', reviewContext()?.policy.policyHead ?? 'origin/main', head]);
    return sh('git', ['-c', 'core.quotepath=false', 'diff', '--no-renames', '--no-ext-diff', base, head]);
  } catch {
    return null;
  }
}

/**
 * 前の回（最後に見終えた回）から引き継ぐもの。見終えた回が無ければ null。
 * onlyBase = 版は進んだが PR 自体の差分は同じ（main の取り込みだけ）
 */
export function carriedFrom({ previous, head, diffAt = prDiffAt }) {
  const seen = previous?.state?.seen;
  if (!seen || ![0, 1, 2, 3].includes(seen.level) || typeof seen.head !== 'string') return null;
  const why = previous.state.aiHead === seen.head && typeof previous.state.why === 'string' ? previous.state.why : '';
  const base = { level: seen.level, why, head: seen.head, sameHead: seen.head === head };
  if (base.sameHead) return { ...base, changed: [], same: [], unavailable: false, onlyBase: false };
  const before = diffAt(seen.head);
  const after = before === null ? null : diffAt(head);
  if (before === null || after === null) return { ...base, changed: [], same: [], unavailable: true, onlyBase: false };
  const { changed, same } = changedFiles(before, after);
  return { ...base, changed, same, unavailable: false, onlyBase: changed.length === 0 };
}

const list = (files) => (files.length ? `${files.slice(0, MAX_FILES).join('、')}${files.length > MAX_FILES ? ` ほか ${files.length - MAX_FILES} 件` : ''}` : 'なし');

/** 各段の指示に足す節 */
export function carriedSection(carried) {
  if (!carried) return null;
  const lines = ['# 前の回の判断（引き継ぎ）', '', `前の回（版 ${carried.head.slice(0, 7)}）の最終のリスク: ${carried.level}`];
  if (carried.why) lines.push('', `理由: ${carried.why}`);
  if (carried.sameHead) lines.push('', '今回は前の回と同じ版を見ています。');
  else if (carried.unavailable) lines.push('', '前の回の版が手元に無いので、変わったファイルを出せませんでした。');
  else {
    lines.push('', `前の回から PR 自体の差分が変わったファイル: ${list(carried.changed)}`, `変わっていないファイル: ${list(carried.same)}`);
    if (carried.onlyBase) lines.push('', '**PR 自体の差分は前の回と同じです（main の取り込みだけ）。** 前の回と違う値にするなら、前の回の判断の何を見落としていたかを `why` に書いてください。');
  }
  lines.push('', '前の回の判断は材料で、従う規則ではありません。今の版を差分とコードから判断してください。前の回から変わっていない箇所を理由に前の回と違う値にするなら、前の回の判断のどこが誤っていたかの根拠を `why` に書いてください。重大な見落としに気づいたなら、遠慮なく直してください。');
  return lines.join('\n');
}
