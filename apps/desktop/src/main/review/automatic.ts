import { randomUUID } from 'node:crypto';
import { observedScreenPath } from './screen-path.ts';
import type { AiProvider } from '@gnosis-echo/ai';
import type { PageActResult, PageStep } from '../browser/page-steps.ts';
import { inspectReviewTarget, type ReviewPage, type ReviewTabs } from './agent.ts';
import { PLAN_CAPS, chunkCaps, planChunks, planReview, type ReviewPlan } from './planner.ts';
import { planInputChecks } from './input-checks.ts';
import { reviewTargetPending } from './state.ts';
import type { ReviewContext } from './context.ts';
import { fetchReviewSource } from './source.ts';
import { markReviewVersions, readReview, readReviewSettings, reviewTargets, saveReview, startReview, validateReviewEnvironment, validateReviewSettings } from './store.ts';
import type { ReviewAutoOptions, ReviewPr, ReviewRun, ReviewTarget, ReviewTest, ReviewTestExecution } from './types.ts';
import { DataGate, DataTurn } from './data-gate.ts';
import { t } from '../i18n.ts';

/** needsTurn = データを変えうる手なので、番をもらってから起こす（まだ起こしていない） */
export type ReviewActResult = PageActResult & { needsTurn?: boolean };

export type AutoDeps = {
  root: () => string; epoch: () => number; ai: () => AiProvider | null; lang: () => 'ja' | 'en';
  context: (baseUrl?: string, account?: string) => ReviewContext;
  fetch?: typeof fetchReviewSource;
  busy: () => boolean;
  open: (run: ReviewRun, target: ReviewTarget) => Promise<void>;
  read: () => Promise<ReviewPage | null>;
  /** changing = データを変えうる手も起こしてよい（ほかの確認が見ていない番を持っている）。false のときに変えうる手なら、起こさずに needsTurn を返す */
  act: (step: PageStep, stopped: () => boolean, changing: boolean) => Promise<ReviewActResult>;
  /** 並んで動くほかの確認と、データの番を分け合う（無ければ 1 件だけで動いている） */
  gate?: DataGate;
  screenshot: () => Promise<string | null>;
  /** 同じログインで別のタブを開いて切り替える。end = この画面のために開いたタブを片付けて、始めのタブに戻る */
  tabs?: ReviewTabs & { end: () => void };
  capture: (id: string, targetId: string) => Promise<ReviewRun>;
  endPage: () => void;
  tests: (ids: string[], started: (execution: ReviewTestExecution) => void, run: ReviewRun) => Promise<ReviewTest[]>;
  testResults: (tests: ReviewTest[], execution: ReviewTestExecution) => ReviewTest[];
  cancelTests: () => void;
  /** 保存した進み具合が変わった（変更の一覧が状態を読み直す） */
  progress?: (id: string) => void;
  /** 確認が終わった・止まった（結果はもう保存した）。interrupted = テスト先を替えた・閉じたために途中で切れた（人が止めたのではない） */
  ended?: (id: string, at: { root: string; interrupted: boolean }) => void;
};

/** 変更の流れが先に測った段の時間（秒）。進み具合の最初の行に一緒に残す（#995） */
export type SourceSpent = { fetch: number; tab: number };
type PlanCall = Promise<{ index: number; plan: ReviewPlan; sec: number }>;

/**
 * 後から届いた回の計画を確認に足す（#995）。画面は同じ既存画面（screenId）でも別の画面として足す（まとめると、その回の手順・期待結果が消え、
 * 確かめている最中・確かめ終わった画面に見ていないファイルが結び付く）。テスト・スキップは重ねない。
 * 画面が上限に達していれば足さない（そのファイルは未分類に残る）。足した画面の数を返す。
 * 足す前に保存と同じ検査を通す（最初の回は startReview が通す）。通らなければ何も変えずに投げる（読めない記録で前の結果を上書きしない）
 */
