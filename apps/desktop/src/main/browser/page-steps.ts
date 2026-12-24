import { t } from '../i18n.ts';

/**
 * 人の見ているタブで手の列を順に起こす（会話の AI の browser_act と、CLI の `gnosis-echo browser act` が同じものを使う）。
 * 知らない手・失敗した手・止める依頼で、そこで終わる（後ろの手は起こさない）。electron に依存しない。
 */

/** 手の 1 つ（Step の JSON。ほかに back / forward / reload） */
export type PageStep = Record<string, unknown> & { action: string; describe: string };
export type PageActResult = { ok: true; note?: string } | { ok: false; reason: string };
export type PageStepResult = { n: number; describe: string; ok: boolean; reason?: string; note?: string };

/** 1 回に頼める手の数 */
export const MAX_PAGE_STEPS = 20;
export const PAGE_ACTIONS = ['goto', 'click', 'fill', 'select', 'press', 'hover', 'scroll', 'upload', 'back', 'forward', 'reload'];

/** 手の列として受け取れるか。だめなら理由 */
export function pageStepsProblem(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return t('steps が空です');
  if (raw.length > MAX_PAGE_STEPS) return t('1 回に {max} 個までです。分けて頼む', { max: MAX_PAGE_STEPS });
  return null;
}

export async function runPageSteps(
  raw: unknown[],
  act: (step: PageStep) => Promise<PageActResult>,
  opts: { stopped?: () => boolean; onStep?: (r: PageStepResult) => void } = {},
): Promise<{ results: PageStepResult[]; stopped: boolean }> {
  const results: PageStepResult[] = [];
  for (const [i, r] of raw.entries()) {
    if (opts.stopped?.()) return { results, stopped: true };
    const step = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const action = String(step.action ?? '');
    const describe = String(step.describe ?? '').trim() || action;
    let res: PageStepResult;
    if (!PAGE_ACTIONS.includes(action)) res = { n: i + 1, describe, ok: false, reason: t('「{action}」はできません（{actions}）', { action, actions: PAGE_ACTIONS.join(' / ') }) };
    else {
      const a = await act({ ...step, action, describe });
      res = a.ok ? { n: i + 1, describe, ok: true, ...(a.note ? { note: a.note } : {}) } : { n: i + 1, describe, ok: false, reason: a.reason };
    }
    results.push(res);
    opts.onStep?.(res);
    if (!res.ok) break;
  }
  return { results, stopped: false };
}

/** 結果を 1 手 1 行の文に（AI・CLI の人向けの出力） */
export function pageStepLines(results: PageStepResult[], stopped: boolean): string {
  const lines = results.map((r) => (r.ok ? `${r.n}. ✅ ${r.describe}${r.note ? t('（{note}）', { note: r.note }) : ''}` : `${r.n}. ❌ ${r.describe}: ${r.reason}`));
  if (stopped) lines.push(t('利用者が止めました。ここで終わり'));
  return lines.join('\n');
}

export const pageText = (v: { url: string; title: string; outline: string }, max = 40_000): string =>
  `URL: ${v.url}\n${t('タイトル')}: ${v.title}\n\n${v.outline.length > max ? `${v.outline.slice(0, max)}\n${t('…(以下省略)')}` : v.outline}`;
