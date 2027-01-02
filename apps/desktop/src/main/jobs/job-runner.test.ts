// `npm test -w @gnosis-echo/desktop`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JobRunner, JobStopped, type DesignOutcome, type JobContext } from './job-runner.ts';
import { listJobs, loadJob, loadKnowledge, newJob, saveJob, updateKnowledge } from './job-store.ts';
import { TraceWriter, traceDir } from './agent-trace.ts';
import { ANSWERED_CHOICE, HOLD_CHOICE, type Job } from './job-types.ts';

type Handle = { job: Job; ctx: JobContext; finish: (o?: DesignOutcome) => void; fail: (e: Error) => void };

/** design を偽物にして、仕事ごとに「いつ終わるか」をテストから操る。 */
function harness(concurrency = 2, canStart = () => true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-'));
  const started: Handle[] = [];
  let emitted = 0;
  const runner = new JobRunner({
    dir: () => dir,
    concurrency,
    canStart,
    emit: () => emitted++,
    design: (job, ctx) =>
      new Promise<DesignOutcome>((resolve, reject) => {
        started.push({ job, ctx, finish: (o) => resolve(o ?? { status: 'passed', nodeId: `n-${job.item.no}` }), fail: reject });
      }),
  });
  const mk = (no: string, extra: Partial<Parameters<typeof newJob>[0]> = {}) =>
    newJob({ chatId: 'c1', chatTitle: '会話', item: { no, title: `t${no}`, request: `r${no}` }, accountId: 'default', ...extra });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { dir, runner, started, mk, tick, emitted: () => emitted };
}

test('ワーカー群: 上限までしか同時に設計しない。1 件終わると次が始まる', async () => {
  const h = harness(2);
  h.runner.open();
  h.runner.enqueue([h.mk('1'), h.mk('2'), h.mk('3')]);
  assert.deepEqual(h.runner.list().map((j) => j.status), ['designing', 'designing', 'queued']);
  assert.equal(h.runner.busy, true);
  h.started[0].finish();
  await h.tick();
  assert.deepEqual(h.runner.list().map((j) => j.status), ['passed', 'designing', 'designing']);
  assert.equal(h.runner.list()[0].nodeId, 'n-1');
  // 保存されている
  assert.equal(loadJob(h.dir, h.runner.list()[0].id)?.status, 'passed');
  h.started[1].fail(new Error('画面が開けません\n詳細'));
  h.started[2].finish({ status: 'held', nodeId: 'n-3', note: '3 手目で止まったまま' });
  await h.tick();
  assert.deepEqual(h.runner.list().map((j) => j.status), ['passed', 'failed', 'held']);
  assert.equal(h.runner.list()[1].note, '画面が開けません');
  assert.equal(h.runner.busy, false);
});

test('ワーカー群: 相談中は席を返す。答えが来たら席を待ってから続く', async () => {
  const h = harness(1);
  h.runner.open();
  h.runner.enqueue([h.mk('1'), h.mk('2')]);
  assert.deepEqual(h.runner.list().map((j) => j.status), ['designing', 'queued']);
  const a = h.started[0];
  const answered = a.ctx.consult({ kind: 'stuck', title: '止まった', text: 'どうする', choices: [ANSWERED_CHOICE, HOLD_CHOICE] });
  await h.tick();
  // 1 が相談中になり、席が 2 に回る
  assert.deepEqual(h.runner.list().map((j) => j.status), ['consulting', 'designing']);
  assert.equal(h.runner.openConsultations, 1);
  const c = h.runner.list()[0].consultations[0];
  h.runner.answer(a.job.id, c.id, ANSWERED_CHOICE, '  名前は「保存」 ');
  await h.tick();
  // 答えは記録されるが、席が空くまで続かない
  assert.deepEqual(h.runner.list()[0].consultations[0].answered?.choice, ANSWERED_CHOICE);
  assert.equal(h.runner.list()[0].consultations[0].answered?.note, '名前は「保存」');
  assert.deepEqual(h.runner.list().map((j) => j.status), ['consulting', 'designing']);
  assert.equal(h.runner.openConsultations, 0);
  h.started[1].finish();
  await h.tick();
  assert.deepEqual(h.runner.list().map((j) => j.status), ['designing', 'passed']);
  assert.deepEqual(await answered, { choice: ANSWERED_CHOICE, note: '名前は「保存」' });
  a.finish({ status: 'fixed', nodeId: 'n-1' });
  await h.tick();
  assert.deepEqual(h.runner.list().map((j) => j.status), ['fixed', 'passed']);
  assert.throws(() => h.runner.answer(a.job.id, c.id, ANSWERED_CHOICE), /もう答えています/);
});

