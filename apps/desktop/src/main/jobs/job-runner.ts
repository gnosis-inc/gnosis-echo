import { compareJobs, deleteChatJobs, deleteJob, deleteKnowledge, listJobs, newJobId, removeOrphanTraces, saveJob } from './job-store.ts';
import { HOLD_CHOICE, STOPPED_CHOICE, isActive, type Consultation, type Job, type JobStatus, type JobView } from './job-types.ts';
import { t } from '../i18n.ts';

/**
 * 設計のワーカー群。払い出された仕事を上限付きで並べて回し、相談で止まった仕事の席を他に回す。
 *
 * - 同時に設計中（ブラウザを開いている）にできるのは concurrency 件まで。相談中は席を使わない
 * - exclusive（共有の状態を変える）仕事は、他が何も走っていない時に 1 件だけ走る。その間は他を始めない
 * - 相談の答えが来た仕事は、席が空くのを待ってから続きを走らせる（順番待ちより先）
 * - 同時に組み立てる仕事は、同じログインとデータを使う。影響し合って止まったかもしれない仕事は、人に相談する前に
 *   1 件だけで試し直せる（alone）。ログインは、同じアカウントを待つ仕事がまとめて 1 回だけ頼む
 * - 仕事 1 件の中身（生成・試し走り・直す・保存）は design に委ねる。ここは順番と状態だけを持つ
 * - 仕事は払い出したテスト先（置き場 dir と root）を覚えていて、別のテスト先に切り替えても裏で続く。
 *   席の上限・順番は全部のテスト先で共通（ブラウザの数を抑えるため）
 *
 * electron に依存しない（node:test で design を偽物にして走らせられる）。
 */

export type JobContext = {
  /** 段を進めた（表示とログに残す） */
  stage: (text: string) => void;
  /** 進み具合（steps など）を書き換えた後に保存する */
  save: () => void;
  /**
   * 相談を出して答えを待つ。待っている間は席を返す（ブラウザを開いたまま待つ相談は live を付け、
   * 開いたままのブラウザの数は LiveConsults が抑える）。答えが来て、席が取れたら返る。止められたら JobStopped を投げる
   */
  consult: (c: Omit<Consultation, 'id' | 'askedAt' | 'answered'>) => Promise<{ choice: string; note?: string }>;
  /**
   * 利用者にそのアカウントでログインしてもらい、終わるまで待つ（echo の中のブラウザに出る。相談ではなく、ログインの待ち）。
   * 席は持ったまま待つ（ログイン中は新しい仕事を始めないので、他に回す意味が無い）。
   * saved=false は利用者がやめた。別のログイン中・実行中で頼めなければ投げる（仕事は作れなかったになる）
   */
  login: (accountId: string, reason: string) => Promise<{ saved: boolean }>;
  /**
   * 同じテスト先のほかの仕事と同時に組み立てていたら、ほかが席を空けるのを待ち、そこから先は 1 件だけで続ける（true）。
   * 重なっていなければ、またはもう 1 件だけで続けているなら、何もせず false。止められたら JobStopped を投げる
   */
  alone: () => Promise<boolean>;
  /** 止める依頼が来ているか。段の区切りで見て、true なら JobStopped を投げる */
  stopped: () => boolean;
  /** 止める依頼が来ていれば JobStopped を投げる（stopped() の省略形） */
  checkStop: () => void;
  /**
   * 止める依頼が来たら呼ぶものを登録する（段の区切りを待たずに切りたい長い待ち用。対象の分析を待つ手など）。
   * 戻り値で登録を外す。もう止める依頼が来ていればすぐ呼ぶ
   */
  onStop?: (fn: () => void) => () => void;
  /** この仕事を払い出したテスト先のフォルダ（切り替えた後も、仕事はこのテスト先に対して動く）。分からなければ null */
  root: string | null;
};

/** nodeId: 保存したノード（直す仕事・下書きが空の保留では無い）。testId: 保存したテスト（tests/） */
export type DesignOutcome = { status: 'passed' | 'fixed' | 'held'; nodeId?: string; testId?: string; note?: string };
export type DesignFn = (job: Job, ctx: JobContext) => Promise<DesignOutcome>;

/** 止める依頼で仕事を抜けるときに投げる（失敗ではなく「止めた」として記録する） */
export class JobStopped extends Error {
  constructor() {
    super(t('止めました'));
    this.name = 'JobStopped';
  }
}

