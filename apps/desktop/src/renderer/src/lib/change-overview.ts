/**
 * 変更を開いた本文（ChangeOverview.tsx）の純粋な部分（test/change-overview.test.mjs）。
 * AI の確認（ReviewRun）から、何が変わったか・画面ごとの付箋・画面の無い変更・流したテストの数を作る。
 * 実際の確認結果と、コードからの見立ては別々に扱う。
 */
import type { ReviewEvidence, ReviewRun, ReviewTarget } from '../../../main/review/types';
import { t } from './i18n';

/** where があれば、押すとコードの その場所が開く（コードレビューの指摘） */
export type ChangeNote = { kind: 'warn' | 'idea' | 'info'; label: string; text: string; where?: { file: string; line: number | null } };

/** 変わったファイルをフォルダごとに（AI を待たずに出す分）。フォルダは多い順、同じならパス順 */
export function groupFiles(files: ReadonlyArray<{ path: string; status: string }>): Array<{ dir: string; names: string[] }> {
  const groups = new Map<string, string[]>();
  for (const f of files) {
    const at = f.path.lastIndexOf('/');
    const dir = at < 0 ? '' : f.path.slice(0, at), name = at < 0 ? f.path : f.path.slice(at + 1);
    groups.set(dir, [...(groups.get(dir) ?? []), name]);
  }
  return [...groups].map(([dir, names]) => ({ dir, names })).sort((a, b) => b.names.length - a.names.length || a.dir.localeCompare(b.dir));
}

export type DiffLine = { kind: 'hunk' | 'add' | 'del' | 'ctx'; text: string; oldNo?: number; newNo?: number };

/** unified diff の差分（git / GitHub / GitLab の patch）を行に。@@ の見出しから行番号を数える */
export function parsePatch(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = 0, newNo = 0;
  for (const line of patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) { oldNo = Number(hunk[1]); newNo = Number(hunk[2]); out.push({ kind: 'hunk', text: line }); continue; }
    if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('\\')) continue;
    if (line.startsWith('+')) out.push({ kind: 'add', text: line.slice(1), newNo: newNo++ });
    else if (line.startsWith('-')) out.push({ kind: 'del', text: line.slice(1), oldNo: oldNo++ });
    else if (out.length) out.push({ kind: 'ctx', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
  }
  // 最後の空行（patch の末尾の改行）は出さない
  while (out.length && out.at(-1)!.kind === 'ctx' && out.at(-1)!.text === '') out.pop();
  return out;
}

export function patchCounts(lines: readonly DiffLine[]): { add: number; del: number } {
  return { add: lines.filter((l) => l.kind === 'add').length, del: lines.filter((l) => l.kind === 'del').length };
}

/** そのファイルが関わる変わった画面（AI の確認の対象の関連ファイル・フォルダ。フォルダは / で終わる） */
export function screensOfFile(run: ReviewRun | null, path: string): ReviewTarget[] {
  return (run?.targets ?? []).filter((x) => x.sources.some((s) => s === path || (s.endsWith('/') && path.startsWith(s))));
}

/** 経過（AI が作っている間に出す）。1 分未満は秒、それ以上は分と秒 */
export function elapsedText(since: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return s < 60 ? t('{s} 秒', { s }) : t('{m} 分 {s} 秒', { m: Math.floor(s / 60), s: s % 60 });
}

/** その側の最後の写真 */
export function sideImage(target: ReviewTarget, side: 'before' | 'after'): ReviewEvidence | undefined {
  return target.evidence.filter((e) => e.side === side && e.image).at(-1);
}

/**
 * 画面の付箋。最後の結果が「違った」ならデグレの疑い、確かめられなかったならその理由。
 * AI の仮説は、再現したものを疑い、影響が大きくまだ試していないものを改善の気づきとして出す
 */
