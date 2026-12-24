// コードレビューの結果を、変更（PR / MR の URL と版）ごとに手元へ残す。echo の「変更を開く」画面が読む（#824）。
// 置き場は git の共有フォルダ（<git-common-dir>/gnosis-echo/code-reviews/）。worktree をまたいで同じで、コミットされない。
// 残すのは要約と指摘だけ（差分・プロンプト・答えの全文は残さない）。手元のパスは伏せ、書く前に gitleaks を通す。
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readShared } from './shared.mjs';

export const RESULT_VERSION = 1;
const SHA = /^[0-9a-f]{40}$/;
const SEVERITIES = ['high', 'medium', 'low'];
const EFFECTS = ['advances', 'neutral', 'regresses'];
const MAX_TEXT = 4000;
const MAX_ITEMS = 200;
const MAX_REPORT = 200_000;

/** echo の変更と同じ URL の形（packages の外の parseReviewPr と揃える: GitHub は /pull/N、GitLab は /-/merge_requests/N） */
export function changeUrlOf(repository) {
  if (!repository?.host || !repository?.project || !Number.isSafeInteger(repository?.number)) return null;
  return repository.provider === 'gitlab'
    ? `https://${repository.host}/${repository.project}/-/merge_requests/${repository.number}`
    : `https://${repository.host}/${repository.project}/pull/${repository.number}`;
}

/** 結果の置き場。リンクは使わない（相手が置いたリンクの先へ書かない） */
export function resultsDir(root, run = execFileSync) {
  const common = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const dir = path.join(common, 'gnosis-echo', 'code-reviews');
  for (const p of [path.dirname(dir), dir]) if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) throw new Error('コードレビューの結果の置き場にリンクは使えません');
  return dir;
}

export const keyOf = (url, head) => `${crypto.createHash('sha256').update(url).digest('hex').slice(0, 16)}-${head}`;
const text = (s, max = MAX_TEXT) => (typeof s === 'string' ? s.slice(0, max) : '');
const texts = (list) => (Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim()).slice(0, MAX_ITEMS).map((s) => text(s.trim())) : []);

/**
 * 1 回のレビューから、残す形を作る（純粋）。画面が出すのは: 何が変わるか（userFacingChanges）・直すもの・後で直すもの・
 * 承認待ち・担当の指摘（ファイルと行つき）・説明に無い変化・ユースケースごとのリスク（useCases）・担当ごとの見立て（opinions）・呼んだ / 呼ばなかった担当・使用量
 */