export type JobRunnerDeps = {
  /** いまのプロジェクトの保存先。開いていなければ null */
  dir: () => string | null;
  /** いまのプロジェクトのフォルダ（仕事が覚えておき、切り替えた後も同じテスト先で続ける）。無ければ null */
  root?: () => string | null;
  /** 全部のテスト先の保存先（会話はテスト先をまたぐので、消すときは開いていないテスト先の仕事も消す） */
  allDirs?: () => string[];
  design: DesignFn;
  /** 新しい仕事を始めてよいか（ログイン中は false。保存したログイン状態を書き換えるため） */
  canStart: () => boolean;
  /** 同時に設計中にできる件数 */
  concurrency: number;
  /** 仕事を頼んだ（started）・終わった（ended。どの終わり方でも、消したときも 1 回）。利用状況の回数に使う */
  lifecycle?: (job: Job, phase: 'started' | 'ended') => void;
  /** renderer へ仕事の一覧を送る */
  emit: (jobs: JobView[]) => void;
  /** 利用者にログインを頼み、終わるまで待つ（無ければ仕事からは頼めない）。root = 仕事を払い出したテスト先 */
  login?: (accountId: string, reason: string, root: string | null) => Promise<{ saved: boolean }>;
  /** ログインの待ちをやめさせる（ログインを待っている仕事を止めるとき） */
  cancelLogin?: () => void;
};

type Runtime = {
  stop: boolean;
  /** ログインを待っている（止めるときは待ちをやめさせる） */
  waitingLogin: boolean;
  /** 相談の答え待ち（相談 id → 答えを渡す） */
  pending: Map<string, (a: { choice: string; note?: string }) => void>;
  /** 止める依頼で呼ぶもの（onStop で登録） */
  stopHooks: Set<() => void>;
  /** 同じテスト先のほかの仕事と、同時に組み立てていたことがある */
  overlapped: boolean;
  /** ここから先は 1 件だけで続ける（job.exclusive と違い、できたテストには残さない） */
  alone: boolean;
};

/** 頼んでいるログイン。同じアカウントを待つ仕事が相乗りする。waiters が空になったらやめさせる */
type LoginAsk = { result: Promise<{ saved: boolean }>; waiters: Set<string>; started: boolean };

type SlotWaiter = { job: Job; resolve: () => void };

/** 仕事を払い出したテスト先（保存先と、テスト先のフォルダ） */
type Home = { dir: string; root: string | null };

export class JobRunner {
  private jobs = new Map<string, Job>();
  private runtimes = new Map<string, Runtime>();
  /** 仕事ごとの払い出したテスト先。切り替えても、仕事はここに保存し、このテスト先に対して動く */
  private homes = new Map<string, Home>();
  /** 相談の答えが来て、席を待っている仕事（順番待ちより先に席を渡す） */
  private slotWaiters: SlotWaiter[] = [];
  /** 頼んでいるログイン（テスト先とアカウントごと） */
  private logins = new Map<string, LoginAsk>();

  private readonly deps: JobRunnerDeps;

  constructor(deps: JobRunnerDeps) {
    this.deps = deps;
  }

  /** ブラウザを開いて設計中の仕事があるか（どのテスト先でも。実行・記録を始める前の確認用）。 */
  get busy(): boolean {
    return [...this.jobs.values()].some((j) => j.status === 'designing');
  }

  /** そのテスト先の保存先（dir）で、まだ終わっていない仕事の数（左の欄の「AI が作業中」の印） */
  activeIn(dir: string): number {
    return [...this.jobs.values()].filter((j) => isActive(j.status) && this.homes.get(j.id)?.dir === dir).length;
  }

  /**
   * 人の手を待っている（答えていない相談・ログイン待ち）。相談のブラウザを閉じても、答えるまでは待ち。
   * 答えた後に席の空きを待っている間（status は consulting のまま）は待ちにしない（人にはもう頼むことが無い）
   */
  isWaiting(id: string): boolean {
    const j = this.jobs.get(id);
    if (!j || !isActive(j.status)) return false;
    if (this.runtimes.get(id)?.waitingLogin === true) return true;
    return j.status === 'consulting' && j.consultations.some((c) => !c.answered);
  }

