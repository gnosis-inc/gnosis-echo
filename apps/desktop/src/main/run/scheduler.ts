import { hasAllTags, nextCronTime, normalizeTag, parseCron, tagRule } from '@gnosis-echo/core';
import { t } from '../i18n.ts';

/**
 * アプリ内の時刻のきっかけ 1 件。この PC の設定（settings.json）に持ち、プロジェクトには入れない
 * （git に入れるとメンバー全員の PC で同じ時刻に走るため）。サーバー実行の定期とは別物。
 * 対象は「ぜんぶ / テストの id / タグ」のどれか 1 つ（tests と tags を両方は持たない）
 */
export type Schedule = {
  id: string;
  /** プロジェクトの鍵（projectKeyOf。worktree を跨いで同じ）。開いているプロジェクトの鍵と合うものだけ走る */
  project: string;
  /** 分 時 日 月 曜日（この PC の時間帯） */
  cron: string;
  /** 走らせるテストの id。無い・空ならぜんぶ実行（tags があればそちら） */
  tests?: string[];
  /** 走らせるテストのタグ。全部のタグを持つテストが対象（AND）。形は core の normalizeTag で整えたもの */
  tags?: string[];
  /**
   * タグで選ぶとき、人が確かめて入れたテストの id。タグに合っていてもここに無いテストは「保留」で走らせない
   * （git pull で来た・タグが付け替えられたテストが、人の目を通らずに無人で走らないように）
   */
  known?: string[];
  enabled: boolean;
  /** この時刻より後に来る回を数える（作った・書き換えた・走らせた時刻。ISO） */
  since: string;
  /** 最後に走らせた時刻（ISO） */
  lastFiredAt?: string;
  /** 最後に来た回に実際に起きたこと（画面の行に出す） */
  last?: ScheduleOutcome;
};

/**
 * 時刻のきっかけの 1 回に実際に起きたこと。決まった説明文ではなく、起きたことだけを持つ
 * （「3:00 の回を 9:10 に」「3 回分を 1 回」「空くのを待った」「0 件で始められなかった」「成功 3・失敗 1」）
 */
export type ScheduleOutcome = {
  /** 来ていた時刻（ISO）。溜まっていれば最初の回 */
  due: string;
  /** 実際に走らせた（走らせようとした）時刻（ISO） */
  at: string;
  /** since から at までに来ていた回の数（1000 で打ち切り）。2 以上は、閉じていた・寝ていた間の分をまとめて 1 回にした */
  times: number;
  /** 実行中・AI の最中などで、空くのを待ってから走らせた */
  waited?: boolean;
  /** 始められなかった理由（対象が 0 件など）。無ければ始めた */
  error?: string;
  /** 走った結果。終わったときに main が書く（途中で echo が終われば無いまま） */
  result?: { runId: string; passed: number; failed: number; skipped: number; cancelled: boolean; finishedAt: string };
};

/** 対象の選び方 */
export type ScheduleBy = 'all' | 'tests' | 'tags';

export function scheduleBy(s: Pick<Schedule, 'tests' | 'tags'>): ScheduleBy {
  if (s.tags?.length) return 'tags';
  if (s.tests?.length) return 'tests';
  return 'all';
}

/** 対象を決めるのに要るテストの情報。tags は core の tagsOf で整えたもの */
/** task = タスクの節がある（「ぜんぶ」では走らない。id かタグで選べば走る） */
export type ScheduleTest = { id: string; title: string; tags: string[]; task?: boolean };

/** 対象を決めた結果。run = 走らせる id、held = タグに合うが人が確かめていないテスト、error = 走らせられない理由 */
export type ScheduleTarget = { by: ScheduleBy; run: string[]; held: Array<{ id: string; title: string }>; error?: string };