export function recordOf({ url, head, at = new Date().toISOString(), level, external = false, decided = {}, assessment = {}, results = [], ai = null, called = [], skipped = [], errors = 0, merged = false, calls = [], pendingOwner = [], state, report, since }) {
  const ok = results.filter((r) => !r.error && r.output);
  return {
    version: RESULT_VERSION,
    url,
    head,
    at,
    risk: level,
    external: Boolean(external),
    complete: errors === 0,
    merged: Boolean(merged),
    why: text(decided.why),
    userFacingChanges: texts(decided.userFacingChanges),
    mustFix: texts(decided.mustFix),
    followUps: texts(decided.followUps),
    pendingOwner: texts(pendingOwner),
    findings: ok.flatMap((r) => (r.output.findings ?? []).map((f) => ({
      reviewer: text(r.reviewer, 100), ai: text(r.engine, 20), severity: SEVERITIES.includes(f.severity) ? f.severity : 'low',
      file: text(f.file, 500), line: Number.isSafeInteger(f.line) && f.line > 0 ? f.line : null, summary: text(f.summary), why: text(f.why),
    }))).slice(0, MAX_ITEMS),
    // 影響を画面で見るため: リスクを付ける役が挙げたユースケースごとのリスクと、担当ごとの見立て（前に進める / 変わらない / 後ろに下げる）
    useCases: (Array.isArray(assessment.useCases) ? assessment.useCases : []).filter((u) => u && [0, 1, 2, 3].includes(u.level)).slice(0, MAX_ITEMS)
      .map((u) => ({ useCase: text(u.useCase, 100), level: u.level, brief: text(u.brief || u.why), why: text(u.why) })),
    opinions: ok.filter((r) => EFFECTS.includes(r.output.effect)).slice(0, MAX_ITEMS)
      // why = リスクの提案の理由、summary = ユースケースから見てこの PR は何か（画面で行を開くと読める）
      .map((r) => ({ reviewer: text(r.reviewer, 100), ai: text(r.engine, 20), effect: r.output.effect, brief: text(r.output.brief || r.output.riskOpinion?.why), why: text(r.output.riskOpinion?.why), summary: text(r.output.summary), reasons: texts(r.output.reasons).slice(0, 5) })),
    unstated: ok.flatMap((r) => (r.output.unstatedChanges ?? []).map((c) => ({ reviewer: text(r.reviewer, 100), text: text(c) }))).filter((u) => u.text).slice(0, MAX_ITEMS),
    // どの段でどの AI が答えたか・答えなかった理由の分類・作った AI と同じ AI が見たか（#1396。生のエラーは残さない）
    ...(ai ? { ai: aiOf(ai) } : {}),
    reviewers: { called: texts(called), skipped: texts(skipped), failed: [...new Set(results.filter((r) => r.error).map((r) => text(r.reviewer, 100)))] },
    calls: (Array.isArray(calls) ? calls : []).slice(0, MAX_ITEMS).map((c) => ({ ai: text(c.ai, 20), turns: c.turns ?? null, inputTokens: c.inputTokens ?? null, outputTokens: c.outputTokens ?? null, durationMs: c.durationMs ?? 0, costUsd: c.costUsd ?? null })),
    // 次の回へ引き継ぐ判断（GitHub にコメントを書かない設定で、前回の判断として読む）と、コメントに書いていた本文・見た時刻
    ...(state && typeof state === 'object' ? { state: JSON.parse(JSON.stringify(state)) } : {}),
    ...(typeof report === 'string' ? { report: report.slice(0, MAX_REPORT) } : {}),
    ...(typeof since === 'string' ? { since } : {}),
  };
}

const STAGES = ['assess', 'review', 'decide'];
const KINDS = ['missing', 'auth', 'limit', 'timeout', 'invalid', 'other'];
function aiOf(ai) {
  return {
    author: text(ai.author, 20),
    answered: texts(ai.answered).map((s) => s.slice(0, 20)),
    sameAsAuthor: Boolean(ai.sameAsAuthor),
    attempts: (Array.isArray(ai.attempts) ? ai.attempts : []).filter((a) => STAGES.includes(a?.stage)).slice(0, 30)
      .map((a) => ({ stage: a.stage, ai: text(a.ai, 20), ok: Boolean(a.ok), ...(a.ok ? {} : { kind: KINDS.includes(a.kind) ? a.kind : 'other' }) })),
  };
}
const validAi = (ai) => Boolean(ai) && typeof ai.author === 'string' && ai.author.length <= 20 && typeof ai.sameAsAuthor === 'boolean'
  && Array.isArray(ai.answered) && ai.answered.every((s) => typeof s === 'string' && s.length <= 20)
  && Array.isArray(ai.attempts) && ai.attempts.length <= 30 && ai.attempts.every((a) => a && STAGES.includes(a.stage) && typeof a.ai === 'string' && a.ai.length <= 20 && typeof a.ok === 'boolean' && (a.ok || KINDS.includes(a.kind)));

/**
 * 記録の指紋。GitHub の status の説明に入れ、status を付けた人（信頼する人）で記録を確かめる（push できる人なら誰でも ref に書けるので）。
 * マージ済みの印と、読んだときの印は含めない（マージの後に書き直しても指紋は同じ）
 */
export function digestOf(record) {
  const { source: _source, merged: _merged, ...plain } = record;
  return crypto.createHash('sha256').update(JSON.stringify(plain)).digest('hex').slice(0, 16);
}