  /** そのテスト先の保存先（dir）で、人の手を待っている仕事があるか（左の欄の印を待ちにする） */
  waitingIn(dir: string): boolean {
    return [...this.jobs.values()].some((j) => this.homes.get(j.id)?.dir === dir && this.isWaiting(j.id));
  }

  /** 設計中の仕事の題（止める前に見せる用） */
  get busyTitles(): string[] {
    return [...this.jobs.values()].filter((j) => j.status === 'designing').map((j) => j.item.title);
  }

  // ---- 読む ----

  list(): JobView[] {
    return [...this.jobs.values()].sort(compareJobs);
  }

  get(id: string): Job | null {
    return this.jobs.get(id) ?? null;
  }

  forChat(chatId: string): Job[] {
    return this.list().filter((j) => j.chatId === chatId);
  }

  /** 仕事を払い出したテスト先の保存先（補足を届ける先）。知らない仕事なら null */
  dirOf(jobId: string): string | null {
    return this.homes.get(jobId)?.dir ?? null;
  }

  /** この会話で、まだ終わっていない仕事の数 */
  activeFor(chatId: string): number {
    return this.forChat(chatId).filter((j) => isActive(j.status)).length;
  }

  /** 答え待ちの相談の数（全会話） */
  get openConsultations(): number {
    let n = 0;
    for (const j of this.jobs.values()) if (j.status === 'consulting') n += j.consultations.filter((c) => !c.answered).length;
    return n;
  }

  // ---- 始める・終える ----

  /**
   * プロジェクトを開いた。保存してある仕事を読み、前回設計中だったものは順番待ちに戻して再開する
   * （席が取れたら、止まる前の控えの続きから。agent-job.ts）。
   * 相談中だったものはそのまま答えを待つ。
   * 前のテスト先で動いている仕事（順番待ち・設計中・相談中）は止めずに裏で続ける。終わった仕事は一覧から外す
   */
  open(): void {
    const dir = this.deps.dir();
    this.dropFinishedElsewhere(dir);
    if (!dir) {
      this.emitAll();
      return;
    }
    const home: Home = { dir, root: this.deps.root?.() ?? null };
    // 裏で動いていた仕事があるときは、その記録を消さない（まだ仕事のファイルが無い瞬間がありうる）
    if (this.activeIn(dir) === 0) removeOrphanTraces(dir);
    for (const job of listJobs(dir)) {
      // 前に開いたときから一覧にある（裏で動き続けていた）仕事は、そのまま
      if (this.jobs.has(job.id)) continue;
      this.homes.set(job.id, home);
      if (job.kind === 'fix' && isActive(job.status)) {
        // 直す仕事は、頼んだ画面（実行結果）が答えを待っている間だけ意味がある。アプリを閉じたら止める
        job.status = 'stopped';
        job.stage = '';
        job.note = t('アプリを閉じたので止めました。もう一度「AI にテストを直させる」から始めてください');
        job.finishedAt = new Date().toISOString();
        for (const c of job.consultations) if (!c.answered) c.answered = { choice: STOPPED_CHOICE, at: job.finishedAt };
        saveJob(dir, job);
        this.jobs.set(job.id, job);
        this.deps.lifecycle?.(job, 'ended');
        continue;
      }
      if (isActive(job.status) && job.stopRequested) {
        // 止めている途中でアプリを閉じた: 開き直しても再開せず、止めたことにする
        job.status = 'stopped';
        job.stage = '';
        job.finishedAt = new Date().toISOString();
        for (const c of job.consultations) if (!c.answered) c.answered = { choice: STOPPED_CHOICE, at: job.finishedAt };
        saveJob(dir, job);
        this.jobs.set(job.id, job);
        this.deps.lifecycle?.(job, 'ended');
        continue;
      }
      if (job.status === 'designing') {
        job.status = 'queued';
        job.stage = '';
        job.log.push(t('アプリを閉じたので、順番待ちに戻しました。席が空いたら続きから組み立てます'));
        saveJob(dir, job);
      }
      if (job.status === 'consulting' && job.consultations.every((c) => c.answered)) {
        // 答えた後、席が空く前にアプリを閉じた相談: もう答えを待つ口が無いので、ここで順番待ちに戻す
        // （戻さないと誰も答えられない相談中のまま残り、テスト先の印が作業中のままになる）
        const last = job.consultations[job.consultations.length - 1]?.answered;
        if (last?.choice === HOLD_CHOICE || last?.choice === STOPPED_CHOICE) {
          job.status = 'stopped';
          job.finishedAt = new Date().toISOString();
          job.note = last.choice === HOLD_CHOICE ? t('相談で保留にしました') : undefined;
        } else {
          job.status = 'queued';
          job.log.push(t('相談に答えた後にアプリを閉じたので、順番待ちに戻しました。席が空いたら続きから組み立てます'));
        }
        job.stage = '';
        saveJob(dir, job);
        if (!isActive(job.status)) this.deps.lifecycle?.(job, 'ended');
      } else if (job.status === 'consulting') {
        // 答えを受け取る口を作り直す（前のプロセスの Promise は無い）。答えが来たら queued に戻して席を待つ
        const note = t('アプリを閉じている間も、相談は答えを待っています');
        if (job.log[job.log.length - 1] !== note) job.log.push(note);
        saveJob(dir, job);
      }
      this.jobs.set(job.id, job);
    }
    this.emitAll();
    this.pump();
  }

