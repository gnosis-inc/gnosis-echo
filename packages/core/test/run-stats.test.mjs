// 落ちた理由の機械的な分類と、テスト先ごとの成功率（#985）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RecordStore, classifyError, classifyFailure, needsCounts, recordStats, summarizeStats } from '../dist/index.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-stats-'));

const step = (action, error, extra = {}) => ({ index: 0, action, describe: action, status: 'failed', tStartMs: 0, tEndMs: 1, error, ...extra });
const result = (steps, extra = {}) => ({ caseId: 't', title: 'T', status: 'failed', startedAt: 'a', finishedAt: 'b', steps, ...extra });

test('分類: 手元の記録にあった形（日本語・英語）を、それぞれの理由に分ける', () => {
  const cases = [
    ['click', '「admin」がログイン画面で止まりました（保存したログインが切れているようです）\nlocator.click: Timeout 2000ms exceeded.', 'login'],
    ['click', '"admin" stopped at a login screen (the saved login seems to have expired)\nlocator.click: Timeout 2000ms exceeded.', 'login'],
    ['goto', '「admin」のブラウザが応答しなくなりました（https://x.test/）。このブラウザは閉じて、次の節は開き直します\npage.goto: net::ERR_ABORTED', 'crashed'],
    ['click', 'page.evaluate: Target page, context or browser has been closed', 'crashed'],
    ['expectText', 'Step "x" has no element target (one of selector / role+name / text is required)', 'definition'],
    ['goto', 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://x.test/', 'unreachable'],
    ['goto', 'このサイトは開けません（https://bank.test/）', 'unreachable'],
    ['expectVisible', '「パン購入者」が 15 秒待っても見えませんでした', 'mismatch'],
    ['expectText', 'Text "x" was not found', 'mismatch'],
    ['expectDownload', '「売上.csv」の中身に "新宿店" が含まれていません', 'mismatch'],
    ['click', "locator.click: Timeout 2000ms exceeded.\nCall log:\n  - waiting for getByRole('button', { name: 'はじめる' }).first()", 'element'],
    ['fill', "locator.fill: Timeout 2000ms exceeded.\nCall log:\n  - waiting for locator('#q').first()", 'element'],
    ['goto', 'page.goto: Timeout 20000ms exceeded.\nCall log:\n  - navigating to "https://x.test/"', 'timeout'],
    ['click', 'なにか別のこと', 'other'],
  ];
  for (const [action, error, want] of cases) assert.equal(classifyError(error, action), want, error);
});

test('分類: 期待した文字に落ちた・ログインの文が入っているだけでは、その理由にしない（行頭の決まった文だけ）', () => {
  assert.equal(classifyError('テキスト "crashed" が見つかりませんでした', 'expectText'), 'mismatch');
  assert.equal(classifyError('Text "Page crashed" was not found', 'expectText'), 'mismatch');
  assert.equal(classifyError('Text "Target page, context or browser has been closed" was not found', 'expectText'), 'mismatch');
  assert.equal(classifyError('テキスト "ブラウザが応答しなくなりました" が見つかりませんでした', 'expectText'), 'mismatch');
  assert.equal(classifyError('テキスト "ログイン画面で止まりました" が見つかりませんでした', 'expectText'), 'mismatch');
  assert.equal(classifyError('Text "stopped at a login screen" was not found', 'expectText'), 'mismatch');
  assert.equal(classifyError('Text "net::ERR_CONNECTION_REFUSED" was not found', 'expectText'), 'mismatch');
  assert.equal(classifyError('テキスト "要素の指定がありません" が見つかりませんでした', 'expectText'), 'mismatch');
  assert.equal(classifyError('テキスト "このサイトは開けません" が見つかりませんでした', 'expectText'), 'mismatch');
  assert.equal(classifyError("locator.click: Timeout 2000ms exceeded.\nCall log:\n  - waiting for getByText('net::ERR_FAILED')", 'click'), 'element');
  assert.equal(classifyError('page.goto: connect ECONNREFUSED 127.0.0.1:3000', 'goto'), 'unreachable');
  assert.equal(classifyError('fill has neither value nor valueFrom', 'fill'), 'definition');
  // 決まった文は行頭なら、前置きつき・2 行目でも当たる
  assert.equal(classifyError('ブラウザが応答しなくなりました（https://x.test/）。残りは走らせません', 'click'), 'crashed');
  assert.equal(classifyError('The browser stopped responding (https://x.test/). The rest will not run', 'click'), 'crashed');
  assert.equal(classifyError('locator.click: Target crashed', 'click'), 'crashed');
  assert.equal(classifyError('Stopped at a login screen (not logged in)', 'click'), 'login');
});

test('分類: 最初に落ちた本編の手を見る。人の手・後始末は後回し、中止と証拠なしは result を見ない', () => {
  const r = result([
    step('click', 'page.goto: net::ERR_FAILED', { by: 'human' }),
    step('click', 'locator.click: Timeout 2000ms exceeded. waiting for locator("a")', { phase: 'finally' }),
    step('expectText', 'Text "x" was not found'),
  ]);
  assert.equal(classifyFailure(r, 'failed'), 'mismatch');
  // 本編が通って後始末だけ落ちた
  assert.equal(classifyFailure(result([step('click', 'locator.click: Timeout 1ms exceeded. waiting for getByRole("x")', { phase: 'finally' })]), 'failed'), 'element');
  // 手に error が無く節にだけある
  assert.equal(classifyFailure(result([], { units: [{ key: 'u', title: 'u', kind: 'op', account: 'a', status: 'failed', error: 'ログイン画面で止まりました（ログインしていないようです）' }] }), 'failed'), 'login');
  assert.equal(classifyFailure(result([]), 'failed'), 'other');
  assert.equal(classifyFailure(null, 'failed'), 'unknown');
  assert.equal(classifyFailure(r, 'cancelled'), 'stopped');
  assert.equal(classifyFailure(r, 'passed'), null);
  assert.equal(classifyFailure(null, 'skipped'), null);
});

test('数える: 止めたものは分母に入れない。テスト別・端末別は成功率の低い順、理由は多い順', () => {
  const rows = [
    { run: 'r1', test: 'a', testTitle: 'A 新', status: 'failed', reason: 'login' },
    { run: 'r1', test: 'a', testTitle: 'A 旧', device: 'iPhone 15', status: 'failed', reason: 'element' },
    { run: 'r2', test: 'a', testTitle: 'A 旧', status: 'passed', reason: null },
    { run: 'r2', test: 'b', testTitle: 'B', status: 'passed', reason: null },
    { run: 'r3', test: 'b', testTitle: 'B', status: 'cancelled', reason: 'stopped' },
    { run: 'r3', test: 'c', testTitle: 'C', status: 'skipped', reason: null },
    { run: 'r3', test: 'a', testTitle: 'A 旧', status: 'failed', reason: 'login' },
  ];
  const s = summarizeStats(rows, { days: 30, since: 's', until: 'u' });
  assert.equal(s.runs, 3);
  assert.deepEqual([s.total.passed, s.total.failed, s.total.stopped], [2, 3, 1]);
  assert.equal(s.total.rate, 2 / 5);
  assert.deepEqual(s.total.reasons.map((r) => [r.reason, r.count]), [['login', 2], ['element', 1], ['stopped', 1]]);
  assert.deepEqual(s.byTest.map((r) => [r.key, r.label, r.rate]), [['a', 'A 新', 1 / 4], ['b', 'B', 1]]);
  assert.deepEqual(s.byDevice.map((r) => [r.key, r.label, r.passed, r.failed]), [['iPhone 15', 'iPhone 15', 0, 1], ['pc', 'PC', 2, 2]]);
  // 止めただけのテストは率が無く、最後に並ぶ
  const only = summarizeStats([{ run: 'r', test: 'x', testTitle: 'X', status: 'cancelled', reason: 'stopped' }, { run: 'r', test: 'y', testTitle: 'Y', status: 'failed', reason: 'other' }], { days: 1, since: 's', until: 'u' });
  assert.deepEqual(only.byTest.map((r) => [r.key, r.rate]), [['y', 0], ['x', null]]);
});

test('記録 DB: 理由を列に書き、無い古い行は証拠から分類する。期間・きっかけで絞る。前の版の DB には列を足す', () => {
  const dir = tmp();
  // 版 4 の形（reason 列なし）の DB を先に作る
  const store0 = RecordStore.open(dir);
  store0.close();
  const raw = new DatabaseSync(path.join(dir, 'records.sqlite'));
  raw.exec('ALTER TABLE records DROP COLUMN reason');
  raw.exec("UPDATE meta SET value = '4' WHERE key = 'schema'");
  raw.close();

  const store = RecordStore.open(dir);
  const base = { project: 'p', actor: { kind: 'system' }, host: { kind: 'desktop' }, definition: {}, environment: { baseUrl: 'https://x.test' } };
  const now = new Date('2026-11-21T00:00:00Z');
  const old = store.insertRun({ ...base, runId: 'old', trigger: 'manual', startedAt: '2026-09-01T00:00:00Z' });
  const r1 = store.insertRun({ ...base, runId: 'r1', trigger: 'schedule', startedAt: '2026-11-20T00:00:00Z' });
  const r2 = store.insertRun({ ...base, runId: 'r2', trigger: 'manual', startedAt: '2026-11-19T00:00:00Z' });
  const rec = (run, test, status, extra = {}) => store.insertRecord(run, { test, testTitle: test, startedAt: run.startedAt, status, ...extra });
  rec(old, 'a', 'failed', { reason: 'login' });
  const written = rec(r1, 'a', 'failed', { reason: 'login' });
  assert.equal(written.reason, 'login');
  rec(r1, 'b', 'passed');
  rec(r2, 'a', 'failed'); // #985 より前の行（理由なし）。証拠はある
  rec(r2, 'b', 'failed', { device: 'iPhone 15' }); // 理由なし・証拠も無い
  rec(r2, 'c', 'cancelled');
  rec(r2, 'agent-check-0123456789ab', 'failed'); // agent send の確かめは数えない（証拠も読まない）
  assert.equal(store.listRecords('p').find((r) => r.run === r1.id && r.test === 'a').reason, 'login');

  const read = [];
  const readResult = (runId, caseId) => {
    read.push(`${runId}/${caseId}`);
    return runId === 'r2' && caseId === 'a' ? result([step('click', "locator.click: Timeout 2000ms exceeded. waiting for getByRole('x')")]) : null;
  };
  const s = recordStats(store, 'p', { days: 30, now, readResult });
  assert.equal(s.runs, 2, '30 日より前の実行は数えない');
  assert.deepEqual([s.total.passed, s.total.failed, s.total.stopped], [1, 3, 1]);
  assert.deepEqual(Object.fromEntries(s.total.reasons.map((r) => [r.reason, r.count])), { login: 1, element: 1, unknown: 1, stopped: 1 });
  assert.deepEqual(read.sort(), ['r2/a', 'r2/b@iPhone 15'], '理由の無い失敗だけ証拠を読む（端末つきは テスト@端末）');

  const daily = recordStats(store, 'p', { days: 30, now, trigger: 'schedule', readResult });
  assert.equal(daily.trigger, 'schedule');
  assert.deepEqual([daily.runs, daily.total.passed, daily.total.failed], [1, 1, 1]);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('節の前提（#986）: 目印を見た節・欠けた節・欠けたのに通った節を数え、記録 DB に残して集計する。ログイン画面は欠けに数えない', () => {
  const unit = (key, status, needs) => ({ key, title: key, kind: 'op', account: 'default', status, ...(needs ? { needs } : {}) });
  const miss = { screen: 's', title: 'S', missing: [{ role: 'tab', name: '一覧' }] };
  const res = result([], {
    units: [
      unit('a', 'passed', { screen: 's', title: 'S', missing: [] }),
      unit('b', 'passed', miss),
      unit('c', 'failed', miss),
      unit('d', 'failed', { ...miss, login: true }),
      unit('e', 'notRun'),
    ],
  });
  assert.deepEqual(needsCounts(res), { checked: 4, missed: 2, missedPassed: 1 });
  assert.equal(needsCounts(result([], { units: [unit('a', 'passed')] })), null);
  assert.equal(needsCounts(null), null);

  const dir = tmp();
  // 版 5 の形（needs 列なし）の DB に列を足す
  const store0 = RecordStore.open(dir);
  store0.close();
  const raw = new DatabaseSync(path.join(dir, 'records.sqlite'));
  raw.exec('ALTER TABLE records DROP COLUMN needs');
  raw.exec("UPDATE meta SET value = '5' WHERE key = 'schema'");
  raw.close();
  const store = RecordStore.open(dir);
  const base = { project: 'p', actor: { kind: 'system' }, host: { kind: 'desktop' }, definition: {}, environment: { baseUrl: 'https://x.test' } };
  const run = store.insertRun({ ...base, runId: 'r1', trigger: 'manual', startedAt: '2026-11-20T00:00:00Z' });
  store.insertRecord(run, { test: 'a', testTitle: 'a', startedAt: run.startedAt, status: 'failed', needs: { checked: 4, missed: 2, missedPassed: 1 } });
  store.insertRecord(run, { test: 'a', testTitle: 'a', startedAt: run.startedAt, status: 'passed', device: 'iPhone 15', needs: { checked: 2, missed: 1, missedPassed: 1 } });
  store.insertRecord(run, { test: 'b', testTitle: 'b', startedAt: run.startedAt, status: 'passed' });
  assert.deepEqual(store.listRecords('p').find((r) => r.test === 'a' && !r.device).needs, { checked: 4, missed: 2, missedPassed: 1 });
  assert.equal(store.listRecords('p').find((r) => r.test === 'b').needs, undefined);
  const s = recordStats(store, 'p', { days: 30, now: new Date('2026-11-21T00:00:00Z'), readResult: () => null });
  assert.deepEqual(s.total.needs, { checked: 6, missed: 3, missedPassed: 2 });
  assert.deepEqual(s.byTest.find((r) => r.key === 'b').needs, { checked: 0, missed: 0, missedPassed: 0 });
  assert.deepEqual(s.byDevice.find((r) => r.key === 'iPhone 15').needs, { checked: 2, missed: 1, missedPassed: 1 });
  store.close();
});
