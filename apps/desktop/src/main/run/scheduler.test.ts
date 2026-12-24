// `npm test -w @gnosis-echo/desktop`。アプリ内の時刻のきっかけの時計: 来た回だけ・空くまで待つ・溜まった回は 1 回だけ。
// 対象の決め方: ぜんぶ / テストの id / タグ（合うものが無い・全部保留なら走らせずエラー。保留は人が画面で入れるまで走らない）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler, dueTimes, nextFireOf, resolveTarget, scheduleBy, scheduleSelection, scheduleStorage, scheduleTags, testsWithTags, type Schedule, type ScheduleTest } from './scheduler.ts';

const at = (d: number, h: number, mi = 0) => new Date(2026, 9, d, h, mi);

function setup(schedules: Schedule[], opts: { key?: string | null; busy?: boolean; start?: (s: Schedule) => void } = {}) {
  const state = { now: at(26, 8), busy: opts.busy ?? false, started: [] as string[], logs: [] as string[] };
  const s = new Scheduler({
    list: () => schedules,
    save: (id, patch) => Object.assign(schedules.find((x) => x.id === id)!, patch),
    projectKey: () => (opts.key === undefined ? 'p' : opts.key),
    busy: () => state.busy,
    start:
      opts.start ??
      ((x) => {
        if (x.id === 'boom') throw new Error('壊れた');
        state.started.push(x.id);
      }),
    log: (m) => state.logs.push(m),
    now: () => state.now,
  });
  return { s, state };
}

const daily9 = (over: Partial<Schedule> = {}): Schedule => ({
  id: 'a',
  project: 'p',
  cron: '0 9 * * *',
  enabled: true,
  since: at(26, 7).toISOString(),
  ...over,
});

test('時刻が来るまでは走らせず、来たら 1 回だけ走らせる', () => {
  const list = [daily9()];
  const { s, state } = setup(list);
  assert.equal(s.tick(), null);
  state.now = at(26, 9, 0);
  assert.equal(s.tick(), 'a');
  assert.equal(s.tick(), null);
  assert.deepEqual(state.started, ['a']);
  assert.equal(list[0].lastFiredAt, at(26, 9).toISOString());
});

test('閉じていた間に何回も来ていても、走らせるのは 1 回', () => {
  const { s, state } = setup([daily9()]);
  state.now = at(29, 12);
  s.tick();
  s.tick();
  assert.deepEqual(state.started, ['a']);
});

test('実行中なら待って、空いたら走らせる', () => {
  const { s, state } = setup([daily9()], { busy: true });
  state.now = at(26, 9, 1);
  assert.equal(s.tick(), null);
  state.busy = false;
  state.now = at(26, 10);
  assert.equal(s.tick(), 'a');
});

test('別のプロジェクト・切ってあるもの・書き方が読めないものは走らせない', () => {
  const list = [daily9({ id: 'x', project: 'q' }), daily9({ id: 'y', enabled: false }), daily9({ id: 'z', cron: 'bad' })];
  const { s, state } = setup(list);
  state.now = at(27, 9);
  assert.equal(s.tick(), null);
  assert.equal(setup(list, { key: null }).s.tick(), null);
});

test('始められなかったら記録して、同じ回を繰り返さない', () => {
  const list = [daily9({ id: 'boom' })];
  const { s, state } = setup(list);
  state.now = at(26, 9);
  assert.equal(s.tick(), 'boom');
  assert.match(state.logs[0], /壊れた/);
  assert.equal(s.tick(), null);
});

test('次回: 待っている回があればいま、無ければ次の時刻、切ってあれば無し', () => {
  assert.equal(nextFireOf(daily9(), at(26, 8)), at(26, 9).toISOString());
  assert.equal(nextFireOf(daily9(), at(26, 10)), at(26, 10).toISOString());
  assert.equal(nextFireOf(daily9({ since: at(26, 9).toISOString() }), at(26, 10)), at(27, 9).toISOString());
  assert.equal(nextFireOf(daily9({ enabled: false }), at(26, 8)), null);
});

test('起きたことを行に残す: 時刻どおりの 1 回は due と at が同じ分', () => {
  const list = [daily9()];
  const { s, state } = setup(list);
  state.now = at(26, 9, 0);
  s.tick();
  assert.deepEqual(list[0].last, { due: at(26, 9).toISOString(), at: at(26, 9).toISOString(), times: 1 });
});

test('起きたことを行に残す: 閉じていた間の 3 回分は、最初の回の時刻と回数を持って 1 回', () => {
  const list = [daily9()];
  const { s, state } = setup(list);
  state.now = at(28, 12, 10);
  s.tick();
  assert.deepEqual(list[0].last, { due: at(26, 9).toISOString(), at: at(28, 12, 10).toISOString(), times: 3 });
});

