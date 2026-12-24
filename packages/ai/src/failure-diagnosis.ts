import fs from 'node:fs';
import path from 'node:path';
import { DEVICES, FailureDiagnosis, FailureJudgment, ModelScreen, findHand, findScreen, handFingerprint, insightForAgents, isDeviceName, loadModel, writeScreen, writeScreensLocalFirst, type CaseResult, type Model, type Project, type StepRecord } from '@gnosis-echo/core';
import { AiOutputLimitError, type AiProvider } from './ai-provider.ts';
import type { AiAttachment } from './ai-attachments.ts';
import { systemPrompt } from './system-prompts.ts';
import { t } from './i18n.ts';

const SCHEMA = {
  type: 'object', required: ['category', 'summary', 'evidence', 'fixes'], additionalProperties: false,
  properties: {
    category: { type: 'string', enum: ['login', 'test', 'product', 'environment', 'unknown'] },
    summary: { type: 'string' }, evidence: { type: 'string' },
    fixes: { type: 'array', items: {
      type: 'object', required: ['handId', 'reason'], additionalProperties: false,
      properties: { handId: { type: 'string' }, reason: { type: 'string' }, toScreenId: { type: 'string' }, changes: { type: 'array', items: { type: 'string' } } },
    } },
  },
};

/** 走らせた端末。スマホ・タブレットは名前と画面の幅・高さ（タッチ操作）。PC は名前だけ（無ければ載せない） */
export type DiagnosisDevice = { name: string; width?: number; height?: number; touch?: boolean };

/** AI が読むもの。steps から aria を落とし（失敗した手にだけ残す）、気づきは失敗した手のアカウントで絞った遷移図 */
export type DiagnosisText = { title: string; device?: DiagnosisDevice; failed: StepRecord | undefined; steps: StepRecord[]; units?: unknown; model: Model };

/**
 * 判定の材料。アプリ（実行結果）と測定（apps/desktop/evals/ の題材）で同じ形。
 * model は修正案を照らす遷移図（気づきを絞る前。承認時に同じ手と比べるため）。無ければ sent.model
 */
export type DiagnosisMaterial = { sent: DiagnosisText; model?: Model; screenshot?: Buffer };

type FailureJudgmentValue = ReturnType<typeof FailureJudgment.parse>;
export type ResolvedFix = FailureJudgmentValue['fixes'][number] & { fromScreenId: string; before: string };
export type Judgment = Omit<FailureJudgmentValue, 'fixes'> & { fixes: ResolvedFix[] };

/** 実行結果と遷移図から、AI に渡す文を作る */
export function diagnosisText(result: Pick<CaseResult, 'title' | 'steps' | 'device' | 'units'>, model: Model, units?: unknown): DiagnosisText {
  const failed = result.steps.find((s) => s.status === 'failed' && !s.phase) ?? result.steps.find((s) => s.status === 'failed');
  const account = failed?.account;
  const visible: Model = { screens: model.screens.map((s) => ({ ...s,
    insights: s.insights?.filter((i) => insightForAgents(i, account)),
    hands: s.hands.map((h) => ({ ...h, insights: h.insights?.filter((i) => insightForAgents(i, account)) })),
  })) };
  // 失敗した節の端末が先（節の on で決めた端末で開く）。決めていない節だけ実行全体の端末
  const unitDevice = failed?.sourceNode ? result.units?.find((u) => u.key === failed.sourceNode)?.device : undefined;
  const named = unitDevice ?? result.device;
  const device: DiagnosisDevice | undefined = isDeviceName(named)
    ? { name: named, ...DEVICES[named].viewport, touch: true }
    : undefined;
  return { title: result.title, ...(device ? { device } : {}), failed, steps: result.steps.map(({ aria: _aria, ...s }) => s), units, model: visible };
}

/**
 * AI に 1 回聞いて分類と修正案を返す。修正案は遷移図と照らして検査し、通らなければ投げる（アプリでは判定失敗になる）。
 * 何も書き込まない。system は systemPrompt('diagnosis', …) で組み立てた文
 */
