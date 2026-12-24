/**
 * CI 向けの出力（#1075）: JUnit XML と GitHub Job Summary 用の Markdown を、run の結果から組み立てる。
 * 結果の形から文字列を作るだけの純粋な関数（ファイルは書かない）。
 */
import { t } from './i18n';
import type { CaseOutcome, RunSummary } from './run';

type ReportCase = Pick<CaseOutcome, 'caseId' | 'title' | 'status' | 'units' | 'steps' | 'logs' | 'finallyFailed'>;
export type ReportSummary = Pick<RunSummary, 'runId' | 'projectName' | 'passed' | 'failed' | 'errored'> & { cases: ReportCase[] };

/** XML に置けない制御文字を落として、特殊文字をエスケープする */
export function xmlEscape(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const firstLine = (s: string | undefined): string => (s ?? '').split('\n')[0].trim();

/** 落ちた理由（1 行）。節の error → 最後に失敗した手の error → ランナーのログ の順 */
function caseReason(c: ReportCase): string {
  const unit = (c.units ?? []).find((u) => u.status === 'failed' && u.error);
  if (unit) return firstLine(unit.error);
  const step = [...(c.steps ?? [])].reverse().find((s) => s.status === 'failed' && s.error);
  if (step) return firstLine(step.error);
  // 後始末（必ず実行）の開始失敗は節も手も作らない。最初の通常ログ（「ブラウザを開きました」等）を理由にしない
  if (c.finallyFailed) return t('後始末（必ず実行）で失敗しました');
  return firstLine(c.logs?.[0]);
}

export function junitXml(summary: ReportSummary): string {
  const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
  // 全体の件数も、生成した testcase から数える（子の件数と必ず一致させる）
  const all = summary.cases.map(suiteCases);
  const count = (k: Tc['kind']) => all.reduce((n, tcs) => n + tcs.filter((x) => x.kind === k).length, 0);
  const totalTests = all.reduce((n, tcs) => n + tcs.length, 0);
  lines.push(`<testsuites name="${xmlEscape(summary.projectName)}" tests="${totalTests}" failures="${count('failure')}" errors="${count('error')}" skipped="${count('skipped')}">`);
  for (const c of summary.cases) {
    const tcs = suiteCases(c);
    const failures = tcs.filter((x) => x.kind === 'failure').length;
    const errors = tcs.filter((x) => x.kind === 'error').length;
    const skipped = tcs.filter((x) => x.kind === 'skipped').length;
    lines.push(`  <testsuite name="${xmlEscape(c.caseId)}" tests="${tcs.length}" failures="${failures}" errors="${errors}" skipped="${skipped}">`);
    for (const x of tcs) {
      const head = `    <testcase classname="${xmlEscape(c.caseId)}" name="${xmlEscape(x.name)}"`;
      if (x.kind === 'pass') lines.push(`${head}/>`);
      else if (x.kind === 'skipped') lines.push(`${head}><skipped/></testcase>`);
      else lines.push(`${head}><${x.kind} message="${xmlEscape(firstLine(x.message))}">${xmlEscape(x.message)}</${x.kind}></testcase>`);
    }
    lines.push('  </testsuite>');
  }
  lines.push('</testsuites>', '');
  return lines.join('\n');
}

interface Tc {
  name: string;
  kind: 'pass' | 'failure' | 'error' | 'skipped';
  message: string;
}

/** 1 テスト → 節ごとの testcase。節が無い（操作・異常終了）か、節に失敗が出ないのに落ちたときは、テスト全体で 1 件足す */
function suiteCases(c: ReportCase): Tc[] {
  const out: Tc[] = (c.units ?? []).map((u) => ({
    name: u.title,
    kind: u.status === 'passed' ? 'pass' : u.status === 'notRun' ? 'skipped' : 'failure',
    message: u.error ?? '',
  }));
  const kind = c.status === 'error' ? 'error' : 'failure';
  if (c.status !== 'passed' && !out.some((x) => x.kind === 'failure')) {
    out.push({ name: c.title || c.caseId, kind, message: c.finallyFailed ? t('後始末（必ず実行）で失敗しました') : caseReason(c) || t('失敗しました') });
  } else if (c.status === 'passed' && out.length === 0) {
    out.push({ name: c.title || c.caseId, kind: 'pass', message: '' });
  }
  return out;
}

/** 表の 1 マスに入れる文字。HTML・Markdown の記号は文字として見せる（<button> がタグとして消えないように） */
const cell = (s: string): string =>
  s
    .replace(/[\\`*_[\]<>&|]/g, (ch) => (ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : `\\${ch}`))
    .replace(/\r?\n/g, ' ');

/** Job Summary 用の Markdown。evidenceDir は --out を使ったときの置き場（表に載せる） */
export function summaryMarkdown(summary: ReportSummary, opts: { evidenceDir?: string } = {}): string {
  const mark = (s: CaseOutcome['status']) => (s === 'passed' ? t('✅ 成功') : s === 'failed' ? t('❌ 失敗') : t('⚠️ 異常'));
  const lines = [
    `## echo: ${summary.projectName}`,
    '',
    t('成功 {passed} / 失敗 {failed}', { passed: summary.passed, failed: summary.failed }) + (summary.errored ? t(' / 異常 {n}', { n: summary.errored }) : '') + t('（実行 ID: `{runId}`）', { runId: summary.runId }),
    '',
    t('| 結果 | テスト | 理由 |'),
    '| --- | --- | --- |',
  ];
  for (const c of summary.cases) {
    lines.push(`| ${mark(c.status)} | ${cell(c.title && c.title !== c.caseId ? `${c.caseId} ${c.title}` : c.caseId)} | ${c.status === 'passed' ? '' : cell(caseReason(c))} |`);
  }
  if (opts.evidenceDir) lines.push('', t('録画・trace・スクショ: `{dir}`（artifact に上げて取れる）', { dir: opts.evidenceDir }));
  lines.push('');
  return lines.join('\n');
}
