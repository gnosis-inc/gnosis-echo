import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectLocalDir } from '@gnosis-echo/core';
import { t } from '../i18n.ts';
import { parseReviewPr } from './github.ts';
import { reviewLabel } from './state.ts';
import { writeLocalFile } from './store.ts';
import type { ReviewMember, ReviewPr, ReviewRun } from './types.ts';

/**
 * 変更（開発中の自動起動 #758）の置き場: `_local/changes/<id>.json`。コミット（echo-change:<sha>）か PR / MR 1 つ、または選んでまとめたもの（echo-set:…）につき 1 件。
 * 流し始めると PR 確認と同じ AI の確認（_local/reviews/）を持ち、状態はその確認から読む（ここには写さない）。
 * `_local` はブランチ（worktree）をまたいで同じ場所なので、どのブランチで作った変更かを root に持つ。
 */
export type ChangeTrigger = 'cli' | 'hook' | 'watch' | 'ui';
export type ReviewChange = {
  id: string;
  at: string;
  /** echo-change:<sha> か PR / MR の URL */
  url: string;
  /** コミットの sha（PR / MR なら head） */
  head: string;
  /** 短い名前（短い sha・#12・!12）と題（コミットの件名・PR の題） */
  label: string;
  title: string;
  /** コミットが乗っているブランチ（PR / MR ならその元ブランチ名は持たないので空） */
  branch: string;
  /** この変更を作ったテスト先のフォルダ（ブランチ = worktree）と、そのときの実行先 */
  root: string;
  baseUrl: string;
  trigger: ChangeTrigger;
  /** 流し始めた AI の確認の id。まだ流していなければ無い */
  run?: string;
  /** 流し始められなかった理由（AI 未接続・別の AI が動作中など）。流せたら消える */
  error?: string;
  /** 同じブランチに新しいコミットが来て置き換わった（一覧では「前の版」に畳む） */
  superseded?: { head: string; at: string };
  /** 人が「見た」とした変わった画面（確認の target id）。見たかどうかは人の印で、確認の結果とは別 */
  seen?: string[];
  /**
   * 開いていない間・席を外している間に見つけたコミット（#1688）。new = まだ一覧で見ていない、
   * seen = AI の確認の番を待っている（開いた・戻ったら始める）。流し始めると消える
   */
  away?: 'new' | 'seen';
  /** 開いていない間に裏で確かめ終わり（#1750）、まだ一覧で見ていない。左上のアイコンの件数に数える */
  unread?: true;
  /** AI の確認が使ったトークン（入力と出力。流し直した分も足す） */
  tokens?: number;
  /**
   * 頼まれた AI の確認が、まだ終わっていない（順番待ち・確認中 #1701）。アプリを閉じる・テスト先を替えても残り、次に開いたときに続ける。
   * 終わった・始められなかった・人が止めた・置き換わったら消える。auto = きっかけが始めた、tries = 開き直して続けた回数
   */
  pending?: { at: string; auto: boolean; account?: string; tries?: number };
  /** 溜まった変更をまとめて 1 回で確かめたときの、その全部の名前（自分も含む。同じ run を指す） */
  batch?: string[];
  /** 人が選んでまとめた変更（url が echo-set:…）の中身 */
  members?: ReviewMember[];
};
/** skipped = 確かめる前に新しい版に替わった（前の版だけ）。queued = ほかの AI・テストが終わるのを待っている（終わったら自動で始まる） */
export type ChangeState = 'idle' | 'skipped' | 'queued' | 'planning' | 'running' | 'waiting' | 'done' | 'stopped' | 'failed';
/** 行の数え方: ai = AI が流した画面、human = 人が触る・触った（AI が確認できなかった・未着手・人が判断した）、judgement = 判定だけ（画面の無い変更・画面に結べなかったファイル） */
export type ChangeSummary = { needsReview: number; ai: number; human: number; judgement: number; tests: number; testsPassed: number };
/** 画面に渡す形。root は切り替えに使うだけで画面には出さない（CLI には渡さない） */
export type ReviewChangeView = ReviewChange & { state: ChangeState; message: string; summary?: ChangeSummary; current: boolean; planningSince?: string };