/** 時刻のきっかけに保存するタグを整える（core の normalizeTag。空白だけは捨て、形に合わないものは断る・重複は 1 つ） */
export function scheduleTags(raw: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const r of raw) {
    const text = String(r ?? '').trim();
    if (!text) continue;
    const tag = normalizeTag(text);
    if (tag === null) throw new Error(t('タグ「{tag}」は形に合いません（{rule}）', { tag: text, rule: tagRule() }));
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

/** 全部のタグを持つテスト（core の hasAllTags。app run --tag・画面の「タグで実行」と同じ選び方）。タグが空なら無し */
export function testsWithTags<T extends ScheduleTest>(tests: readonly T[], tags: readonly string[]): T[] {
  if (tags.length === 0) return [];
  return tests.filter((x) => hasAllTags(x.tags, tags));
}

/**
 * 時刻のきっかけの対象を、いまあるテストから決める。
 * - ぜんぶ: いまあるテスト全部。ただしタスクの節のあるものは除く（選んだときだけ）
 * - id: 指定のうち、いまもあるもの。1 つも無ければエラー
 * - タグ: 合うテストのうち known にあるもの。合うものが無い・全部保留ならエラー（黙って「ぜんぶ」や成功に化けさせない）
 */
export function resolveTarget(s: Pick<Schedule, 'tests' | 'tags' | 'known'>, tests: readonly ScheduleTest[]): ScheduleTarget {
  const by = scheduleBy(s);
  if (s.tests?.length && s.tags?.length) return { by, run: [], held: [], error: t('テストの id とタグは同時に指定できません。どちらか一方にしてください') };
  if (by === 'all') {
    const run = tests.filter((x) => !x.task).map((x) => x.id);
    return { by, run, held: [], ...(run.length === 0 ? { error: t('実行できるテストがありません') } : {}) };
  }
  if (by === 'tests') {
    const known = new Set(tests.map((x) => x.id));
    const run = (s.tests ?? []).filter((id) => known.has(id));
    return { by, run, held: [], ...(run.length === 0 ? { error: t('指定したテストがもうありません') } : {}) };
  }
  const tags = s.tags ?? [];
  const hits = testsWithTags(tests, tags);
  const ok = new Set(s.known ?? []);
  const run = hits.filter((x) => ok.has(x.id)).map((x) => x.id);
  const held = hits.filter((x) => !ok.has(x.id)).map((x) => ({ id: x.id, title: x.title }));
  let error: string | undefined;
  if (hits.length === 0) error = t('タグ「{tags}」に合うテストがありません', { tags: tags.join(t('」「')) });
  else if (run.length === 0) error = t('保留 {n} 件だけで、走るテストがありません', { n: held.length });
  return { by, run, held, ...(error ? { error } : {}) };
}

/**
 * 対象の保存。省略は維持、空の指定はぜんぶ。known には画面に出した id だけを入れ（保存のときに数え直さない）、
 * 制御口（CLI・会話の AI）からは入れない。タグを変えずに入/切・時刻だけを直したときは、今の known のうち合うものを残す
 */
export function scheduleSelection(
  input: { tests?: string[]; tags?: string[]; known?: string[] },
  prev: Pick<Schedule, 'tests' | 'tags' | 'known'> | undefined,
  tests: readonly ScheduleTest[],
  from: 'screen' | 'control',
): Partial<Schedule> {
  const ids = Array.isArray(input.tests) ? input.tests.map(String).filter(Boolean) : undefined;
  const tags = Array.isArray(input.tags) ? scheduleTags(input.tags) : undefined;
  if (Array.isArray(input.tags) && input.tags.length > 0 && !tags?.length) throw new Error(t('タグを指定してください'));
  if (ids?.length && tags?.length) throw new Error(t('テストの id とタグは同時に指定できません。どちらか一方にしてください'));
  if (tags?.length) {
    const hits = new Set(testsWithTags(tests, tags).map((x) => x.id));
    const shown = from === 'screen' && Array.isArray(input.known) ? input.known.map(String).filter((id) => hits.has(id)) : [];
    const same = prev && scheduleBy(prev) === 'tags' && (prev.tags ?? []).join(' ') === tags.join(' ');
    const known = same && !Array.isArray(input.known) ? (prev.known ?? []).filter((id) => hits.has(id)) : [...new Set(shown)];
    return { tags, tests: undefined, known };
  }
  if (ids?.length) return { tests: ids, tags: undefined, known: undefined };
  if (ids || tags) return { tests: undefined, tags: undefined, known: undefined };
  return {};
}

/** 旧版は tags を知らず tests が無い予定をぜんぶ実行する。タグ指定は旧版が読まない欄（tagSchedules）に保存する */
export function scheduleStorage(list: Schedule[]): { schedules: Schedule[]; tagSchedules: Schedule[] } {
  return { schedules: list.filter((s) => !s.tags?.length), tagSchedules: list.filter((s) => s.tags?.length) };
}

export type SchedulerDeps = {
  list: () => Schedule[];
  save: (id: string, patch: Partial<Schedule>) => void;
  /** 開いているプロジェクトの鍵。開いていなければ null */
  projectKey: () => string | null;
  /** 実行・AI・ログイン待ちのどれかで、いま始められない */
  busy: () => boolean;
  /** 走らせる。始められなければ throw / reject */
  start: (s: Schedule) => void | Promise<void>;
  log: (message: string) => void;
  now?: () => Date;
};

/** 時計を見る間隔。cron の最小単位（1 分）より細かく */
const TICK_MS = 20_000;

/**
 * 時刻のきっかけの時計。時刻が来た回を走らせる。
 * - echo を閉じていた・スリープしていた・別のプロジェクトを開いていた間に来た回は、次に見たとき 1 回だけ走らせる
 * - 実行中などで始められなければ、空くまで待って走らせる（飛ばさない）。一度に 1 件
 */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly deps: SchedulerDeps;
  /** 時刻が来ていたのに、実行中などで始められずに待っている時刻のきっかけの id（起きたことに「待った」と残す） */
  private readonly held = new Set<string>();

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
  }

  startTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 時刻が来た回を 1 件走らせる。走らせたらその id */
  tick(): string | null {
    const key = this.deps.projectKey();
    if (!key) return null;
    const now = (this.deps.now ?? (() => new Date()))();
    for (const s of this.deps.list()) {
      if (s.project !== key || !s.enabled) continue;
      const due = dueTimes(s, now);
      if (!due) continue;
      if (this.deps.busy()) {
        this.held.add(s.id);
        return null;
      }
      const at = now.toISOString();
      const last: ScheduleOutcome = { due: due.first.toISOString(), at, times: due.count, ...(this.held.has(s.id) ? { waited: true } : {}) };
      this.held.delete(s.id);
      this.deps.save(s.id, { since: at, lastFiredAt: at, last });
      const failed = (e: unknown) => {
        // 設定の読み取り等の例外には手元のパスが含まれるので、保存前に取り除く
        const error = scheduleError(e);
        const current = this.deps.list().find((x) => x.id === s.id);
        if (current?.last?.at === at) this.deps.save(s.id, { last: { ...last, error } });
        this.deps.log(t('時刻のきっかけを始められませんでした: {error}', { error }));
      };
      try {
        const started = this.deps.start(s);
        if (started) void started.catch(failed);
      } catch (e) {
        failed(e);
      }
      return s.id;
    }
    return null;
  }
}