export async function judgeFailure(ai: AiProvider, material: DiagnosisMaterial, system: string, signal?: AbortSignal): Promise<Judgment> {
  const model = material.model ?? material.sent.model;
  const attachments: AiAttachment[] = material.screenshot
    ? [{ kind: 'image', name: t('失敗した手の画面'), mediaType: 'image/png', data: material.screenshot.toString('base64') }]
    : [];
  const text = JSON.stringify(material.sent);
  // 手が多く後片付けも落ちたテストは書くことが多く、上限で切れることがある。1 回だけ短く頼み直す
  const response = await ai.structured({ system, text, attachments, schema: SCHEMA, maxTokens: 8000 }).catch((e: unknown) => {
    if (!(e instanceof AiOutputLimitError) || signal?.aborted) throw e;
    return ai.structured({ system: `${system}\n\n${t('前回は出力が長すぎて途中で切れました。summary は 2 文、evidence は 3 文以内で、短く答えてください。')}`, text, attachments, schema: SCHEMA, maxTokens: 8000 });
  });
  if (response.refused) throw new Error(t('AI が判定を返しませんでした'));
  const judgment = FailureJudgment.parse(JSON.parse(response.text));
  const seen = new Set<string>();
  const fixes = judgment.category === 'test' ? judgment.fixes.map((fix) => {
    const hit = findHand(model, fix.handId);
    if (!hit || seen.has(fix.handId)) throw new Error(t('修正案の手が無いか重複しています'));
    seen.add(fix.handId);
    if (fix.toScreenId && !findScreen(model, fix.toScreenId)) throw new Error(t('修正案の画面がありません'));
    if (!fix.toScreenId && fix.changes === undefined) throw new Error(t('修正案に変更内容がありません'));
    return { ...fix, fromScreenId: hit.screen.id, before: handFingerprint(hit.hand) ?? JSON.stringify(hit.hand) };
  }) : [];
  return { ...judgment, fixes };
}

function resultFile(project: Project, runId: string, caseId: string): string {
  for (const id of [runId, caseId]) if (!/^[\w.-]+$/.test(id) || id === '.' || id === '..') throw new Error(t('実行・テストの id が不正です'));
  return path.join(project.caseResultDir(runId, caseId), 'result.json');
}

