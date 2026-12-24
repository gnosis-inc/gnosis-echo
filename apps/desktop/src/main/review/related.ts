/**
 * 変更カードの右欄「関係する行」（#756）。
 * PR 確認が出した影響する画面（変更箇所の強調の plan・AI 確認の確認対象）を、テスト（tests/）に結ぶ。
 * 判定（済・未…）の案は付けない（2026-11-09 検証表をやめた。表は各自のエクセルで管理する）。
 * 人の決定（推定の行を足す・外す、未特定のファイルを結ぶ、項目が無い画面に行を足す・今回は見ない）は `_local/changes/` に残す。
 *
 * 行は listChecks（tests/ の守りを通したテスト）から読む。manual = 節が無い（人が触る行）。通る画面は、人が確定した screens と節のあるテストの route（段 4 の screensOfItem）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Project, applyRelationDecisions, ensureLocalIgnored, listChecks, loadModel, projectLocalDir, relateChecks, screensOfItem, sortChecks, testRouteScreens, testsDir, writeTestGraph, type ChangeScreen, type RelatedCheckItem, type RelationDecisions } from '@gnosis-echo/core';
import type { ReviewImpactPage, ReviewPr, ReviewRelated, ReviewRelatedDecision, ReviewRun } from './types.ts';
import { t } from '../i18n.ts';

const ITEM_SIZE = 100_000;
/**
 * 普通のファイルだけを読む。リンクはたどらず（O_NOFOLLOW）、名前付きパイプなどで待たない（O_NONBLOCK で開いてから fstat で確かめる）。
 * プロジェクトの tests/ と _local/ は信頼しない入力なので、読むたびに確かめる。普通のファイルでない・大きすぎるときは null
 */
export function readRegularFile(file: string, max: number): string | null {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)); } catch { return null; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink > 1 || stat.size > max) return null;
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}
/** 行（テスト。tests/ の守りを通した listChecks から。壊れたファイル・リンクは飛ばす）。 */
export function readRelatedCheckItems(project: Project): RelatedCheckItem[] {
  return listChecks(project).flatMap((e) => (e.ok ? [{ id: e.item.id, number: e.item.number, content: e.item.content.slice(0, 2000), screens: e.item.screens, tests: e.item.tests }] : []));
}

const changesDir = (root: string) => projectLocalDir(root, 'changes');
const changeFile = (root: string, change: string) => path.join(changesDir(root), `${createHash('sha256').update(change).digest('hex').slice(0, 32)}.json`);
/** 行（テスト）の id（ファイル名）。`.` で始まらない・`..` を含まない。tests/ の外を指させない */
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const validId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v) && !v.includes('..');
type ChangeFile = { change: string; decisions: RelationDecisions };
const emptyChange = (change: string): ChangeFile => ({ change, decisions: {} });
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const invalid = (): never => { throw new Error(t('変更の保存データが正しくありません')); };
export function readChangeFile(root: string, change: string): ChangeFile {
  const file = changeFile(root, change);
  if (!fs.existsSync(file)) return emptyChange(change);
  const text = readRegularFile(file, 1_000_000);
  if (text === null) invalid();
  let saved: Partial<ChangeFile>;
  try { saved = JSON.parse(text!) as Partial<ChangeFile>; } catch { return invalid(); }
  if (!saved || typeof saved !== 'object' || saved.change !== change) invalid();
  // 保存データは信頼しない（プロジェクトの _local/ は人や他の道具も触れる）。id の形と決定の値域を確かめてから使う（前に保存した判定の案 proposals は読まない）
  const decisions = saved.decisions && typeof saved.decisions === 'object' ? saved.decisions : {};
  for (const [key, value] of Object.entries(decisions.rows ?? {})) if (!validId(key) || (value !== 'added' && value !== 'removed')) invalid();
  for (const value of Object.values(decisions.unmapped ?? {})) if (value !== 'none' && !validId(value)) invalid();
  for (const [key, value] of Object.entries(decisions.orphans ?? {})) if (!validId(key) || (value !== 'add' && value !== 'skip')) invalid();
  return { change, decisions };
}

