/**
 * 実行記録のデータモデル（設計書「実行記録のデータモデル」）。
 *
 * 「誰が・どこで・いつ・どの定義で・どの環境に・どうだった」を、実行のたびに残す。
 *
 *   実行（Run）    = 「ぜんぶ実行」1 回。きっかけ・誰が・どこで・どの commit の定義で・どの環境に
 *   記録（Record） = 表のセル。あるテストを、ある実行で、誰として操作して、どうだったか
 *   証拠（Evidence）= 録画・trace・スクショ・steps.jsonl。実体はファイルのまま、ここは所在と容量
 *
 * 実行にラウンド（第何回）は保存しない。時刻・actor・host・definition・environment があれば、
 * 絞り込みと並べ方で同じ表が出る。
 * 記録は追記のみ（消さない・書き換えない）。後でチームと同期するときに衝突しないため。
 * 結果は成功 / 失敗のまま。失敗の意味（製品か、テストか）は利用者が考えることで、echo は言い換えない。
 * 人の判定（済・未・修正…）は持たない（2026-11-09 検証表をやめた。表は各自のエクセルで管理する）。
 */
import { t, tc } from './i18n';
import { z } from 'zod';
import { DEVICE_IDS, runItemKey } from './device';
import { FAILURE_REASONS } from './failure-reasons';

/** 誰が。サインイン前は local（この PC で作った id ＋ 設定の「あなたの名前」）、後は user。 */
export const Actor = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local'), id: z.string().min(1), name: z.string().optional() }),
  z.object({ kind: z.literal('user'), id: z.string().min(1), name: z.string().optional() }),
  /** 時刻のきっかけなど、人が始めていないもの。 */
  z.object({ kind: z.literal('system') }),
  /** 旧 runs/ から取り込んだもの。誰が回したか分からない。 */
  z.object({ kind: z.literal('unknown') }),
]);
export type Actor = z.infer<typeof Actor>;

/** どこで。id はインストールごとのランダム値、label は人が付ける（既定はホスト名）。 */
export const Host = z.object({
  kind: z.enum(['desktop', 'cli', 'server', 'unknown']),
  id: z.string().optional(),
  label: z.string().optional(),
});
export type Host = z.infer<typeof Host>;

/** どの定義で。cases/ を含むリポジトリの git の状態。git 管理外なら全部空。 */
export const Definition = z.object({
  commit: z.string().optional(),
  branch: z.string().optional(),
  /** プロジェクトのフォルダに未コミットの変更があった。 */
  dirty: z.boolean().optional(),
});
export type Definition = z.infer<typeof Definition>;

/** どの環境に。label はブランチごとの上書きや環境名（kk-app-sbkk など）が入る予定。 */
export const Environment = z.object({
  baseUrl: z.string(),
  label: z.string().optional(),
});
export type Environment = z.infer<typeof Environment>;

/** 実行のきっかけ。schedule / webhook はサーバー実行で入る。 */
export const RunTrigger = z.enum(['manual', 'cli', 'schedule', 'webhook', 'import']);
export type RunTrigger = z.infer<typeof RunTrigger>;

export const Run = z.object({
  /** 記録の鍵（uuid）。 */
  id: z.string().min(1),
  /** プロジェクトの鍵（branches.ts の sessionKeys().key と同じ。worktree を跨いで同じ値）。 */
  project: z.string().min(1),
  /** 従来の runId（時刻文字列）。runs/<runId>/ の所在と表示に使う。 */
  runId: z.string().min(1),
  /** 人が付ける名前（任意。「リリース前チェック」など）。 */
  label: z.string().optional(),
  trigger: RunTrigger,
  actor: Actor,
  host: Host,
  definition: Definition,
  environment: Environment,
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  cancelled: z.boolean().optional(),
});
export type Run = z.infer<typeof Run>;

