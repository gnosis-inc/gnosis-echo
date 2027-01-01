import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectLocalDir } from '@gnosis-echo/core';
import { t } from '../i18n.ts';
import { parseReviewPr } from './github.ts';
import { reviewBranch } from './candidates.ts';
import { validateInputProbe } from './input-checks.ts';
import { validateRangeRef, MAX_RANGE_CHANGES } from './range.ts';
import type { ReviewRange, ReviewRangeFile, ReviewRangeRef, ReviewRangeSummary, ReviewEnvironment, ReviewPr, ReviewResult, ReviewRun, ReviewSettings, ReviewSummary, ReviewTarget } from './types.ts';

export const reviewsDir = (root: string): string => {
  const dir = projectLocalDir(root, 'reviews');
  for (const item of [path.dirname(dir), dir]) {
    if (fs.existsSync(item) && fs.lstatSync(item).isSymbolicLink()) throw new Error(t('レビューの保存先にリンクは使えません'));
  }
  return dir;
};
const idPattern = /^[a-f0-9-]{36}$/;
export function reviewFile(root: string, id: string): string {
  if (!idPattern.test(id)) throw new Error(t('レビューが見つかりません'));
  const file = path.join(reviewsDir(root), `${id}.json`);
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error(t('レビューの保存先にリンクは使えません'));
  return file;
}
/**
 * 保存データを読む。リンクをたどらず、開くときに待たず（名前付きパイプは O_NONBLOCK で開いて種類で断る）、
 * 通常ファイル・ハードリンク無し・上限以下だけを、検査した fd から読む（検査後の差し替えが効かない）。無ければ null
 */