export function writeChangeFile(root: string, value: ChangeFile): void {
  const dir = changesDir(root);
  for (const item of [path.dirname(dir), dir]) if (fs.existsSync(item) && fs.lstatSync(item).isSymbolicLink()) throw new Error(t('変更の保存先にリンクは使えません'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  ensureLocalIgnored(dir);
  const tmp = path.join(dir, `${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, changeFile(root, value.change));
}

export type RelatedSource = { pr: ReviewPr; screens: ChangeScreen[]; run?: ReviewRun };
/** 変更箇所の強調の plan（影響する画面）から */
export const screensFromImpact = (pages: ReviewImpactPage[]): ChangeScreen[] => pages.map((p) => ({ id: p.id, name: p.name, file: p.file, reason: p.reason }));
/** AI 確認の確認対象から（遷移図の画面に当たるものだけ。対応したファイルの先頭を根拠に） */
export const screensFromRun = (run: ReviewRun): ChangeScreen[] => run.targets.flatMap((x) => (x.screenId ? [{ id: x.screenId, name: x.name, file: x.reasons[0], reason: x.reason ?? x.expected }] : []));

/**
 * 変更 → 関係する行。人の決定を重ねる。
 */
export function relatedRows(root: string, source: RelatedSource): ReviewRelated {
  const project = new Project(root), items = readRelatedCheckItems(project), { model } = loadModel(project);
  const known = new Set(model.screens.map((s) => s.id));
  // 通る画面 = 人が確定した screens ＋ 節のあるテストの route
  const routes = testRouteScreens(project, model);
  const screensOf = (item: RelatedCheckItem) => screensOfItem(item, routes).map((s) => s.id);
  const change = source.pr.url;
  const saved = readChangeFile(root, change);
  const screens = source.screens.filter((s) => known.has(s.id));
  const base = relateChecks(items, screens, source.pr.files.map((f) => f.path), screensOf);
  const relations = applyRelationDecisions(base, items, saved.decisions);
  const decisions = saved.decisions.rows ?? {}, links = saved.decisions.unmapped ?? {}, orphanDecisions = saved.decisions.orphans ?? {};
  const row = (r: (typeof relations.rows)[number]) => ({ ...r, ...(decisions[r.item.id] ? { decision: decisions[r.item.id] } : {}) });
  return {
    change, head: source.pr.head, items: items.length,
    rows: relations.rows.map(row),
    orphans: relations.orphans, unmapped: relations.unmapped,
    // 並びは番号の自然順、番号の無い行は後ろ
    candidates: sortChecks(items).map(({ id, number, content }) => ({ id, number, content: content.slice(0, 200) })),
    // 外した・関係ない・今回は見ない、は消さずに畳んで残す（元に戻せる）
    dismissed: {
      // 結んだ行も外せるので、結び付けだけを重ねた結果から「外した」行を拾う
      rows: applyRelationDecisions(base, items, { unmapped: links }).rows.filter((r) => decisions[r.item.id] === 'removed').map(row),
      orphans: base.orphans.filter((o) => orphanDecisions[o.id] === 'skip'),
      files: base.unmapped.filter((f) => links[f] === 'none'),
    },
  };
}

/** 人の決定を残す */
export function decideRelated(root: string, source: RelatedSource, decision: ReviewRelatedDecision): ReviewRelated {
  const project = new Project(root), change = source.pr.url, saved = readChangeFile(root, change);
  const set = <T extends Record<string, unknown>>(record: T | undefined, key: string, value: unknown): T => {
    const next = { ...(record ?? {}) } as Record<string, unknown>;
    if (value === null) delete next[key]; else next[key] = value;
    return next as T;
  };
  if (decision.kind === 'row') {
    if (!validId(decision.item) || (decision.decision !== null && decision.decision !== 'added' && decision.decision !== 'removed')) throw new Error(t('変更の保存データが正しくありません'));
    saved.decisions.rows = set(saved.decisions.rows, decision.item, decision.decision);
  } else if (decision.kind === 'unmapped') {
    if (!source.pr.files.some((f) => f.path === decision.file) || (decision.item !== null && decision.item !== 'none' && !validId(decision.item))) throw new Error(t('変更の保存データが正しくありません'));
    saved.decisions.unmapped = set(saved.decisions.unmapped, decision.file, decision.item);
  } else {
    const screen = source.screens.find((s) => s.id === decision.screen);
    if (!screen) throw new Error(t('影響する画面を読み取れませんでした'));
    if (decision.decision !== null && decision.decision !== 'skip') throw new Error(t('変更の保存データが正しくありません'));
    saved.decisions.orphans = set(saved.decisions.orphans, decision.screen, decision.decision);
  }
  writeChangeFile(root, saved);
  return relatedRows(root, source);
}