test('ワーカー群: 共有の状態を変える仕事は、他が止まっている時に 1 件だけ走り、その間は他を始めない', async () => {
  const h = harness(3);
  h.runner.open();
  h.runner.enqueue([h.mk('1'), h.mk('2', { exclusive: true }), h.mk('3')]);
  // 2 は飛ばして 1 と 3 が走る
  assert.deepEqual(h.runner.list().map((j) => j.status), ['designing', 'queued', 'designing']);
  h.started[0].finish();
  await h.tick();
  assert.deepEqual(h.runner.list().map((j) => j.status), ['passed', 'queued', 'designing']);
  h.started[1].finish();
  await h.tick();
  // 全部止まったので 2 が走る
  assert.deepEqual(h.runner.list().map((j) => j.status), ['passed', 'designing', 'passed']);
  h.runner.enqueue([h.mk('4')]);
  assert.equal(h.runner.list()[3].status, 'queued', '排他の仕事が走っている間は始めない');
  h.started[2].finish();
  await h.tick();
  assert.equal(h.runner.list()[3].status, 'designing');
});

test('ワーカー群: 止める。順番待ちはすぐ、設計中は段の区切りで、相談中は相談を閉じて', async () => {
  const h = harness(1);
  h.runner.open();
  h.runner.enqueue([h.mk('1'), h.mk('2'), h.mk('3')]);
  h.runner.stop(h.runner.list()[2].id);
  assert.equal(h.runner.list()[2].status, 'stopped');
  // 設計中を止める: design 側が段の区切りで気づいて JobStopped を投げる
  const a = h.started[0];
  h.runner.stop(a.job.id);
  assert.equal(a.ctx.stopped(), true);
  assert.throws(() => a.ctx.checkStop(), JobStopped);
  a.fail(new JobStopped());
  await h.tick();
  assert.deepEqual(h.runner.list().map((j) => j.status), ['stopped', 'designing', 'stopped']);
  // 相談中を止める: consult が JobStopped を投げる
  const b = h.started[1];
  const ask = b.ctx.consult({ kind: 'decision', title: '変えてよいか', text: '', choices: ['はい'] });
  await h.tick();
  assert.equal(h.runner.list()[1].status, 'consulting');
  h.runner.stop(b.job.id);
  await assert.rejects(ask, JobStopped);
  b.fail(new JobStopped());
  await h.tick();
  assert.equal(h.runner.list()[1].status, 'stopped');
  assert.equal(h.runner.list()[1].consultations[0].answered?.choice, '止めた');
  // やり直せる
  h.runner.retry(h.runner.list()[2].id);
  assert.equal(h.runner.list()[2].status, 'designing');
  assert.throws(() => h.runner.retry(h.runner.list()[2].id), /やり直せます/);
});

test('ワーカー群: 止めると、登録した長い待ちの切り方をすぐ呼ぶ（段の区切りを待たない）。外したものは呼ばない', async () => {
  const h = harness(1);
  h.runner.open();
  h.runner.enqueue([h.mk('1')]);
  const a = h.started[0];
  const cut: string[] = [];
  a.ctx.onStop?.(() => cut.push('分析の待ち'));
  const off = a.ctx.onStop?.(() => cut.push('外した'));
  off?.();
  h.runner.stop(a.job.id);
  assert.deepEqual(cut, ['分析の待ち']);
  // 止めた後に登録したものはすぐ呼ぶ
  a.ctx.onStop?.(() => cut.push('後から'));
  assert.deepEqual(cut, ['分析の待ち', '後から']);
  a.fail(new JobStopped());
  await h.tick();
  assert.equal(h.runner.list()[0].status, 'stopped');
});