export function changeNotes(target: ReviewTarget, max = 3): { notes: ChangeNote[]; more: number } {
  const notes: ChangeNote[] = [];
  const last = target.results.at(-1);
  // 版を確かめられなかった AI の観測は state: 'judgement' で observed に残る（判定は未確定のまま、観測は出す）
  const unknownVersion = last?.state === 'judgement';
  const seen = unknownVersion ? last?.observed : last?.state;
  if (last && seen === 'different') notes.push({ kind: 'warn', label: unknownVersion ? t('デグレの疑い（確かめた版は不明）') : t('デグレの疑い'), text: last.actual });
  else if (last && seen === 'blocked') notes.push({ kind: 'info', label: t('echo では確かめられなかった'), text: last.actual });
  for (const h of target.hypotheses ?? []) {
    if (h.verdict?.state === 'reproduced') notes.push({ kind: 'warn', label: t('デグレの疑い'), text: h.verdict.reason || h.title });
    else if (!h.verdict && h.impact === 'high') notes.push({ kind: 'idea', label: t('気になる所'), text: h.title });
  }
  // 疑いを先に（省くのは気づきから）。省いた数は返して画面で「ほか n 件」と出す
  const order = { warn: 0, info: 1, idea: 2 } as const;
  const all = notes.filter((n) => n.text.trim()).sort((a, b) => order[a.kind] - order[b.kind]);
  return { notes: all.slice(0, max), more: Math.max(0, all.length - max) };
}

/** 画面に結べなかったファイル（AI が飛ばした理由つき → 結べなかっただけのもの） */
export function noScreenFiles(run: ReviewRun | null): Array<{ file: string; reason: string }> {
  if (!run) return [];
  const out = [...(run.automation?.skipped ?? [])];
  for (const file of run.unmapped) if (!out.some((x) => x.file === file)) out.push({ file, reason: '' });
  return out;
}

export function changeTestCounts(run: ReviewRun | null): { total: number; passed: number; failed: string[]; other: number } {
  const tests = run?.automation?.tests ?? [];
  const failed = tests.filter((x) => x.state === 'failed').map((x) => x.title);
  const passed = tests.filter((x) => x.state === 'passed').length;
  return { total: tests.length, passed, failed, other: tests.length - passed - failed.length };
}

/** 変更を開いた本文が読むコードレビューの結果（packages/code-review/src/results.d.mts の CodeReviewRecord の、画面が使う所） */
export type CodeReviewSummary = {
  risk: number;
  complete: boolean;
  userFacingChanges: string[];
  mustFix: string[];
  followUps: string[];
  pendingOwner: string[];
  findings: { reviewer: string; severity: 'high' | 'medium' | 'low'; file: string; line: number | null; summary: string; why?: string }[];
  unstated: { reviewer: string; text: string }[];
  /** ユースケースごとのリスク・担当ごとの見立て・呼んだ担当（古い記録には useCases・opinions が無い） */
  useCases?: { useCase: string; level: number; brief: string; why?: string }[];
  opinions?: { reviewer: string; effect: Effect; brief: string; why?: string; summary?: string; reasons?: string[] }[];
  reviewers?: { called: string[]; skipped: string[]; failed: string[] };
  /** 別の PC・チームが残した結果（refs/echo/reviews から読んだ） */
  source?: 'shared';
};

/**
 * 「影響」「セキュリティ」の欄に使う結果。その版のコードレビューの記録（ユースケース・担当の見立てつき）があればそれ、
 * 無ければアプリの AI の見立て（assessed: true）、それも無ければ前の版の記録。どれも無ければ null
 */
export function impactSource(
  review: { record: CodeReviewSummary; sameHead: boolean } | null,
  assessment: Pick<CodeReviewSummary, 'risk' | 'userFacingChanges' | 'findings' | 'useCases' | 'opinions' | 'reviewers'> | null,
): { record: CodeReviewSummary; assessed: boolean } | null {
  const detailed = !!review && !!(review.record.useCases?.length || review.record.opinions?.length);
  if (review && detailed && review.sameHead) return { record: review.record, assessed: false };
  if (assessment) return { record: { complete: true, mustFix: [], followUps: [], pendingOwner: [], unstated: [], ...assessment }, assessed: true };
  return review ? { record: review.record, assessed: false } : null;
}

