/**
 * 実行記録の置き場（userData の SQLite 1 ファイル）。
 *
 * 「真実はファイル・DB なし」はテスト資産（定義）の原則で、記録は資産ではなくこの PC の状態なので
 * DB でよい。アプリと CLI が同じファイルに書く。node:sqlite は Electron 44（Node 24）と
 * 開発機の Node、CI の Node 22 のどれでも追加の依存なしに使える。
 *
 * 記録は追記のみ。消すのは証拠の実体（ファイル）だけで、行は残す。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  Evidence,
  Record,
  Run,
  actorLabel,
  type Actor,
  type Host,
  type RecordInput,
  type RecordStatus,
  type RunTrigger,
} from './records';
import type { RunManifest, CaseResult } from './schema';
import { parseRunItemKey, runItemKey } from './device';
import { FAILURE_REASONS, classifyFailure, needsCounts } from './failure-reasons';
import { ResultPlace } from './result-store';

export const RECORD_DB_FILE = 'records.sqlite';

const SCHEMA_VERSION = 7;

/** 判定の表（verdicts、版 3〜4）の check に付けた印。表はもう読み書きしない（2026-11-09 検証表をやめた） */
const LEGACY_CHECK_PREFIX = 'checks/';

// verdicts は検証表の判定（版 3〜4）。2026-11-09 に検証表をやめ、もう読み書きしない。前の判定を消さないよう表は残す
const DDL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  run_id TEXT NOT NULL,
  label TEXT,
  trigger TEXT NOT NULL,
  actor_kind TEXT NOT NULL, actor_id TEXT, actor_name TEXT,
  host_kind TEXT NOT NULL, host_id TEXT, host_label TEXT,
  def_commit TEXT, def_branch TEXT, def_dirty INTEGER,
  env_base_url TEXT NOT NULL, env_label TEXT,
  started_at TEXT NOT NULL, finished_at TEXT, cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS runs_project_run_id ON runs(project, run_id);
CREATE INDEX IF NOT EXISTS runs_project_started ON runs(project, started_at);
CREATE INDEX IF NOT EXISTS runs_actor ON runs(project, actor_kind, actor_id);
CREATE INDEX IF NOT EXISTS runs_commit ON runs(project, def_commit);
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  run TEXT NOT NULL REFERENCES runs(id),
  test TEXT NOT NULL,
  test_title TEXT NOT NULL,
  as_account TEXT,
  actor_kind TEXT NOT NULL, actor_id TEXT, actor_name TEXT,
  host_kind TEXT NOT NULL, host_id TEXT, host_label TEXT,
  started_at TEXT NOT NULL, finished_at TEXT,
  status TEXT NOT NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS records_project_test ON records(project, test, started_at);