test('ワーカー群: 始めてよくない間（ログイン中）は待ち、pump で始まる。会話ぶんの一括停止', async () => {
  let ok = false;
  const h = harness(2, () => ok);
  h.runner.open();
  h.runner.enqueue([h.mk('1'), h.mk('2')]);
  assert.deepEqual(h.runner.list().map((j) => j.status), ['queued', 'queued']);
  ok = true;
  h.runner.pump();
  assert.deepEqual(h.runner.list().map((j) => j.status), ['designing', 'designing']);
  assert.equal(h.runner.activeFor('c1'), 2);
  h.runner.stopChat('c1');
  for (const s of h.started) s.fail(new JobStopped());
  await h.tick();
  assert.deepEqual(h.runner.list().map((j) => j.status), ['stopped', 'stopped']);
  assert.equal(h.runner.activeFor('c1'), 0);
});

test('ワーカー群: 開き直すと、設計中だったものは順番待ちから再開し、相談中は答えを待ち続ける', async () => {
  const h = harness(2);
  const j1 = h.mk('1');
  j1.seq = 1;
  j1.status = 'designing';
  const j2 = h.mk('2');
  j2.seq = 2;
  j2.status = 'consulting';
  j2.consultations.push({ id: 'q1', kind: 'stuck', title: '止まった', text: '', choices: [ANSWERED_CHOICE, HOLD_CHOICE], askedAt: 'x' });
  saveJob(h.dir, j1);
  saveJob(h.dir, j2);
  h.runner.open();
  assert.deepEqual(h.runner.list().map((j) => j.status), ['designing', 'consulting']);
  assert.equal(h.started.length, 1);
  assert.match(h.runner.list()[0].log.join(' '), /順番待ちに戻しました/);
  // 前のプロセスの相談に答えると、最初から組み立て直す（答えは残る）
  h.runner.answer(j2.id, 'q1', ANSWERED_CHOICE, 'メニューの中にある');
  assert.equal(h.runner.list()[1].status, 'designing');
  assert.equal(h.runner.list()[1].consultations[0].answered?.note, 'メニューの中にある');
  assert.equal(h.started.length, 2);
  // 保留で答えたら止める
  const j3 = h.mk('3');
  j3.seq = 3;
  j3.status = 'consulting';
  j3.consultations.push({ id: 'q3', kind: 'stuck', title: '', text: '', choices: [], askedAt: 'x' });
  saveJob(h.dir, j3);
  h.runner.open();
  h.runner.answer(j3.id, 'q3', HOLD_CHOICE);
  assert.equal(h.runner.get(j3.id)?.status, 'stopped');
});

test('ワーカー群: 会話を消すと仕事も消える。設計中があれば消せない', async () => {
  const h = harness(1);
  h.runner.open();
  h.runner.enqueue([h.mk('1'), h.mk('2')]);
  assert.throws(() => h.runner.removeChat('c1'), /設計中/);
  h.started[0].finish();
  await h.tick();
  h.started[1].finish();
  await h.tick();
  h.runner.removeChat('c1');
  assert.deepEqual(h.runner.list(), []);
  assert.deepEqual(listJobs(h.dir), []);
});