/**
 * コードを読んで気づいたこと。直すもの・承認待ち → 重い指摘 → 中の指摘 → 説明に無い変化 → 後で直すもの の順。
 * 軽い指摘は出さない（画面に出すのは、眺める人が気にすべきものだけ）
 */
export function codeReviewNotes(r: CodeReviewSummary, max = 5, run: ReviewRun | null = null): { notes: ChangeNote[]; more: number } {
  const where = (f: { file: string; line: number | null }) => (f.file ? `${f.file}${f.line ? `:${f.line}` : ''} ` : '');
  // 画面に付けた指摘（reviewNotesByScreen）は、ここには出さない（二重に見せない）
  // セキュリティの担当の指摘は「セキュリティ」の箱に出す（securityView）
  const shown = (f: CodeReviewSummary['findings'][number]) => f.severity !== 'low' && f.reviewer !== SECURITY && !(run && f.file && screensOfFile(run, f.file).length > 0);
  const all: ChangeNote[] = [
    ...r.mustFix.map((text) => ({ kind: 'warn' as const, label: t('直すもの'), text })),
    ...r.pendingOwner.map((text) => ({ kind: 'warn' as const, label: t('承認待ち'), text })),
    ...r.findings.filter((f) => f.severity === 'high' && shown(f)).map((f) => ({ kind: 'warn' as const, label: t('重い'), text: `${where(f)}${f.summary}`, ...(f.file ? { where: { file: f.file, line: f.line } } : {}) })),
    ...r.findings.filter((f) => f.severity === 'medium' && shown(f)).map((f) => ({ kind: 'idea' as const, label: t('指摘'), text: `${where(f)}${f.summary}`, ...(f.file ? { where: { file: f.file, line: f.line } } : {}) })),
    ...r.unstated.map((u) => ({ kind: 'idea' as const, label: t('説明に無い変化'), text: u.text })),
    ...r.followUps.map((text) => ({ kind: 'info' as const, label: t('後で'), text })),
  ];
  return { notes: all.slice(0, max), more: Math.max(0, all.length - max) };
}

/**
 * 何が変わったか: 使う人から見た 2〜3 文の要約（AI が題・本文・変わったファイルから作ったもの）を先に。
 * まだ無い・作れないときは、コードレビューの「利用者に何が変わるか」。確かめる理由やファイルパスは出さない
 */
export function summaryLines(summary: string | null, review: CodeReviewSummary | null): string[] {
  const text = summary?.trim();
  if (text) return [text];
  const lines: string[] = [];
  for (const line of review?.userFacingChanges ?? []) {
    const s = line.trim();
    if (s && !lines.includes(s)) lines.push(s);
  }
  return lines.slice(0, 3);
}

/**
 * コードレビューの指摘を、そのファイルが関わる変わった画面に付ける（重い → 中の順。軽い指摘は出さない）。
 * 画面に結べない指摘はここに入らず、「コードを読んで」の箱に残る（codeReviewNotes に run を渡すと、付けた分を箱から外す）。
 * 画面ごとに max 件、省いた数は more（all に入れた画面は全部。画面の「ほか n 件を出す」）
 */
export function reviewNotesByScreen(r: CodeReviewSummary | null, run: ReviewRun | null, max = 2, all: ReadonlySet<string> = new Set()): Record<string, { notes: ChangeNote[]; more: number }> {
  const out: Record<string, ChangeNote[]> = {};
  if (!r || !run) return {};
  for (const f of [...r.findings.filter((x) => x.severity === 'high'), ...r.findings.filter((x) => x.severity === 'medium')]) {
    if (!f.file) continue;
    for (const target of screensOfFile(run, f.file)) {
      (out[target.id] ??= []).push({ kind: f.severity === 'high' ? 'warn' : 'idea', label: f.severity === 'high' ? t('コードレビュー · 重い') : t('コードレビュー'), text: `${f.file}${f.line ? `:${f.line}` : ''} ${f.summary}`, where: { file: f.file, line: f.line } });
    }
  }
  return Object.fromEntries(Object.entries(out).map(([id, notes]) => [id, all.has(id) ? { notes, more: 0 } : { notes: notes.slice(0, max), more: Math.max(0, notes.length - max) }]));
}