export function readReviewJsonFile(file: string, max: number): unknown {
  if (!fs.existsSync(file)) return null;
  if (fs.lstatSync(file).isSymbolicLink()) throw new Error(t('レビューの保存先にリンクは使えません'));
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink > 1) throw new Error(t('レビューの保存データが正しくありません'));
    if (stat.size > max) throw new Error(t('レビューの保存データが大きすぎます'));
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally { fs.closeSync(fd); }
}
/** 保存が変わった（確認の結果・自動確認の進み・版の更新・比較範囲）。左の欄の「変更の流れ」が読み直す */
let onSaved: (() => void) | null = null;
export function onReviewSaved(cb: (() => void) | null): void { onSaved = cb; }
export function writeReviewFile(root: string, name: string, value: unknown): void {
  writeLocalFile(reviewsDir(root), name, value);
}
/** `_local/<sub>/<name>` に JSON を書く。.gitignore に _local/ を足し、リンクは踏まず、一時ファイルから置き換える（確認・変更の保存が同じ決まりで書く） */
export function writeLocalFile(dir: string, name: string, value: unknown): void {
  // Open the ignore file itself, never a link supplied by a project.
  const ignore = path.join(path.dirname(path.dirname(dir)), '.gitignore');
  if (fs.existsSync(ignore) && fs.lstatSync(ignore).isSymbolicLink()) throw new Error(t('レビューの保存先にリンクは使えません'));
  const fd = fs.openSync(ignore, fs.constants.O_CREAT | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink > 1) throw new Error(t('レビューの保存先にリンクは使えません'));
    const content = fs.readFileSync(fd, 'utf8');
    if (!content.split(/\r?\n/).some((line) => /^\/?_local\/?$/.test(line.trim()))) fs.writeSync(fd, `${content && !content.endsWith('\n') ? '\n' : ''}_local/\n`, stat.size, 'utf8');
  } finally { fs.closeSync(fd); }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const content = JSON.stringify(value);
  if (Buffer.byteLength(content, 'utf8') > 100_000_000) throw new Error(t('レビューの保存データが大きすぎます'));
  const tmp = path.join(dir, `${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, name));
  onSaved?.();
}
export function reviewGuideCache(root: string, key: string, value?: unknown): unknown {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error(t('レビューの保存データが正しくありません'));
  const name = `guide-${key}.json`, file = path.join(reviewsDir(root), name);
  if (value !== undefined) {
    if (Buffer.byteLength(JSON.stringify(value)) > 1_000_000) throw new Error(t('レビューの保存データが大きすぎます'));
    writeReviewFile(root, name, value); return value;
  }
  return readReviewJsonFile(file, 1_000_000);
}
export function readReview(root: string, id: string): ReviewRun {
  const file = reviewFile(root, id);
  const run = readReviewJsonFile(file, 100_000_000) as ReviewRun;
  const validText = (s: unknown, max = 8000): s is string => typeof s === 'string' && s.length <= max;
  const validSha = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
  const validDate = (s: unknown) => typeof s === 'string' && Number.isFinite(Date.parse(s));
  const invalid = () => { throw new Error(t('レビューの保存データが正しくありません')); };
  if (!run || run.id !== id || !validDate(run.at) || !run.pr || !validText(run.pr.title) || !validSha(run.pr.head) || !validSha(run.pr.base) || !validSha(run.pr.ancestor)) invalid();
  const parsed = parseReviewPr(run.pr.url);
  if (parsed.sha !== undefined && (parsed.sha !== run.pr.head || !run.pr.change || !validText(run.pr.change.branch, 200) || (run.pr.change.ref !== undefined && !/^[#!]\d{1,16}$/.test(run.pr.change.ref)))) invalid();
  if (parsed.sha === undefined && run.pr.change !== undefined) invalid();
  if (run.pr.members !== undefined && (!parsed.set || !Array.isArray(run.pr.members) || run.pr.members.length !== parsed.set.length || run.pr.members.some((m, i) => !m || m.url !== parsed.set![i] || !validText(m.label, 40) || !validText(m.title, 1000)))) invalid();
  if (parsed.repo !== run.pr.repo || parsed.number !== run.pr.number || !Array.isArray(run.pr.files) || run.pr.files.length > 3000 || run.pr.files.some((f) => !validText(f.path) || !validText(f.status) || (f.previous !== undefined && !validText(f.previous)) || (f.patch !== undefined && !validText(f.patch, 10_000)))) invalid();
  run.pr.url = parsed.url;
  run.settings = validateReviewSettings(run.settings);
  if (run.environment) {
    run.environment = validateReviewEnvironment(run.environment);
    if (run.environment.url !== run.settings.after || run.settings.afterSha) invalid();
  }
  if (run.planId !== undefined && !idPattern.test(run.planId)) invalid();
  if (!Array.isArray(run.targets) || run.targets.length > 100 || !Array.isArray(run.unmapped) || run.unmapped.some((f) => !validText(f))) invalid();
  for (const target of run.targets) {
    if (target.inputStartedAt !== undefined && (!target.inputProbe || !validDate(target.inputStartedAt))) invalid();
    if (target.inputProbe) {
      target.inputProbe = validateInputProbe(target.inputProbe, run.pr);
      if (JSON.stringify(target.inputProbe) !== JSON.stringify(run.settings.screens.find(s => s.id === target.id)?.inputProbe)) invalid();
    }
    if (!run.settings.screens.some((s) => s.id === target.id && s.path === target.path && s.expected === target.expected && s.steps === target.steps) || !validText(target.name) || !Array.isArray(target.reasons) || target.reasons.some((r) => !validText(r)) || !Array.isArray(target.evidence) || !Array.isArray(target.results)) invalid();
    for (const e of target.evidence) {
      if (!idPattern.test(e.id) || !['before', 'after'].includes(e.side) || !validDate(e.at) || !validText(e.url) || !validText(e.conditions) || !['user', 'unknown'].includes(e.versionSource) || (e.sha && !validSha(e.sha)) || typeof e.image !== 'string' || e.image.length > 16_000_000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(e.image) || !Number.isInteger(e.width) || !Number.isInteger(e.height) || e.width <= 0 || e.height <= 0 || e.width > 12000 || e.height > 12000 || !Array.isArray(e.history)) invalid();
      reviewUrl(e.url);
      e.history = e.history.filter((s) => validText(s.action) && validText(s.describe));
    }
    for (const r of target.results) {
      if (!['expected', 'different', 'blocked', 'judgement', 'excluded'].includes(r.state) || !validText(r.actual) || !validDate(r.at) || !['manual', 'ai'].includes(r.method) || !['user', 'unknown'].includes(r.versionSource) || !Array.isArray(r.evidence) || r.evidence.some((ref) => !target.evidence.some((e) => e.id === ref))) invalid();
      if (r.observed && !['expected', 'different', 'blocked'].includes(r.observed)) invalid();
      if ((r.inputAttempted !== undefined && typeof r.inputAttempted !== 'boolean') || (r.inputEvidence !== undefined && !validText(r.inputEvidence))) invalid();
      if (r.actor && (!validText(r.actor.id) || !validText(r.actor.name))) invalid();
    }
    if (target.hypotheses) {
      if (!Array.isArray(target.hypotheses) || target.hypotheses.length > 3) invalid();
      for (const n of target.hypotheses) {
        if (!idPattern.test(n.id) || !validText(n.title) || !validText(n.check) || !validText(n.expected) || !validText(n.quote) || !n.quote || !['low', 'medium', 'high'].includes(n.impact) || !run.pr.files.some((f) => f.path === n.file && target.reasons.includes(f.path) && f.patch?.includes(n.quote))) invalid();
        if (n.verdict && (!['reproduced', 'not-reproduced', 'inconclusive'].includes(n.verdict.state) || !validText(n.verdict.reason) || !validDate(n.verdict.at) || !Array.isArray(n.verdict.evidence) || n.verdict.evidence.some((ref) => !target.evidence.some((e) => e.id === ref)))) invalid();
      }
    }
  }
  if (run.ended && (!validDate(run.ended.at) || !validText(run.ended.reason) || !Number.isInteger(run.ended.unresolved))) invalid();
  if (run.superseded && (!validDate(run.superseded.at) || !validSha(run.superseded.head) || !validSha(run.superseded.base))) invalid();
  if (run.automation) {
    const a = run.automation;
    if (a.mode !== undefined && a.mode !== 'inputs') invalid();
    if (a.mode !== 'inputs' && run.targets.some(target => target.inputProbe)) invalid();
    if (a.mode === 'inputs' && (run.environment || run.planId || run.targets.length > 12 || a.tests?.length || run.targets.some(target => !target.inputProbe))) invalid();
    const safeSegment = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._@ -]{0,255}$/.test(s);
    const validAttempt = (item: NonNullable<typeof a.tests[number]['attempts']>[number]) => item && validDate(item.at) && ['pending', 'passed', 'failed', 'blocked'].includes(item.state) && (item.runId === undefined || safeSegment(item.runId)) && (item.detail === undefined || validText(item.detail));
    if (!['running', 'waiting', 'done', 'stopped'].includes(a.status) || !validText(a.message) || !validText(a.model) || !validText(a.account) || !Array.isArray(a.skipped) || !Array.isArray(a.tests) || a.tests.length > 30 || !Array.isArray(a.log) || a.log.length > 500) invalid();
    if (a.skipped.some((s) => !run.pr.files.some((f) => f.path === s.file) || !validText(s.reason)) || a.tests.some((test) => !/^[A-Za-z0-9._-]+$/.test(test.id) || !validText(test.title) || !validText(test.reason) || !['pending', 'passed', 'failed', 'blocked'].includes(test.state)) || a.log.some((l) => !validDate(l.at) || !validText(l.text))) invalid();
    if (a.planned !== undefined && (!Number.isInteger(a.planned.total) || a.planned.total < 1 || a.planned.total > 10 || !Number.isInteger(a.planned.done) || a.planned.done < 0 || a.planned.done > a.planned.total)) invalid();
    if (a.tests.some((test) => test.attempts !== undefined && (!Array.isArray(test.attempts) || !test.attempts.every(validAttempt)))) invalid();
    if (a.testExecution) {
      const execution = a.testExecution;
      if (!safeSegment(execution.runId) || !Array.isArray(execution.testIds) || !execution.testIds.every((id) => a.tests.some((test) => test.id === id)) || !Array.isArray(execution.cases) || !execution.cases.every((c) => c && safeSegment(c.caseId) && execution.testIds.includes(c.testId ?? c.caseId))) invalid();
    }
  }
  return run;
}
export function saveReview(root: string, run: ReviewRun): ReviewRun {
  reviewFile(root, run.id);
  writeReviewFile(root, `${run.id}.json`, run);
  return run;
}
export function listReviews(root: string): ReviewSummary[] {
  const dir = reviewsDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => idPattern.test(n.replace(/\.json$/, '')) && n.endsWith('.json')).flatMap((n) => {
    try {
      const { id, at, pr, ended, environment, automation } = readReview(root, n.slice(0, -5));
      return [{ id, at, pr, ended, environment, mode: automation?.mode }];
    } catch { return []; }
  }).sort((a, b) => b.at.localeCompare(a.at));
}
export function readReviewBranch(root: string, repository: string): string | undefined {
  const file = path.join(reviewsDir(root), 'branch.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > 10_000) throw new Error(t('レビューの保存データが正しくありません'));
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  return saved?.repository === repository ? reviewBranch(saved.targetBranch) : undefined;
}
export function saveReviewBranch(root: string, repository: string, targetBranch: string): void {
  writeReviewFile(root, 'branch.json', { repository, targetBranch: reviewBranch(targetBranch) });
}
export function readReviewSettings(root: string, after: string): ReviewSettings {
  const file = path.join(reviewsDir(root), 'settings.json');
  if (fs.existsSync(file)) {
    if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > 1_000_000) throw new Error(t('レビューの保存データが正しくありません'));
    return validateReviewSettings(JSON.parse(fs.readFileSync(file, 'utf8')) as ReviewSettings);
  }
  return { after, afterSha: '', role: '', data: '', screens: [] };
}
export function reviewUrl(value: string): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(t('環境には認証情報を含まない HTTP URL を指定してください'));
  return url.toString();
}
export function validateReviewEnvironment(input: ReviewEnvironment): ReviewEnvironment {
  if (!input || !['local', 'server'].includes(input.kind) || typeof input.url !== 'string' || input.url.length > 4000 || typeof input.claimedSha !== 'string' || (input.claimedSha !== '' && !/^[a-f0-9]{40}$/.test(input.claimedSha))) throw new Error(t('実行先 URL と版を確認してください'));
  const url = new URL(reviewUrl(input.url));
  if (url.search || url.hash) throw new Error(t('実行先 URL に検索条件や認証コードは含められません'));
  return { kind: input.kind, url: url.toString(), claimedSha: input.claimedSha };
}
export function validateReviewSettings(input: ReviewSettings): ReviewSettings {
  if (!input || !Array.isArray(input.screens) || input.screens.length > 100) throw new Error(t('確認する画面を登録してください'));
  const text = (v: unknown, max = 4000): string => {
    if (typeof v !== 'string' || v.length > max) throw new Error(t('入力が長すぎるか、形式が正しくありません'));
    return v.trim();
  };
  const after = reviewUrl(text(input.after));
  const version = (v: unknown) => {
    const s = text(v, 40);
    if (s && !/^[a-f0-9]{40}$/.test(s)) throw new Error(t('版には 40 桁のコミット SHA を指定してください'));
    return s;
  };
  const screens = input.screens.map((s) => {
    const name = text(s.name, 200), screenPath = text(s.path), expected = text(s.expected), steps = text(s.steps);
    if (!name || !expected || !steps || !screenPath.startsWith('/') || screenPath.startsWith('//') || screenPath.includes('\\')) throw new Error(t('画面名・パス・操作・期待結果を入力してください'));
    if (new URL(screenPath, after).origin !== new URL(after).origin) throw new Error(t('画面のパスは登録した環境の中を指定してください'));
    if (!Array.isArray(s.sources) || s.sources.length > 100) throw new Error(t('関連するファイルを指定してください'));
    const sources = s.sources.map((v) => text(v, 500)).filter(Boolean);
    if (!sources.length || sources.some((v) => v.startsWith('/') || v.split('/').includes('..') || v.includes('\\'))) throw new Error(t('関連するファイルはリポジトリ内のパスで指定してください'));
    return { id: text(s.id, 80) || randomUUID(), name, path: screenPath, sources, expected, steps, ...(s.reason ? { reason: text(s.reason) } : {}), ...(s.screenId ? { screenId: text(s.screenId, 80) } : {}), ...(s.inputProbe ? { inputProbe: validateInputProbe(s.inputProbe) } : {}) };
  });
  if (new Set(screens.map((s) => s.id)).size !== screens.length) throw new Error(t('画面の ID が重複しています'));
  return { after, afterSha: version(input.afterSha), role: text(input.role, 200), data: text(input.data), screens };
}
const matches = (file: string, source: string) => source.endsWith('/') ? file.startsWith(source) : file === source;
export function reviewTargets(pr: ReviewPr, settings: ReviewSettings): { targets: ReviewTarget[]; unmapped: string[] } {
  const mapped = new Set<string>();
  const targets = settings.screens.flatMap((screen) => {
    const reasons = pr.files.filter((file) => screen.sources.some((s) => matches(file.path, s) || Boolean(file.previous && matches(file.previous, s)))).map((f) => f.path);
    reasons.forEach((f) => mapped.add(f));
    return reasons.length ? [{ ...screen, reasons, evidence: [], results: [] }] : [];
  });
  return { targets, unmapped: pr.files.filter((f) => !mapped.has(f.path)).map((f) => f.path) };
}
export function startReview(root: string, pr: ReviewPr, input: ReviewSettings, persistSettings = true): ReviewRun {
  const settings = validateReviewSettings(input);
  if (settings.afterSha && settings.afterSha !== pr.head) throw new Error(t('環境の版が今回の PR の比較対象と一致しません'));
  if (persistSettings) writeReviewFile(root, 'settings.json', settings);
  markReviewVersions(root, pr);
  return saveReview(root, { id: randomUUID(), at: new Date().toISOString(), pr, settings, ...reviewTargets(pr, settings) });
}

export function markReviewVersions(root: string, latest: ReviewPr): void {
  for (const summary of listReviews(root)) {
    if (summary.pr.url === latest.url && (summary.pr.head !== latest.head || summary.pr.base !== latest.base)) {
      const run = readReview(root, summary.id);
      run.superseded = { head: latest.head, base: latest.base, at: new Date().toISOString() };
      saveReview(root, run);
    }
  }
}

export function recordReviewResult(run: ReviewRun, targetId: string, input: Pick<ReviewResult, 'state' | 'actual'>, actor?: ReviewResult['actor']): ReviewRun {
  const target = run.targets.find((x) => x.id === targetId);
  if (!target) throw new Error(t('確認対象が見つかりません'));
  if (run.ended || run.superseded) throw new Error(t('終了したレビューや前の版には判断を追加できません'));
  if (!['expected', 'different', 'blocked', 'judgement', 'excluded'].includes(input?.state) || typeof input.actual !== 'string' || !input.actual.trim() || input.actual.length > 8000) throw new Error(t('実際の結果または理由を入力してください'));
  const after = [...target.evidence].reverse().find((x) => x.side === 'after');
  const before = [...target.evidence].reverse().find((x) => x.side === 'before');
  if (['expected', 'different'].includes(input.state) && (run.environment || !after || after.sha !== run.pr.head || after.versionSource !== 'user')) throw new Error(t('対象の版を指定し、変更後の証拠を撮影してください'));
  target.results.push({ state: input.state, actual: input.actual.trim(), at: new Date().toISOString(), evidence: [before, after].flatMap((e) => e ? [e.id] : []), method: 'manual', versionSource: after?.versionSource ?? 'unknown', actor });
  return run;
}

/**
 * スマホで写真を見て付けた判断（#1440）。写した版が今回の変更だと分かっていれば想定どおり / 異なる。分からなければ、AI の観測と同じく
 * state は judgement のまま observed に残す（版が不明な判断を成功に数えない）。resultAt = 人が見た AI の結果（その後に別の結果が付いていたら断る）
 */
export function recordSeenVerdict(run: ReviewRun, targetId: string, resultAt: string, verdict: 'expected' | 'different', note: string, actor?: ReviewResult['actor']): ReviewRun {
  const target = run.targets.find((x) => x.id === targetId), last = target?.results.at(-1);
  if (!target || !last) throw new Error(t('確認対象が見つかりません'));
  if (run.ended || run.superseded || last.at !== resultAt) throw new Error(t('終了したレビューや前の版には判断を追加できません'));
  const known = !run.environment && last.evidence.length > 0 && last.evidence.every((id) => target.evidence.some((e) => e.id === id && e.sha === run.pr.head && e.versionSource === 'user'));
  target.results.push({
    // 一言が無く AI の観測と同じ判断なら、AI が見たことを引き継ぐ（デグレの下書きは最後の結果の文だけを読む）
    state: known ? verdict : 'judgement', observed: verdict, actual: note.trim().slice(0, 8000) || ((last.observed ?? last.state) === verdict && last.actual) || t('スマホで画面を見て判断しました'),
    at: new Date().toISOString(), evidence: [...last.evidence], method: 'manual', versionSource: known ? 'user' : 'unknown', ...(actor ? { actor } : {}),
  });
  return run;
}

// ---- Release comparison ranges (same folder and checks as reviews; never listed as a review) ----
const rangeName = (id: string) => `range-${id}.json`;
function rangeFile(root: string, id: string): string {
  if (!idPattern.test(id)) throw new Error(t('比較範囲が見つかりません'));
  const file = path.join(reviewsDir(root), rangeName(id));
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error(t('レビューの保存先にリンクは使えません'));
  return file;
}
export function validateReviewRange(input: unknown): ReviewRange {
  const invalid = () => { throw new Error(t('比較範囲の保存データが正しくありません')); };
  const range = input as ReviewRange;
  const validText = (s: unknown, max = 8000): s is string => typeof s === 'string' && s.length <= max;
  const validSha = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
  const validDate = (s: unknown) => typeof s === 'string' && Number.isFinite(Date.parse(s));
  const ref = (r: ReviewRange['from']) => {
    if (!r || !validSha(r.sha) || !['tag', 'branch', 'commit', 'date'].includes(r.kind)) invalid();
    return { input: validateRangeRef(r.input), sha: r.sha, kind: r.kind };
  };
  const files = (list: unknown, max: number): ReviewRangeFile[] => {
    if (!Array.isArray(list) || list.length > max) invalid();
    return (list as any[]).map((f: ReviewRangeFile) => {
      if (!f || !validText(f.path, 4000) || !f.path || !validText(f.status, 40) || (f.previous !== undefined && !validText(f.previous, 4000)) || (f.patch !== undefined && !validText(f.patch, 10_000))) invalid();
      return { path: f.path, status: f.status, ...(f.previous !== undefined ? { previous: f.previous } : {}), ...(f.patch !== undefined ? { patch: f.patch } : {}) };
    });
  };
  if (!range || !idPattern.test(range.id) || !validDate(range.at) || !validSha(range.ancestor) || !Array.isArray(range.changes) || range.changes.length > MAX_RANGE_CHANGES) invalid();
  const repository = range.repository;
  if (repository !== undefined && (!['github', 'gitlab'].includes(repository.provider) || !validText(repository.host, 300) || !validText(repository.repo, 1000) || !validText(repository.url, 2000) || repository.url !== `https://${repository.host}/${repository.repo}`)) invalid();
  const changes = range.changes.map((c) => {
    if (!c || !validSha(c.sha) || !validDate(c.at) || !validText(c.subject, 1000) || typeof c.merge !== 'boolean' || typeof c.empty !== 'boolean' || (c.reverts !== undefined && !validSha(c.reverts)) || (c.revertedBy !== undefined && !validSha(c.revertedBy))) invalid();
    if (c.parents !== undefined && (!Array.isArray(c.parents) || c.parents.length > 16 || !c.parents.every(validSha))) invalid();
    if (c.pr !== undefined) {
      if (!repository || c.pr.provider !== repository.provider || !Number.isSafeInteger(c.pr.number) || c.pr.number < 1 || parseReviewPr(c.pr.url).url !== c.pr.url || !c.pr.url.startsWith(`${repository.url}/`)) invalid();
    }
    return { sha: c.sha, at: c.at, subject: c.subject, merge: c.merge, ...(c.pr ? { pr: { provider: c.pr.provider, number: c.pr.number, url: c.pr.url } } : {}), ...(c.parents ? { parents: [...c.parents] } : {}), files: files(c.files, 3000), empty: c.empty, ...(c.reverts ? { reverts: c.reverts } : {}), ...(c.revertedBy ? { revertedBy: c.revertedBy } : {}) };
  });
  if (range.superseded && (!validSha(range.superseded.sha) || !validDate(range.superseded.at))) invalid();
  return { id: range.id, at: range.at, ...(repository ? { repository } : {}), from: ref(range.from), to: ref(range.to), ancestor: range.ancestor, changes, files: files(range.files, 5000), ...(range.superseded ? { superseded: { sha: range.superseded.sha, at: range.superseded.at } } : {}) };
}
export function readReviewRange(root: string, id: string): ReviewRange {
  const file = rangeFile(root, id);
  const parsed = readReviewJsonFile(file, 100_000_000);
  if (parsed === null) throw new Error(t('比較範囲が見つかりません'));
  const range = validateReviewRange(parsed);
  if (range.id !== id) throw new Error(t('比較範囲の保存データが正しくありません'));
  return range;
}
/** 一覧用の小さな要約（本体の横に置く）。一覧は本体（差分入りで大きい）を開かずにこれだけを読む */
const rangeSummaryName = (id: string) => `range-${id}.summary.json`;
const summaryOf = ({ id, at, from, to, superseded, changes }: ReviewRange): ReviewRangeSummary => ({ id, at, from, to, ...(superseded ? { superseded } : {}), changes: changes.length });
function validateRangeSummary(input: unknown, id: string): ReviewRangeSummary | null {
  const s = input as ReviewRangeSummary;
  const validSha = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
  const validDate = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
  const ref = (r: ReviewRangeRef | undefined) => r && validSha(r.sha) && ['tag', 'branch', 'commit', 'date'].includes(r.kind) && typeof r.input === 'string' && r.input.length <= 200;
  if (!s || s.id !== id || !validDate(s.at) || !ref(s.from) || !ref(s.to) || !Number.isInteger(s.changes) || s.changes < 0 || s.changes > MAX_RANGE_CHANGES) return null;
  if (s.superseded !== undefined && (!validSha(s.superseded.sha) || !validDate(s.superseded.at))) return null;
  return { id: s.id, at: s.at, from: { input: validateRangeRef(s.from.input), sha: s.from.sha, kind: s.from.kind }, to: { input: validateRangeRef(s.to.input), sha: s.to.sha, kind: s.to.kind }, ...(s.superseded ? { superseded: { sha: s.superseded.sha, at: s.superseded.at } } : {}), changes: s.changes };
}
export function saveReviewRange(root: string, range: ReviewRange): ReviewRange {
  rangeFile(root, range.id);
  writeReviewFile(root, rangeName(range.id), range);
  writeReviewFile(root, rangeSummaryName(range.id), summaryOf(range));
  return range;
}
/** 一覧が自動で読む量の上限（プロジェクトを開くたびに走るので、相手が置いた大量の保存で操作を止めさせない） */
export const RANGE_LIST_MAX = 200;
const RANGE_LIST_FULL_READ_BUDGET = 16_000_000;
/**
 * 保存した比較範囲の一覧（新しい順）。要約だけを読む（1 つ 16 KB まで）。要約の無い前の形式の保存だけ本体を読み、
 * 次から要約を使えるように書いておく。本体を読む総量と、見る件数に上限を置く
 */