test('ワーカー群: 会話を消すと記録も、開いていないテスト先の仕事も消える。他の会話のものは残る', async () => {
  const h = harness(1);
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-other-'));
  const mine = newJob({ chatId: 'c1', chatTitle: '会話', item: { no: '1', title: 't', request: 'r' }, accountId: 'default' });
  const theirs = newJob({ chatId: 'c2', chatTitle: '別', item: { no: '1', title: 't', request: 'r' }, accountId: 'default' });
  for (const j of [mine, theirs]) {
    saveJob(other, j);
    new TraceWriter(other, j.id).note('x');
  }
  updateKnowledge(other, 'c1', (k) => k.notes.push('補足'));
  const runner = new JobRunner({ dir: () => h.dir, allDirs: () => [h.dir, other], concurrency: 1, canStart: () => true, emit: () => {}, design: () => new Promise(() => {}) });
  const j: Job = { ...h.mk('1'), status: 'passed' };
  saveJob(h.dir, j);
  new TraceWriter(h.dir, j.id).note('x');
  runner.open();
  runner.removeChat('c1');
  assert.equal(fs.existsSync(traceDir(h.dir, j.id)), false);
  assert.deepEqual(listJobs(other).map((x) => x.chatId), ['c2']);
  assert.equal(fs.existsSync(traceDir(other, mine.id)), false);
  assert.equal(fs.existsSync(traceDir(other, theirs.id)), true);
  assert.deepEqual(loadKnowledge(other, 'c1').notes, []);
});

test('ワーカー群: 設計中があれば、会話の仕事を 1 件も消さない', async () => {
  const h = harness(1);
  h.runner.open();
  h.runner.enqueue([h.mk('1'), h.mk('2')]);
  h.started[0].finish();
  await h.tick();
  assert.throws(() => h.runner.removeChat('c1'), /設計中/);
  assert.equal(h.runner.list().length, 2);
});

test('ワーカー群: 開くと、仕事の無い記録（前の版が残した分）を消す', () => {
  const h = harness(1);
  const j = h.mk('1');
  saveJob(h.dir, j);
  new TraceWriter(h.dir, j.id).note('残す');
  new TraceWriter(h.dir, 'gone1').note('消す');
  h.runner.open();
  assert.equal(fs.existsSync(traceDir(h.dir, j.id)), true);
  assert.equal(fs.existsSync(traceDir(h.dir, 'gone1')), false);
});

test('ワーカー群: ログインは相談でなく待ち。やめたら saved=false、止めると待ちをやめさせる', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-'));
  const started: Handle[] = [];
  const asked: string[] = [];
  let resolveLogin: ((r: { saved: boolean }) => void) | null = null;
  let cancelled = 0;
  const runner = new JobRunner({
    dir: () => dir,
    concurrency: 1,
    canStart: () => resolveLogin === null,
    emit: () => undefined,
    design: (job, ctx) =>
      new Promise<DesignOutcome>((resolve, reject) => {
        started.push({ job, ctx, finish: (o) => resolve(o ?? { status: 'passed' }), fail: reject });
      }),
    login: (accountId, reason) => {
      asked.push(`${accountId}: ${reason}`);
      return new Promise((r) => (resolveLogin = r));
    },
    cancelLogin: () => {
      cancelled++;
      resolveLogin?.({ saved: false });
      resolveLogin = null;
    },
  });
  const mk = (no: string) => newJob({ chatId: 'c1', chatTitle: '会話', item: { no, title: `t${no}`, request: `r${no}` }, accountId: 'admin' });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  runner.open();
  runner.enqueue([mk('1'), mk('2')]);
  const a = started[0];
  const waiting = a.ctx.login('admin', '「admin」のログインが切れています');
  await tick();
  // 相談にはならない（会話に相談のカードが出ない）。席は持ったまま、段に待っていることが出る
  assert.equal(runner.list()[0].status, 'designing');
  assert.equal(runner.list()[0].consultations.length, 0);
  assert.match(runner.list()[0].stage, /ログインを待っています/);
  assert.deepEqual(asked, ['admin: 「admin」のログインが切れています']);
  // ログインできた → 仕事に saved=true が返る
  resolveLogin!({ saved: true });
  resolveLogin = null;
  assert.deepEqual(await waiting, { saved: true });
  a.finish();
  await tick();
  // 2 件目: ログイン待ちの最中に止めると、待ちをやめさせて JobStopped
  const b = started[1];
  const waiting2 = b.ctx.login('admin', '「admin」のログインが保存されていません');
  await tick();
  runner.stop(b.job.id);
  assert.equal(cancelled, 1);
  await assert.rejects(waiting2, JobStopped);
  b.fail(new JobStopped());
  await tick();
  assert.deepEqual(runner.list().map((j) => j.status), ['passed', 'stopped']);
  // 頼めない（login が無い）ときは投げる → 仕事は作れなかった
  const h = harness(1);
  h.runner.open();
  h.runner.enqueue([h.mk('3')]);
  await assert.rejects(h.started[0].ctx.login('admin', 'x'), /ログインを頼めません/);
});