function saveResult(file: string, patch: Record<string, unknown>): void {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (raw.status !== 'failed') throw new Error(t('失敗した実行だけを判定できます'));
  const temp = `${file}.diagnosis.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ ...raw, ...patch }, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

const pending = new Map<string, Promise<void>>();

/** 同じ実行への再要求をまとめる。 */
export function diagnoseFailure(project: Project, runId: string, caseId: string, ai: AiProvider | null, signal?: AbortSignal, noAiReason?: string): Promise<void> {
  const key = resultFile(project, runId, caseId);
  const existing = pending.get(key);
  if (existing) return existing;
  const task = runDiagnosis(project, runId, caseId, ai, signal, noAiReason).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

function untilCancelled<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error(t('判定を中止しました')));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** 結果の状態は失敗のまま。AI は分類・修正案を作るだけで共有の遷移図を書かない。 */
async function runDiagnosis(project: Project, runId: string, caseId: string, ai: AiProvider | null, signal?: AbortSignal, noAiReason?: string): Promise<void> {
  const file = resultFile(project, runId, caseId);
  const result = project.readCaseResult(runId, caseId);
  if (!result || result.status !== 'failed' || result.diagnosis || signal?.aborted) return;
  if (!ai) {
    saveResult(file, { diagnosisError: noAiReason ?? t('AI の接続が未設定のため判定していません') });
    return;
  }
  try {
    let model = loadModel(project).model;
    let units: unknown = undefined;
    const planFile = path.join(path.dirname(file), 'plan.json');
    if (fs.existsSync(planFile)) {
      const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
      units = plan.units;
      if (plan.model?.screens) model = { screens: plan.model.screens.map((s: unknown) => ModelScreen.parse(s)) };
    }
    const sent = diagnosisText(result, model, units);
    let screenshot: Buffer | undefined;
    if (sent.failed?.screenshot) {
      const base = path.dirname(file);
      const shot = path.resolve(base, sent.failed.screenshot);
      if (shot.startsWith(base + path.sep) && fs.existsSync(shot) && fs.statSync(shot).size <= 10 * 1024 * 1024) screenshot = fs.readFileSync(shot);
    }
    const judgment = await untilCancelled(judgeFailure(ai, { sent, model, screenshot }, systemPrompt('diagnosis', ai.model, project.root), signal), signal);
    if (signal?.aborted) return;
    const diagnosis = FailureDiagnosis.parse({ ...judgment, model: ai.model, at: new Date().toISOString(), status: 'pending' });
    saveResult(file, { diagnosis, diagnosisError: undefined });
  } catch (e) {
    if (signal?.aborted) return;
    saveResult(file, { diagnosisError: t('失敗の判定を完了できませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }) });
  }
}

/** 明示的な承認ボタンからだけ呼ぶ。保存時の手が変わっていれば、古い案で上書きしない。 */
export function resolveDiagnosis(project: Project, runId: string, caseId: string, action: 'apply' | 'reject'): FailureDiagnosis {
  const file = resultFile(project, runId, caseId);
  const result = project.readCaseResult(runId, caseId);
  if (!result || result.status !== 'failed' || !result.diagnosis) throw new Error(t('失敗の判定がありません'));
  const diagnosis = result.diagnosis;
  if (diagnosis.status !== 'pending') throw new Error(t('この修正案は対応済みです'));
  if (action !== 'apply' && action !== 'reject') throw new Error(t('対応の指定が不正です'));
  const backup = new Map<string, ModelScreen>();
  let wrote = false;
  try {
    if (action === 'apply') {
      if (diagnosis.category !== 'test' || !diagnosis.fixes.length) throw new Error(t('適用する修正案がありません'));
      const { model, problems } = loadModel(project);
      if (problems.length) throw new Error(t('遷移図を先に直してください: {problems}', { problems: problems.join(t('、')) }));
      // 全件を検査してから変更する。途中まで採ることはしない。
      const edits = diagnosis.fixes.map((fix) => {
        const hit = findHand(model, fix.handId);
        const target = findScreen(model, fix.toScreenId ?? fix.fromScreenId);
        // 保存した before と読み直した手を同じ形にしてから比べる（手書きの insights: [] や、この PC だけの気づきの有無では断らない）
        const before = (() => { try { return handFingerprint(JSON.parse(fix.before)); } catch { return null; } })();
        if (!hit || hit.screen.id !== fix.fromScreenId || before === null || handFingerprint(hit.hand) !== before || !target) throw new Error(t('手「{hand}」か付け先が提案後に変更されています。最新の定義で実行し直してください', { hand: fix.handId }));
        for (const screen of [hit.screen, target]) if (!backup.has(screen.id)) backup.set(screen.id, structuredClone(screen));
        return { fix, hit, target };
      });
      for (const { fix, hit, target } of edits) {
        if (fix.changes !== undefined) hit.hand.changes = [...new Set(fix.changes)];
        if (hit.screen !== target) {
          hit.screen.hands = hit.screen.hands.filter((h) => h.id !== hit.hand.id);
          target.hands.push(hit.hand);
        }
      }
      // 手元の気づき（security）ごと手を移すので、手元を全部書けてから共有を書く。失敗したら書いた分を戻して投げる（未適用のまま）
      writeScreensLocalFirst(project, [...backup.keys()].map((id) => findScreen(model, id)!));
      wrote = true;
    }
    const next: FailureDiagnosis = { ...diagnosis, status: action === 'apply' ? 'applied' : 'rejected', resolvedAt: new Date().toISOString() };
    saveResult(file, { diagnosis: next });
    return next;
  } catch (e) {
    if (wrote) for (const screen of backup.values()) writeScreen(project, screen);
    throw e;
  }
}
