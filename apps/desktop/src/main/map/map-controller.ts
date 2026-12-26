import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  MAP_GRACE_MS,
  addJobScreen,
  applyExploration,
  createLineSplitter,
  encodeLine,
  loadModel,
  modelSummary,
  modelIndex,
  modelToText,
  readModelLocal,
  readLayout,
  securityStatus,
  readShots,
  screenDepths,
  writeModelLocal,
  writeScreen,
  writeShot,
  type Exploration,
  type ImportSummary,
  type JobScreenInput,
  type Model,
  type ModelHand,
  type ModelLocal,
  type ModelScreen,
  type Project,
  type RunnerEvent,
  type Step,
  screenSize,
} from '@gnosis-echo/core';
import { resolveRunnerEntry, runnerEnv } from '../browser/runner-path';
import { netEnvFor } from '../browser/net-relays';
import { MapLiveLog } from './map-live';
import { autoExploreAction, enqueueAuto, type RunningExplore } from './explore-order';
import { aiBrowsers } from '../browser/ai-browsers';
import { t } from '../i18n.ts';

/**
 * 遷移図（対象サービスの画面と手）の探検の管理。
 *
 * - 探検は runner の --map（裏のブラウザ）。ここは起動して結果を集め、共有の遷移図（`model/screens/*.yaml`）と
 *   手元の情報（`_local/model/`: 写し・クッキー・読み取り・深さ。git に入れない）に書き込み、進み具合を renderer に流す
 * - 誰が探検しても同じ遷移図に入る。似た画面は同じ画面に畳み、新しい画面と移動だけ足す。通らなかった移動は消さずに古い印
 * - 自動で走るのはプロジェクトを開いた時と、ログインを保存した直後（そのアカウントで探検した記録が無ければ）。手動で作り直せる
 * - 同時に 1 つ。会話の AI 操作・実行・記録とは独立に動く（ブラウザは別プロセス）
 * - 自動の探検が来たとき別の探検が走っていたら、取りやめずに待たせる。走っているのが別のテスト先の自動の探検なら、
 *   それをやめて開いた方を先にする（初回の試すページの探検が裏で続いて、開いたテスト先が探検されないままにしない）
 * - 必ず止まる（#1669）: ランナーが上限（時間・画面の数・深さ）で自分で終わり、固まっても見張りが MAP_GRACE_MS 後に終わらせ、
 *   それでも残ればここが強制で落とす。頼まれた瞬間から「探検中」と数え、支度中に来た頼みで 2 本目を走らせない
 * - AI は呼ばない（決まった手順で押すだけ。トークンは使わない）
 * - 探検・移し替えは AI のブラウザの帳簿（echo-browser の左の欄「AI」）に載る。操作の列（押す要素と結果）を積み、人が見ている間だけ
 *   ランナーに map:live を送って画面も映す
 * - 仕事（AI のループ）が遷移図に無い画面を見つけたら、来た手ごと足す（addJobScreen）。仕事が「この画面から先」を
 *   探検させる（exploreFor）と、見つかった画面を遷移図に混ぜる。同じ頼みが重なったら 1 本にまとめる
 */

export type MapProgress = {
  /** どのテスト先の探検か（画面は今のテスト先のものだけ出す） */
  projectRoot: string;
  accountId: string;
  /** stopped = 人が止めて、書くものが無かった */
  status: 'running' | 'done' | 'error' | 'login' | 'stopped';
  states: number;
  edges: number;
  elapsedMs: number;
  /** 始めた時刻と、必ず終わるまでの時間 */
  startedAt: string;
  limitMs: number;
  message?: string;
};

export type MapDeps = {
  emit: (progress: MapProgress) => void;
};

/** 走っている（支度中も含む）探検・移し替え。同時に 1 つ */
type Slot = {
  info: RunningExplore;
  startedAt: string;
  limitMs: number;
  states: number;
  edges: number;
  child: ChildProcess | null;
  /** 止めた理由: user = 人が止めた / yield = 開いたテスト先に譲った / limit = 上限を過ぎても終わらなかった */
  stopped: 'user' | 'yield' | 'limit' | null;
  /** 終わりの処理（2 回目からは何もしない） */
  end: ((error?: string) => void) | null;
};