test('newJob: 払い出したときの AI の接続を覚える（続きもその接続で回す）', () => {
  const job = newJob({ chatId: 'c1', chatTitle: '会話', item: { no: '1', title: 't', request: 'r' }, accountId: 'default', connectionId: 'g1' });
  assert.equal(job.connectionId, 'g1');
});

test('ワーカー群: 別のテスト先に切り替えても、動いている仕事は払い出したテスト先で続き、そこに保存する', async () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-b-'));
  let cur: { dir: string; root: string } | null = { dir: a, root: '/targets/a' };
  const started: Handle[] = [];
  const runner = new JobRunner({
    dir: () => cur?.dir ?? null,
    root: () => cur?.root ?? null,
    concurrency: 2,
    canStart: () => true,
    emit: () => undefined,
    design: (job, ctx) =>
      new Promise<DesignOutcome>((resolve, reject) => {
        started.push({ job, ctx, finish: (o) => resolve(o ?? { status: 'passed', nodeId: `n-${job.item.no}` }), fail: reject });
      }),
  });
  const mk = (no: string, chatId = 'c1') => newJob({ chatId, chatTitle: '会話', item: { no, title: `t${no}`, request: `r${no}` }, accountId: 'default' });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  runner.open();
  runner.enqueue([mk('1'), mk('2'), mk('3')]);
  assert.equal(started[0].ctx.root, '/targets/a');
  // A で終わった仕事が 1 件ある状態で B へ
  started[0].finish();
  await tick();
  // B に前から保存してある仕事
  const old = { ...mk('9', 'c2'), status: 'passed' as const };
  saveJob(b, old);
  cur = { dir: b, root: '/targets/b' };
  runner.open();
  // A の終わった仕事は一覧から外れ、動いている仕事（設計中 2・順番待ちは無し）は残る。B の仕事も読む
  assert.deepEqual(runner.list().map((j) => `${j.item.no}:${j.status}`).sort(), ['2:designing', '3:designing', '9:passed']);
  assert.equal(runner.activeIn(a), 2);
  assert.equal(runner.activeIn(b), 0);
  assert.equal(runner.dirOf(started[1].job.id), a);
  // 切り替えた後に払い出した仕事は B で動く
  runner.enqueue([mk('4', 'c2')]);
  started[1].finish();
  await tick();
  assert.equal(started[3].ctx.root, '/targets/b');
  // 裏で終わった A の仕事は A に保存され、B には書かない
  assert.equal(loadJob(a, started[1].job.id)?.status, 'passed');
  assert.equal(loadJob(b, started[1].job.id), null);
  assert.equal(loadJob(b, started[3].job.id)?.status, 'designing');
  // A に戻っても、設計中の仕事を順番待ちに戻して二重に始めない
  cur = { dir: a, root: '/targets/a' };
  runner.open();
  assert.equal(runner.get(started[2].job.id)?.status, 'designing');
  assert.equal(started.length, 4);
  // 閉じても動いている仕事は止めない
  cur = null;
  runner.close();
  assert.deepEqual(runner.list().map((j) => j.item.no).sort(), ['3', '4']);
  started[2].finish();
  started[3].finish();
  await tick();
  assert.equal(loadJob(a, started[2].job.id)?.status, 'passed');
  assert.equal(loadJob(b, started[3].job.id)?.status, 'passed');
});

