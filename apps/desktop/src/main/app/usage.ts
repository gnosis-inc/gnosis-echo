import { toCountBucket, toDurationBucket, usageDay, type TelemetryEventName, type TelemetryEventProps } from '@gnosis-echo/core';
import type { ControllerEvent } from '../run/run-controller.ts';
import type { Job } from '../jobs/job-types.ts';

// ---- 利用状況を「いつ・何回付けるか」（#1743）----
// 何を送れるかは core の許可リスト、送るかどうかは同意（telemetry.ts）が決める。ここは起きたことと回数を合わせるだけ。
// electron に依存しない（node:test で、断られた実行・裏の実行・再開・途中で止めた場合の回数を確かめる）。

export type Track = <N extends TelemetryEventName>(name: N, props: TelemetryEventProps<N>) => void;

/** 実行の始め方 */
export type RunBy = NonNullable<TelemetryEventProps<'run_started'>['by']>;

type Asked = { mode: 'all' | 'one'; by: RunBy; id: symbol };

/** 実行 1 回に、始まり（run_started）と終わり（run_finished）を 1 件ずつ付ける。始まる前に断られた実行には何も付けない */
export class RunUsage {
  private next: Asked | null = null;
  private current: (Asked & { runId: string; tests: number; startedAt: number }) | null = null;
  private readonly track: Track;
  private readonly now: () => number;

  constructor(track: Track, now: () => number = Date.now) {
    this.track = track;
    this.now = now;
  }

  /**
   * 実行を頼む直前に呼ぶ。一度に走る実行は 1 つなので、次の queue:start がこの実行。
   * 返す関数は、頼んだ実行の Promise が決まったら呼ぶ。断られていれば何も付けず、
   * 始まったのに queue:end が来ないまま終わっていれば（途中の例外）異常として閉じる
   */
  prepare(mode: 'all' | 'one', by: RunBy): () => void {
    const id = Symbol();
    this.next = { mode, by, id };
    return () => {
      if (this.next?.id === id) this.next = null;
      if (this.current?.id === id) this.finish('error', 0);
    };
  }

  note(event: ControllerEvent): void {
    if (event.type === 'queue:start' && this.next) {
      const { mode, by, id } = this.next;
      this.next = null;
      this.current = { runId: event.runId, mode, by, id, tests: event.caseIds.length, startedAt: this.now() };
      this.track('run_started', { mode, tests: toCountBucket(event.caseIds.length), by });
    } else if (event.type === 'queue:end' && this.current?.runId === event.runId) {
      this.finish(event.cancelled ? 'cancelled' : event.failed > 0 ? 'failed' : 'passed', event.failed);
    }
  }

  private finish(result: TelemetryEventProps<'run_finished'>['result'], failed: number): void {
    const run = this.current;
    if (!run) return;
    this.current = null;
    this.track('run_finished', {
      result,
      tests: toCountBucket(run.tests),
      failed: toCountBucket(failed),
      duration: toDurationBucket(this.now() - run.startedAt),
      by: run.by,
    });
  }
}

/** AI の仕事の終わり方。まだ動いているまま消された仕事（会話ごと消した）も「止めた」 */
export function jobOutcome(job: Pick<Job, 'kind' | 'status' | 'proposal' | 'stopRequested'>): TelemetryEventProps<'ai_job_finished'>['outcome'] {
  const made = job.status === 'passed' || job.status === 'fixed';
  // 直す仕事は、案が無ければできていない（画面にも失敗と出る）
  if (made) return job.kind === 'fix' && !job.proposal ? 'error' : 'ok';
  // 止める依頼の途中で別の失敗・保留になっても、終わった理由は人が止めたこと
  if (job.stopRequested || (job.status !== 'failed' && job.status !== 'held')) return 'cancelled';
  return job.status === 'held' && job.kind !== 'fix' ? 'held' : 'error';
}

/** AI の仕事（作るテスト 1 件・直す 1 件）の始まりと終わり */
export function trackJob(track: Track, job: Job, phase: 'started' | 'ended'): void {
  const kind = job.kind ?? 'build';
  if (phase === 'started') track('ai_job_started', { kind });
  else track('ai_job_finished', { kind, outcome: jobOutcome(job) });
}

/**
 * 使った日（app_used）。人が echo を使っている（active）のを見つけた日に 1 件付ける。
 * 開いたまま日をまたいでも、同意した最初の起動でも付くよう、起動ではなく「いま使っているか」を見る。
 * 付けた日は端末に書かない（送り損ねた日が抜けるより、起動し直したときに同じ日に重なるほうがよい。集計は台数で数える）
 */
export class UsedDay {
  private last: string | null = null;
  private readonly deps: { enabled: () => boolean; active: () => boolean; track: Track; now?: () => Date };

  constructor(deps: { enabled: () => boolean; active: () => boolean; track: Track; now?: () => Date }) {
    this.deps = deps;
  }

  check(): void {
    if (!this.deps.enabled()) {
      // 同意が無い間は付けない。同意したら、その日の分から付ける
      this.last = null;
      return;
    }
    const day = usageDay(this.deps.now?.() ?? new Date());
    if (day === this.last || !this.deps.active()) return;
    this.last = day;
    this.deps.track('app_used', {});
  }
}