/** 見張りの猶予も過ぎてから、アプリが止めるまで */
const FORCE_AFTER_MS = 30_000;
/** 止める合図を聞かないランナーを強制で落とすまで */
const KILL_AFTER_MS = 10_000;
/** 強制で落としても終わりの知らせが来ないとき、終わったことにするまで */
const GIVE_UP_MS = 5_000;
const EXPLORE_MS = 8 * 60_000;
const IMPORT_MS = 20 * 60_000;

type AutoRequest = { projectRoot: string; project: Project; accountId: string; storageState: string | undefined };

export type ModelLoaded = { model: Model; problems: string[]; local: ModelLocal; /** 手元のセキュリティの気づきを読めなかった画面 id */ securityUnread: string[] };

/** renderer のパネル用（写し付き。クッキー等の値も入る。画面では押すまで伏せる） */
export type ModelView = ModelLoaded & {
  accountId: string;
  depths: Record<string, number>;
  shots: Record<string, string>;
  /** この PC で通信を見て受動の確認をした画面 id */
  securityChecked: string[];
  /** 人が並べた箱の位置（model/layout.yaml。無い画面は自動で並べる） */
  layout: Record<string, { x: number; y: number }>;
};

export class MapController {
  private slot: Slot | null = null;
  /** 別の探検が終わるのを待っている自動の探検（前から順に） */
  private waiting: AutoRequest[] = [];

  constructor(private readonly deps: MapDeps) {}

  get busy(): boolean {
    return this.slot !== null;
  }

  /** 走る場所を取る。支度（中継口を開く等）を待つ前に呼び、待っている間に来た頼みにも「探検中」と見せる */
  private take(info: RunningExplore, limitMs: number): Slot {
    const slot: Slot = { info, startedAt: new Date().toISOString(), limitMs, states: 0, edges: 0, child: null, stopped: null, end: null };
    this.slot = slot;
    return slot;
  }

  private release(slot: Slot): void {
    if (this.slot === slot) this.slot = null;
  }

  /** ランナーを抱えたら呼ぶ。上限を過ぎても終わらなければ止める */
  private guard(slot: Slot, child: ChildProcess, end: (error?: string) => void, forceAfterMs = FORCE_AFTER_MS): void {
    slot.child = child;
    const timer = setTimeout(() => this.stop(slot, 'limit'), slot.limitMs + forceAfterMs);
    timer.unref();
    slot.end = (error) => {
      clearTimeout(timer);
      slot.end = null;
      this.release(slot);
      end(error);
      this.startWaiting();
    };
    child.on('close', () => slot.end?.());
  }

  /** 止める。合図を聞かなければ強制で落とす。支度中なら、支度が済んだところでやめる */
  private stop(slot: Slot, why: NonNullable<Slot['stopped']>): void {
    if (slot.stopped) return;
    slot.stopped = why;
    const child = slot.child;
    if (!child) return;
    child.kill();
    setTimeout(() => {
      if (!slot.end) return;
      child.kill('SIGKILL');
      setTimeout(() => slot.end?.(), GIVE_UP_MS).unref();
    }, KILL_AFTER_MS).unref();
  }

  load(project: Project, accountId: string): ModelLoaded {
    const { model, problems, securityUnread } = loadModel(project);
    return { model, problems, securityUnread, local: readModelLocal(project.root, accountId) };
  }

  view(project: Project, accountId: string): ModelView {
    const loaded = this.load(project, accountId);
    const depths = Object.fromEntries(screenDepths(loaded.model, loaded.local));
    // 確かめた印を読めなければ、気づきの無い画面も「読めません」に入れる（「気になる点なし」と出さない）
    const status = Object.entries(securityStatus(project, loaded));
    return {
      ...loaded,
      securityUnread: status.filter(([, v]) => v.unread).map(([id]) => id),
      accountId,
      depths,
      shots: readShots(project.root, loaded.model.screens.map((s) => s.id)),
      securityChecked: status.filter(([, v]) => v.checkedAt).map(([id]) => id),
      layout: readLayout(project),
    };
  }

  /** AI に見せる文。画面が無ければ null。 */
  text(project: Project, accountId: string): string | null {
    const { model, local } = this.load(project, accountId);
    return modelToText(model, local, accountId) || null;
  }

  /** AI に最初に見せる索引（1 画面 1 行）。中身は AI が map_screen で開く。画面が無ければ null */
  index(project: Project, accountId: string): string | null {
    const { model, local } = this.load(project, accountId);
    return modelIndex(model, local, accountId) || null;
  }

