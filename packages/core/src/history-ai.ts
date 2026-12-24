import { t } from './i18n';
import type { HistoryEntry } from './history';
import type { Step } from './schema';

/**
 * 操作の履歴を区切りごとにまとめ、AI に渡す形（「今やったのをテストにして」）にする。純粋な関数だけ。
 * 入力した値は `{{名前}}` に置き換えて渡さない（値は手元の履歴にだけ残る）。
 */
export type HistorySection = {
  /** 区切り。先頭の区切りより前の手は null */
  mark: Extract<HistoryEntry, { kind: 'mark' }> | null;
  rows: Array<Exclude<HistoryEntry, { kind: 'mark' }>>;
};

/** 区切りごとにまとめる（古い順のまま） */
export function groupHistory(items: HistoryEntry[]): HistorySection[] {
  const out: HistorySection[] = [];
  let cur: HistorySection | null = null;
  for (const it of items) {
    if (it.kind === 'mark') {
      cur = { mark: it, rows: [] };
      out.push(cur);
      continue;
    }
    if (!cur) {
      cur = { mark: null, rows: [] };
      out.push(cur);
    }
    cur.rows.push(it);
  }
  return out;
}

/** いまの区切り（最後の区切りから後）の手。区切りが無ければ全部 */
export function currentSection(items: HistoryEntry[]): HistorySection {
  const sections = groupHistory(items);
  return sections[sections.length - 1] ?? { mark: null, rows: [] };
}

/** 対象の URL の中なら、そのパス（クエリ付き）。外なら null */
function pathWithin(url: string, baseUrl: string): string | null {
  try {
    const u = new URL(url);
    const b = new URL(baseUrl);
    if (u.origin !== b.origin) return null;
    return `${u.pathname}${u.search}` || '/';
  } catch {
    return null;
  }
}

/** 区切りの中の手を Step の列にする。移動（nav）は goto に。戻る・進む・再読み込みは手にしない */
export function sectionSteps(section: HistorySection, baseUrl: string): Step[] {
  const out: Step[] = [];
  for (const r of section.rows) {
    if (r.kind === 'nav') {
      if (r.how === 'back' || r.how === 'forward' || r.how === 'reload') continue;
      const p = pathWithin(r.url, baseUrl);
      if (p) out.push({ action: 'goto', path: p, describe: t('{name} を開く', { name: r.title || p }) });
      continue;
    }
    out.push(r.step);
  }
  return out;
}

/**
 * AI に渡す形。手は Step のまま、入力した値だけ `{{名前}}`（手の文「〜」に入力する から。重なれば 2・3）に置き換える。
 * パスワード欄の値は記録の時点で空
 */
export function historyForAi(section: HistorySection, baseUrl: string): { title: string; steps: Step[]; values: string[]; text: string } {
  const raw = sectionSteps(section, baseUrl);
  const values: string[] = [];
  const steps = raw.map((st) => {
    if (st.action !== 'fill' || !st.value) return st;
    // 手の文は記録スクリプトが書く（日本語の「〜」に入力する。英語なら "〜" の引用）
    const m = /「(.+?)」に入力する/.exec(st.describe) ?? /"(.+?)"/.exec(st.describe);
    let name = (m?.[1] ?? t('値')).replace(/[{}]/g, '').trim() || t('値');
    const base = name;
    for (let i = 2; values.includes(name); i++) name = `${base}${i}`;
    values.push(name);
    return { ...st, value: `{{${name}}}` } as Step;
  });
  const title = section.mark?.title ?? steps.find((s) => s.action !== 'goto')?.describe ?? t('操作');
  const lines = [`# ${title}`, ''];
  const first = section.rows[0];
  if (first) lines.push(t('アカウント: {account} ／ 端末: {device}', { account: first.account, device: first.device }), '');
  lines.push(t('## 手（した順）'), '');
  steps.forEach((st, i) => lines.push(`${i + 1}. ${st.describe}`));
  lines.push('', t('## 手の定義（JSON。このまま使える）'), '', '```json', JSON.stringify(steps, null, 2), '```', '');
  if (values.length > 0) lines.push(t('## 値（人が後で入れる。{{名前}} のまま残す）'), '', ...values.map((v) => `- {{${v}}}`), '');
  return { title, steps, values, text: lines.join('\n') };
}

/** いまの区切りを AI に渡す文。手が無ければ null */
export function historyForAiText(items: HistoryEntry[], baseUrl: string): string | null {
  const r = historyForAi(currentSection(items), baseUrl);
  return r.steps.length > 0 ? r.text : null;
}