/** いつも呼ばれるセキュリティの担当（packages/code-review の alwaysReviewers） */
export const SECURITY = 'security';

/** 担当の見立て。advances = そのユースケースが良くなる、regresses = 悪くなる（docs/review/prompt.md の effect） */
export type Effect = 'advances' | 'neutral' | 'regresses';

/** ユースケース（＝担当、docs/review/reviewers/）の画面の名前。知らない id はそのまま */
export function useCaseName(id: string): string {
  switch (id) {
    case 'security': return t('セキュリティ');
    case 'ux': return t('使い心地');
    case 'test-runs': return t('テストの作成と実行');
    case 'hands-on': return t('触りながらの確かめ');
    case 'login-walls': return t('ログインの突破');
    case 'sharing': return t('チームや別の PC との共有');
    case 'agents': return t('AI エージェントからの利用');
    case 'billing': return t('課金');
    case 'usecase-creation': return t('確かめられる範囲');
    default: return id;
  }
}

/**
 * 見立てを、そのユースケースの言葉で一言に（「セキュリティ: 前に進める」ではなく「脆弱性のリスクが下がる」）。
 * 知らない担当は「良くなる / 変わらない / 悪くなる」
 */
export function effectText(id: string, effect: Effect): string {
  const [up, same, down] = (() => {
    switch (id) {
      case 'security': return [t('脆弱性リスク低下'), t('脆弱性リスク変化なし'), t('脆弱性リスク上昇')];
      case 'ux': return [t('操作性向上'), t('操作性変化なし'), t('操作性低下')];
      case 'test-runs': return [t('テスト運用改善'), t('テスト運用変化なし'), t('テスト運用悪化')];
      case 'hands-on': return [t('手動確認効率向上'), t('手動確認変化なし'), t('手動確認効率低下')];
      case 'login-walls': return [t('ログイン突破率向上'), t('ログイン突破変化なし'), t('ログイン突破率低下')];
      case 'sharing': return [t('共有性向上'), t('共有性変化なし'), t('共有性低下')];
      case 'agents': return [t('エージェント連携強化'), t('エージェント連携変化なし'), t('エージェント連携弱化')];
      case 'billing': return [t('課金信頼性向上'), t('課金影響なし'), t('課金不具合リスク上昇')];
      case 'usecase-creation': return [t('検証範囲拡大'), t('検証範囲変化なし'), t('検証範囲縮小')];
      default: return [t('改善'), t('変わらない'), t('悪化')];
    }
  })();
  return effect === 'advances' ? up : effect === 'regresses' ? down : same;
}

/** 影響の 1 行（ユースケースごと）。reasons は行を開くと箇条書きで出す「○○という理由で、××という影響が出る」 */
export type ImpactRow = { useCase: string; level?: number; effect?: Effect; brief: string; reasons: string[] };

/** 担当の理由の文。reasons が無い古い記録は、リスクの提案の理由とこの変更の説明 */
const reasonsOf = (o?: { why?: string; summary?: string; reasons?: string[] }): string[] => (o?.reasons?.length ? o.reasons : [o?.why ?? '', o?.summary ?? '']);
const uniq = (list: string[]): string[] => [...new Set(list.map((s) => s.trim()).filter(Boolean))];

/**
 * 影響: この変更で変わること（使う人から見て）と、ユースケースごとの行（リスクの高い順 → 悪くなる → 良くなる）。
 * リスクが 0 で見立ても「変わらない」のユースケースは quiet にまとめる。セキュリティは securityView に出すので入れない
 */