export function addPlan(run: ReviewRun, plan: ReviewPlan): number {
  const screens = plan.screens.slice(0, Math.max(0, PLAN_CAPS.screens - run.settings.screens.length));
  validateReviewSettings({ ...run.settings, screens: [...run.settings.screens, ...screens] });
  run.settings.screens.push(...screens);
  const added = screens.length;
  // 足した画面だけを確認と同じ決まりで target にする。前からある画面（確かめている最中・確かめ終わったもの）には触らない
  for (const fresh of reviewTargets(run.pr, run.settings).targets) if (!run.targets.some((x) => x.id === fresh.id)) run.targets.push(fresh);
  const automation = run.automation!;
  const mapped = new Set(run.targets.flatMap((x) => x.reasons));
  for (const test of plan.tests) if (automation.tests.length < PLAN_CAPS.tests && !automation.tests.some((x) => x.id === test.id)) automation.tests.push(test);
  automation.skipped = automation.skipped.filter((x) => !mapped.has(x.file));
  for (const skip of plan.skipped) if (automation.skipped.length < PLAN_CAPS.skipped && !mapped.has(skip.file) && !automation.skipped.some((x) => x.file === skip.file)) automation.skipped.push(skip);
  run.unmapped = run.pr.files.map((f) => f.path).filter((f) => !mapped.has(f) && !automation.skipped.some((x) => x.file === f));
  return added;
}