CREATE INDEX IF NOT EXISTS records_run ON records(run);
CREATE TABLE IF NOT EXISTS evidence (
  id TEXT PRIMARY KEY,
  record TEXT NOT NULL REFERENCES records(id),
  kind TEXT NOT NULL,
  location TEXT NOT NULL,
  path TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS evidence_record ON evidence(record);
CREATE TABLE IF NOT EXISTS identities (
  local_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  linked_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS verdicts (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  check_id TEXT NOT NULL,
  change_id TEXT,
  verdict TEXT NOT NULL,
  status TEXT NOT NULL,
  by TEXT NOT NULL,
  actor_kind TEXT NOT NULL, actor_id TEXT, actor_name TEXT,
  host_kind TEXT NOT NULL, host_id TEXT, host_label TEXT,
  model TEXT,
  at TEXT NOT NULL,
  note TEXT,
  evidence TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS verdicts_project_check ON verdicts(project, check_id, at);
CREATE INDEX IF NOT EXISTS verdicts_project_change ON verdicts(project, change_id, at);
CREATE TABLE IF NOT EXISTS result_sends (
  run TEXT PRIMARY KEY REFERENCES runs(id),
  project TEXT NOT NULL,
  place TEXT NOT NULL,
  payload TEXT,
  queued_at TEXT NOT NULL,
  claim TEXT,
  sent_at TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS result_sends_project ON result_sends(project, sent_at);
`;

type RunRow = {
  id: string;
  project: string;
  run_id: string;
  label: string | null;
  trigger: string;
  actor_kind: string;
  actor_id: string | null;
  actor_name: string | null;
  host_kind: string;
  host_id: string | null;
  host_label: string | null;
  def_commit: string | null;
  def_branch: string | null;
  def_dirty: number | null;
  env_base_url: string;
  env_label: string | null;
  started_at: string;
  finished_at: string | null;
  cancelled: number;
};

type RecordRow = {
  id: string;
  project: string;
  run: string;
  test: string;
  test_title: string;
  as_account: string | null;
  device: string | null;
  actor_kind: string;
  actor_id: string | null;
  actor_name: string | null;
  host_kind: string;
  host_id: string | null;
  host_label: string | null;
  started_at: string;
  finished_at: string | null;
  status: string;
  reason: string | null;
  needs: string | null;
  note: string | null;
};

type EvidenceRow = {
  id: string;
  record: string;
  kind: string;
  location: string;
  path: string;
  bytes: number;
  sha256: string | null;
  created_at: string;
};

function actorFromRow(kind: string, id: string | null, name: string | null): Actor {
  switch (kind) {
    case 'local':
    case 'user':
      return { kind, id: id ?? '', ...(name ? { name } : {}) };
    case 'system':
      return { kind: 'system' };
    default:
      return { kind: 'unknown' };
  }
}

function hostFromRow(kind: string, id: string | null, label: string | null): Host {
  const k = kind === 'desktop' || kind === 'cli' || kind === 'server' ? kind : 'unknown';
  return { kind: k, ...(id ? { id } : {}), ...(label ? { label } : {}) };
}

function runFromRow(r: RunRow): Run {
  return Run.parse({
    id: r.id,
    project: r.project,
    runId: r.run_id,
    ...(r.label ? { label: r.label } : {}),
    trigger: r.trigger,
    actor: actorFromRow(r.actor_kind, r.actor_id, r.actor_name),
    host: hostFromRow(r.host_kind, r.host_id, r.host_label),
    definition: {
      ...(r.def_commit ? { commit: r.def_commit } : {}),
      ...(r.def_branch ? { branch: r.def_branch } : {}),
      ...(r.def_dirty !== null ? { dirty: r.def_dirty === 1 } : {}),
    },
    environment: { baseUrl: r.env_base_url, ...(r.env_label ? { label: r.env_label } : {}) },
    startedAt: r.started_at,
    ...(r.finished_at ? { finishedAt: r.finished_at } : {}),
    ...(r.cancelled ? { cancelled: true } : {}),
  });
}

/** needs 列（JSON）。読めない値は無かったことにする（記録全体を読めなくしない） */
function needsFromRow(raw: string | null): { needs?: Record['needs'] } {
  if (!raw) return {};
  try {
    const parsed = Record.shape.needs.safeParse(JSON.parse(raw));
    return parsed.success && parsed.data ? { needs: parsed.data } : {};
  } catch {
    return {};
  }
}

function recordFromRow(r: RecordRow): Record {
  return Record.parse({
    id: r.id,
    project: r.project,
    run: r.run,
    test: r.test,
    testTitle: r.test_title,
    ...(r.as_account ? { as: r.as_account } : {}),
    ...(r.device ? { device: r.device } : {}),
    actor: actorFromRow(r.actor_kind, r.actor_id, r.actor_name),
    host: hostFromRow(r.host_kind, r.host_id, r.host_label),
    startedAt: r.started_at,
    ...(r.finished_at ? { finishedAt: r.finished_at } : {}),
    status: r.status,
    ...(r.reason && (FAILURE_REASONS as readonly string[]).includes(r.reason) ? { reason: r.reason } : {}),
    ...needsFromRow(r.needs),
    ...(r.note ? { note: r.note } : {}),
  });
}

function evidenceFromRow(r: EvidenceRow): Evidence {
  return Evidence.parse({
    id: r.id,
    record: r.record,
    kind: r.kind,
    location: r.location,
    path: r.path,
    bytes: r.bytes,
    ...(r.sha256 ? { sha256: r.sha256 } : {}),
    createdAt: r.created_at,
  });
}

/** 同じ場所なら同じ文になる（書いた順や知らない項目の違いは落ちる） */
const placeKey = (place: ResultPlace): string => JSON.stringify(ResultPlace.parse(place));

/** 送る番を取ったプロセスがまだ送っているか。落ちたプロセスの番・長すぎる番（pid の使い回し）は取り直せる */
const CLAIM_MS = 30 * 60_000;
function claimAlive(claim: string, now: number): boolean {
  const [pid, at] = claim.split(':').map(Number);
  if (!pid || !at || now - at > CLAIM_MS) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export type RunWithRecords = Run & { records: Array<Record & { evidence: Evidence[] }> };

/** 旧 runs/ から取り込むときの入力（manifest と、読めた result.json）。 */
export type LegacyRunInput = {
  manifest: RunManifest;
  results: Array<{ caseId: string; result: CaseResult | null; dir: string | null }>;
};

export class RecordStore {
  private readonly db: DatabaseSync;

  constructor(readonly file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.db.exec(DDL);
    const v = this.db.prepare('SELECT value FROM meta WHERE key = ?').get('schema') as { value: string } | undefined;
    // 2: 記録に端末（device）を足した。前の DB には列を足すだけ（前の記録は PC）
    // 3: 検証表の判定（verdicts）を足した。表は DDL の IF NOT EXISTS で作られる（2026-11-09 にやめた。表は残すが読み書きしない）
    // 4: 検証表の行が checks/ の項目から tests/ のテストになった。3 までに付けた判定は checks/ の項目へのものなので、
    //    check_id に「checks/」を付けて区別する（テストの id に / は入らないので、同名のテストに付いて見えることがない。判定そのものは書き換えない）
    const columns = this.db.prepare('PRAGMA table_info(records)').all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === 'device')) this.db.exec('ALTER TABLE records ADD COLUMN device TEXT');
    // 5: 落ちた理由の分類（reason）を足した（#985）。前の行は空のまま（読むときに証拠から分類する）
    if (!columns.some((c) => c.name === 'reason')) this.db.exec('ALTER TABLE records ADD COLUMN reason TEXT');
    // 6: 節の前提を見た数（needs、JSON）を足した（#986）。前の行は空のまま
    if (!columns.some((c) => c.name === 'needs')) this.db.exec('ALTER TABLE records ADD COLUMN needs TEXT');
    // 7: 結果の保存先へ送る控え（result_sends）を足した（#574）。表は DDL の IF NOT EXISTS で作られる
    if (v && Number(v.value) < 4) this.db.exec(`UPDATE verdicts SET check_id = '${LEGACY_CHECK_PREFIX}' || check_id WHERE check_id NOT LIKE '${LEGACY_CHECK_PREFIX}%'`);
    this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('schema', String(SCHEMA_VERSION));
  }

  static open(userDataDir: string): RecordStore {
    return new RecordStore(path.join(userDataDir, RECORD_DB_FILE));
  }

  close(): void {
    this.db.close();
  }

  /** 実行を 1 件書く（始まったとき）。同じ project + runId があれば何もしない。 */
  insertRun(run: Omit<Run, 'id'> & { id?: string }): Run {
    const { id, ...rest } = run;
    const full = Run.parse({ ...rest, id: id ?? crypto.randomUUID() });
    this.db
      .prepare(
        `INSERT OR IGNORE INTO runs (id, project, run_id, label, trigger, actor_kind, actor_id, actor_name,
          host_kind, host_id, host_label, def_commit, def_branch, def_dirty, env_base_url, env_label,
          started_at, finished_at, cancelled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        full.id,
        full.project,
        full.runId,
        full.label ?? null,
        full.trigger,
        full.actor.kind,
        'id' in full.actor ? full.actor.id : null,
        'name' in full.actor ? (full.actor.name ?? null) : null,
        full.host.kind,
        full.host.id ?? null,
        full.host.label ?? null,
        full.definition.commit ?? null,
        full.definition.branch ?? null,
        full.definition.dirty === undefined ? null : full.definition.dirty ? 1 : 0,
        full.environment.baseUrl,
        full.environment.label ?? null,
        full.startedAt,
        full.finishedAt ?? null,
        full.cancelled ? 1 : 0,
      );
    return full;
  }

  /** 実行の終わりを書く。追記のみの例外: 終了時刻と中止フラグは「同じ実行の完結」なので更新してよい。 */
  finishRun(id: string, finishedAt: string, cancelled: boolean): void {
    this.db.prepare('UPDATE runs SET finished_at = ?, cancelled = ? WHERE id = ?').run(finishedAt, cancelled ? 1 : 0, id);
  }

  /** 人が実行に名前を付ける（任意）。 */
  labelRun(id: string, label: string | null): void {
    this.db.prepare('UPDATE runs SET label = ? WHERE id = ?').run(label?.trim() || null, id);
  }

  /** 記録を 1 件書く。actor / host は実行のものを引き継ぐ。 */
  insertRecord(run: Run, input: RecordInput): Record & { evidence: Evidence[] } {
    const rec = Record.parse({
      id: crypto.randomUUID(),
      project: run.project,
      run: run.id,
      test: input.test,
      testTitle: input.testTitle,
      ...(input.as ? { as: input.as } : {}),
      ...(input.device ? { device: input.device } : {}),
      actor: run.actor,
      host: run.host,
      startedAt: input.startedAt,
      ...(input.finishedAt ? { finishedAt: input.finishedAt } : {}),
      status: input.status,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.needs ? { needs: input.needs } : {}),
      ...(input.note ? { note: input.note } : {}),
    });
    const evidence: Evidence[] = [];
    const tx = this.db.prepare('BEGIN');
    tx.run();
    try {
      this.db
        .prepare(
          `INSERT INTO records (id, project, run, test, test_title, as_account, device, actor_kind, actor_id, actor_name,
            host_kind, host_id, host_label, started_at, finished_at, status, reason, needs, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          rec.id,
          rec.project,
          rec.run,
          rec.test,
          rec.testTitle,
          rec.as ?? null,
          rec.device ?? null,
          rec.actor.kind,
          'id' in rec.actor ? rec.actor.id : null,
          'name' in rec.actor ? (rec.actor.name ?? null) : null,
          rec.host.kind,
          rec.host.id ?? null,
          rec.host.label ?? null,
          rec.startedAt,
          rec.finishedAt ?? null,
          rec.status,
          rec.reason ?? null,
          rec.needs ? JSON.stringify(rec.needs) : null,
          rec.note ?? null,
        );
      const ins = this.db.prepare(
        'INSERT INTO evidence (id, record, kind, location, path, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const e of input.evidence ?? []) {
        const ev = Evidence.parse({ id: crypto.randomUUID(), record: rec.id, ...e });
        ins.run(ev.id, ev.record, ev.kind, ev.location, ev.path, ev.bytes, ev.sha256 ?? null, ev.createdAt);
        evidence.push(ev);
      }
      this.db.prepare('COMMIT').run();
    } catch (e) {
      this.db.prepare('ROLLBACK').run();
      throw e;
    }
    return { ...rec, evidence };
  }

  /** 人が記録に一言を付ける。 */
  noteRecord(id: string, note: string | null): void {
    this.db.prepare('UPDATE records SET note = ? WHERE id = ?').run(note?.trim() || null, id);
  }

  /** 従来の runId で実行を引く（旧 runs/ との突き合わせ）。 */
  findRunByRunId(project: string, runId: string): Run | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE project = ? AND run_id = ?').get(project, runId) as
      | RunRow
      | undefined;
    return row ? runFromRow(row) : null;
  }

  /** プロジェクトの実行を新しい順に。記録と証拠つき。 */
  listRuns(project: string, limit = 500): RunWithRecords[] {
    const runs = (
      this.db
        .prepare('SELECT * FROM runs WHERE project = ? ORDER BY started_at DESC, run_id DESC LIMIT ?')
        .all(project, limit) as RunRow[]
    ).map(runFromRow);
    return this.withRecords(runs);
  }

  private withRecords(runs: Run[]): RunWithRecords[] {
    if (runs.length === 0) return [];
    const recStmt = this.db.prepare('SELECT * FROM records WHERE run = ? ORDER BY started_at ASC');
    const evStmt = this.db.prepare('SELECT * FROM evidence WHERE record = ? ORDER BY created_at ASC');
    return runs.map((run) => ({
      ...run,
      records: (recStmt.all(run.id) as RecordRow[]).map((r) => ({
        ...recordFromRow(r),
        evidence: (evStmt.all(r.id) as EvidenceRow[]).map(evidenceFromRow),
      })),
    }));
  }

  /** 実行 1 件を、記録の鍵（uuid）で。記録と証拠つき */
  getRun(id: string): RunWithRecords | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined;
    return row ? this.withRecords([runFromRow(row)])[0]! : null;
  }

  // ---- 結果の保存先へ送る控え（result-send.ts） ----

  /** 送る分として控える。place は実行が終わったときの保存先、payload は伏せ字の済んだ中身 */
  queueSend(s: { run: string; project: string; place: ResultPlace; payload: string }): void {
    this.db
      .prepare('INSERT OR IGNORE INTO result_sends (run, project, place, payload, queued_at) VALUES (?, ?, ?, ?, ?)')
      .run(s.run, s.project, placeKey(s.place), s.payload, new Date().toISOString());
  }

  /** その保存先へまだ送れていない分（古い順）。別の保存先のときに控えた分は入らない */
  unsent(project: string, place: ResultPlace): Array<{ run: string; error?: string }> {
    const rows = this.db
      .prepare('SELECT run, error FROM result_sends WHERE project = ? AND place = ? AND sent_at IS NULL ORDER BY queued_at, rowid')
      .all(project, placeKey(place)) as Array<{ run: string; error: string | null }>;
    return rows.map((r) => ({ run: r.run, ...(r.error ? { error: r.error } : {}) }));
  }

  sendPayload(run: string): string | null {
    return (this.db.prepare('SELECT payload FROM result_sends WHERE run = ?').get(run) as { payload: string | null } | undefined)?.payload ?? null;
  }

  /** この実行を送る番を取る。ほかのプロセス（アプリと CLI）が送っている最中・もう送ったなら false */
  claimSend(run: string, now = Date.now()): boolean {
    const row = this.db.prepare('SELECT claim FROM result_sends WHERE run = ? AND sent_at IS NULL').get(run) as { claim: string | null } | undefined;
    if (!row || (row.claim && claimAlive(row.claim, now))) return false;
    return Number(this.db.prepare('UPDATE result_sends SET claim = ? WHERE run = ? AND sent_at IS NULL AND claim IS ?').run(`${process.pid}:${now}`, run, row.claim).changes) === 1;
  }

  /** 番を返す。送り終えたら中身は捨てる */
  endSend(run: string, r: { sent?: boolean; error?: string }): void {
    this.db.prepare('UPDATE result_sends SET claim = NULL, sent_at = ?, error = ?, payload = CASE WHEN ? THEN NULL ELSE payload END WHERE run = ?').run(r.sent ? new Date().toISOString() : null, r.error ?? null, r.sent ? 1 : 0, run);
  }

  /** プロジェクトの記録を新しい順に（表・最新結果の導出用）。 */
  listRecords(project: string, opts: { test?: string; limit?: number } = {}): Record[] {
    const rows = opts.test
      ? (this.db
          .prepare('SELECT * FROM records WHERE project = ? AND test = ? ORDER BY started_at DESC LIMIT ?')
          .all(project, opts.test, opts.limit ?? 1000) as RecordRow[])
      : (this.db
          .prepare('SELECT * FROM records WHERE project = ? ORDER BY started_at DESC LIMIT ?')
          .all(project, opts.limit ?? 5000) as RecordRow[]);
    return rows.map(recordFromRow);
  }

  /**
   * 期間（since 以降に始まった実行）の記録を新しい順に。従来の runId つき（証拠の所在を引くため）。
   * trigger を渡せば、そのきっかけの実行だけ（毎朝の定期実行 = schedule だけ、など）。
   */
  listRecordsSince(project: string, since: string, trigger?: RunTrigger): Array<Record & { runId: string }> {
    const rows = this.db
      .prepare(
        `SELECT r.*, u.run_id AS run_run_id FROM records r JOIN runs u ON u.id = r.run
         WHERE r.project = ? AND u.started_at >= ? AND (? IS NULL OR u.trigger = ?) ORDER BY r.started_at DESC`,
      )
      .all(project, since, trigger ?? null, trigger ?? null) as Array<RecordRow & { run_run_id: string }>;
    return rows.map((r) => ({ ...recordFromRow(r), runId: r.run_run_id }));
  }

  /** 証拠の合計容量（保持ポリシーがフォルダを測る代わりに DB を足し算する）。 */
  evidenceBytes(project: string): { bytes: number; runs: number } {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(e.bytes), 0) AS bytes, COUNT(DISTINCT r.run) AS runs
         FROM evidence e JOIN records r ON r.id = e.record WHERE r.project = ?`,
      )
      .get(project) as { bytes: number; runs: number };
    return { bytes: Number(row.bytes), runs: Number(row.runs) };
  }

  /** 証拠の実体を消したら行も消す（記録は残す）。 */
  deleteEvidenceOfRun(runUuid: string): void {
    this.db
      .prepare('DELETE FROM evidence WHERE record IN (SELECT id FROM records WHERE run = ?)')
      .run(runUuid);
  }

  /** 従来の runId で証拠行を消す（保持ポリシーがフォルダを消した後に呼ぶ）。 */
  deleteEvidenceOfRunIds(project: string, runIds: readonly string[]): void {
    const stmt = this.db.prepare(
      `DELETE FROM evidence WHERE record IN (
         SELECT r.id FROM records r JOIN runs u ON u.id = r.run WHERE u.project = ? AND u.run_id = ?)`,
    );
    for (const runId of runIds) stmt.run(project, runId);
  }

  /**
   * 旧 runs/ から取り込んだ証拠（location = project、path = runs/…）を、実体を userData へ
   * 移した後に付け替える。path の先頭 "runs/" を prefix に差し替える。
   */
  relocateEvidence(runUuid: string, where: { location: Evidence['location']; prefix: string }): number {
    const r = this.db
      .prepare(
        `UPDATE evidence SET location = ?, path = ? || substr(path, length('runs/') + 1)
         WHERE location = 'project' AND path LIKE 'runs/%'
           AND record IN (SELECT id FROM records WHERE run = ?)`,
      )
      .run(where.location, `${where.prefix}/`, runUuid);
    return Number(r.changes);
  }

  /**
   * 画面の実行履歴が読む形（従来の manifest ＋ 誰が・どこで・どの定義で）。新しい順。
   * skipped（走らせなかった）は従来の manifest に載っていなかったので cases にも入れない。
   */
  listRunViews(project: string, limit = 500): RunView[] {
    return this.listRuns(project, limit).map((run) => ({
      id: run.id,
      runId: run.runId,
      startedAt: run.startedAt,
      ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
      baseUrl: run.environment.baseUrl,
      trigger: run.trigger,
      ...(run.label ? { label: run.label } : {}),
      by: actorLabel(run.actor, run.host),
      ...(run.host.label ? { where: run.host.label } : {}),
      hostKind: run.host.kind,
      ...(run.definition.commit ? { commit: run.definition.commit } : {}),
      ...(run.definition.branch ? { branch: run.definition.branch } : {}),
      ...(run.definition.dirty !== undefined ? { dirty: run.definition.dirty } : {}),
      cases: run.records
        .filter((r) => r.status !== 'skipped')
        .map((r) => ({
          // 画面の結果・実行状態の鍵は実行の 1 件（テスト × 端末）。結果の置き場もこの名前
          caseId: runItemKey(r.test, r.device),
          status: r.status === 'passed' ? ('passed' as const) : ('failed' as const),
          ...(r.status === 'cancelled' ? { cancelled: true } : {}),
          ...(r.as ? { as: r.as } : {}),
          hasEvidence: r.evidence.length > 0,
        })),
    }));
  }

  /** サインインしたとき、この PC の local id をユーザーに紐づける。 */
  linkIdentity(localId: string, userId: string, at = new Date().toISOString()): void {
    this.db
      .prepare('INSERT OR REPLACE INTO identities (local_id, user_id, linked_at) VALUES (?, ?, ?)')
      .run(localId, userId, at);
  }

  linkedUser(localId: string): string | null {
    const row = this.db.prepare('SELECT user_id FROM identities WHERE local_id = ?').get(localId) as
      | { user_id: string }
      | undefined;
    return row?.user_id ?? null;
  }

  /**
   * 旧 runs/<runId>/manifest.json を記録に取り込む。actor / host は「不明」、trigger は import。
   * 取り込み済み（同じ project + runId）なら飛ばす。戻り値は取り込んだ件数。
   */
  importLegacyRun(project: string, input: LegacyRunInput): boolean {
    const m = input.manifest;
    if (this.findRunByRunId(project, m.runId)) return false;
    const run = this.insertRun({
      project,
      runId: m.runId,
      trigger: 'import',
      actor: { kind: 'unknown' },
      host: { kind: 'unknown' },
      definition: {},
      environment: { baseUrl: m.baseUrl },
      startedAt: m.startedAt,
      ...(m.finishedAt ? { finishedAt: m.finishedAt } : {}),
      ...(m.cases.some((c) => c.cancelled) ? { cancelled: true } : {}),
    });
    for (const c of m.cases) {
      const found = input.results.find((r) => r.caseId === c.caseId);
      const res = found?.result ?? null;
      const status: RecordStatus = c.cancelled ? 'cancelled' : c.status;
      const { test, device } = parseRunItemKey(c.caseId);
      const reason = classifyFailure(res, status);
      const needs = needsCounts(res);
      this.insertRecord(run, {
        test,
        ...(device ? { device } : {}),
        testTitle: res?.title ?? test,
        startedAt: res?.startedAt ?? m.startedAt,
        ...(res?.finishedAt ? { finishedAt: res.finishedAt } : {}),
        status,
        ...(reason ? { reason } : {}),
        ...(needs ? { needs } : {}),
        evidence: found?.dir ? evidenceOfCaseDir(found.dir, m.runId, c.caseId, res) : [],
      });
    }
    return true;
  }
}

/**
 * runs/<runId>/<caseId>/ の中身を証拠の行にする。無いファイルは入れない。
 * 実行直後（run-controller / CLI）と旧 runs/ の取り込みの両方で使う。
 */
export function evidenceOfCaseDir(
  dir: string,
  runId: string,
  caseId: string,
  res: CaseResult | null,
  /** 行に書く置き場。既定は従来の project/runs（旧 runs/ の取り込み用）。 */
  where: { location: Evidence['location']; prefix: string } = { location: 'project', prefix: 'runs' },
): Array<Omit<Evidence, 'id' | 'record'>> {
  const out: Array<Omit<Evidence, 'id' | 'record'>> = [];
  const add = (kind: Evidence['kind'], name: string) => {
    const p = path.join(dir, name);
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) return;
      out.push({
        kind,
        location: where.location,
        path: [where.prefix, runId, caseId, name.split(path.sep).join('/')].join('/'),
        bytes: st.size,
        createdAt: st.mtime.toISOString(),
      });
    } catch {
      /* 無い */
    }
  };
  add('video', res?.video ? path.basename(res.video) : 'video.webm');
  add('trace', res?.trace ? path.basename(res.trace) : 'trace.zip');
  add('steps', 'steps.jsonl');
  add('result', 'result.json');
  try {
    for (const f of fs.readdirSync(path.join(dir, 'steps'))) {
      if (/\.(png|jpg)$/.test(f)) add('screenshot', path.join('steps', f));
    }
  } catch {
    /* steps/ が無い */
  }
  try {
    for (const f of fs.readdirSync(path.join(dir, 'downloads'))) add('download', path.join('downloads', f));
  } catch {
    /* ダウンロードしていない */
  }
  return out;
}