export function impactView(r: CodeReviewSummary): { changes: string[]; rows: ImpactRow[]; quiet: string[] } {
  const useCases = (r.useCases ?? []).filter((u) => u.useCase !== SECURITY);
  const opinions = (r.opinions ?? []).filter((o) => o.reviewer !== SECURITY);
  const ids = [...new Set([...useCases.map((u) => u.useCase), ...opinions.map((o) => o.reviewer)])];
  const rows: ImpactRow[] = [], quiet: string[] = [];
  for (const id of ids) {
    const u = useCases.find((x) => x.useCase === id), o = opinions.find((x) => x.reviewer === id);
    if ((u?.level ?? 0) < 1 && (!o || o.effect === 'neutral')) { quiet.push(id); continue; }
    rows.push({ useCase: id, ...(u ? { level: u.level } : {}), ...(o ? { effect: o.effect } : {}), brief: o?.brief || u?.brief || '', reasons: uniq([u?.why || u?.brief || '', ...reasonsOf(o)]) });
  }
  const rank = (x: ImpactRow) => (x.effect === 'regresses' ? 0 : x.effect === 'advances' ? 2 : 1);
  rows.sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || rank(a) - rank(b));
  return { changes: [...new Set(r.userFacingChanges.map((c) => c.trim()).filter(Boolean))], rows, quiet };
}

/**
 * セキュリティ: 担当が見たか（見た / 見られなかった / 呼んでいない / 分からない＝古い記録）・見立て・指摘（重い順。軽いものも出す）
 */
export function securityView(r: CodeReviewSummary): {
  state: 'seen' | 'failed' | 'skipped' | 'unknown';
  effect?: Effect;
  brief?: string;
  /** 行を開くと箇条書きで出す「○○という理由で、××という影響が出る」 */
  reasons: string[];
  findings: Array<ChangeNote & { why?: string }>;
} {
  const order = { high: 0, medium: 1, low: 2 } as const;
  const label = { high: t('重い'), medium: t('指摘'), low: t('軽い') } as const;
  const findings = r.findings.filter((f) => f.reviewer === SECURITY).sort((a, b) => order[a.severity] - order[b.severity]).map((f): ChangeNote & { why?: string } => ({
    kind: f.severity === 'high' ? 'warn' : f.severity === 'medium' ? 'idea' : 'info',
    label: label[f.severity],
    text: `${f.file ? `${f.file}${f.line ? `:${f.line}` : ''} ` : ''}${f.summary}`,
    ...(f.file ? { where: { file: f.file, line: f.line } } : {}),
    ...(f.why ? { why: f.why } : {}),
  }));
  const opinion = r.opinions?.find((o) => o.reviewer === SECURITY);
  const state = r.reviewers?.failed.includes(SECURITY) ? 'failed' : opinion || r.reviewers?.called.includes(SECURITY) ? 'seen' : r.reviewers ? 'skipped' : 'unknown';
  return { state, ...(opinion ? { effect: opinion.effect, brief: opinion.brief } : {}), reasons: uniq(reasonsOf(opinion)), findings };
}

/**
 * 人が画面を見て付けた、最後の判断（想定どおり / 問題あり）。PC の画面には付ける欄が無く（#1496）、スマホから付く（#1440）。
 * 確かめた版が分からない判断は unknownVersion。AI の結果や人の別の判断の後なら null
 */
export function humanVerdict(target: ReviewTarget): { state: 'expected' | 'different'; actual: string; at: string; unknownVersion?: true } | null {
  const last = target.results.at(-1);
  if (last?.method !== 'manual') return null;
  const state = last.state === 'judgement' ? last.observed : last.state;
  if (state !== 'expected' && state !== 'different') return null;
  return { state, actual: last.actual, at: last.at, ...(last.state === 'judgement' ? { unknownVersion: true as const } : {}) };
}

/** AI が画面で確かめたもの（#1271）: できた数と全部の数 */
export function screenCheckCounts(record: { items: Array<{ result: string }> }): { done: number; total: number } {
  return { done: record.items.filter((x) => x.result === 'done').length, total: record.items.length };
}

/** 結果の印（✔ できた / ✖ できなかった / ? 判断できなかった） */
export const screenItemMark = (result: string): string => (result === 'done' ? '✔' : result === 'not-done' ? '✖' : '?');

type Frame = { action: string; describe: string; status: 'passed' | 'failed' | 'skipped'; by?: 'ai' | 'human'; why?: string; error?: string; target?: { x: number; y: number; w: number; h: number }; shot?: string; url?: string; screen?: string };
type Story = { frames: Frame[]; verdict?: { ok: boolean; reason: string }; impression?: string; stuck?: Array<{ hand: number; kind: string; note: string; screen?: string }>; path?: string[] };