  summary(project: Project, accountId: string): ReturnType<typeof modelSummary> & { problems: string[] } {
    const { model, local, problems } = this.load(project, accountId);
    return { ...modelSummary(model, local), problems };
  }

  /**
   * そのアカウントで探検した記録が無いときだけ探検する（ログイン保存の直後・プロジェクトを開いた時の自動起動用）。
   * 別の探検が走っていれば待たせ、それが別のテスト先の自動の探検なら、やめさせてこちらを先にする。
   */
  exploreIfMissing(project: Project, accountId: string, storageState: string | undefined): void {
    // 対象 URL がまだ無い（開いた直後）なら、入るまで待つ。入れたら設定の保存から改めて呼ばれる
    if (!project.readConfig().baseUrl) return;
    if (readModelLocal(project.root, accountId).explored) return;
    const action = autoExploreAction(this.slot?.info ?? null, { projectRoot: project.root, accountId });
    if (action === 'skip') return;
    if (action === 'start') {
      void this.runExplore(project, accountId, storageState, { depth: 2, budgetMs: EXPLORE_MS, auto: true }).catch(() => undefined);
      return;
    }
    this.waiting = enqueueAuto(this.waiting, { projectRoot: project.root, project, accountId, storageState }, action);
    if (action === 'wait') return;
    // 開いたテスト先は先頭に並んだ。やめた方は探検の記録が無いままなので、次に開いたときに改めて走る
    if (this.slot) this.stop(this.slot, 'yield');
  }

  /** 待たせていた自動の探検を、空いていれば 1 つ始める（その間に探検し終えていれば飛ばす） */
  private startWaiting(): void {
    while (!this.slot && this.waiting.length > 0) {
      const w = this.waiting.shift()!;
      try {
        this.exploreIfMissing(w.project, w.accountId, w.storageState);
      } catch {
        /* 始められなければ次へ */
      }
    }
  }

  /** 仕事が見つけた画面を足す（来た画面からの手ごと）。 */
  addJobScreen(project: Project, accountId: string, input: JobScreenInput): { screen: ModelScreen; hand?: ModelHand } {
    const { model, local } = this.load(project, accountId);
    const r = addJobScreen(model, local, accountId, input);
    for (const s of r.changed) writeScreen(project, s);
    writeModelLocal(project.root, local);
    if (r.shot) writeShot(project.root, r.screen.id, r.shot);
    return { screen: r.screen, hand: r.hand };
  }

  /** 行き方が通らなかった印を付ける（手元の情報。遷移図は変えない） */
  markBroken(project: Project, accountId: string, screenId: string, broken: { at: string; jobId?: string; error: string }): void {
    const local = readModelLocal(project.root, accountId);
    const s = local.screens[screenId];
    if (!s) return;
    s.broken = broken;
    writeModelLocal(project.root, local);
  }

  private pending = new Map<string, Promise<string>>();
  private chain: Promise<unknown> = Promise.resolve();

