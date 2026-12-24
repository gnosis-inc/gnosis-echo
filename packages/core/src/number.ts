// 画面の文字から数を読む・比べる（expectNumber）。カンマ・円・%・全角を読む
import { t } from './i18n';

export type NumberCompare = 'equals' | 'lessThan' | 'lessOrEqual' | 'greaterThan' | 'greaterOrEqual';

export const NUMBER_COMPARES: readonly NumberCompare[] = ['equals', 'lessThan', 'lessOrEqual', 'greaterThan', 'greaterOrEqual'];

const NEGATIVE_MARKS = /[\u25b3\u25b2\u2212\u2013\u2014\uff0d]/g;

/**
 * 文字の中の最初の数を読む。全角は半角に、カンマ・空白・円・¥・$・% は読み飛ばす（12% は 12）。
 * 先頭の △ ▲ − と、かっこ (1,000) は負。pattern があればその最初の括弧（無ければ全体）の文字から読む。
 * 数が無ければ null
 */
export function parseNumber(text: string, pattern?: string): number | null {
  let s = text;
  if (pattern) {
    const m = new RegExp(pattern).exec(s);
    if (!m) return null;
    s = m[1] ?? m[0];
  }
  // 数の境界（空白・改行で区切られた別の数）は残し、桁区切りのカンマだけ除く
  s = s.normalize('NFKC').replace(NEGATIVE_MARKS, '-').replace(/(?<=\d),(?=\d)/g, '');
  const m = /(\()?(-)?\s*[\u00a5$\u20ac\u00a3]?\s*(-)?\s*(\d+(?:\.\d+)?|\.\d+)/.exec(s);
  if (!m) return null;
  const n = Number(m[4]);
  return m[1] || m[2] || m[3] ? -n : n;
}

/** 手に書かれた比べる相手（数か、{{値}} を入れた文字）を数にする。読めなければ null */
export function numberOf(v: string | number): number | null {
  return typeof v === 'number' ? v : parseNumber(v);
}

/** 比べる。within は許す差（既定 0、小数の誤差は 1e-9 まで許す） */
export function compareNumbers(actual: number, op: NumberCompare, expected: number, within = 0): boolean {
  const eps = Math.max(within, 1e-9);
  switch (op) {
    case 'equals':
      return Math.abs(actual - expected) <= eps;
    case 'lessThan':
      return actual < expected;
    case 'lessOrEqual':
      return actual <= expected + eps;
    case 'greaterThan':
      return actual > expected;
    case 'greaterOrEqual':
      return actual >= expected - eps;
  }
}

/** 手から比べ方と相手を取り出す（schema が 1 つだけあることを保証する） */
export function numberQuery(step: Partial<Record<NumberCompare, string | number>>): { op: NumberCompare; to: string | number } | null {
  const found = NUMBER_COMPARES.filter((k) => step[k] !== undefined);
  return found.length === 1 ? { op: found[0], to: step[found[0]]! } : null;
}

export const compareLabel = (op: NumberCompare): string =>
  ({
    equals: t('と等しい'),
    lessThan: t('より小さい'),
    lessOrEqual: t('以下'),
    greaterThan: t('より大きい'),
    greaterOrEqual: t('以上'),
  })[op];