/** 旧 runs/ の読み口（Project のうち必要なものだけ）。 */
export type LegacyRunsSource = {
  listRuns(): RunManifest[];
  readCaseResult(runId: string, caseId: string): CaseResult | null;
  caseResultDir(runId: string, caseId: string): string;
};

/**
 * プロジェクトの旧 runs/ を全部取り込む。取り込み済みは飛ばすので、何度呼んでもよい。
 * 戻り値は今回新しく取り込んだ件数。
 */
export function importLegacyRuns(store: RecordStore, project: string, source: LegacyRunsSource): number {
  let imported = 0;
  for (const manifest of source.listRuns()) {
    if (store.findRunByRunId(project, manifest.runId)) continue;
    const results = manifest.cases.map((c) => {
      const dir = source.caseResultDir(manifest.runId, c.caseId);
      return {
        caseId: c.caseId,
        result: source.readCaseResult(manifest.runId, c.caseId),
        dir: fs.existsSync(dir) ? dir : null,
      };
    });
    if (store.importLegacyRun(project, { manifest, results })) imported += 1;
  }
  return imported;
}

/** 実行履歴の 1 行（従来の manifest 形に 誰が・どこで・どの定義で を足したもの）。 */
export type RunView = {
  id: string;
  runId: string;
  startedAt: string;
  finishedAt?: string;
  baseUrl: string;
  trigger: string;
  label?: string;
  /** 誰が（名前。無ければ PC の名前、取り込み分は「不明」）。 */
  by: string;
  /** どこで（PC の名前）。 */
  where?: string;
  hostKind: string;
  commit?: string;
  branch?: string;
  dirty?: boolean;
  cases: Array<{ caseId: string; status: 'passed' | 'failed'; cancelled?: boolean; as?: string; hasEvidence: boolean }>;
};

