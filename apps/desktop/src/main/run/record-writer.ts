/**
 * 実行記録（誰が・どこで・いつ・どの定義で・どの環境に・どうだった）を SQLite に書く係。
 * run-controller は RunRecorder の形だけを知り、DB・identity・git には触らない。
 * 記録に失敗しても実行は止めない（記録は実行の副産物であって前提ではない）。
 */
import {
  Project,
  RecordStore,
  actorOf,
  classifyFailure,
  needsCounts,
  definitionSnapshotSync,
  evidenceLocation,
  evidenceOfCaseDir,
  evidenceRoot,
  hostOf,
  latestStatusByTest,
  loadOrCreateIdentity,
  migrateLegacyRuns,
  projectKeyOf,
  queueResults,
  recordStats,
  sendResults,
  unsentResults,
  type LatestCaseStatus,
  type RunStats,
  type RecordStatus,
  type RunTrigger,
  type RunView,
} from '@gnosis-echo/core';
import type { RunRecorder, RunRecording } from './run-controller';
import { t } from '../i18n.ts';

export class SqliteRunRecorder implements RunRecorder {
  private opened: RecordStore | null = null;

  constructor(
    private readonly userDataDir: string,
    private readonly log: (message: string) => void = () => {},
    /** 結果の保存先へ送る分を控えた */
    private readonly onQueued: (ws: Project) => void = () => {},
  ) {}

  /** DB は最初に要るときに開く（app の ready 前に new しても安全なように）。 */
  private get store(): RecordStore {
    if (!this.opened) this.opened = RecordStore.open(this.userDataDir);
    return this.opened;
  }

  close(): void {
    this.opened?.close();
    this.opened = null;
  }

  begin(ws: Project, input: { runId: string; baseUrl: string; startedAt: string; trigger: RunTrigger; label?: string }): RunRecording | null {
    try {
      const identity = loadOrCreateIdentity(this.userDataDir);
      const key = projectKeyOf(ws.root);
      const where = evidenceLocation(key);
      const run = this.store.insertRun({
        project: key,
        runId: input.runId,
        trigger: input.trigger,
        ...(input.label ? { label: input.label } : {}),
        actor: actorOf(identity),
        host: hostOf(identity, 'desktop'),
        definition: definitionSnapshotSync(ws.root),
        environment: { baseUrl: input.baseUrl },
        startedAt: input.startedAt,
      });
      const store = this.store;
      const log = this.log;
      const queued = this.onQueued;
      return {
        record(c) {
          try {
            const result = ws.readCaseResult(input.runId, c.caseId);
            let title = result?.title;
            if (!title) {
              try {
                title = ws.flattenTest(c.testId).title;
              } catch {
                title = c.testId;
              }
            }
            // 落ちた理由は証拠がある今のうちに記録へ（証拠は保持の上限で消える。#985）
            const reason = classifyFailure(result, c.status);
            const needs = needsCounts(result);
            store.insertRecord(run, {
              test: c.testId,
              testTitle: title,
              as: c.account,
              ...(c.device ? { device: c.device } : {}),
              startedAt: result?.startedAt ?? c.startedAt,
              ...(result?.finishedAt ?? c.finishedAt ? { finishedAt: result?.finishedAt ?? c.finishedAt } : {}),
              status: c.status,
              ...(reason ? { reason } : {}),
              ...(needs ? { needs } : {}),
              evidence:
                c.status === 'skipped'
                  ? []
                  : evidenceOfCaseDir(ws.caseResultDir(input.runId, c.caseId), input.runId, c.caseId, result, where),
            });
          } catch (e) {
            log(t('実行記録を書けませんでした（{caseId}）: {error}', { caseId: c.caseId, error: e instanceof Error ? e.message : String(e) }));
          }
        },
        finish(finishedAt, cancelled) {
          try {
            store.finishRun(run.id, finishedAt, cancelled);
          } catch (e) {
            log(t('実行記録を閉じられませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
          }
          try {
            if (queueResults(ws, store, run.id)) queued(ws);
          } catch (e) {
            log(t('結果を送る準備ができませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
          }
        },
      };
    } catch (e) {
      this.log(t('実行記録を始められませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
      return null;
    }
  }

  /** テストごとの最新結果（記録から）。run-controller の「前回成功 → 今回失敗」に使う。 */
  latest(ws: Project): Map<string, LatestCaseStatus> | null {
    try {
      const m = new Map<string, LatestCaseStatus>();
      for (const [test, v] of latestStatusByTest(this.store.listRecords(projectKeyOf(ws.root)))) {
        if (v.status === 'skipped') continue;
        m.set(test, {
          status: v.status === 'passed' ? 'passed' : 'failed',
          runId: v.run,
          ...(v.status === 'cancelled' ? { cancelled: true } : {}),
        });
      }
      return m;
    } catch {
      return null;
    }
  }

  evidenceDeleted(ws: Project, runIds: string[]): void {
    try {
      this.store.deleteEvidenceOfRunIds(projectKeyOf(ws.root), runIds);
    } catch (e) {
      this.log(t('証拠の記録を更新できませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /** テストの一覧の上に出す、期間の成功率と落ちた理由（#985）。古い記録の理由は証拠から読む */
  stats(ws: Project, days?: number): RunStats {
    return recordStats(this.store, projectKeyOf(ws.root), { ...(days ? { days } : {}), readResult: (runId, caseId) => ws.readCaseResult(runId, caseId) });
  }

  /** 控えた分を結果の保存先へ送る（core の result-send） */
  sendResults(ws: Project, o: Parameters<typeof sendResults>[2]): ReturnType<typeof sendResults> {
    return sendResults(ws, this.store, o);
  }

  unsentResults(ws: Project): ReturnType<typeof unsentResults> {
    return unsentResults(ws, this.store);
  }

  /** 画面の実行履歴（新しい順。誰が・どこで・どの定義で つき）。 */
  listRunViews(ws: Project): RunView[] {
    return this.store.listRunViews(projectKeyOf(ws.root));
  }

  /**
   * 旧 runs/（プロジェクトの中）を記録に取り込み、実体を userData/evidence/<鍵>/ へ移し、runs/ を消す。
   * プロジェクトを開いたときに呼ぶ。済みのものは飛ぶので何度でも呼べる。
   */
  migrateLegacy(projectRoot: string): { imported: number; moved: number } {
    try {
      const key = projectKeyOf(projectRoot);
      return migrateLegacyRuns(this.store, key, new Project(projectRoot), evidenceRoot(this.userDataDir, key), evidenceLocation(key));
    } catch (e) {
      this.log(t('過去の実行記録の取り込みに失敗しました: {error}', { error: e instanceof Error ? e.message : String(e) }));
      return { imported: 0, moved: 0 };
    }
  }
}

export type { RecordStatus };
