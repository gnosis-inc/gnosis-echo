// `npm test -w @gnosis-echo/desktop`。利用状況が、起きた回数だけ付くか（#1743）。
// 実行は本物の RunController（偽のランナー）、AI の仕事は本物の JobRunner の知らせで数える
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Project } from '@gnosis-echo/core';
import { JobRunner, JobStopped, type DesignOutcome, type JobContext } from '../jobs/job-runner.ts';
import { newJob } from '../jobs/job-store.ts';
import { HOLD_CHOICE, type FixProposal, type Job } from '../jobs/job-types.ts';
import { RunBook } from '../run/run-book.ts';
import { RunController, type RunCase } from '../run/run-controller.ts';
import { RunUsage, UsedDay, trackJob, type RunBy, type Track } from './usage.ts';

type Sent = [name: string, props: Record<string, unknown>];
function recorder(): { sent: Sent[]; track: Track } {
  const sent: Sent[] = [];
  return { sent, track: (name, props) => void sent.push([name, props]) };
}

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'run', 'testdata', 'fake-runner.mjs');
const runCase = (caseId: string): RunCase => ({ caseId, account: { id: 'default', label: '既定' }, storagePath: '/nonexistent/x.json', requiresLogin: false, exclusive: false });

/** main の startRun と同じつなぎ方: 断る確認のあとに prepare、知らせは裏の実行も含めて全部 note に渡す */
async function runs(t: TestContext) {
  const server = http.createServer((_q, r) => r.end('ok'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-usage-'));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(dir, 'project.yaml'), `name: t\nbaseUrl: http://127.0.0.1:${(server.address() as { port: number }).port}/\n`);
  fs.mkdirSync(path.join(dir, 'cases'));
  fs.writeFileSync(path.join(dir, 'fake.log'), '');
  const ws = new Project(dir);
  const { sent, track } = recorder();
  const usage = new RunUsage(track);
  const book = new RunBook();
  let onEvent: (type: string) => void = () => undefined;
  const c = new RunController((e) => {
    usage.note(e);
    book.note(e);
    onEvent(e.type);
  }, { start: async () => ({ saved: false }), cancel: () => undefined }, () => 0, undefined, () => 2, { entry: () => fake, env: () => ({ FAKE_LOG: path.join(dir, 'fake.log') }) });
  const start = (by: RunBy, cases: RunCase[], onStarted?: (id: string) => void): Promise<string> => {
    if (c.busy) throw new Error('すでに実行中です');
    const settled = usage.prepare(cases.length > 1 ? 'all' : 'one', by);
    return c.start(ws, cases, { ...(onStarted ? { onStarted } : {}), ...(by === 'background' ? { unattended: 'background' as const, ownBrowser: true } : {}) }).finally(settled);
  };
  return { c, ws, sent, book, start, on: (fn: (type: string) => void) => (onEvent = fn) };
}

test('実行: どの始め方でも、始まりと終わりが 1 件ずつ付く（裏の実行・再開・変更の確認を含む）', async (t) => {
  const r = await runs(t);
  for (const by of ['person', 'cli', 'schedule', 'resume', 'review'] as const) await r.start(by, [runCase('ok-a'), runCase('ok-b')]);
  await r.book.inBackground(r.ws.root, () => undefined, (started) => r.start('background', [runCase('ok-a')], started));
  await r.start('person', [runCase('fail-a')]);
  assert.deepEqual(r.sent.map(([name, p]) => [name, p.by, p.result]), [
    ...['person', 'cli', 'schedule', 'resume', 'review', 'background'].flatMap((by) => [['run_started', by, undefined], ['run_finished', by, 'passed']]),
    ['run_started', 'person', undefined],
    ['run_finished', 'person', 'failed'],
  ]);
  assert.deepEqual(r.sent[0], ['run_started', { mode: 'all', tests: '2-5', by: 'person' }]);
});

test('実行: 始まる前に断られた・準備中に止めた実行には、何も付かない。走っている回の数も崩れない', async (t) => {
  const r = await runs(t);
  // 実行するものが無い（始める前に断られる）
  await assert.rejects(r.start('person', []));
  // 準備を待っている間に中止
  const early = r.start('person', [runCase('ok-a')]);
  r.c.cancel();
  await assert.rejects(early);
  assert.equal(r.sent.length, 0);
  // 走っている最中に、もう 1 回頼んで断られる
  let refused = false;
  r.on((type) => {
    if (type !== 'run:start') return;
    assert.throws(() => r.start('cli', [runCase('ok-b')]));
    refused = true;
  });
  await r.start('person', [runCase('ok-a')]);
  assert.equal(refused, true);
  assert.deepEqual(r.sent.map(([name, p]) => [name, p.by, p.result]), [['run_started', 'person', undefined], ['run_finished', 'person', 'passed']]);
});

test('実行: 途中で止めたら cancelled、終わりの知らせが来ないまま落ちたら error で閉じる', async (t) => {
  const r = await runs(t);
  r.on((type) => { if (type === 'run:start') r.c.cancel(); });
  await r.start('person', [runCase('wait-user-a')]);
  assert.deepEqual(r.sent.map(([name, p]) => [name, p.result]), [['run_started', undefined], ['run_finished', 'cancelled']]);

  const { sent, track } = recorder();
  let now = 0;
  const usage = new RunUsage(track, () => now);
  const settled = usage.prepare('one', 'cli');
  usage.note({ type: 'queue:start', runId: 'r1', caseIds: ['a'], projectRoot: '/p' });
  now = 70_000;
  settled();
  settled();
  assert.deepEqual(sent.at(-1), ['run_finished', { result: 'error', tests: '1', failed: '0', duration: '1-5m', by: 'cli' }]);
  assert.equal(sent.length, 2);
  // 前の実行の後始末が遅れても、次の実行の数を崩さない
  usage.prepare('one', 'person');
  settled();
  usage.note({ type: 'queue:start', runId: 'r2', caseIds: ['a'], projectRoot: '/p' });
  assert.deepEqual(sent.at(-1), ['run_started', { mode: 'one', tests: '1', by: 'person' }]);
});

function jobs(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-usage-jobs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { sent, track } = recorder();
  const running = new Map<string, { job: Job; ctx: JobContext; finish: (o: DesignOutcome) => void; fail: (e: Error) => void }>();
  const open = () => {
    const runner = new JobRunner({
      dir: () => dir, concurrency: 9, canStart: () => true, emit: () => undefined,
      lifecycle: (job, phase) => trackJob(track, job, phase),
      design: (job, ctx) => new Promise((finish, fail) => running.set(job.item.title, { job, ctx, finish, fail })),
    });
    runner.open();
    return runner;
  };
  const mk = (title: string, kind: 'build' | 'fix' = 'build') => {
    const job = newJob({ chatId: 'c1', chatTitle: '会話', item: { no: '', title, request: title }, accountId: 'default' });
    if (kind === 'fix') job.kind = 'fix';
    return job;
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const ended = () => sent.filter(([name]) => name === 'ai_job_finished').map(([, p]) => `${String(p.kind)}:${String(p.outcome)}`);
  const started = () => sent.filter(([name]) => name === 'ai_job_started').length;
  return { open, mk, running, tick, sent, ended, started };
}

test('AI の仕事: 作り終えた・保留・失敗・止めた を分け、作り始めは成功に数えない', async (t) => {
  const j = jobs(t);
  const runner = j.open();
  runner.enqueue(['ok', 'held', 'error', 'stop', 'stop-late'].map((title) => j.mk(title)));
  assert.equal(j.started(), 5);
  assert.deepEqual(j.ended(), []);
  j.running.get('ok')!.finish({ status: 'passed', testId: 't' });
  await j.tick();
  j.running.get('held')!.finish({ status: 'held' });
  await j.tick();
  j.running.get('error')!.fail(new Error('画面が開けません'));
  await j.tick();
  runner.stop(j.running.get('stop')!.job.id);
  j.running.get('stop')!.fail(new JobStopped());
  await j.tick();
  // 止めたためにブラウザが切れて、別の失敗として終わった
  runner.stop(j.running.get('stop-late')!.job.id);
  j.running.get('stop-late')!.fail(new Error('Target closed'));
  await j.tick();
  assert.deepEqual(j.ended(), ['build:ok', 'build:held', 'build:error', 'build:cancelled', 'build:cancelled']);
  // やり直しは、もう 1 回の始まりと終わり
  runner.retry(j.running.get('error')!.job.id);
  j.running.get('error')!.finish({ status: 'passed', testId: 't2' });
  await j.tick();
  assert.equal(j.started(), 6);
  assert.equal(j.ended().at(-1), 'build:ok');
});

test('AI の修正: 案ができた・できなかった・止めた を分ける', async (t) => {
  const j = jobs(t);
  const runner = j.open();
  runner.enqueue([j.mk('ok', 'fix'), j.mk('none', 'fix'), j.mk('stop', 'fix')]);
  const ok = j.running.get('ok')!;
  ok.job.proposal = { steps: [], finallySteps: [], reason: 'r' } satisfies FixProposal;
  ok.finish({ status: 'passed' });
  await j.tick();
  j.running.get('none')!.fail(new Error('直した案は作れませんでした'));
  await j.tick();
  runner.stop(j.running.get('stop')!.job.id);
  j.running.get('stop')!.fail(new JobStopped());
  await j.tick();
  assert.equal(j.started(), 3);
  assert.deepEqual(j.ended(), ['fix:ok', 'fix:error', 'fix:cancelled']);
});

test('AI の仕事: アプリを開き直しても始まりは増えず、終わりは 1 回だけ付く', async (t) => {
  const j = jobs(t);
  const first = j.open();
  first.enqueue([j.mk('again'), j.mk('fix', 'fix'), j.mk('stopping'), j.mk('ask')]);
  first.stop(j.running.get('stopping')!.job.id);
  void j.running.get('ask')!.ctx.consult({ kind: 'stuck', title: '止まった', text: 'どうする', choices: [HOLD_CHOICE] }).catch(() => undefined);
  await j.tick();
  // 開き直す: 作る仕事は続きから、直す仕事と止めている途中の仕事は止めたことになる
  const second = j.open();
  assert.equal(j.started(), 4);
  assert.deepEqual(j.ended().sort(), ['build:cancelled', 'fix:cancelled']);
  const ask = second.list().find((x) => x.item.title === 'ask')!;
  second.answer(ask.id, ask.consultations[0].id, HOLD_CHOICE);
  j.running.get('again')!.finish({ status: 'passed', testId: 't' });
  await j.tick();
  assert.equal(j.started(), 4);
  assert.deepEqual(j.ended().sort(), ['build:cancelled', 'build:cancelled', 'build:ok', 'fix:cancelled']);
  // もう一度開いても、終わった仕事には何も付かない
  j.open();
  assert.equal(j.sent.length, 8);
});

test('AI の仕事: 答え待ちのまま会話ごと消したら、止めたとして 1 回だけ付く', async (t) => {
  const j = jobs(t);
  const runner = j.open();
  runner.enqueue([j.mk('ask'), j.mk('done')]);
  j.running.get('done')!.finish({ status: 'passed', testId: 't' });
  void j.running.get('ask')!.ctx.consult({ kind: 'stuck', title: '止まった', text: 'どうする', choices: [HOLD_CHOICE] }).catch(() => undefined);
  await j.tick();
  runner.removeChat('c1');
  assert.deepEqual(j.ended(), ['build:ok', 'build:cancelled']);
});

test('使った日: 開いたまま日をまたいでも、同意した最初の起動でも、使っている日に 1 件だけ付く', () => {
  const { sent, track } = recorder();
  let enabled = false;
  let active = true;
  let now = new Date('2026-12-30T01:00:00Z');
  const day = new UsedDay({ enabled: () => enabled, active: () => active, track, now: () => now });
  // 同意する前は付かない。同意したら、その起動のうちに付く
  day.check();
  assert.equal(sent.length, 0);
  enabled = true;
  day.check();
  day.check();
  assert.deepEqual(sent, [['app_used', {}]]);
  // 開いたまま次の日（日本時間）になっても、触っていなければ付かず、使ったら 1 件
  now = new Date('2026-12-30T15:30:00Z');
  active = false;
  day.check();
  assert.equal(sent.length, 1);
  active = true;
  now = new Date('2026-12-31T00:00:00Z');
  day.check();
  now = new Date('2026-12-31T10:00:00Z');
  day.check();
  assert.equal(sent.length, 2);
  // 同意を取り消している間は付かない
  enabled = false;
  now = new Date('2026-12-31T16:00:00Z');
  day.check();
  assert.equal(sent.length, 2);
});
