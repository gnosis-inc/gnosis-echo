import { t, tc } from './i18n';
import type { HistoryEntry } from './history';

/**
 * バグ報告（アプリの中のブラウザでやった一連の操作を、1 つの報告に）。
 * 中身は 履歴の範囲（手と写し）＋ その間の console のエラー・失敗した通信 ＋ 誰が・どこで（ブランチ・アカウント・端末）。
 * 形は会話・issue・コピーで同じ Markdown。AI が書き直すのは再現手順と題だけで、技術情報は人の手を経ずそのまま付く。
 */
export type BrowserLog = {
  t: string;
  account: string;
  device: string;
  kind: 'console' | 'request';
  /** console の重さ */
  level?: 'error' | 'warning';
  text: string;
  /** console はその時の画面、request は要求先 */
  url?: string;
  method?: string;
  status?: number;
  /** 出たタブ（ブラウザの中のタブの id）。分からない要求（Service Worker など）は無し */
  tab?: string;
};

export type ReportStep = {
  id: string;
  t: string;
  text: string;
  url: string;
  /** 写しのファイル（_local/history の中） */
  shot?: string;
  /** 着いた先 */
  moved?: string;
  /** その手で失敗した通信の数 */
  fails?: number;
};

export type Report = {
  title: string;
  /** 範囲（ISO） */
  from: string;
  to: string;
  baseUrl: string;
  account: string;
  accountLabel: string;
  device: string;
  branch: string | null;
  head: string | null;
  steps: ReportStep[];
  console: BrowserLog[];
  requests: BrowserLog[];
  /** そのとき当てていた通信の細工（describeRule の文）。再現に要るので常に載せる */
  netRules?: string[];
};

/** 報告に添えるもの（人が選ぶ） */
export type ReportInclude = { console: boolean; requests: boolean };

/** 履歴の範囲（from〜to の時刻）を報告の手にする。区切りは外す */
export function reportSteps(entries: HistoryEntry[], from: string, to: string): ReportStep[] {
  const out: ReportStep[] = [];
  for (const e of entries) {
    if (e.kind === 'mark' || e.t < from || e.t > to) continue;
    if (e.kind === 'nav') {
      out.push({ id: e.id, t: e.t, text: `${NAV_TEXT[e.how]} ${e.url}`, url: e.url, shot: e.shot });
    } else {
      out.push({ id: e.id, t: e.t, text: e.step.describe, url: e.url, shot: e.shot, moved: e.moved?.url, fails: e.fails });
    }
  }
  return out;
}

const NAV_TEXT: Record<Extract<HistoryEntry, { kind: 'nav' }>['how'], string> = {
  open: t('開く'),
  typed: t('URL を入れて開く'),
  back: t('戻る'),
  forward: t('進む'),
  reload: t('再読み込み'),
  link: tc('nav', '移動'),
};

/** 題の既定: 最後の手の画面 */
export function defaultReportTitle(steps: ReportStep[]): string {
  const last = steps[steps.length - 1];
  if (!last) return '';
  const where = pathOf(last.moved ?? last.url);
  // 手の文の頭の移動の言葉（NAV_TEXT）と、日本語の「〜する」の「する」を落とす
  const what = Object.values(NAV_TEXT).reduce((s, w) => (s.startsWith(`${w} `) ? s.slice(w.length + 1) : s), last.text.replace(/する$/, ''));
  return t('{where} で {what}', { where, what }).trim();
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}` || '/';
  } catch {
    return url;
  }
}

function clockOf(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 報告の本文（Markdown）。写しは本文に入らない（会話には添付として付く） */
export function reportMarkdown(r: Report, opts: { include: ReportInclude; note?: string; steps?: string[]; expected?: string; actual?: string }): string {
  const lines: string[] = [];
  const when = new Date(r.from);
  const day = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}`;
  const tags = [r.branch ? `${r.branch}${r.head ? ` @ ${r.head}` : ''}` : null, `${r.accountLabel} · ${r.device}`, `${day} ${t('{from}〜{to}', { from: clockOf(r.from), to: clockOf(r.to) })}`].filter(Boolean);
  lines.push(tags.join(t(' ｜ ')), '', t('対象: {url}', { url: r.baseUrl }), '');
  lines.push(t('## 再現手順'), '');
  const steps = opts.steps && opts.steps.length > 0 ? opts.steps : r.steps.map((s) => `${s.text}${s.moved ? t('（→ {path}）', { path: pathOf(s.moved) }) : ''}${s.fails ? t('（通信の失敗 {n}）', { n: s.fails }) : ''}`);
  steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  lines.push('');
  if (opts.expected) lines.push(t('## 期待'), '', opts.expected, '');
  if (opts.actual) lines.push(t('## 実際'), '', opts.actual, '');
  if (opts.note && opts.note.trim()) lines.push(t('## 補足'), '', opts.note.trim(), '');
  if (r.netRules && r.netRules.length > 0) {
    lines.push(t('## 通信の細工'), '');
    for (const rule of r.netRules) lines.push(`- \`${rule}\``);
    lines.push('');
  }
  lines.push(...browserLogsLines(opts.include.console ? r.console : [], opts.include.requests ? r.requests : []));
  return lines.join('\n').replace(/\n+$/, '\n');
}