/**
 * 確かめ 1 項目のコマを、テストの画面と同じ紙芝居（Storyboard）の形へ。枠は AI の手（と人が挟んだ以外の手）だけ、
 * 人が挟んだ手は次の手の前に付ける注記（テストの節の紙芝居と同じ扱い）。AI の「なぜこの手」は手の説明に添える。shots は読む画（枠の番号 → 名前）
 */
export function storyboardOf(item: { story?: Story }): {
  steps: Array<{ step: { action: string; describe: string }; sourceNode: string; sourceTitle: string }>;
  recs: Array<{ index: number; status: Frame['status']; error?: string; target?: Frame['target']; by?: 'human' | 'ai'; describe?: string }>;
  shots: Array<{ index: number; shot: string }>;
} {
  const steps: ReturnType<typeof storyboardOf>['steps'] = [], recs: ReturnType<typeof storyboardOf>['recs'] = [], shots: ReturnType<typeof storyboardOf>['shots'] = [];
  for (const f of item.story?.frames ?? []) {
    const index = steps.length;
    if (f.by === 'human') { recs.push({ index, status: 'passed', by: 'human', describe: f.describe }); continue; }
    steps.push({ step: { action: f.action, describe: f.why ? t('{describe}（{why}）', { describe: f.describe, why: f.why }) : f.describe }, sourceNode: 'ai', sourceTitle: t('AI の手') });
    recs.push({ index, status: f.status, ...(f.error ? { error: f.error } : {}), ...(f.target ? { target: f.target } : {}), ...(f.by ? { by: f.by } : {}) });
    if (f.shot) shots.push({ index, shot: f.shot });
  }
  return { steps, recs, shots };
}

/**
 * 決め手: 審判の AI は、AI が終えたときの最後の画面を見て判断する。その画面に一番近い最後のコマと判断の理由。
 * 審判の判断が無ければ（終える前に止まった）null。n は紙芝居の何コマ目（1 始まり）
 */
export function decisiveOf(item: { story?: Story }): { n: number; shot?: string; screen?: string; ok: boolean; reason: string } | null {
  const v = item.story?.verdict;
  if (!v) return null;
  // 前のコマへ遡らない（審判が見ていない画面を決め手に見せない）。最後のコマに画が無ければ写真なしで出す
  const ai = (item.story?.frames ?? []).filter((f) => f.by !== 'human');
  const last = ai[ai.length - 1];
  return { n: ai.length, ...(last?.shot ? { shot: last.shot } : {}), ...(last?.screen ? { screen: last.screen } : {}), ok: v.ok, reason: v.reason };
}

/** 詰まった所を、紙芝居の何コマ目（1 始まり。AI の手の順）に付けて */
export function stuckOf(item: { story?: Story }): Array<{ n: number; note: string; screen?: string }> {
  const total = (item.story?.frames ?? []).filter((f) => f.by !== 'human').length;
  return (item.story?.stuck ?? []).filter((s) => s.hand < Math.max(1, total)).map((s) => ({ n: s.hand + 1, note: s.note, ...(s.screen ? { screen: s.screen } : {}) }));
}

/**
 * 人が同じ画面を辿るための手順（AI の手を順に。人が挟んだ手は入れない）。screen は手のときの画面の名前、url は開いていた画面で、
 * どちらも前の手と同じなら省く（替わった所だけ出す。URL の変わらないアプリは画面の名前で追える）
 */
export function followSteps(item: { story?: Story }): Array<{ n: number; describe: string; screen?: string; url?: string; failed: boolean }> {
  let lastUrl: string | undefined, lastScreen: string | undefined;
  return (item.story?.frames ?? []).filter((f) => f.by !== 'human').map((f, i) => {
    const url = f.url && f.url !== lastUrl ? f.url : undefined;
    const screen = f.screen && f.screen !== lastScreen ? f.screen : undefined;
    if (f.url) lastUrl = f.url;
    if (f.screen) lastScreen = f.screen;
    return { n: i + 1, describe: f.describe, ...(screen ? { screen } : {}), ...(url ? { url } : {}), failed: f.status === 'failed' };
  });
}