  /** プロジェクトを閉じる（設計中が無いことは呼ぶ側が確かめる）。動いている仕事は裏で続け、終わった仕事だけ一覧から外す。 */
  close(): void {
    this.dropFinishedElsewhere(null);
    this.emitAll();
  }

  /** 開いているテスト先（dir）以外の、終わった仕事を一覧から外す（動いている仕事は残す） */
  private dropFinishedElsewhere(dir: string | null): void {
    for (const [id, j] of this.jobs) {
      if (isActive(j.status) || this.runtimes.has(id)) continue;
      if (dir !== null && this.homes.get(id)?.dir === dir) continue;
      this.jobs.delete(id);
      this.homes.delete(id);
    }
  }

  /** 仕事を払い出す（保存して順番待ちに入れる）。払い出したときのテスト先で動く */
  enqueue(jobs: Job[]): void {
    const dir = this.deps.dir();
    if (!dir) throw new Error(t('テスト先を開いていません'));
    const home: Home = { dir, root: this.deps.root?.() ?? null };
    let seq = Math.max(0, ...[...this.jobs.values()].map((j) => j.seq));
    for (const job of jobs) {
      job.seq = ++seq;
      saveJob(dir, job);
      this.jobs.set(job.id, job);
      this.homes.set(job.id, home);
      this.deps.lifecycle?.(job, 'started');
    }
    this.emitAll();
    this.pump();
  }

  /** 仕事が終わる（保存・保留・作れなかった・止めた）まで待つ。もう終わっていればすぐ返る */
  wait(jobId: string): Promise<Job> {
    const job = this.jobs.get(jobId);
    if (!job) return Promise.reject(new Error(t('この仕事は見つかりません')));
    if (!isActive(job.status)) return Promise.resolve(job);
    return new Promise((resolve) => {
      const list = this.finishers.get(jobId) ?? [];
      list.push(resolve);
      this.finishers.set(jobId, list);
    });
  }
  private finishers = new Map<string, Array<(job: Job) => void>>();

  private settle(job: Job): void {
    const list = this.finishers.get(job.id);
    this.finishers.delete(job.id);
    for (const f of list ?? []) f(job);
  }

  /** 席が空いた・始めてよくなった時に呼ぶ（ログインが終わった後など）。 */
  pump(): void {
    const active = () => [...this.jobs.values()].filter((j) => j.status === 'designing');
    for (;;) {
      const running = active();
      if (running.some((j) => this.runsAlone(j))) return;
      if (running.length >= this.deps.concurrency) return;
      // 相談の答えが来て席を待っている仕事を先に
      const wi = this.slotWaiters.findIndex((w) => !this.runsAlone(w.job) || running.length === 0);
      if (wi >= 0) {
        const [w] = this.slotWaiters.splice(wi, 1);
        w.job.status = 'designing';
        this.markOverlap(w.job, running);
        this.persist(w.job);
        w.resolve();
        continue;
      }
      // 1 件だけで続けたい仕事が待っている間は、新しい仕事を始めない（始めると、いつまでも順番が来ない）
      if (this.slotWaiters.length > 0) return;
      if (!this.deps.canStart()) return;
      const queued = this.list().filter((j) => j.status === 'queued' && !this.runtimes.has(j.id));
      const next = queued.find((j) => !j.exclusive || running.length === 0);
      if (!next) return;
      this.markOverlap(next, running);
      this.start(next);
    }
  }