test('人の手待ち: ログイン待ちの間と、答えていない相談の間は待ち（そのテスト先の分だけ）', async () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-wait-'));
  const started: Handle[] = [];
  let finishLogin: (v: { saved: boolean }) => void = () => undefined;
  /** 知らせを受けた時点の待ち（知らせの後に待ちにすると、受けた側は読めない） */
  const seen: boolean[] = [];
  const runner: JobRunner = new JobRunner({
    dir: () => a,
    root: () => '/targets/a',
    concurrency: 2,
    canStart: () => true,
    emit: () => seen.push(runner.waitingIn(a)),
    login: () => new Promise((r) => (finishLogin = r)),
    design: (job, ctx) =>
      new Promise<DesignOutcome>((resolve, reject) => {
        started.push({ job, ctx, finish: (o) => resolve(o ?? { status: 'passed', nodeId: `n-${job.item.no}` }), fail: reject });
      }),
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  runner.open();
  runner.enqueue([newJob({ chatId: 'c1', chatTitle: '会話', item: { no: '1', title: 't', request: 'r' }, accountId: 'default' })]);
  const { job, ctx } = started[0];
  assert.equal(runner.waitingIn(a), false);
  seen.length = 0;
  const login = ctx.login('default', '切れています');
  assert.equal(runner.isWaiting(job.id), true);
  assert.deepEqual(seen, [true]);
  assert.equal(runner.waitingIn('/elsewhere'), false);
  finishLogin({ saved: true });
  await login;
  assert.equal(runner.isWaiting(job.id), false);
  assert.equal(seen.at(-1), false);
  void ctx.consult({ kind: 'stuck', title: '止まった', text: 'どうする', choices: [ANSWERED_CHOICE, HOLD_CHOICE] });
  await tick();
  assert.equal(runner.waitingIn(a), true);
});

test('人の手待ち: 相談に答えた後、席の空きを待っている間は待ちにしない', async () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-answered-'));
  const started: Handle[] = [];
  const runner = new JobRunner({
    dir: () => a,
    root: () => '/targets/a',
    concurrency: 1,
    canStart: () => true,
    emit: () => undefined,
    design: (job, ctx) =>
      new Promise<DesignOutcome>((resolve, reject) => {
        started.push({ job, ctx, finish: (o) => resolve(o ?? { status: 'passed', nodeId: `n-${job.item.no}` }), fail: reject });
      }),
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const mk = (no: string) => newJob({ chatId: 'c1', chatTitle: '会話', item: { no, title: `t${no}`, request: `r${no}` }, accountId: 'default' });
  runner.open();
  runner.enqueue([mk('1'), mk('2')]);
  void started[0].ctx.consult({ kind: 'stuck', title: '止まった', text: 'どうする', choices: [] });
  await tick();
  // 相談で席を返したので 2 件目が席に着く
  assert.equal(started.length, 2);
  const first = started[0].job;
  assert.equal(runner.isWaiting(first.id), true);
  runner.answer(first.id, first.consultations[0].id, ANSWERED_CHOICE, '続けて');
  await tick();
  assert.equal(runner.get(first.id)?.status, 'consulting');
  assert.equal(runner.isWaiting(first.id), false);
  assert.equal(runner.waitingIn(a), false);
});

test('開き直し: 相談に全部答えた後に閉じた仕事は、相談中のまま残さず順番待ちに戻す（答えていない相談は待ちのまま）', () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-reopen-'));
  const mk = (no: string) => newJob({ chatId: 'c1', chatTitle: '会話', item: { no, title: `t${no}`, request: `r${no}` }, accountId: 'default' });
  const at = new Date().toISOString();
  const answered = { ...mk('1'), status: 'consulting' as const, consultations: [{ id: 'q1', kind: 'stuck' as const, title: '止まった', text: '', choices: [], askedAt: at, answered: { choice: ANSWERED_CHOICE, at } }] };
  const open = { ...mk('2'), status: 'consulting' as const, consultations: [{ id: 'q2', kind: 'stuck' as const, title: '止まった', text: '', choices: [], askedAt: at }] };
  saveJob(a, answered);
  saveJob(a, open);
  const make = () => new JobRunner({ dir: () => a, root: () => '/targets/a', concurrency: 2, canStart: () => false, emit: () => undefined, design: () => new Promise<DesignOutcome>(() => undefined) });
  const runner = make();
  runner.open();
  assert.equal(runner.get(answered.id)?.status, 'queued');
  assert.equal(runner.get(open.id)?.status, 'consulting');
  assert.equal(runner.waitingIn(a), true);
  // 開き直すたびに同じ一文を積まない
  const again = make();
  again.open();
  const log = again.get(open.id)?.log ?? [];
  assert.equal(log.filter((l) => l === log[log.length - 1]).length, 1);
});

test('開き直し: 止めている途中で閉じた仕事は再開しない（相談中・答えて席待ち）', async () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-stopping-'));
  const started: Handle[] = [];
  const make = (canStart = true) =>
    new JobRunner({
      dir: () => a,
      root: () => '/targets/a',
      concurrency: 1,
      canStart: () => canStart,
      emit: () => undefined,
      design: (job, ctx) =>
        new Promise<DesignOutcome>((resolve, reject) => {
          started.push({ job, ctx, finish: (o) => resolve(o ?? { status: 'passed', nodeId: `n-${job.item.no}` }), fail: reject });
        }),
    });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const mk = (no: string) => newJob({ chatId: 'c1', chatTitle: '会話', item: { no, title: `t${no}`, request: `r${no}` }, accountId: 'default' });
  const runner = make();
  runner.open();
  runner.enqueue([mk('1'), mk('2')]);
  // 1: 相談中に止める（終わりの処理の前に閉じる = ファイルは consulting・答えは「止めた」）
  void started[0].ctx.consult({ kind: 'stuck', title: '止まった', text: '', choices: [] }).catch(() => undefined);
  await tick();
  // 2: 席に着いたら相談に答え、席待ちの間に止める
  void started[1].ctx.consult({ kind: 'stuck', title: '止まった', text: '', choices: [] }).catch(() => undefined);
  await tick();
  const [j1, j2] = [started[0].job, started[1].job];
  runner.stop(j1.id);
  runner.answer(j2.id, j2.consultations[0].id, ANSWERED_CHOICE);
  runner.stop(j2.id);
  // 閉じて開き直す（前のプロセスの終わりの処理は流れていない想定で、ファイルをそのまま読む）
  const files = [j1, j2].map((j) => ({ ...JSON.parse(fs.readFileSync(path.join(a, 'jobs', `${j.id}.json`), 'utf8')), status: 'consulting' }));
  for (const f of files) saveJob(a, f);
  const again = make(false);
  again.open();
  assert.equal(again.get(j1.id)?.status, 'stopped');
  assert.equal(again.get(j2.id)?.status, 'stopped');
  // やり直したら、止めた印は消える
  again.retry(j2.id);
  assert.equal(again.get(j2.id)?.stopRequested, undefined);
});