/** 数える回数の上限（数時間ごとの時刻のきっかけを何か月も閉じていても、ここで止める） */
const COUNT_CAP = 1000;

/**
 * since より後、now までに来た回。最初の回の時刻と回数（COUNT_CAP で打ち切り）。来ていなければ null
 */
export function dueTimes(s: Schedule, now: Date): { first: Date; count: number } | null {
  try {
    const cron = parseCron(s.cron);
    const first = nextCronTime(cron, new Date(s.since));
    if (first === null || first.getTime() > now.getTime()) return null;
    let count = 1;
    let t = first;
    while (count < COUNT_CAP) {
      const next = nextCronTime(cron, t);
      if (next === null || next.getTime() > now.getTime()) break;
      count += 1;
      t = next;
    }
    return { first, count };
  } catch {
    return null;
  }
}

/** since より後、now までに来た回がある（数えない。次回の表示が毎回呼ぶ） */
export function isDue(s: Schedule, now: Date): boolean {
  try {
    const next = nextCronTime(parseCron(s.cron), new Date(s.since));
    return next !== null && next.getTime() <= now.getTime();
  } catch {
    return false;
  }
}

/** 次に来る時刻（ISO）。無効・書き方が読めない・来ないなら null */
export function nextFireOf(s: Schedule, now: Date = new Date()): string | null {
  if (!s.enabled) return null;
  try {
    const cron = parseCron(s.cron);
    // 来ていて走っていない回（実行が空くのを待っている）は、いまが次回
    if (isDue(s, now)) return now.toISOString();
    return nextCronTime(cron, now)?.toISOString() ?? null;
  } catch {
    return null;
  }
}

/** 詳細がパスを含みうる OS・設定ファイルの例外には、利用者向けの理由だけを残す。 */
function scheduleError(e: unknown): string {
  if (e instanceof SyntaxError || (e instanceof Error && ('code' in e || e.name.startsWith('YAML')))) return t('時刻のきっかけの設定や記録を読み書きできませんでした');
  return e instanceof Error ? e.message : String(e);
}