  private runsAlone(job: Job): boolean {
    return job.exclusive || this.runtimes.get(job.id)?.alone === true;
  }

  /** 同じテスト先で同時に組み立てることになった仕事どうしに印を付ける（start の前に呼ぶので、始める仕事の runtime はここで作る） */
  private markOverlap(job: Job, running: Job[]): void {
    const dir = this.homes.get(job.id)?.dir;
    for (const other of running) {
      if (this.homes.get(other.id)?.dir !== dir) continue;
      this.runtimeOf(job.id).overlapped = true;
      this.runtimeOf(other.id).overlapped = true;
    }
  }

  private runtimeOf(id: string): Runtime {
    let rt = this.runtimes.get(id);
    if (!rt) this.runtimes.set(id, (rt = { stop: false, waitingLogin: false, pending: new Map(), stopHooks: new Set(), overlapped: false, alone: false }));
    return rt;
  }

  /** ログインを頼む。同じアカウントをもう頼んでいれば相乗りし、別のアカウントなら前の分が終わってから頼む */
  private askLogin(key: string, jobId: string, ask: () => Promise<{ saved: boolean }>): LoginAsk {
    const now = this.logins.get(key);
    if (now) {
      now.waiters.add(jobId);
      return now;
    }
    const before = [...this.logins.values()].map((x) => x.result);
    const entry: LoginAsk = { result: Promise.resolve({ saved: false }), waiters: new Set([jobId]), started: false };
    const begin = async () => {
      // 順番を待つ間に、待っていた仕事が全部止められた
      if (entry.waiters.size === 0) return { saved: false };
      entry.started = true;
      return ask();
    };
    this.logins.set(key, entry);
    entry.result = (before.length > 0 ? Promise.allSettled(before).then(begin) : begin()).finally(() => this.logins.delete(key));
    return entry;
  }