test('1 件だけで続ける: 同時に組み立てていた仕事は、ほかが席を空けるまで待ち、その間と続きの間は新しい仕事を始めない', async () => {
  const h = harness(2);
  h.runner.open();
  h.runner.enqueue([h.mk('1'), h.mk('2'), h.mk('3')]);
  const status = () => h.runner.list().map((j) => j.status);
  let got: boolean | null = null;
  void h.started[0].ctx.alone().then((v) => (got = v));
  await h.tick();
  // 席は返すが、3 件目は始めない（始めると順番が来ない）。人の手待ちでもない
  assert.deepEqual(status(), ['queued', 'designing', 'queued']);
  assert.equal(h.runner.isWaiting(h.started[0].job.id), false);
  assert.equal(got, null);
  // 待っているだけでもブラウザと続きを持っているので、会話ごとは消せない
  h.started[1].job.chatId = 'c2';
  assert.throws(() => h.runner.removeChat('c1'), /設計中の仕事があります/);
  h.started[1].finish();
  await h.tick();
  assert.equal(got, true);
  assert.deepEqual(status(), ['designing', 'passed', 'queued']);
  assert.equal(h.started.length, 2, '続きを二重に始めない');
  // 試し直しは 1 回だけ。できたテストに「1 件ずつ」の印は残さない
  assert.equal(await h.started[0].ctx.alone(), false);
  assert.equal(h.started[0].job.exclusive, false);
  h.started[0].finish();
  await h.tick();
  assert.deepEqual(status(), ['passed', 'passed', 'designing']);
  // 3 件目は誰とも重なっていない
  assert.equal(await h.started[2].ctx.alone(), false);
});