test('起きたことを行に残す: 実行中で待ってから走らせたら waited', () => {
  const list = [daily9()];
  const { s, state } = setup(list, { busy: true });
  // 読むたびに取り直す（assert で型が狭まったままにならないように）
  const last = () => list[0].last;
  state.now = at(26, 9, 1);
  s.tick();
  assert.equal(last(), undefined, '待っている間はまだ書かない');
  state.busy = false;
  state.now = at(26, 10);
  s.tick();
  assert.equal(last()?.waited, true);
  assert.equal(last()?.times, 1);
  // 次の回は待たずに走らせたので waited は付かない
  state.now = at(27, 9);
  s.tick();
  assert.equal(last()?.waited, undefined);
});

test('起きたことを行に残す: 始められなかった理由を error に', () => {
  const list = [daily9({ id: 'boom' })];
  const { s, state } = setup(list);
  state.now = at(26, 9);
  s.tick();
  assert.equal(list[0].last?.error, '壊れた');
  assert.equal(list[0].last?.times, 1);
});

test('溜まった回数は 1000 で打ち切る（毎分の cron を何日も閉じていても tick が重くならない）', () => {
  const started = Date.now();
  const due = dueTimes({ id: 'm', project: 'p', cron: '* * * * *', enabled: true, since: at(1, 0).toISOString() }, at(26, 8));
  assert.equal(due?.count, 1000);
  assert.equal(due?.first.toISOString(), at(1, 0, 1).toISOString());
  assert.ok(Date.now() - started < 2000);
  assert.equal(dueTimes(daily9(), at(26, 8)), null);
});

test('非同期の開始失敗も理由を残し、OS の例外に含まれる手元のパスは残さない', async () => {
  const list = [daily9()];
  const logs: string[] = [];
  const scheduler = new Scheduler({
    list: () => list,
    save: (_, patch) => Object.assign(list[0], patch),
    projectKey: () => 'p', busy: () => false, now: () => at(26, 9),
    start: async () => { throw Object.assign(new Error("ENOENT: '/Users/private/project.yaml'"), { code: 'ENOENT' }); },
    log: (message) => logs.push(message),
  });
  scheduler.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(list[0].last?.error ?? '', /読み書きできません/);
  assert.ok(!JSON.stringify([list, logs]).includes('/Users/private'));
  assert.equal(scheduler.tick(), null);
});

// ---- 対象の決め方 ----

// tags は core の tagsOf で整えた後の形（小文字・重複なし）
const TESTS: ScheduleTest[] = [
  { id: 't1', title: 'ログイン', tags: ['smoke', 'nightly'] },
  { id: 't2', title: '検索', tags: ['nightly'] },
  { id: 't3', title: '設定', tags: [] },
];

test('どれで選んだか: タグがあればタグ、無ければ id、どちらも無ければぜんぶ', () => {
  assert.equal(scheduleBy({}), 'all');
  assert.equal(scheduleBy({ tests: [] }), 'all');
  assert.equal(scheduleBy({ tests: ['t1'] }), 'tests');
  assert.equal(scheduleBy({ tags: ['smoke'] }), 'tags');
});

test('タグは core の決まりで小文字にそろえ、形に合わないものは断る。全部のタグを持つテストが合う（AND）', () => {
  assert.deepEqual(scheduleTags([' Smoke', 'smoke', '', 'NIGHTLY']), ['smoke', 'nightly']);
  assert.throws(() => scheduleTags(['night ly']), /形に合いません/);
  assert.deepEqual(testsWithTags(TESTS, ['nightly']).map((x) => x.id), ['t1', 't2']);
  assert.deepEqual(testsWithTags(TESTS, ['nightly', 'smoke']).map((x) => x.id), ['t1']);
  assert.deepEqual(testsWithTags(TESTS, []), []);
});

test('ぜんぶ・id: いまあるものを走らせる。id が 1 つも無ければエラー', () => {
  assert.deepEqual(resolveTarget({}, TESTS), { by: 'all', run: ['t1', 't2', 't3'], held: [] });
  assert.deepEqual(resolveTarget({ tests: ['t3', 'gone'] }, TESTS), { by: 'tests', run: ['t3'], held: [] });
  const r = resolveTarget({ tests: ['gone'] }, TESTS);
  assert.deepEqual(r.run, []);
  assert.ok(r.error);
});

test('ぜんぶ: タスクの節のあるテストは走らない。id かタグで選べば走る', () => {
  const tests: ScheduleTest[] = [{ id: 'plain', title: 'ふつう', tags: ['nightly'] }, { id: 'task', title: 'タスク', tags: ['nightly'], task: true }];
  assert.deepEqual(resolveTarget({}, tests).run, ['plain']);
  assert.ok(resolveTarget({}, [tests[1]]).error);
  assert.deepEqual(resolveTarget({ tests: ['task'] }, tests).run, ['task']);
  assert.deepEqual(resolveTarget({ tags: ['nightly'], known: ['plain', 'task'] }, tests).run, ['plain', 'task']);
});