const idPattern = /^[a-f0-9-]{36}$/;
const SHA = /^[a-f0-9]{40}$/;

export const changesDir = (root: string): string => {
  const dir = projectLocalDir(root, 'changes');
  for (const item of [path.dirname(dir), dir]) {
    if (fs.existsSync(item) && fs.lstatSync(item).isSymbolicLink()) throw new Error(t('変更の保存先にリンクは使えません'));
  }
  return dir;
};
function changeFile(root: string, id: string): string {
  if (!idPattern.test(id)) throw new Error(t('変更が見つかりません'));
  const file = path.join(changesDir(root), `${id}.json`);
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error(t('変更の保存先にリンクは使えません'));
  return file;
}
/** ふつうのファイルだけ読む（リンク・FIFO など、相手が置いた特殊なファイルで固まらない） */
function readJson(file: string): unknown {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 1_000_000) throw new Error(t('変更の保存データが正しくありません'));
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function validateChange(input: unknown): ReviewChange {
  const invalid = () => { throw new Error(t('変更の保存データが正しくありません')); };
  const c = input as ReviewChange;
  const text = (s: unknown, max: number): s is string => typeof s === 'string' && s.length <= max;
  const date = (s: unknown) => typeof s === 'string' && Number.isFinite(Date.parse(s));
  if (!c || !idPattern.test(c.id) || !date(c.at) || !text(c.url, 2000) || !SHA.test(c.head) || !text(c.label, 40) || !c.label || !text(c.title, 1000) || !text(c.branch, 200) || !text(c.root, 4000) || !c.root || !text(c.baseUrl, 2000)) invalid();
  let parsed: ReturnType<typeof parseReviewPr>;
  try { parsed = parseReviewPr(c.url); } catch { return invalid(); }
  if (parsed.url !== c.url || (parsed.sha !== undefined && parsed.sha !== c.head)) invalid();
  if (!['cli', 'hook', 'watch', 'ui'].includes(c.trigger)) invalid();
  if (c.run !== undefined && !idPattern.test(c.run)) invalid();
  if (c.error !== undefined && !text(c.error, 8000)) invalid();
  if (c.superseded !== undefined && (!SHA.test(c.superseded.head) || !date(c.superseded.at))) invalid();
  if (c.seen !== undefined && (!Array.isArray(c.seen) || c.seen.length > 500 || !c.seen.every((x) => text(x, 200) && x))) invalid();
  if (c.away !== undefined && c.away !== 'new' && c.away !== 'seen') invalid();
  if (c.unread !== undefined && c.unread !== true) invalid();
  if (c.tokens !== undefined && !(Number.isSafeInteger(c.tokens) && c.tokens >= 0)) invalid();
  if (c.pending !== undefined && (!c.pending || !date(c.pending.at) || typeof c.pending.auto !== 'boolean' || (c.pending.account !== undefined && !text(c.pending.account, 200)) || (c.pending.tries !== undefined && !Number.isSafeInteger(c.pending.tries)))) invalid();
  if (c.batch !== undefined && (!Array.isArray(c.batch) || c.batch.length > 50 || !c.batch.every((x) => text(x, 40) && x))) invalid();
  if (c.members !== undefined && (!parsed.set || !Array.isArray(c.members) || c.members.length !== parsed.set.length || !c.members.every((m, i) => m && m.url === parsed.set![i] && text(m.label, 40) && text(m.title, 1000)))) invalid();
  return {
    id: c.id, at: c.at, url: c.url, head: c.head, label: c.label, title: c.title, branch: c.branch, root: c.root, baseUrl: c.baseUrl, trigger: c.trigger,
    ...(c.run ? { run: c.run } : {}), ...(c.error ? { error: c.error } : {}), ...(c.superseded ? { superseded: { head: c.superseded.head, at: c.superseded.at } } : {}),
    ...(c.seen?.length ? { seen: [...new Set(c.seen)] } : {}), ...(c.away ? { away: c.away } : {}), ...(c.unread ? { unread: true as const } : {}),
    ...(c.pending ? { pending: { at: c.pending.at, auto: c.pending.auto, ...(c.pending.account ? { account: c.pending.account } : {}), ...(c.pending.tries ? { tries: c.pending.tries } : {}) } } : {}),
    ...(c.batch?.length ? { batch: [...c.batch] } : {}), ...(c.tokens ? { tokens: c.tokens } : {}),
    ...(c.members ? { members: c.members.map(({ url, label, title }) => ({ url, label, title })) } : {}),
  };
}
export function readChange(root: string, id: string): ReviewChange {
  const file = changeFile(root, id);
  if (!fs.existsSync(file)) throw new Error(t('変更が見つかりません'));
  const change = validateChange(readJson(file));
  if (change.id !== id) throw new Error(t('変更の保存データが正しくありません'));
  return change;
}
export function saveChange(root: string, change: ReviewChange): ReviewChange {
  const valid = validateChange(change);
  changeFile(root, valid.id);
  writeLocalFile(changesDir(root), `${valid.id}.json`, valid);
  return valid;
}
export function removeChange(root: string, id: string): void {
  const file = changeFile(root, id);
  if (fs.existsSync(file)) fs.rmSync(file);
}
/** 全部の変更（新しい順。読めないファイルは飛ばす） */
export function listChanges(root: string): ReviewChange[] {
  const dir = changesDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((name) => {
    const m = /^([a-f0-9-]{36})\.json$/.exec(name);
    if (!m) return [];
    try { return [readChange(root, m[1])]; } catch { return []; }
  }).sort((a, b) => b.at.localeCompare(a.at));
}
export function findChange(root: string, url: string): ReviewChange | undefined {
  return listChanges(root).find((c) => c.url === url && !c.superseded);
}
export function newChange(pr: ReviewPr, root: string, baseUrl: string, trigger: ChangeTrigger): ReviewChange {
  return { id: randomUUID(), at: new Date().toISOString(), url: pr.url, head: pr.head, label: reviewLabel(pr), title: pr.title.slice(0, 1000), branch: pr.change?.branch ?? '', root, baseUrl, trigger, ...(pr.members ? { members: pr.members } : {}) };
}