/** 読んだものを形で確かめる（壊れた・相手が置いたファイルを、そのまま画面に渡さない） */
export function validRecord(r) {
  const list = (v, rule) => Array.isArray(v) && v.length <= MAX_ITEMS && v.every(rule);
  const str = (v, max = MAX_TEXT) => typeof v === 'string' && v.length <= max;
  return Boolean(r) && r.version === RESULT_VERSION && str(r.url, 2000) && /^(https:\/\/|echo-change:)/.test(r.url) && SHA.test(r.head) && str(r.at, 40) && Number.isFinite(Date.parse(r.at))
    && [0, 1, 2, 3].includes(r.risk) && typeof r.complete === 'boolean' && typeof r.merged === 'boolean' && str(r.why)
    && ['userFacingChanges', 'mustFix', 'followUps', 'pendingOwner'].every((k) => list(r[k], (s) => str(s)))
    && list(r.findings, (f) => f && str(f.reviewer, 100) && SEVERITIES.includes(f.severity) && str(f.file, 500) && (f.line === null || Number.isSafeInteger(f.line)) && str(f.summary) && str(f.why))
    && list(r.unstated, (u) => u && str(u.reviewer, 100) && str(u.text))
    // useCases・opinions は後から足した（無い古い記録も読む）
    && (r.useCases === undefined || list(r.useCases, (u) => u && str(u.useCase, 100) && [0, 1, 2, 3].includes(u.level) && str(u.brief) && (u.why === undefined || str(u.why))))
    && (r.opinions === undefined || list(r.opinions, (o) => o && str(o.reviewer, 100) && str(o.ai, 20) && EFFECTS.includes(o.effect) && str(o.brief) && ['why', 'summary'].every((k) => o[k] === undefined || str(o[k])) && (o.reasons === undefined || list(o.reasons, (s) => str(s)))))
    && (r.ai === undefined || validAi(r.ai))
    && r.reviewers && ['called', 'skipped', 'failed'].every((k) => list(r.reviewers[k], (s) => str(s, 100)))
    && (r.state === undefined || (r.state && typeof r.state === 'object' && !Array.isArray(r.state) && JSON.stringify(r.state).length <= MAX_REPORT))
    && (r.report === undefined || str(r.report, MAX_REPORT)) && (r.since === undefined || (str(r.since, 40) && Number.isFinite(Date.parse(r.since))));
}

/** 残す。同じ変更・同じ版は上書き（回し直したら新しい結果に） */
export function saveResult(root, record, { dir = resultsDir(root) } = {}) {
  if (!validRecord(record)) throw new Error('コードレビューの結果の形が正しくありません');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${keyOf(record.url, record.head)}.json`);
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('コードレビューの結果の置き場にリンクは使えません');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}

/**
 * その変更の結果。head を渡せばその版だけ、無ければ一番新しい回。無ければ null。
 * 手元の置き場と、共有の ref（shared.mjs。最後に fetch した分）の両方から、新しい方を返す。同じ版なら手元の方
 */
export function readResult(root, url, head, { dir = resultsDir(root), shared = true } = {}) {
  const local = readLocal(dir, url, head);
  // 同じ版は手元で回した結果を優先する（共有の ref は push できる人なら誰でも書けるので、手元で見た「必ず直すもの」を上書きさせない）
  const others = shared ? readShared(root, url, head).filter((r) => !local.some((l) => l.head === r.head)) : [];
  return [...local, ...others].sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}

function readLocal(dir, url, head) {
  if (!fs.existsSync(dir)) return [];
  const prefix = keyOf(url, '0'.repeat(40)).slice(0, 16);
  return fs.readdirSync(dir)
    .filter((name) => name.startsWith(`${prefix}-`) && name.endsWith('.json') && (!head || name === `${prefix}-${head}.json`))
    .flatMap((name) => {
      const file = path.join(dir, name);
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size > 1_000_000) return [];
        const r = JSON.parse(fs.readFileSync(file, 'utf8'));
        return validRecord(r) && r.url === url ? [r] : [];
      } catch {
        return [];
      }
    });
}