/** 記録の結果。skipped = ログインしなかった等で走らせなかった。 */
export const RecordStatus = z.enum(['passed', 'failed', 'cancelled', 'skipped']);
export type RecordStatus = z.infer<typeof RecordStatus>;

export const Record = z.object({
  id: z.string().min(1),
  project: z.string().min(1),
  run: z.string().min(1),
  /** テスト（cases/ のノード）の id。 */
  test: z.string().min(1),
  /** その時点のタイトル。後でノードが改名・削除されても記録単体で読めるように写す。 */
  testTitle: z.string(),
  /** 誰として対象を操作したか（project.yaml の accounts の id）。 */
  as: z.string().optional(),
  /** どの端末で走らせたか（pc か端末の名前）。無ければ PC か、端末に依らないテスト */
  device: z.enum(DEVICE_IDS).optional(),
  actor: Actor,
  host: Host,
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  status: RecordStatus,
  /** 落ちた理由の機械的な分類（failure-reasons.ts）。書くときに result.json から決める。#985 より前の記録には無い */
  reason: z.enum(FAILURE_REASONS).optional(),
  /**
   * 節の前提（始まる前に居るはずの画面）を見た数（#986）。checked = 目印を見た節、missed = 目印が欠けていた節
   *（ログイン画面だったものは除く）、missedPassed = 欠けていたのに節は通った（目印の選び違いの見込み）。見た節が無ければ無い
   */
  needs: z.object({ checked: z.number().int().nonnegative(), missed: z.number().int().nonnegative(), missedPassed: z.number().int().nonnegative() }).optional(),
  /** 人が後から書く一言。 */
  note: z.string().optional(),
});
export type Record = z.infer<typeof Record>;

export const EvidenceKind = z.enum(['video', 'trace', 'screenshot', 'steps', 'result', 'download']);
export type EvidenceKind = z.infer<typeof EvidenceKind>;

export const Evidence = z.object({
  id: z.string().min(1),
  record: z.string().min(1),
  kind: EvidenceKind,
  /** path の起点。project = プロジェクトの runs/ 配下（従来）、userData = アプリ設定領域（移行後）。 */
  location: z.enum(['project', 'userData']),
  /** 起点からの相対パス（区切りは / ）。 */
  path: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().optional(),
  createdAt: z.string(),
});
export type Evidence = z.infer<typeof Evidence>;

/** 記録の 1 件を、同じ実行の中でまとめて書くときの入力。 */
export type RecordInput = Omit<Record, 'id' | 'project' | 'run' | 'actor' | 'host'> & {
  evidence?: Array<Omit<Evidence, 'id' | 'record'>>;
};

/** 画面の語彙（設計書 1 の 7 状態のうち、終わった後に残るもの）。 */
export const RECORD_STATUS_LABEL: { [K in RecordStatus]: string } = {
  passed: t('成功'),
  failed: t('失敗'),
  cancelled: tc('status', '中止'),
  skipped: t('未実行'),
};

/** 表示用: 誰が。名前が無ければ場所で代用する（「この PC」など）。 */
export function actorLabel(actor: Actor, host?: Host): string {
  switch (actor.kind) {
    case 'local':
      return actor.name?.trim() || host?.label?.trim() || t('この PC');
    case 'user':
      return actor.name?.trim() || actor.id;
    case 'system':
      return t('自動');
    case 'unknown':
      return t('不明');
  }
}

/**
 * テスト × 端末ごとの最新の結果（記録の配列から。鍵は runItemKey）。runs.ts の latestStatusByCase と同じ役割で、
 * 入力が manifest ではなく記録になったもの。records は新しい順に渡す。
 */
export function latestStatusByTest(
  records: readonly Record[],
): Map<string, { status: RecordStatus; run: string; recordId: string }> {
  const m = new Map<string, { status: RecordStatus; run: string; recordId: string }>();
  for (const r of records) {
    const key = runItemKey(r.test, r.device);
    if (!m.has(key)) m.set(key, { status: r.status, run: r.run, recordId: r.id });
  }
  return m;
}