  /**
   * 地図作りの子（仕事の map_explore）。fromSteps があればその先だけを探検して遷移図に混ぜ、無ければ全体を探検し直す。
   * 同じアカウント・同じ起点・同じ深さの頼みが重なったら 1 本にまとめ、終わったら全員に同じ要約を返す。
   * 他の探検が走っていれば、それが終わってから走る。
   */
  exploreFor(project: Project, accountId: string, storageState: string | undefined, opts: { fromSteps?: Step[]; depth: number }): Promise<string> {
    const key = `${project.root}|${accountId}|${opts.depth}|${JSON.stringify(opts.fromSteps ?? null)}`;
    const hit = this.pending.get(key);
    if (hit) return hit;
    const run = this.chain
      .catch(() => undefined)
      .then(async () => {
        await this.idle();
        const t0 = Date.now();
        const result = await this.runExplore(project, accountId, storageState, { prefix: opts.fromSteps, depth: opts.depth, budgetMs: 5 * 60_000 });
        const secs = Math.round((Date.now() - t0) / 1000);
        if (result.error) return `❌ ${t('探検できませんでした: {error}', { error: result.error })}`;
        const added = result.added;
        if (added.length === 0) return t('探検しました（{secs} 秒）が、新しい画面は見つかりませんでした（押すのは安全な要素だけ）。自分で画面を見て進めてください', { secs });
        return (
          `✅ ${t('探検しました（{secs} 秒）。遷移図に足した画面 {n}:', { secs, n: added.length })}\n` +
          added
            .slice(0, 40)
            .map((x) => `- ${x.id} ${x.path} ${t('「{title}」', { title: x.title })}`)
            .join('\n') +
          (added.length > 40 ? `\n${t('…ほか {n}', { n: added.length - 40 })}` : '') +
          `\n${t('中身は map_screen、行くなら go_screen')}`
        );
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, run);
    this.chain = run;
    return run;
  }

  /** 走っている探検（手動・自動）が終わるまで待つ */
  private async idle(): Promise<void> {
    while (this.slot) await new Promise((r) => setTimeout(r, 1_000));
  }

  /** 全体を探検して遷移図に書き込む。開始画面がログイン画面なら書かずに login で終わる。 */
  explore(project: Project, accountId: string, storageState: string | undefined): Promise<void> {
    if (this.busy) throw new Error(t('いま探検しています。終わってからもう一度'));
    return this.runExplore(project, accountId, storageState, { depth: 2, budgetMs: EXPLORE_MS }).then(() => undefined);
  }

  /**
   * 探検を 1 本走らせて遷移図に書き込む。prefix があればその先だけ（古い印は付けない）、無ければ全体
   * （押し尽くした画面で通らなかった移動に古い印）。失敗したらその理由、うまくいけば足した画面。
   */
  private async runExplore(
    project: Project,
    accountId: string,
    storageState: string | undefined,
    opts: { prefix?: Step[]; depth: number; budgetMs: number; auto?: boolean },
  ): Promise<{ error: string | null; added: ModelScreen[] }> {
    const slot = this.take({ projectRoot: project.root, accountId, auto: opts.auto === true }, opts.budgetMs + MAP_GRACE_MS);
    try {
      return await this.runTaken(slot, project, accountId, storageState, opts);
    } finally {
      // 起動する前にやめた・落ちた（起動した後は guard が空けている）
      if (this.slot === slot) {
        this.release(slot);
        this.startWaiting();
      }
    }
  }

  private async runTaken(
    slot: Slot,
    project: Project,
    accountId: string,
    storageState: string | undefined,
    opts: { prefix?: Step[]; depth: number; budgetMs: number },
  ): Promise<{ error: string | null; added: ModelScreen[] }> {
    // テスト先が接続（project.yaml の net）を使うなら、その中継口を通す。開けなければ探検せずに理由を返す（#1141）
    let netEnv: Record<string, string>;
    try {
      netEnv = await netEnvFor(project);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e), added: [] };
    }
    const config = project.readConfig();
    const entry = await resolveRunnerEntry();
    if (slot.stopped) return { error: t('探検を止めました'), added: [] };
    const args = [entry, '--workspace', project.root, '--map', '--depth', String(opts.depth), '--budget-ms', String(opts.budgetMs)];
    let viaFile: string | null = null;
    if (opts.prefix && opts.prefix.length > 0) {
      viaFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-map-')), 'via.json');
      fs.writeFileSync(viaFile, JSON.stringify(opts.prefix), 'utf8');
      args.push('--via', viaFile);
    }
    if (storageState && fs.existsSync(storageState)) args.push('--storage', storageState);
    const child = spawn(process.execPath, args, {
      env: { ...process.env, ...runnerEnv(), ELECTRON_RUN_AS_NODE: '1', ...netEnv },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdin?.on('error', () => undefined);
    const live = new MapLiveLog(accountId);
    const activity = aiBrowsers.open({ key: `explore:${accountId}`, kind: 'explore', title: t('探検'), account: accountId, project: project.root, limit: { startedAt: slot.startedAt, ms: slot.limitMs }, watch: (on) => sendLive(child, on) });
    // 同じ行を使い回すので、前の探検の画面の数を残さない
    activity.setOps([], t('{n} 画面', { n: 0 }));
    const x: Exploration = {
      states: [],
      edges: [],
      skipped: [],
      expanded: [],
      exploredAt: new Date().toISOString(),
      durationMs: 0,
      partial: false,
      viewport: screenSize({ ...config, device: config.devices[0] }),
      full: !(opts.prefix && opts.prefix.length > 0),
    };
    const logs: string[] = [];
    const elapsed = () => Date.now() - Date.parse(slot.startedAt);
    let done: RunnerEvent | null = null;
    const emit = (status: MapProgress['status'], message?: string) => {
      slot.states = x.states.length;
      slot.edges = x.edges.length;
      this.deps.emit({ projectRoot: project.root, accountId, status, states: slot.states, edges: slot.edges, elapsedMs: elapsed(), startedAt: slot.startedAt, limitMs: slot.limitMs, message });
    };
    emit('running');

    return new Promise((resolve) => {
      child.stdout?.on(
        'data',
        createLineSplitter((line) => {
          let event: RunnerEvent;
          try {
            event = JSON.parse(line) as RunnerEvent;
          } catch {
            logs.push(line);
            return;
          }
          if (event.type === 'map:frame') {
            activity.frame({ data: event.data, width: event.width, height: event.height });
            return;
          }
          if (live.feed(event)) {
            const v = live.view();
            activity.setOps(v.ops, t('{n} 画面', { n: v.states }));
          }
          if (event.type === 'map:state') x.states.push(event.state);
          else if (event.type === 'map:edge') x.edges.push(event.edge);
          else if (event.type === 'map:skipped') x.skipped.push({ stateId: event.stateId, control: event.control, reason: event.reason });
          else if (event.type === 'map:expanded') x.expanded.push({ stateId: event.stateId, complete: event.complete });
          else if (event.type === 'map:progress') emit('running');
          else if (event.type === 'map:done') done = event;
          else if (event.type === 'log') logs.push(event.message);
        }),
      );
      child.stderr?.on('data', (c: Buffer) => logs.push(c.toString()));
      const finish = (error?: string) => {
        live.stop();
        activity.setOps(live.view().ops);
        activity.end();
        if (viaFile) fs.rmSync(path.dirname(viaFile), { recursive: true, force: true });
        let d = done as Extract<RunnerEvent, { type: 'map:done' }> | null;
        if (slot.stopped === 'yield') {
          const message = t('別のテスト先を開いたので探検をやめました。次に開いたときに探検します');
          emit('error', message);
          resolve({ error: message, added: [] });
          return;
        }
        // 止めたので終わりの知らせが無くても、見つけた画面は捨てずに書く
        if (!d && !error && slot.stopped && x.states.length > 0) d = { type: 'map:done', partial: true, loginWall: false, elapsedMs: elapsed() };
        if (!d && !error && slot.stopped === 'user') {
          const message = t('探検を止めました');
          emit('stopped', message);
          resolve({ error: message, added: [] });
          return;
        }
        if (error || !d) {
          const message = error ?? t('探検が途中で終わりました: {log}', { log: logs.slice(-3).join(' / ').slice(0, 200) });
          emit('error', message);
          resolve({ error: message, added: [] });
          return;
        }
        if (d.loginWall) {
          emit('login', t('ログイン画面だったので遷移図には書いていません。ログインを保存すると探検します'));
          resolve({ error: t('ログイン画面だった'), added: [] });
          return;
        }
        x.durationMs = d.elapsedMs;
        x.partial = d.partial || slot.stopped !== null;
        try {
          const { model, local } = this.load(project, accountId);
          const r = applyExploration(model, local, x, accountId);
          for (const s of r.changed) writeScreen(project, s);
          writeModelLocal(project.root, local);
          for (const [id, shot] of Object.entries(r.shots)) writeShot(project.root, id, shot);
          const notes = [
            ...(slot.stopped === 'user' ? [t('途中で止めました')] : x.partial && x.states.length > 0 ? [t('途中まで書きました')] : []),
            ...(r.staled.length ? [t('通らなくなった移動 {n} 件に古い印を付けました', { n: r.staled.length })] : []),
          ];
          emit('done', notes.length ? notes.join(' / ') : undefined);
          resolve({ error: null, added: r.added });
        } catch (e) {
          const message = t('遷移図に書き込めませんでした: {error}', { error: e instanceof Error ? e.message : String(e) });
          emit('error', message);
          resolve({ error: message, added: [] });
        }
      };
      this.guard(slot, child, finish);
      child.on('error', (e) => slot.end?.(t('探検を起動できません（{error}）', { error: e.message })));
    });
  }

  /**
   * 今ある操作（cases/ の木）を遷移図の手に移し替える（runner の --import-cases）。道ごとに根から再生するので数分かかる。
   * 探検と同じ 1 本の列で走る（同時に 1 つ）。戻り値は移した結果の要約。
   */
  async importCases(project: Project, storages: Record<string, string>): Promise<ImportSummary> {
    if (this.busy) throw new Error(t('いま探検しています。終わってからもう一度'));
    const slot = this.take({ projectRoot: project.root, accountId: '', auto: false }, IMPORT_MS);
    try {
      return await this.importTaken(slot, project, storages);
    } finally {
      if (this.slot === slot) {
        this.release(slot);
        this.startWaiting();
      }
    }
  }

  private async importTaken(slot: Slot, project: Project, storages: Record<string, string>): Promise<ImportSummary> {
    // テスト先が接続（project.yaml の net）を使うなら、その中継口を通す。開けなければ理由を言って止まる（#1141）
    const netEnv = await netEnvFor(project);
    const entry = await resolveRunnerEntry();
    if (slot.stopped) throw new Error(t('移し替えを止めました'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-import-'));
    const storagesFile = path.join(dir, 'storages.json');
    fs.writeFileSync(storagesFile, JSON.stringify(storages), 'utf8');
    const child = spawn(process.execPath, [entry, '--workspace', project.root, '--import-cases', '--storages', storagesFile], {
      env: { ...process.env, ...runnerEnv(), ELECTRON_RUN_AS_NODE: '1', ...netEnv },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdin?.on('error', () => undefined);
    const activity = aiBrowsers.open({ key: 'import', kind: 'import', title: t('操作を遷移図へ移す'), project: project.root, limit: { startedAt: slot.startedAt, ms: slot.limitMs }, watch: (on) => sendLive(child, on) });
    let pending = 0;
    const logs: string[] = [];
    let done: Extract<RunnerEvent, { type: 'import:done' }> | null = null;
    return new Promise<ImportSummary>((resolve, reject) => {
      child.stdout?.on(
        'data',
        createLineSplitter((line) => {
          try {
            const event = JSON.parse(line) as RunnerEvent;
            if (event.type === 'map:frame') activity.frame({ data: event.data, width: event.width, height: event.height });
            else if (event.type === 'import:step') {
              // 前の手は通った（止まった手は import:node の error で上書きする）
              if (pending > 0) activity.settle(t('通った'), 'ok');
              activity.op(event.describe, event.id);
              pending++;
            } else if (event.type === 'import:node') {
              if (event.error && pending > 0) activity.settle(event.error, 'fail');
              else if (event.error) activity.push([{ at: event.id, label: t('遷移図に載せられなかった'), result: event.error, kind: 'fail' }]);
              else if (pending > 0) activity.settle(t('通った'), 'ok');
              pending = 0;
            }
            if (event.type === 'import:done') done = event;
            else if (event.type === 'log') logs.push(event.message);
          } catch {
            logs.push(line);
          }
        }),
      );
      child.stderr?.on('data', (c: Buffer) => logs.push(c.toString()));
      const finish = (error?: string) => {
        activity.end();
        fs.rmSync(dir, { recursive: true, force: true });
        if (error) return reject(new Error(error));
        if (!done && slot.stopped === 'user') return reject(new Error(t('移し替えを止めました')));
        if (!done) return reject(new Error(t('移し替えが途中で終わりました: {log}', { log: logs.slice(-3).join(' / ').slice(0, 200) })));
        if (done.loginWall || !done.summary) return reject(new Error(t('開始画面がログイン画面だったので、何も移していません。先にアカウントでログインを保存してください')));
        resolve(done.summary);
      };
      // 移し替えのランナーは自分では時間で止まらないので、上限ちょうどで止める
      this.guard(slot, child, finish, 0);
      child.on('error', (e) => slot.end?.(t('移し替えを起動できません（{error}）', { error: e.message })));
    });
  }

  /** 人が止めた。待たせていた自動の探検もやめる（止めた直後に次が始まると、止まっていないように見える。次に開いたときに始まる） */
  cancel(): void {
    this.waiting = [];
    if (this.slot) this.stop(this.slot, 'user');
  }

  /** いま探検中のプロジェクトとアカウント（renderer の表示用）。 */
  get running(): Pick<MapProgress, 'projectRoot' | 'accountId' | 'states' | 'edges' | 'startedAt' | 'limitMs'> | null {
    const s = this.slot;
    return s && { projectRoot: s.info.projectRoot, accountId: s.info.accountId, states: s.states, edges: s.edges, startedAt: s.startedAt, limitMs: s.limitMs };
  }
}

/** ランナーに画面を映す・やめるを頼む（探検・移し替え。stdin が閉じていれば何もしない） */
function sendLive(child: ChildProcess, on: boolean): void {
  const stdin = child.stdin;
  if (!stdin || stdin.destroyed) return;
  stdin.write(encodeLine({ type: 'map:live', on }));
}