/** console のエラー・警告と失敗した通信の節（Markdown の行）。バグ報告と Issue（#1434）で同じ形 */
export function browserLogsLines(consoleLogs: BrowserLog[], requests: BrowserLog[]): string[] {
  const lines: string[] = [];
  if (consoleLogs.length > 0) {
    lines.push(`## console${t('（{v}）', { v: consoleLogs.length })}`, '', '```');
    for (const c of consoleLogs) lines.push(`${clockOf(c.t)} ${c.level ?? ''} ${c.text}`.trim());
    lines.push('```', '');
  }
  if (requests.length > 0) {
    lines.push(t('## 失敗した通信（{n}）', { n: requests.length }), '', '```');
    for (const q of requests) lines.push(`${clockOf(q.t)} ${q.method ?? ''} ${q.url ?? ''} → ${q.status ?? q.text}`.replace(/\s+/g, ' ').trim());
    lines.push('```', '');
  }
  return lines;
}

/** Issue の本文の後ろに足す「画面の URL・console・失敗した通信」（#1434。人の書いた本文はそのまま、送るときに足す） */
export function issueContextMarkdown(
  c: { urls: string[]; steps?: ReportStep[]; console: BrowserLog[]; requests: BrowserLog[] },
  include: { logs: boolean; steps?: boolean },
): string {
  const lines: string[] = [];
  const urls = [...new Set(c.urls.filter(Boolean))];
  if (urls.length > 0) lines.push(t('## 画面'), '', ...urls.map((u) => `- ${u}`), '');
  // 直前の操作（開いた URL・押したところ）。その画面に着くまでの道筋
  if (include.steps !== false && c.steps && c.steps.length > 0) {
    lines.push(t('## 直前の操作'), '');
    c.steps.forEach((s, i) => {
      const where = s.text.includes(s.url) ? '' : ` — ${s.url}`;
      const moved = s.moved && s.moved !== s.url ? t('（→ {path}）', { path: pathOf(s.moved) }) : '';
      const fails = s.fails ? t('（通信の失敗 {n}）', { n: s.fails }) : '';
      lines.push(`${i + 1}. ${clockOf(s.t)} ${s.text}${where}${moved}${fails}`);
    });
    lines.push('');
  }
  if (include.logs) lines.push(...browserLogsLines(c.console, c.requests));
  return lines.join('\n').replace(/\n+$/, '');
}

/**
 * Issue の本文（人の書いた本文 ＋ issueContextMarkdown）と、入り切らないときの短い版。先頭が全文、後ろほど短い。
 * 作成画面は URL で本文を渡すので長さに上限がある。省く順は console・通信の失敗 → 古い操作（直前の方ほど残す）。省いたことは本文に書く（#1668）
 */
export function issueBodies(memo: string, c: Parameters<typeof issueContextMarkdown>[0], include: { logs: boolean; steps?: boolean }): string[] {
  const join = (...parts: string[]) => parts.filter(Boolean).join('\n\n');
  const bodies = [join(memo.trim(), issueContextMarkdown(c, include))];
  const hasLogs = include.logs && c.console.length + c.requests.length > 0;
  const noLogs = hasLogs ? t('（入り切らないため、console と失敗した通信を省きました）') : '';
  if (hasLogs) bodies.push(join(memo.trim(), issueContextMarkdown(c, { ...include, logs: false }), noLogs));
  const steps = include.steps === false ? [] : (c.steps ?? []);
  for (let cut = 1; cut <= steps.length; cut++) {
    bodies.push(join(memo.trim(), issueContextMarkdown({ ...c, steps: steps.slice(cut) }, { ...include, logs: false }), noLogs, t('（入り切らないため、古い操作 {n} 件を省きました）', { n: cut })));
  }
  return bodies;
}