export function listReviewRanges(root: string): ReviewRangeSummary[] {
  const dir = reviewsDir(root);
  if (!fs.existsSync(dir)) return [];
  const ids = fs.readdirSync(dir).flatMap((n) => { const m = /^range-([a-f0-9-]{36})\.json$/.exec(n); return m ? [m[1]] : []; });
  // 新しい順に見る件数を絞る（ファイルの更新時刻。要約を読む前に決める）
  const recent = ids.map((id) => { try { return { id, mtime: fs.lstatSync(path.join(dir, rangeName(id))).mtimeMs }; } catch { return { id, mtime: 0 }; } })
    .sort((a, b) => b.mtime - a.mtime).slice(0, RANGE_LIST_MAX).map((x) => x.id);
  let budget = RANGE_LIST_FULL_READ_BUDGET;
  return recent.flatMap((id) => {
    try {
      const summary = validateRangeSummary(readReviewJsonFile(path.join(dir, rangeSummaryName(id)), 16_000), id);
      if (summary) return [summary];
      // 要約が無い: 本体を読む（予算の範囲で。大きすぎるものは一覧に出さない）
      const size = fs.lstatSync(path.join(dir, rangeName(id))).size;
      if (size > budget) return [];
      budget -= size;
      const full = summaryOf(readReviewRange(root, id));
      // 要約を書けなくても（読めない置き場など）、読めた範囲は一覧に出す。次に読んだときにまた書く
      try { writeReviewFile(root, rangeSummaryName(id), full); } catch { /* 一覧には出す */ }
      return [full];
    } catch { return []; }
  }).sort((a, b) => b.at.localeCompare(a.at));
}
/** Store a freshly read range. Earlier readings of the same versions whose head moved on are marked, so their results are not reused. */
export function startReviewRange(root: string, range: ReviewRange): ReviewRange {
  const latest = validateReviewRange(range);
  for (const summary of listReviewRanges(root)) {
    if (summary.id !== latest.id && !summary.superseded && summary.from.input === latest.from.input && summary.to.input === latest.to.input && (summary.to.sha !== latest.to.sha || summary.from.sha !== latest.from.sha)) {
      const old = readReviewRange(root, summary.id);
      old.superseded = { sha: latest.to.sha, at: latest.at };
      saveReviewRange(root, old);
    }
  }
  return saveReviewRange(root, latest);
}