test('1 件だけで続ける: 全部の仕事が待っても順に進み、待っている間に止められる', async () => {
  const h = harness(3);
  h.runner.open();
  h.runner.enqueue([h.mk('1'), h.mk('2'), h.mk('3')]);
  const got: string[] = [];
  const ask = (i: number) => h.started[i].ctx.alone().then(() => got.push(`${i + 1}`), (e: unknown) => { got.push(`${i + 1}:${(e as Error).name}`); h.started[i].fail(e as Error); });
  void ask(0);
  void ask(1);
  void ask(2);
  await h.tick();
  // 最後に待った仕事は、もう誰も動いていないのでそのまま続く
  assert.deepEqual(got, ['3']);
  h.runner.stop(h.started[1].job.id);
  await h.tick();
  assert.deepEqual(got, ['3', '2:JobStopped']);
  assert.deepEqual(h.runner.list().map((j) => j.status), ['queued', 'stopped', 'designing']);
  h.started[2].finish();
  await h.tick();
  assert.deepEqual(got, ['3', '2:JobStopped', '1']);
});

test('ログインは、同じアカウントを待つ仕事がまとめて 1 回だけ頼む。別のアカウントは前の分が終わってから', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-jobs-login-'));
  const started: Handle[] = [];
  const asked: string[] = [];
  let finish: (v: { saved: boolean }) => void = () => undefined;
  let cancelled = 0;
  const runner = new JobRunner({
    dir: () => dir, concurrency: 4, canStart: () => true, emit: () => undefined,
    design: (job, ctx) => new Promise<DesignOutcome>((resolve, reject) => started.push({ job, ctx, finish: (o) => resolve(o ?? { status: 'passed' }), fail: reject })),
    login: (account) => { asked.push(account); return new Promise((r) => (finish = r)); },
    cancelLogin: () => { cancelled++; finish({ saved: false }); },
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  runner.open();
  runner.enqueue(['1', '2', '3', '4'].map((no) => newJob({ chatId: 'c1', chatTitle: '会話', item: { no, title: no, request: no }, accountId: 'admin' })));
  const a = started[0].ctx.login('admin', '切れています');
  const b = started[1].ctx.login('admin', '切れています');
  const c = started[2].ctx.login('admin', '切れています');
  const other = started[3].ctx.login('member', '切れています');
  await tick();
  assert.deepEqual(asked, ['admin']);
  // 1 件を止めても、ほかが待っているログインはやめさせない
  runner.stop(started[2].job.id);
  await assert.rejects(c, JobStopped);
  assert.equal(cancelled, 0);
  finish({ saved: true });
  assert.deepEqual(await Promise.all([a, b]), [{ saved: true }, { saved: true }]);
  await tick();
  assert.deepEqual(asked, ['admin', 'member']);
  // 待っている仕事が無くなったらやめさせる
  runner.stop(started[3].job.id);
  await assert.rejects(other, JobStopped);
  assert.equal(cancelled, 1);
});

test('保留にした仕事もやり直せる', async () => {
  const h = harness(1);
  h.runner.open();
  h.runner.enqueue([h.mk('1')]);
  h.started[0].finish({ status: 'held', note: '相談で保留にしました' });
  await h.tick();
  const id = h.started[0].job.id;
  h.runner.retry(id);
  assert.equal(h.runner.get(id)?.status, 'designing');
  assert.equal(h.runner.get(id)?.note, undefined);
  assert.equal(h.started.length, 2);
});
