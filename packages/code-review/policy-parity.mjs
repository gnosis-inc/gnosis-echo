// Python 版の判定との共通部分。製品固有の知識・forge・AI の呼び出しには依存しない。
export const MAX_FIX_ROUNDS = 3;

/** この部品の strict な JSON Schema を検査し、CLI の部分回答を成功にしない。 */
export function matchesSchema(value, schema) {
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    schema.required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => Object.hasOwn(schema.properties, key) && matchesSchema(value[key], schema.properties[key]));
  if (schema.type === 'array') return Array.isArray(value) && value.every((item) => matchesSchema(item, schema.items));
  if (schema.type === 'integer') return Number.isInteger(value);
  return typeof value === schema.type;
}

/** 1 と 2 の違いは、使う人から見た機能が増える・変わるかだけ。古い答えは変えない。 */
export function visibleLevel(judged) {
  if (typeof judged.userVisible !== 'boolean' || ![1, 2].includes(judged.level)) return judged;
  return { ...judged, level: judged.userVisible ? 2 : 1 };
}

export function changesOf(decided) {
  return (decided.userFacingChanges ?? []).filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim());
}

/** 変わることのうち、画面に出ないもの（変わることに無い文は捨てる。古い答えには無いので空） */
export function offScreenOf(decided) {
  const all = new Set(changesOf(decided));
  return [...new Set((Array.isArray(decided.offScreenChanges) ? decided.offScreenChanges : []).filter((c) => typeof c === 'string').map((c) => c.trim()).filter((c) => all.has(c)))];
}

/**
 * 変わることのうち、画面では起こせずテストで確かめるもの（#1134）。[{ change, tests, why }]。
 * 変わることに無い文・根拠のテストが無いもの・画面に出ないものと重なるもの（確かめが重い方を取る）は捨てる。古い答えには無いので空
 */
export function testedOf(decided) {
  const all = new Set(changesOf(decided));
  const off = new Set(offScreenOf(decided));
  const seen = new Set();
  return (Array.isArray(decided.testedChanges) ? decided.testedChanges : []).flatMap((t) => {
    const change = typeof t?.change === 'string' ? t.change.trim() : '';
    const tests = [...new Set((Array.isArray(t?.tests) ? t.tests : []).filter((f) => typeof f === 'string').map((f) => f.trim().replace(/^\.\//, '')).filter(Boolean))].sort().slice(0, 10);
    if (!all.has(change) || off.has(change) || seen.has(change) || !tests.length) return [];
    seen.add(change);
    // 画面で起こせない理由も残す（人が読んで、画面で確かめられるものの逃げを見つけられるように）
    return [{ change, tests, why: typeof t.why === 'string' ? t.why.trim().slice(0, 300) : '' }];
  });
}

/** 見終えて必須修正を残した回だけ数える。同版の引き直しでは回数を使わない。 */
export function countFixRounds({ state, mustFix, errors, unchanged = false }) {
  const before = Number.isInteger(state?.fixRounds) ? state.fixRounds : 0;
  return before + (mustFix.length && !errors && !unchanged ? 1 : 0);
}

export function fixRoundsLeft(state) {
  return Math.max(0, MAX_FIX_ROUNDS - (Number.isInteger(state?.fixRounds) ? state.fixRounds : 0));
}

/** 根拠の有無を文章から決めず、全員 neutral・重い指摘なしという事実だけを数える。 */
export function allQuiet(results) {
  return results.length > 0 && results.every((r) => !r.error && r.output?.effect === 'neutral' &&
    Array.isArray(r.output.findings) && !r.output.findings.some((f) => f.severity === 'high'));
}

export function unbackedRisk3({ level, external, decided, results, state }) {
  return level === 3 && !external && !decided.mustFix?.length && !state?.pendingOwner?.length && allQuiet(results);
}