/** 自動で AI の確認を始める合図。merge = PR / MR が取り込まれたとき、commit = 手元でコミットしたとき（どちらも既定は切） */
export type ChangeAuto = { merge: boolean; commit: boolean };
export type ChangeAutoKind = keyof ChangeAuto;
/** 変更がどちらの合図か。取り込んだ PR / MR は名前が番号（#12・!12）になる */
export const autoKind = (label: string): ChangeAutoKind => (/^[#!]/.test(label) ? 'merge' : 'commit');

/**
 * 設定「自動で確かめる」の AI の確認（テスト先ごと。既定は切: 変更の行は足すが AI は流さない）。
 * 本人の許可なので、プロジェクトのフォルダ（相手が配る物に _local ごと入りうる）ではなく、アプリの保存領域（userData）に
 * テスト先の鍵（sessionKeys の key）で持つ。鍵が無ければ常に切。
 * 値が true のもの（1 つの設定で両方を動かしていた頃の保存）は、両方とも入と読む
 */
export function readChangeAuto(userData: string, key: string): ChangeAuto {
  const off: ChangeAuto = { merge: false, commit: false };
  const file = path.join(userData, 'changes-auto.json');
  if (!key || !fs.existsSync(file)) return off;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 1_000_000) return off;
    const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> | null;
    const v = all && typeof all === 'object' && Object.hasOwn(all, key) ? all[key] : null;
    if (v === true) return { merge: true, commit: true };
    if (!v || typeof v !== 'object') return off;
    const { merge, commit } = v as Partial<Record<ChangeAutoKind, unknown>>;
    return { merge: merge === true, commit: commit === true };
  } catch { return off; }
}
/** kind を省けば両方 */
export function writeChangeAuto(userData: string, key: string, on: boolean, kind?: ChangeAutoKind): ChangeAuto {
  if (!key) throw new Error(t('変更の保存データが正しくありません'));
  const next: ChangeAuto = kind ? { ...readChangeAuto(userData, key), [kind]: on } : { merge: on, commit: on };
  const file = path.join(userData, 'changes-auto.json');
  let all: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); if (v && typeof v === 'object' && !Array.isArray(v)) all = v; } catch { /* 書き直す */ }
  }
  if (next.merge || next.commit) all[key] = next; else delete all[key];
  fs.mkdirSync(userData, { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return next;
}

/** 確認の進み具合を、変更の行の数（AI が流した・人が触る・判定だけ・既存テスト）にする */
export function changeSummary(run: ReviewRun): ChangeSummary {
  let ai = 0, human = 0, needsReview = 0;
  for (const target of run.targets) {
    const last = target.results.at(-1);
    if (last?.state !== 'expected' && last?.state !== 'excluded') needsReview++;
    if (last && last.method === 'ai' && last.observed && last.observed !== 'blocked') ai++;
    else human++;
  }
  const tests = run.automation?.tests ?? [];
  return { needsReview, ai, human, judgement: (run.automation?.skipped.length ?? 0) + run.unmapped.length, tests: tests.length, testsPassed: tests.filter((x) => x.state === 'passed').length };
}

/** 変更の行に出す状態。planning = AI が確認項目を作っている最中（確認の保存がまだ無い） */
export function changeView(change: ReviewChange, run: ReviewRun | null, planning: boolean | string, currentRoot: string): ReviewChangeView {
  const current = samePath(change.root, currentRoot);
  if (change.error) return { ...change, state: 'failed', message: change.error, current };
  // planning に時刻が来れば、いつから作っているか（画面が経過を出す）
  if (planning) return { ...change, state: 'planning', message: t('差分・遷移図・探索の記録から確認項目を作成中'), current, ...(typeof planning === 'string' ? { planningSince: planning } : {}) };
  if (!run && change.superseded) return { ...change, state: 'skipped', message: t('新しい版 {sha} に替わったので、確認していません', { sha: change.superseded.head.slice(0, 7) }), current };
  if (!run) return { ...change, state: 'idle', message: t('まだ確かめていません'), current };
  const summary = changeSummary(run);
  if (run.ended) return { ...change, state: 'done', message: run.ended.reason, summary, current };
  const status = run.automation?.status;
  const state: ChangeState = status === 'running' ? 'running' : status === 'waiting' ? 'waiting' : status === 'stopped' ? 'stopped' : 'done';
  // 止めたときは、最後に AI がしていた操作を出す（介入した人が何が起きたか分かるように）
  const log = run.automation?.log ?? [];
  const lastStep = [...log].reverse().find((entry) => entry.text !== run.automation?.message)?.text;
  const message = state === 'stopped' && lastStep ? `${run.automation?.message ?? ''} · ${lastStep}` : run.automation?.message ?? '';
  return { ...change, state, message, summary, current };
}

export function samePath(a: string, b: string): boolean {
  const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  return real(a) === real(b);
}

/** 「拾う」で一度行にしたコミット（人が行を消しても拾い直さない）。_local/changes/picked.json（変更の行ではないので一覧には出ない） */
const pickedFile = (root: string) => path.join(changesDir(root), 'picked.json');
function readPicked(root: string): string[] {
  try {
    const file = pickedFile(root);
    if (!fs.existsSync(file)) return [];
    const v = readJson(file);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && SHA.test(x)).slice(-2000) : [];
  } catch { return []; }
}
export const hasPicked = (root: string, sha: string): boolean => readPicked(root).includes(sha);
export function addPicked(root: string, sha: string): void {
  if (!SHA.test(sha)) return;
  const all = readPicked(root);
  if (!all.includes(sha)) writeLocalFile(changesDir(root), 'picked.json', [...all, sha].slice(-2000));
}