  private start(job: Job): void {
    const rt = this.runtimeOf(job.id);
    job.status = 'designing';
    job.stage = t('始めています…');
    this.persist(job);
    const ctx = this.contextFor(job, rt);
    void this.deps
      .design(job, ctx)
      .then((out) => {
        job.status = out.status;
        if (out.nodeId) job.nodeId = out.nodeId;
        if (out.testId) job.testId = out.testId;
        if (out.note) job.note = out.note;
      })
      .catch((e: unknown) => {
        if (e instanceof JobStopped) {
          job.status = 'stopped';
        } else {
          job.status = 'failed';
          job.note = firstLine(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        job.stage = '';
        job.finishedAt = new Date().toISOString();
        this.runtimes.delete(job.id);
        // この仕事が消された後（close）なら書かない
        if (this.jobs.has(job.id)) {
          this.persist(job);
          this.deps.lifecycle?.(job, 'ended');
        }
        this.settle(job);
        this.pump();
      });
  }

  private contextFor(job: Job, rt: Runtime): JobContext {
    const stopped = () => rt.stop;
    const root = this.homes.get(job.id)?.root ?? null;
    const checkStop = () => {
      if (rt.stop) throw new JobStopped();
    };
    return {
      stage: (text) => {
        job.stage = text;
        job.log.push(text);
        if (job.log.length > 60) job.log.splice(0, job.log.length - 60);
        this.persist(job);
      },
      save: () => this.persist(job),
      root,
      stopped,
      checkStop,
      onStop: (fn) => {
        if (rt.stop) {
          fn();
          return () => undefined;
        }
        rt.stopHooks.add(fn);
        return () => rt.stopHooks.delete(fn);
      },
      login: async (accountId, reason) => {
        checkStop();
        const login = this.deps.login;
        if (!login) throw new Error(t('ここからはログインを頼めません'));
        job.stage = t('ログインを待っています（{reason}）', { reason });
        job.log.push(job.stage);
        // 待ちにしてから知らせる（知らせを受けた側が待ちと読めるように）
        rt.waitingLogin = true;
        this.persist(job);
        const asked = this.askLogin(JSON.stringify([root, accountId]), job.id, async () => login(accountId, reason, root));
        let leave = () => undefined as void;
        const stoppedHere = new Promise<{ saved: boolean }>((resolve) => {
          leave = () => {
            asked.waiters.delete(job.id);
            resolve({ saved: false });
            // ほかに待っている仕事が無ければ、ログインの待ちもやめさせる
            if (asked.waiters.size === 0 && asked.started) this.deps.cancelLogin?.();
          };
        });
        rt.stopHooks.add(leave);
        try {
          return await Promise.race([asked.result, stoppedHere]);
        } finally {
          rt.stopHooks.delete(leave);
          rt.waitingLogin = false;
          // 待ちが終わったことを知らせる（左の欄の印を戻す）
          this.emitAll();
          checkStop();
        }
      },
      alone: async () => {
        checkStop();
        if (!rt.overlapped || this.runsAlone(job)) return false;
        rt.alone = true;
        if (![...this.jobs.values()].some((j) => j.id !== job.id && j.status === 'designing')) return true;
        // 席を返して待つ。ブラウザは開いたまま（アプリを閉じたら、順番待ちとして控えの続きから）
        job.status = 'queued';
        job.stage = '';
        job.now = undefined;
        job.log.push(t('ほかの組み立てと影響し合ったかもしれないので、ほかが終わるのを待って 1 件だけで続けます'));
        this.persist(job);
        await new Promise<void>((resolve) => {
          const waiter: SlotWaiter = {
            job,
            resolve: () => {
              rt.stopHooks.delete(giveUp);
              resolve();
            },
          };
          const giveUp = () => {
            this.slotWaiters = this.slotWaiters.filter((w) => w !== waiter);
            resolve();
          };
          rt.stopHooks.add(giveUp);
          this.slotWaiters.push(waiter);
          this.pump();
        });
        checkStop();
        return true;
      },
      consult: async (c) => {
        checkStop();
        const consultation: Consultation = { ...c, id: newJobId(), askedAt: new Date().toISOString() };
        job.consultations.push(consultation);
        job.status = 'consulting';
        job.stage = '';
        this.persist(job);
        // 席を返す（順番待ちの次を始める）
        this.pump();
        const answer = await new Promise<{ choice: string; note?: string }>((resolve) => {
          rt.pending.set(consultation.id, resolve);
        });
        checkStop();
        // 席が空くまで待つ（順番待ちより先に渡される）
        await new Promise<void>((resolve) => {
          this.slotWaiters.push({ job, resolve });
          this.pump();
        });
        checkStop();
        return answer;
      },
    };
  }

  // ---- 利用者の操作 ----

  /** 相談に答える（choice は 答えた / 保留。note は利用者の文）。 */
  answer(jobId: string, consultationId: string, choice: string, note?: string): void {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(t('この仕事は見つかりません'));
    const c = job.consultations.find((x) => x.id === consultationId);
    if (!c) throw new Error(t('この相談は見つかりません'));
    if (c.answered) throw new Error(t('この相談にはもう答えています'));
    const a = { choice, note: note?.trim() || undefined };
    c.answered = { ...a, at: new Date().toISOString() };
    this.deliver(job, c, a);
    this.emitAll();
    this.pump();
  }

  /** 答えを仕事に渡す。プロセスが変わって待ち受けが無い（再開した相談）なら順番待ちに戻す。 */
  private deliver(job: Job, c: Consultation, a: { choice: string; note?: string }): void {
    const rt = this.runtimes.get(job.id);
    const resolve = rt?.pending.get(c.id);
    if (rt && resolve) {
      rt.pending.delete(c.id);
      resolve(a);
      // status は席が取れた時に designing になる（consult の中）
      this.persist(job);
      return;
    }
    // アプリを開き直した後の相談: 答えは消えないよう残し、仕事は止まる前の控えの続きから組み立てる（答えはそこで伝え直す）
    job.status = a.choice === HOLD_CHOICE ? 'stopped' : 'queued';
    if (job.status === 'stopped') {
      job.finishedAt = new Date().toISOString();
      job.note = t('相談で保留にしました');
    } else {
      job.log.push(t('相談の答え「{choice}」を受けて、続きから組み立てます', { choice: a.choice }));
      if (a.note) job.log.push(t('利用者の指摘: {note}', { note: a.note }));
    }
    this.persist(job);
    if (!isActive(job.status)) this.deps.lifecycle?.(job, 'ended');
  }

  /** 仕事を止める。順番待ちならすぐ、設計中なら段の区切りで、相談中なら相談を閉じて止める。 */
  stop(jobId: string): void {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(t('この仕事は見つかりません'));
    if (!isActive(job.status)) return;
    const rt = this.runtimes.get(job.id);
    if (!rt) {
      this.finish(job, 'stopped');
    } else {
      rt.stop = true;
      for (const fn of rt.stopHooks) {
        try {
          fn();
        } catch {
          /* 切り損ねても段の区切りで止まる */
        }
      }
      rt.stopHooks.clear();
      if (job.status === 'consulting') {
        for (const c of job.consultations) if (!c.answered) c.answered = { choice: STOPPED_CHOICE, at: new Date().toISOString() };
        for (const [id, resolve] of rt.pending) {
          rt.pending.delete(id);
          resolve({ choice: HOLD_CHOICE });
        }
      }
      job.stage = t('止めています…');
      // 止め終わる前にアプリを閉じても、開き直したときに再開しないよう残す
      job.stopRequested = new Date().toISOString();
      this.persist(job);
    }
    this.emitAll();
    this.pump();
  }

  /** この会話の仕事を全部止める。 */
  stopChat(chatId: string): void {
    for (const j of this.forChat(chatId)) if (isActive(j.status)) this.stop(j.id);
  }

  /** 作れなかった・止めた・保留にした仕事をもう一度順番待ちに入れる（最初から組み立て直す）。 */
  retry(jobId: string): void {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(t('この仕事は見つかりません'));
    if (job.status !== 'failed' && job.status !== 'stopped' && job.status !== 'held') throw new Error(t('作れなかった・止めた・保留にした仕事だけやり直せます'));
    if (job.kind === 'fix') throw new Error(t('直す仕事は、実行結果の「AI にテストを直させる」からやり直してください'));
    job.status = 'queued';
    job.stage = '';
    job.note = undefined;
    job.stopRequested = undefined;
    job.nodeId = undefined;
    job.testId = undefined;
    job.attempts = 0;
    job.steps = [];
    job.finallySteps = [];
    job.humanSteps = undefined;
    job.checks = undefined;
    job.turns = undefined;
    job.screens = undefined;
    job.finishedAt = undefined;
    job.log.push(t('やり直します'));
    this.persist(job);
    this.deps.lifecycle?.(job, 'started');
    this.emitAll();
    this.pump();
  }

  /** 会話を消す時: 仕事と「分かっていること」も消す（設計中が無いことを呼ぶ側が確かめる）。 */
  removeChat(chatId: string): void {
    const dir = this.deps.dir();
    const jobs = this.forChat(chatId);
    // 1 件だけで続けるのを待っている仕事も、ブラウザと続きを持っている（runtime のある順番待ち）
    if (jobs.some((j) => j.status === 'designing' || (j.status === 'queued' && this.runtimes.has(j.id)))) throw new Error(t('設計中の仕事があります。止めてから消してください'));
    const touched = new Set<string>(dir ? [dir] : []);
    for (const j of jobs) {
      const home = this.homes.get(j.id)?.dir ?? dir;
      if (isActive(j.status)) this.deps.lifecycle?.(j, 'ended');
      this.jobs.delete(j.id);
      this.runtimes.delete(j.id);
      this.homes.delete(j.id);
      if (home) {
        deleteJob(home, j.id);
        touched.add(home);
      }
    }
    for (const d of touched) deleteKnowledge(d, chatId);
    for (const other of this.deps.allDirs?.() ?? []) if (!touched.has(other)) deleteChatJobs(other, chatId);
    this.emitAll();
  }

  // ---- 内部 ----

  private finish(job: Job, status: Exclude<JobStatus, 'queued' | 'designing' | 'consulting'>): void {
    job.status = status;
    job.stage = '';
    job.finishedAt = new Date().toISOString();
    this.runtimes.delete(job.id);
    this.persist(job);
    this.deps.lifecycle?.(job, 'ended');
    this.settle(job);
  }

  private persist(job: Job): void {
    const dir = this.homes.get(job.id)?.dir;
    if (dir && this.jobs.has(job.id)) saveJob(dir, job);
    this.emitAll();
  }

  private emitAll(): void {
    this.deps.emit(this.list());
  }
}

function firstLine(s: string): string {
  return s.split('\n')[0].slice(0, 160);
}