/** 最新の判断を画面ごとに一度だけ数える。版が不明な観測を成功に含めない。 */
export function screenOutcome(targets: ReviewTarget[]) {
  const counts = { expected: 0, different: 0, blocked: 0, judgement: 0, excluded: 0, pending: 0 };
  for (const target of targets) counts[target.results.at(-1)?.state ?? 'pending']++;
  const attention = targets.find((x) => x.results.at(-1)?.state === 'different')
    ?? targets.find((x) => ['blocked', 'judgement'].includes(x.results.at(-1)?.state ?? ''))
    ?? targets.find((x) => !x.results.length);
  return { counts, attention };
}

/** automatic.ts が版を確定できなかった理由。後で追加した写真を当時の証拠として扱わない。 */
export function pendingReason(run: ReviewRun, target: ReviewTarget): string | null {
  const last = target.results.at(-1);
  if (last?.state !== 'judgement' || last.method !== 'ai') return null;
  if (!last.evidence.length) return t('判定保留：確認時の写真がありません。「見に行く」から変更後の画面を撮り直してください。');
  if (run.environment) return t('判定保留：テスト先が申告した版を画面から検証できません。今回の変更が反映されているか確認してください。');
  if (run.settings.afterSha !== run.pr.head) return t('判定保留：変更後の版と今回の変更の一致を確認できません。テスト先の版を確認してください。');
  return t('判定保留：確認した版が不明です。テスト先の版を確認してください。');
}

/** 書き出すデグレの疑い（画面ごと）。found は見えたこと（最後の結果・再現した仮説）。shot は変更後の写真があるか */
export type RegressionItem = { targetId: string; name: string; expected: string; found: string[]; unknownVersion: boolean; byHuman: boolean; shot: boolean };

/** 画面の付箋で「デグレの疑い」と出ているものを画面ごとに（changeNotes と同じ決まり。確かめられなかった・気になる所は入れない） */
export function regressionItems(run: ReviewRun | null): RegressionItem[] {
  const out: RegressionItem[] = [];
  for (const target of run?.targets ?? []) {
    const last = target.results.at(-1);
    const unknownVersion = last?.state === 'judgement';
    const found: string[] = [];
    if (last && (unknownVersion ? last.observed : last.state) === 'different' && last.actual.trim()) found.push(last.actual.trim());
    for (const h of target.hypotheses ?? []) {
      const text = (h.verdict?.reason || h.title).trim();
      if (h.verdict?.state === 'reproduced' && text && !found.includes(text)) found.push(text);
    }
    if (found.length) out.push({ targetId: target.id, name: target.name, expected: target.expected.trim(), found, unknownVersion: unknownVersion && last?.observed === 'different', byHuman: last?.method === 'manual', shot: !!sideImage(target, 'after') });
  }
  return out;
}

/** Issue・PR / MR のコメントの下書き（Markdown）。題は Issue のときだけ使う。写しは main が本文の後ろに足す */
export function regressionDraft(change: { title: string; label: string; head: string }, items: readonly RegressionItem[]): { title: string; body: string } {
  const lines = [t('echo が「{label} {title}」（版 {sha}）を確かめて、次の {n} 画面で想定と違う動きを見つけました。', { label: change.label, title: change.title, sha: change.head.slice(0, 7), n: items.length })];
  items.forEach((item, i) => {
    lines.push('', `### ${i + 1}. ${item.name}`);
    if (item.expected) lines.push(`- **${t('期待する結果')}**: ${item.expected}`);
    for (const f of item.found) lines.push(`- **${t('見えたこと')}**: ${f}`);
    if (item.byHuman) lines.push(`- ${t('人が画面を見て「問題あり」と判断しました')}`);
    if (item.unknownVersion) lines.push(`- ${t('確かめた版は不明です（今回の変更が反映された画面か確認できていません）')}`);
  });
  return { title: t('デグレの疑い: {title}', { title: change.title }), body: lines.join('\n') };
}
