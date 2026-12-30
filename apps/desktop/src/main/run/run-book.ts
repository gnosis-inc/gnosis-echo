import type { ControlRunSummary } from '@gnosis-echo/core';
import type { ControllerEvent } from './run-controller.ts';

/** 覚えておく終わった回の数（app run --wait が、間に別の回が終わっても始めた回の要約を引けるように） */
const KEEP = 20;

/**
 * 実行の帳面（main が持つ）。どの回が裏の実行（画面で開いていないテスト先を CLI が走らせる #1196）かと、
 * 回ごとの要約（成功・失敗・飛ばしたテストと理由・中止）を、実行の知らせから付ける
 */
export class RunBook {
  private bg: { root: string; runId?: string } | null = null;
  private current: ControlRunSummary | null = null;
  private done: ControlRunSummary[] = [];

  /** 裏で始める前に印を付ける（その後に出る queue:start の回を裏の回として結ぶ） */
  beginBackground(root: string): void {
    this.bg = { root };
  }

  /** 裏の印を外す。runId を渡せば、その回の印のときだけ（後から始まった別の回の印を外さない） */
  endBackground(runId?: string): void {
    if (runId === undefined || this.bg?.runId === runId) this.bg = null;
  }

  /**
   * begin の実行を裏の回として走らせる。印は、準備を待っている間も含めて終わりまで残す。
   * 始める前に断られた・queue:end が来ないまま終わった（途中の例外）ときも外す
   */
  inBackground(root: string, onStarted: (runId: string) => void, begin: (onStarted: (runId: string) => void) => Promise<string>): Promise<string> {
    this.beginBackground(root);
    let runId: string | undefined;
    try {
      return begin((id) => {
        runId = id;
        onStarted(id);
      }).finally(() => this.endBackground(runId));
    } catch (e) {
      this.endBackground();
      throw e;
    }
  }

  /** 裏で走らせている（始めようとしている）テスト先。無ければ null */
  get backgroundRoot(): string | null {
    return this.bg?.root ?? null;
  }

  /** 実行の知らせを帳面に付ける。裏の回の知らせなら true（画面・AI の欄・OS の通知へは送らない） */
  note(event: ControllerEvent): boolean {
    if (event.type === 'queue:start' && this.bg && !this.bg.runId) this.bg.runId = event.runId;
    const background = this.bg !== null;
    if (event.type === 'queue:start') {
      this.current = { runId: event.runId, projectRoot: event.projectRoot, background, passed: 0, failed: 0, skipped: [], cancelled: false };
    } else if (event.type === 'run:skipped') {
      this.current?.skipped.push({ caseId: event.caseId, reason: event.reason });
    } else if (event.type === 'queue:end' && this.current?.runId === event.runId) {
      this.done = [{ ...this.current, passed: event.passed, failed: event.failed, cancelled: event.cancelled }, ...this.done].slice(0, KEEP);
      this.current = null;
      if (this.bg?.runId === event.runId) this.bg = null;
    }
    return background;
  }

  /** いま走っている回（テスト先・裏か）。無ければ null */
  get running(): ControlRunSummary | null {
    return this.current;
  }

  /** 終わった回の要約（新しい順） */
  get finished(): ControlRunSummary[] {
    return this.done;
  }
}