test('タグ: 人が入れたものだけ走り、入れていないものは保留。合うものが無い・全部保留ならエラー（ぜんぶには落ちない）', () => {
  const ok = resolveTarget({ tags: ['nightly'], known: ['t1'] }, TESTS);
  assert.deepEqual(ok, { by: 'tags', run: ['t1'], held: [{ id: 't2', title: '検索' }] });
  // known に無い id・合わなくなった id は無視される
  assert.deepEqual(resolveTarget({ tags: ['nightly'], known: ['t1', 't3', 'gone'] }, TESTS).run, ['t1']);
  const held = resolveTarget({ tags: ['nightly'] }, TESTS);
  assert.deepEqual(held.run, []);
  assert.equal(held.held.length, 2);
  assert.match(held.error ?? '', /保留 2 件/);
  const none = resolveTarget({ tags: ['weekly'], known: ['t1'] }, TESTS);
  assert.deepEqual(none, { by: 'tags', run: [], held: [], error: none.error });
  assert.match(none.error ?? '', /weekly/);
  // tests が空でも tags があればぜんぶにはならない
  assert.equal(resolveTarget({ tests: [], tags: ['weekly'] }, TESTS).by, 'tags');
  const ambiguous = resolveTarget({ tests: ['t1'], tags: ['nightly'], known: ['t1'] }, TESTS);
  assert.deepEqual(ambiguous.run, []);
  assert.ok(ambiguous.error);
});

test('タグの 0 件・全部保留は時計で始めず、理由を行の起きたことに残す', () => {
  const list = [daily9({ tags: ['weekly'] })];
  const started: string[] = [];
  // main の startScheduledRun と同じく、resolveTarget のエラーを throw する
  const { s, state } = setup(list, {
    start: (x) => {
      const r = resolveTarget(x, TESTS);
      if (r.error) throw new Error(r.error);
      started.push(x.id);
    },
  });
  state.now = at(26, 9);
  assert.equal(s.tick(), 'a');
  assert.deepEqual(started, []);
  assert.match(list[0].last?.error ?? '', /weekly/);
  // 同じ回は繰り返さない
  assert.equal(s.tick(), null);
});

test('対象の保存: 入/切・時刻だけでは保留を入れず、画面に出した id だけを受け取る', () => {
  const prev = { tags: ['nightly'], known: ['t1'] };
  assert.deepEqual(scheduleSelection({}, prev, TESTS, 'control'), {});
  assert.deepEqual(scheduleSelection({ tags: ['nightly'] }, prev, TESTS, 'screen').known, ['t1']);
  // 一覧を見せた後に t2 が増えても、保存時には取り込まない
  assert.deepEqual(scheduleSelection({ tags: ['nightly'], known: ['t1', 'gone', 't3'] }, undefined, TESTS, 'screen').known, ['t1']);
  assert.deepEqual(scheduleSelection({ tags: ['nightly'], known: ['t1'] }, undefined, TESTS, 'control').known, []);
  assert.deepEqual(scheduleSelection({ tags: ['smoke'] }, prev, TESTS, 'control').known, []);
  assert.deepEqual(scheduleSelection({ tags: ['nightly'] }, { tags: ['nightly'], known: ['t1', 'gone'] }, TESTS, 'control').known, ['t1']);
});

test('対象の保存: id・タグ・ぜんぶを切り替えると以前の対象を消し、両方の指定を拒む', () => {
  const prev = { tags: ['nightly'], known: ['t1'] };
  assert.deepEqual(scheduleSelection({ tests: ['t3'] }, prev, TESTS, 'screen'), { tests: ['t3'], tags: undefined, known: undefined });
  assert.deepEqual(scheduleSelection({ tags: [] }, prev, TESTS, 'screen'), { tests: undefined, tags: undefined, known: undefined });
  assert.equal(scheduleSelection({ tags: ['nightly'] }, { tests: ['t3'] }, TESTS, 'screen').tests, undefined);
  assert.throws(() => scheduleSelection({ tests: ['t1'], tags: ['nightly'] }, prev, TESTS, 'screen'));
});

test('タグ指定は旧版がぜんぶと読まない場所に保存し、今までの予定は同じ場所に残す', () => {
  const all = daily9();
  const ids = daily9({ id: 'ids', tests: ['t1'] });
  const tags = daily9({ id: 'tags', tags: ['nightly'] });
  assert.deepEqual(scheduleStorage([all, ids, tags]), { schedules: [all, ids], tagSchedules: [tags] });
});

test('空白だけのタグは対象解除の空配列と区別して断る', () => {
  assert.throws(() => scheduleSelection({ tags: ['  '] }, undefined, TESTS, 'control'));
  assert.deepEqual(scheduleSelection({ tags: [] }, undefined, TESTS, 'control').tags, undefined);
});