/**
 * 旧 runs/（プロジェクトの中）を記録 DB と userData の証拠置き場へ移す。
 *   1. 記録に取り込む（済みは飛ばす）
 *   2. runs/<runId>/ を evidenceDir/<runId>/ へ移す（別ボリュームならコピーして消す）
 *   3. 証拠行の置き場を userData に付け替える
 *   4. 空になった runs/ を消す
 * 何度呼んでも安全。戻り値は今回移した実行の数。
 */
export function migrateLegacyRuns(
  store: RecordStore,
  project: string,
  legacy: LegacyRunsSource & { legacyRunsDir: string },
  evidenceDir: string,
  where: { location: Evidence['location']; prefix: string },
): { imported: number; moved: number } {
  const imported = importLegacyRuns(store, project, legacy);
  let moved = 0;
  if (!fs.existsSync(legacy.legacyRunsDir)) return { imported, moved };
  for (const runId of fs.readdirSync(legacy.legacyRunsDir)) {
    const from = path.join(legacy.legacyRunsDir, runId);
    try {
      if (!fs.statSync(from).isDirectory()) continue;
    } catch {
      continue;
    }
    const to = path.join(evidenceDir, runId);
    try {
      fs.mkdirSync(evidenceDir, { recursive: true });
      if (fs.existsSync(to)) {
        // 同じ runId が両方にある（移行の途中で落ちた）。userData 側を正として旧側を消す
        fs.rmSync(from, { recursive: true, force: true });
      } else {
        moveDir(from, to);
      }
      const run = store.findRunByRunId(project, runId);
      if (run) store.relocateEvidence(run.id, where);
      moved += 1;
    } catch {
      /* 移せないものは次回に回す（ロックされたファイルなど） */
    }
  }
  try {
    if (fs.readdirSync(legacy.legacyRunsDir).length === 0) fs.rmdirSync(legacy.legacyRunsDir);
  } catch {
    /* 残っていても害はない */
  }
  return { imported, moved };
}

function moveDir(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