/** Uses the same browser driver and test runner as chat/exploration. Owns only review orchestration. */
export class AutomaticReview {
  private active: { id: string; stop: boolean; tests: boolean; reason?: string } | null = null;
  private readonly deps: AutoDeps;
  /** 分けて送った残りの回を待つ上限（最初の回と同じ、計画を頼んでから。テストで短くする） */
  planLimitMs = 4 * 60_000;
  private readonly gate: DataGate;
  constructor(deps: AutoDeps) { this.deps = deps; this.gate = deps.gate ?? new DataGate(); }
  get busy() { return this.active !== null; }
  /** 既存のテストを流している最中か（テストの実行はアプリに 1 つ） */
  get testing() { return this.active?.tests ?? false; }
  owns(id: string) { return this.active?.id === id; }
  /** reason = 人が押したのではないときの理由（確認に残し、画面に出す） */
  stop(reason?: string) { if (this.active) { if (!this.active.stop) this.active.reason = reason; this.active.stop = true; if (this.active.tests) this.deps.cancelTests(); } }
  private claim(id: string) {
    if (this.active || this.deps.busy()) throw new Error(t('別の AI 操作またはテストが実行中です'));
    const ai = this.deps.ai();
    if (!ai) throw new Error(t('自動確認には設定で AI を接続してください'));
    const task: NonNullable<AutomaticReview['active']> = { id, stop: false, tests: false };
    this.active = task;
    const root = this.deps.root(), epoch = this.deps.epoch();
    const stopped = () => { try { return task.stop || root !== this.deps.root() || epoch !== this.deps.epoch(); } catch { return true; } };
    return { task, ai, root, stopped };
  }
  /**
   * allowOpen = 未マージの PR / MR も始める（開発中の変更 #758。確かめる先は手元の worktree）。
   * source = 呼ぶ側が同じテスト先で読んだばかりの同じ変更（変更の流れ）。あれば読み直さない（大きいマージ・MR の API で数秒かかる #873）。
   * spent = 呼ぶ側で測った段の時間（変更の読み出し・タブを開く）
   */
  async start(url: string, options?: ReviewAutoOptions, allowOpen = false, source?: { pr: ReviewPr; root: string; spent?: SourceSpent }): Promise<ReviewRun> {
    const session = this.claim(randomUUID());
    try {
      // 確認項目づくりの段ごとの時間（#873）。進み具合に 1 行残し、遅いときにどこで待ったかを後から見られるようにする
      let mark = Date.now();
      const lap = () => { const now = Date.now(), sec = Math.round((now - mark) / 100) / 10; mark = now; return sec; };
      const inputCheck = options?.inputCheck;
      const environment = options && !inputCheck ? validateReviewEnvironment(options.environment) : undefined;
      if (inputCheck && (options?.environment || options?.planId)) throw new Error(t('異常値を試す環境とアカウントを確認してください'));
      const prior = options?.planId ? readReview(session.root, options.planId) : undefined;
      if (prior?.automation?.mode === 'inputs') throw new Error(t('異常値を試す環境とアカウントを確認してください'));
      if (prior && (!prior.automation || prior.superseded)) throw new Error(t('PR が更新されています。新しい確認を開始してください'));
      const context = this.deps.context(environment?.url, prior?.automation?.account);
      const contextSec = lap();
      if (inputCheck !== undefined && (!inputCheck || inputCheck.confirmed !== true || inputCheck.origin !== new URL(context.baseUrl).origin || inputCheck.account !== context.account)) throw new Error(t('異常値を試す環境とアカウントを確認してください'));
      const reuse = source && source.pr.url === url && source.root === session.root && !environment && !prior;
      const pr = reuse ? source.pr : await (this.deps.fetch ?? fetchReviewSource)(url, session.root, Boolean(environment) || allowOpen);
      const fetchSec = reuse && source.spent ? (lap(), source.spent.fetch) : lap();
      if (session.stopped()) throw new Error(t('自動確認を停止しました'));
      if (prior && (prior.pr.url !== pr.url || prior.pr.head !== pr.head || prior.pr.base !== pr.base || prior.pr.ancestor !== pr.ancestor)) {
        markReviewVersions(session.root, pr);
        throw new Error(t('PR が更新されています。新しい確認を開始してください'));
      }
      // 大きな変更は分けて同時に頼み、最初に届いた回で始める。残りは届いた順に足す（#995）
      const chunks = prior || inputCheck ? [pr] : planChunks(pr);
      const planStarted = Date.now();
      const calls: PlanCall[] = chunks.length > 1 ? chunks.map((chunk, index) => planReview(session.ai, chunk, context, this.deps.lang(), chunkCaps(chunks.length), { index, of: chunks.length }).then((plan) => ({ index, plan, sec: Math.round((Date.now() - planStarted) / 100) / 10 }))) : [];
      calls.forEach((call) => call.catch(() => { /* 後の回の失敗は addLater が記録に残す */ }));
      let first: Awaited<PlanCall> | undefined;
      if (calls.length) { try { first = await Promise.any(calls); } catch (e) { throw (e as AggregateError).errors?.[0] ?? e; } }
      const plan = prior ? { screens: prior.settings.screens, skipped: prior.automation!.skipped, tests: prior.automation!.tests.map(({ id, title, reason }) => ({ id, title, reason, state: 'pending' as const })) } : first ? first.plan : await (inputCheck ? planInputChecks : planReview)(session.ai, pr, context, this.deps.lang());
      const planSec = lap();
      if (session.stopped()) throw new Error(t('自動確認を停止しました'));
      const previous = readReviewSettings(session.root, context.baseUrl);
      const settings = { ...previous, after: context.baseUrl, afterSha: '', role: context.account, data: '', screens: plan.screens };
      const run = startReview(session.root, pr, settings, !environment);
      if (environment) { run.environment = environment; run.planId = prior?.planId ?? prior?.id ?? run.id; }
      run.automation = { status: 'running', message: t('確認対象を準備中'), model: session.ai.model, account: context.account, skipped: plan.skipped, tests: plan.tests, log: [] };
      const times = { fetch: fetchSec, context: contextSec, plan: planSec, files: pr.files.length };
      if (!prior) run.automation.log.push({ at: new Date().toISOString(), text: reuse && source.spent ? t('確認項目を作りました: 差分の読み出し {fetch} 秒・タブ {tab} 秒・資料 {context} 秒・AI {plan} 秒（変わったファイル {files} 件）', { ...times, tab: source.spent.tab }) : t('確認項目を作りました: 差分の読み出し {fetch} 秒・資料 {context} 秒・AI {plan} 秒（変わったファイル {files} 件）', times) });
      if (first) run.automation.planned = { done: 1, total: chunks.length };
      if (inputCheck) run.automation.mode = 'inputs';
      run.unmapped = run.unmapped.filter((f) => !plan.skipped.some((s) => s.file === f));
      saveReview(session.root, run);
      session.task.id = run.id;
      // 確認が途中で終わったら（開けない画面など）、後から届いた回は足さない
      const closed = { value: false };
      const more = first ? this.addLater(run.id, calls.filter((_, i) => i !== first.index), session, planStarted, closed) : undefined;
      // Return the plan immediately; the UI follows saved progress and shows the real browser.
      void this.execute(run, session, context, more).finally(() => { closed.value = true; this.finished(run.id, session); });
      return run;
    } catch (e) { this.active = null; throw e; }
  }
  async resume(id: string): Promise<ReviewRun> {
    const session = this.claim(id);
    try {
      const run = readReview(session.root, id);
      if (!run.automation || run.ended || run.superseded) throw new Error(t('この確認は再開できません'));
      if (run.environment) {
        const latest = await (this.deps.fetch ?? fetchReviewSource)(run.pr.url, session.root, true);
        if (session.stopped()) throw new Error(t('自動確認を停止しました'));
        if (latest.head !== run.pr.head || latest.base !== run.pr.base || latest.ancestor !== run.pr.ancestor) {
          markReviewVersions(session.root, latest);
          throw new Error(t('PR が更新されています。新しい確認を開始してください'));
        }
      }
      const context = run.automation.mode === 'inputs' ? this.deps.context() : this.deps.context(run.settings.after, run.automation.account);
      if (run.automation.mode === 'inputs' && (context.account !== run.settings.role || new URL(context.baseUrl).href !== run.settings.after)) throw new Error(t('異常値を試す環境とアカウントを確認してください'));
      run.automation.status = 'running';
      // 分けて頼んだ回のうち、止まる前に届かなかった回はもう来ない（#995）
      if (run.automation.planned && run.automation.planned.done < run.automation.planned.total) {
        delete run.automation.planned;
        run.automation.log.push({ at: new Date().toISOString(), text: t('確認項目の一部は止まる前に届かなかったので、足していません') });
      }
      saveReview(session.root, run);
      void this.execute(run, session, context).finally(() => this.finished(run.id, session));
      return run;
    } catch (e) { this.active = null; throw e; }
  }
  private finished(id: string, session: ReturnType<AutomaticReview['claim']>): void {
    this.deps.ended?.(id, { root: session.root, interrupted: !session.task.stop && session.stopped() });
  }
  /** 分けて送った残りの回を、届いた順に確認へ足す。止めた・テスト先が替わった後に届いた回は足さない。全部片付いたら終わる */
  private async addLater(id: string, calls: PlanCall[], session: ReturnType<AutomaticReview['claim']>, since: number, closed: { value: boolean }): Promise<void> {
    const { root, stopped } = session;
    const total = calls.length + 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<'limit'>((resolve) => { timer = setTimeout(() => resolve('limit'), Math.max(0, this.planLimitMs - (Date.now() - since))); timer.unref?.(); });
    const edit = (fn: (r: ReviewRun) => void) => {
      if (stopped() || closed.value) return;
      try { const current = readReview(root, id); fn(current); saveReview(root, current); this.deps.progress?.(id); } catch { /* テスト先を閉じた・確認が消えた */ }
    };
    const log = (r: ReviewRun, text: string) => { r.automation!.log.push({ at: new Date().toISOString(), text }); r.automation!.log = r.automation!.log.slice(-500); };
    try {
      await Promise.all(calls.map(async (call) => {
        const result = await Promise.race([call, limit]).catch((e: unknown) => e instanceof Error ? e : new Error(String(e)));
        edit((r) => {
          const planned = r.automation!.planned ?? { done: 1, total };
          r.automation!.planned = { done: Math.min(total, planned.done + 1), total };
          if (result === 'limit') { log(r, t('確認項目の一部が {n} 分たっても届かなかったので、待たずに進めます', { n: Math.round(this.planLimitMs / 60_000) })); return; }
          if (result instanceof Error) { log(r, t('確認項目の一部を作れませんでした: {reason}', { reason: result.message })); return; }
          let screens: number;
          try { screens = addPlan(r, result.plan); } catch (e) { log(r, t('確認項目の一部を作れませんでした: {reason}', { reason: e instanceof Error ? e.message : String(e) })); return; }
          log(r, t('確認項目を足しました（{done}/{total}）: AI {plan} 秒・画面 {screens}', { done: r.automation!.planned.done, total, plan: result.sec, screens }));
        });
      }));
    } finally { clearTimeout(timer); }
  }
  private async execute(run: ReviewRun, session: ReturnType<AutomaticReview['claim']>, context: ReviewContext, more?: Promise<void>) {
    const { root, ai, task, stopped } = session;
    const update = (fn: (r: ReviewRun) => void) => { const current = readReview(root, run.id); fn(current); saveReview(root, current); this.deps.progress?.(run.id); };
    const progress = (message: string) => update((r) => {
      r.automation!.message = message;
      r.automation!.log.push({ at: new Date().toISOString(), text: message });
      r.automation!.log = r.automation!.log.slice(-500);
    });
    const recordTests = (results: ReviewTest[]) => update((r) => {
      r.automation!.tests = r.automation!.tests.map((test) => {
        const result = results.find((x) => x.id === test.id);
        if (!result) return test;
        const attempts = test.attempts ?? (test.state !== 'pending' && test.runId ? [{ at: r.at, state: test.state, runId: test.runId, detail: test.detail }] : []);
        return { ...test, ...result, reason: test.reason, attempts: [...attempts, { at: new Date().toISOString(), state: result.state, runId: result.runId, detail: result.detail }] };
      });
      delete r.automation!.testExecution;
    });
    const turn = new DataTurn(this.gate, stopped, () => progress(t('ほかの確認が同じデータを使っているので、終わるのを待っています')));
    // データを変えうる手は、番をもらってから起こす。待つ間にほかの確認がデータを変えていたら、起こさずに画面を読み直させる
    const act = async (step: PageStep): Promise<PageActResult> => {
      const first = await this.deps.act(step, stopped, turn.kind === 'change');
      if (!first.needsTurn) return first;
      const stale = await turn.take('change');
      if (stale) return { ok: false, reason: t('待っている間に、ほかの確認が同じテスト先のデータを変えました。この手はまだ起こしていません。画面を読み直して（必要なら再読み込みして）から、もう一度頼んでください') };
      return this.deps.act(step, stopped, true);
    };
    try {
      // An interrupted app may have finished some cases. Reconcile that run before starting another.
      const previous = run.automation!.testExecution;
      if (previous) recordTests(this.deps.testResults(run.automation!.tests.filter((test) => previous.testIds.includes(test.id)), previous));
      // 画面は保存から 1 つずつ取る（分けて送った残りの回が後ろに足される #995）。残りを待つ間は待っていると出す
      let waiting = '', settled = !more;
      void more?.finally(() => { settled = true; });
      const visited = new Set<string>();
      for (;;) {
        if (stopped()) break;
        // A dispatch is persisted before touching the page, including failed/interrupted attempts.
        // Resuming must never replay a potentially saved input.
        const target = readReview(root, run.id).targets.find((x) => !visited.has(x.id) && reviewTargetPending(x));
        if (!target) {
          if (settled) break;
          const planned = readReview(root, run.id).automation?.planned;
          const text = planned ? t('確かめる画面を探しています（{done}/{total}）', planned) : '';
          if (text && text !== waiting) { waiting = text; progress(text); }
          await Promise.race([more, new Promise((r) => setTimeout(r, 300))]);
          continue;
        }
        visited.add(target.id);
        waiting = '';
        update((r) => { r.automation!.targetId = target.id; });
        progress(t('AI が確認中: {name}', { name: target.name }));
        // 決めた欄に 1 回だけ入れる確かめは、入れる手をやり直せないので、はじめから「変える」番で進める
        await turn.take(target.inputProbe ? 'change' : 'look');
        try { await this.deps.open(run, target); }
        catch (e) {
          if (stopped()) break;
          update((r) => r.targets.find((x) => x.id === target.id)!.results.push({ at: new Date().toISOString(), state: 'blocked', observed: 'blocked', actual: e instanceof Error ? e.message : String(e), evidence: [], method: 'ai', versionSource: 'unknown' }));
          // Do not move another page after a navigation, login or account boundary failure.
          throw e;
        }
        if (stopped()) break;
        const observation = await inspectReviewTarget({ ai, pr: run.pr, target, context, lang: this.deps.lang(), read: this.deps.read, screenshot: this.deps.screenshot, act, stopped, progress, tabs: this.deps.tabs, waitedMs: (since => () => turn.waitedMs - since)(turn.waitedMs), inputStarting: () => update(r => {
          const current = r.targets.find(x => x.id === target.id)!;
          if (current.inputStartedAt) throw new Error(t('この入力はすでに試行を開始しています'));
          current.inputStartedAt = new Date().toISOString();
        }) });
        if (stopped()) {
          if (!target.inputProbe) break;
          observation.outcome = 'blocked'; observation.actual = t('入力の試行を開始しましたが、観測は完了していません');
        }
        let evidence: string[] = [];
        try { if (!stopped()) { const captured = await this.deps.capture(run.id, target.id); evidence = captured.targets.find((x) => x.id === target.id)!.evidence.slice(-1).map((e) => e.id); } }
        catch (e) { progress(e instanceof Error ? e.message : String(e)); }
        // 写真は AI が最後に見ていたタブで撮るので、片付けはその後
        this.deps.tabs?.end();
        update((r) => {
          const current = r.targets.find((x) => x.id === target.id)!;
          // 地図に無い新しい画面は、確認の前のパスが / のまま。確認できたときだけ、見た本当のパスに直す（見に行く・前の写真がそれで探す）
          if (!current.screenId && current.path === '/' && observation.outcome === 'expected') {
            const seen = observedScreenPath(r.settings.after || context.baseUrl, observation.pageUrl ?? '');
            const planned = r.settings.screens.find((x) => x.id === current.id);
            // 保存した確認の読み直しが、設定の画面と同じパスを求める（store.ts）ので、両方を直す
            if (seen && planned) { current.path = seen; planned.path = seen; }
          }
          const knownVersion = !r.environment && r.settings.afterSha === r.pr.head && evidence.length > 0;
          current.results.push({ at: new Date().toISOString(), state: observation.outcome === 'blocked' ? 'blocked' : knownVersion ? observation.outcome : 'judgement', observed: observation.outcome, actual: observation.actual, evidence, method: 'ai', versionSource: knownVersion ? 'user' : 'unknown', ...(target.inputProbe ? { inputAttempted: observation.inputAttempted, inputEvidence: observation.inputEvidence } : {}) });
        });
        turn.end();
      }
      this.deps.endPage();
      const selected = readReview(root, run.id).automation!.tests.filter((x) => x.state !== 'passed');
      if (!stopped() && selected.length) {
        // テストはデータを変え、実行もアプリに 1 つなので、ほかの確認が見ていない番で流す
        await turn.take('change');
        progress(t('関連する既存テストを実行中'));
        task.tests = true;
        const results = await this.deps.tests(selected.map((x) => x.id), (execution) => update((r) => { r.automation!.testExecution = execution; }), run);
        task.tests = false;
        turn.end();
        recordTests(results);
      }
      update((r) => {
        const blocked = r.targets.some((x) => !x.results.length || x.results.at(-1)?.observed === 'blocked') || r.automation!.tests.some((x) => x.state !== 'passed');
        r.automation!.status = stopped() ? 'stopped' : blocked ? 'waiting' : 'done';
        r.automation!.message = stopped() ? task.reason ?? t('自動確認を停止しました') : blocked ? t('人の対応が必要な項目があります') : t('AI の確認が終わりました');
        if (!stopped() && r.automation!.mode === 'inputs' && !r.targets.length) { r.automation!.status = 'waiting'; r.automation!.message = t('確認できる入力欄が見つかりませんでした'); }
      });
    } catch (e) {
      // Project closure or an externally removed local file must not leave an unhandled promise.
      try { update((r) => { r.automation!.status = stopped() ? 'stopped' : 'waiting'; r.automation!.message = (task.stop && task.reason) || (e instanceof Error ? e.message : String(e)); }); } catch { /* no longer writable */ }
    } finally { turn.end(); task.tests = false; this.deps.tabs?.end(); this.deps.endPage(); if (this.active === task) this.active = null; this.deps.progress?.(run.id); }
  }
}
