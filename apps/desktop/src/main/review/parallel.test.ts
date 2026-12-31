import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mayChangeData } from './action-policy.ts';
import { AutomaticReview, type AutoDeps } from './automatic.ts';
import { ChangeFlow, type ChangeFlowDeps } from './change-flow.ts';
import { listChanges, readChange, saveChange } from './changes.ts';
import { DataGate, DataTurn } from './data-gate.ts';
import { changeUrl, parseReviewPr } from './github.ts';
import { readReview, saveReview, startReview } from './store.ts';
import { REVIEW_LANES, ReviewTurns } from './turns.ts';
import type { AiProvider, AgentToolCall } from '@gnosis-echo/ai';
import type { PageStep } from '../browser/page-steps.ts';
import type { ActionTarget } from '../browser/page-driver.ts';
import type { ReviewContext } from './context.ts';
import type { ReviewPr, ReviewRun } from './types.ts';

/** 並んで動く AI の確認（#1701）: データの番・同時の上限・まとめる・開き直しても続ける */
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 400; i++) { if (ok()) return; await tick(5); } assert.fail(what); };
const temp = (t: TestContext) => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-parallel-')); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; };

test('データの番: 見るだけは並び、変える番は誰も見ていないときに 1 件だけ。2 件が同時に変えたがっても止まらない', async () => {
  const gate = new DataGate();
  gate.pollMs = 2;
  const go = () => false;
  const a = new DataTurn(gate, go, () => {}), b = new DataTurn(gate, go, () => {});
  await a.take('look');
  await b.take('look');
  const order: string[] = [];
  const first = a.take('change').then((stale) => { order.push('a'); return stale; });
  const second = b.take('change').then((stale) => { order.push('b'); return stale; });
  assert.equal(await first, false, '待つ間に誰も変えていない');
  await tick();
  assert.deepEqual(order, ['a'], 'a が持っている間 b は待つ');
  // 変えたい確認の後から来た「見るだけ」は、その後ろ
  const late = gate.take('look', go).then((release) => { order.push('c'); return release; });
  a.end();
  assert.equal(await second, true, '待つ間に a が変えたので、読んだ画面は古い');
  await tick();
  assert.deepEqual(order, ['a', 'b']);
  b.end();
  (await late)();
  assert.deepEqual(order, ['a', 'b', 'c']);
});

test('データの番: 待っている間に止めたら列から外れ、後ろが進む', async () => {
  const gate = new DataGate();
  gate.pollMs = 2;
  const release = await gate.take('look', () => false);
  let stop = false;
  const waiting = assert.rejects(gate.take('change', () => stop), /停止しました/);
  const behind = gate.take('look', () => false);
  stop = true;
  await waiting;
  (await behind)();
  release();
  (await gate.take('change', () => false))();
});

test('データを変えうる手の見分け: 移動・開閉は並べ、入力・ボタン・分からないものは 1 件ずつ', () => {
  const step = (action: string, more: Record<string, unknown> = {}) => ({ action, describe: 'x', ...more }) as PageStep;
  const el = (more: Partial<ActionTarget> = {}): ActionTarget => ({ name: 'x', type: 'button', autocomplete: '', href: '', dialog: '', ...more });
  for (const action of ['goto', 'reload', 'back', 'forward', 'scroll', 'hover']) assert.equal(mayChangeData(step(action), null), false, action);
  assert.equal(mayChangeData(step('click'), el({ href: 'https://example.test/list' })), false);
  assert.equal(mayChangeData(step('click'), el({ opens: true })), false);
  assert.equal(mayChangeData(step('press', { key: 'Tab' }), el()), false);
  assert.equal(mayChangeData(step('fill'), el({ type: 'search' })), false);
  assert.equal(mayChangeData(step('click'), el()), true);
  assert.equal(mayChangeData(step('click'), null), true);
  assert.equal(mayChangeData(step('click'), el({ href: 'https://example.test/list#' })), true, 'href="#" はボタンと同じ');
  assert.equal(mayChangeData(step('click'), el({ href: 'javascript:void(0)' })), true);
  assert.equal(mayChangeData(step('press', { key: 'Enter' }), el()), true);
  assert.equal(mayChangeData(step('fill'), el({ type: 'text' })), true);
  assert.equal(mayChangeData(step('select'), el()), true);
});

test('順番待ち: 上限まで並べ、始めている最中のものと動いているものを二重に数えない', async () => {
  let running = 0;
  const turns = new ReviewTurns(() => false, 3, () => running);
  turns.pollMs = 2;
  const began: string[] = [];
  const finish: Array<() => void> = [];
  const start = (key: string) => turns.take(key, (claimed) => { began.push(key); running++; claimed(); return new Promise<void>((r) => finish.push(r)); });
  const all = ['a', 'b', 'c', 'd', 'e'].map(start);
  await tick();
  assert.deepEqual(began, ['a', 'b', 'c']);
  // 項目づくりが返っても、確認はまだ動いている
  finish[0]!();
  await tick();
  assert.equal(began.length, 3);
  running--;
  await tick();
  assert.deepEqual(began, ['a', 'b', 'c', 'd']);
  running--;
  await tick();
  assert.equal(began.length, 5);
  finish.forEach((f) => f());
  await Promise.all(all);
});

const pr: ReviewPr = { url: 'https://github.com/example/app/pull/12', repo: 'example/app', number: 12, title: 'Notifications', ancestor: 'a'.repeat(40), head: 'b'.repeat(40), base: 'c'.repeat(40), files: [{ path: 'src/settings.tsx', status: 'modified' }] };
const context: ReviewContext = { baseUrl: 'https://example.test/', account: 'default', screens: [], map: '', history: '', notes: '', detail: () => '', tests: [] };
const call = (name: string, input: Record<string, unknown> = {}): AgentToolCall => ({ id: randomUUID(), name, input });

test('並んで動く 2 件: 自分のタブだけを触り、データを変えた後は、待っていた側が画面を読み直してから変える', async (t) => {
  const root = temp(t);
  const gate = new DataGate();
  gate.pollMs = 2;
  /** テスト先のデータ（2 件が同じものを見る） */
  let saved = 0;
  const holders = new Set<string>(), log: string[] = [];
  const make = (name: string) => {
    const screen = { id: 's', name: 'Settings', path: '/', sources: ['src/settings.tsx'], steps: 'Save', expected: 'Saved' };
    const run = startReview(root, pr, { after: context.baseUrl, afterSha: '', role: 'default', data: '', screens: [screen] });
    run.unmapped = [];
    run.automation = { status: 'waiting', message: '', model: 'fake', account: 'default', tests: [], skipped: [], log: [] };
    saveReview(root, run);
    let reads = 0, did = false;
    const save = () => call('act', { action: 'click', name: 'Save', describe: `${name}: Save` });
    const ai: AiProvider = { model: 'fake', label: 'Test', structured: async () => ({ refused: true }), turn: async () => {
      await tick(3);
      const next = reads === 0 ? call('read_screen') : did ? call('finish', { outcome: 'expected', actual: 'Saved', quote: 'Saved count' }) : save();
      return { text: '', calls: [next], raw: {}, usage: { input: 1, output: 1 }, stop: 'tool' };
    } };
    const deps: AutoDeps = {
      root: () => root, epoch: () => 1, ai: () => ai, lang: () => 'en', context: () => context, busy: () => false, gate,
      open: async () => { assert.equal(holders.size, 0, 'ほかの確認が変えている間は画面を開かない'); },
      read: async () => { reads++; return { url: context.baseUrl, title: 'Settings', outline: `Saved count ${saved}` }; },
      act: async (_step, _stopped, changing) => {
        if (!changing) return { ok: false, reason: 'wait', needsTurn: true };
        assert.equal(holders.size, 0, '変える手は 1 件ずつ');
        holders.add(name);
        await tick(10);
        saved++; did = true;
        log.push(name);
        holders.delete(name);
        return { ok: true };
      },
      screenshot: async () => null, endPage: () => {}, cancelTests: () => {}, capture: async (id) => readReview(root, id), tests: async () => [], testResults: () => [],
    };
    return { run, review: new AutomaticReview(deps), reads: () => reads };
  };
  const a = make('a'), b = make('b');
  await Promise.all([a.review.resume(a.run.id), b.review.resume(b.run.id)]);
  assert.equal(a.review.busy && b.review.busy, true, '2 件が並んで動く');
  await until(() => !a.review.busy && !b.review.busy, '終わらない');
  assert.equal(saved, 2);
  assert.equal(log.length, 2);
  // 後から変えた側は、断られた後の読み直しが 1 回多い（読む → 断られて読む → 変えて読む）
  assert.deepEqual([a.reads(), b.reads()].sort(), [2, 3]);
  for (const x of [a, b]) assert.equal(readReview(root, x.run.id).targets[0]!.results[0]!.observed, 'expected');
});

// ---- 変更の流れ ----
const sha = (n: number) => n.toString(16).padStart(40, '0');
const BASE = 100;
/** develop に取り込んだ MR（n 番目のコミット。1 つ前が親） */
const merged = (n: number): ReviewPr => ({ url: changeUrl(sha(n)), repo: '', number: 0, title: `MR ${n}`, head: sha(n), base: sha(n - 1), ancestor: sha(n - 1), merged: false, state: 'open', change: { branch: 'develop', ref: `!${n}` }, files: [{ path: `src/${n}.ts`, status: 'modified' }] });

/** 続ける順は頼まれた時刻の順。同じ 1 ミリ秒に頼むと順番が決まらないので、時刻が進んでから次を頼む */
const nextMs = async () => { const now = Date.now(); while (Date.now() <= now) await tick(1); };

function world(t: TestContext, root: string) {
  const runs = new Map<string, ReviewRun>(), running = new Set<string>();
  const calls = { start: [] as string[], resume: [] as string[], stopped: [] as string[] };
  const state = { epoch: 1, auto: true, absent: false, most: 0, root };
  const tabs = new Map<string, string>();
  const make = () => {
    const turns = new ReviewTurns(() => false, REVIEW_LANES, () => running.size);
    turns.pollMs = 2;
    const begin = (id: string) => { running.add(id); state.most = Math.max(state.most, running.size); };
    const deps: ChangeFlowDeps = {
      root: () => state.root, epoch: () => state.epoch, baseUrl: () => 'http://localhost:3000', turns,
      continues: async (_root, prev, next) => prev < next,
      fetch: async (ref) => {
        const { range } = parseReviewPr(ref.includes(':') ? ref : changeUrl(ref));
        if (range) return { ...merged(1), url: ref, head: range.to, base: range.from, ancestor: range.from, change: undefined };
        return merged(Number.parseInt(ref.replace('echo-change:', ''), 16));
      },
      openTab: async (p) => { const id = `t-${p.url}`; tabs.set(p.url, id); return id; },
      showTab: (url) => tabs.has(url), activeTab: () => 'human', activateTab: () => {}, tabAccount: () => 'default',
      autoStart: async (url) => {
        calls.start.push(url);
        const id = randomUUID();
        begin(id);
        const source = parseReviewPr(url);
        runs.set(id, { id, at: new Date().toISOString(), pr: { ...merged(1), url: source.url, head: source.sha ?? source.range!.to }, settings: { after: 'http://localhost:3000', afterSha: '', role: '', data: '', screens: [] }, targets: [], unmapped: [], automation: { status: 'running', message: '', model: 'm', account: 'default', skipped: [], tests: [], log: [] } });
        return runs.get(id)!;
      },
      autoResume: async (id) => { calls.resume.push(id); begin(id); runs.get(id)!.automation!.status = 'running'; return runs.get(id)!; },
      absent: () => state.absent, auto: () => ({ merge: state.auto, commit: state.auto }), setAuto: (on) => { state.auto = on; }, owns: (id) => running.has(id), busy: () => false,
      stop: (key) => { calls.stopped.push(key); }, readRun: (_root, id) => runs.get(id) ?? null, lookTab: async () => {}, changed: () => {},
    };
    return new ChangeFlow(deps);
  };
  let flow = make();
  // 途中で落ちても、順番を待っているものを終わらせる（残ると見張りのタイマーでこのファイルが終わらず、CI が時間切れになって理由も出ない）
  t.after(() => { state.epoch++; });
  return {
    calls, state, runs, running, get flow() { return flow; },
    /** 動いている確認を 1 つ終わらせる */
    finish(id = [...running][0]!) { running.delete(id); runs.get(id)!.automation!.status = 'done'; flow.ended(id, { root, interrupted: false }); },
    /** アプリを閉じて開き直す（メモリの列は消え、保存だけが残る） */
    reopen() { state.epoch++; for (const id of running) flow.ended(id, { root, interrupted: true }); running.clear(); state.epoch++; flow = make(); return flow.opened(root); },
  };
}

test('次々に来る 10 件: 止まらずに 3 件ずつ並び、溜まった分はまとめて確かめ、どの行からも結果を開ける', async (t) => {
  const root = temp(t), w = world(t, root);
  for (let i = 1; i <= 10; i++) { await w.flow.start(sha(BASE + i), 'watch', { flow: true, onlyIfNew: true, background: true, foreground: false }); await nextMs(); }
  await until(() => w.running.size === 3, '3 件が動く');
  assert.equal(w.flow.list().filter((c) => c.state === 'queued').length, 7);
  for (let i = 0; i < 20 && (w.running.size || w.flow.list().some((c) => c.state === 'queued' || c.state === 'planning')); i++) {
    if (w.running.size) w.finish();
    await tick(20);
  }
  const list = w.flow.list();
  assert.equal(list.length, 10);
  assert.ok(list.every((c) => c.run && c.state === 'done'), JSON.stringify(list.map((c) => [c.label, c.state])));
  assert.equal(w.state.most, REVIEW_LANES, '上限を超えない');
  assert.deepEqual(w.calls.stopped, [], '次の変更を理由に止めない');
  // 4〜8 件目はまとめて 1 回（4 件目の親から 8 件目まで）、残りは 1 件ずつ
  assert.equal(w.calls.start.length, 6);
  assert.ok(w.calls.start.includes(`echo-range:${sha(BASE + 3)}..${sha(BASE + 8)}`), w.calls.start.join('\n'));
  const batch = list.filter((c) => c.batch);
  assert.deepEqual(batch[0]!.batch, [4, 5, 6, 7, 8].map((n) => `!${BASE + n}`));
  assert.equal(new Set(batch.map((c) => c.run)).size, 1);
  assert.ok(listChanges(root).every((c) => !c.pending), '終わったら印は残らない');
});

test('開き直し: 順番待ちは最初から、途中の確認は残りから続ける。人が止めた分は続けない', async (t) => {
  const root = temp(t), w = world(t, root);
  for (let i = 1; i <= 5; i++) { await w.flow.start(sha(BASE + i), 'watch', { flow: true, onlyIfNew: true, background: true, foreground: false }); await nextMs(); }
  await until(() => w.running.size === 3, '3 件が動く');
  const last = listChanges(root).find((c) => c.head === sha(BASE + 5))!;
  w.flow.stop(last.id);
  await until(() => !readChange(root, last.id).pending, '止めたら印が消える');
  const half = [...w.running];
  await w.reopen();
  await until(() => w.running.size === 3, '続きが動く');
  assert.deepEqual(w.calls.resume.sort(), half.sort());
  w.finish();
  await until(() => w.calls.start.length === 4, '待っていた 1 件が始まる');
  while (w.running.size) { w.finish(); await tick(10); }
  // 一覧は作った時刻の順。同じ 1 ミリ秒に作られると順番は決まらないので、番号で見る
  const states = new Map(w.flow.list().map((c) => [c.head, c.state]));
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => states.get(sha(BASE + i))), ['done', 'done', 'done', 'done', 'idle']);
});

test('開き直し: まとめて確かめていた分は 1 回だけ続ける。自動で確かめる設定を切にしたら、自動で始まった分は続けない', async (t) => {
  const root = temp(t), w = world(t, root);
  for (let i = 1; i <= 6; i++) { await w.flow.start(sha(BASE + i), 'watch', { flow: true, onlyIfNew: true, background: true, foreground: false }); await nextMs(); }
  await until(() => w.running.size === 3, '3 件が動く');
  for (let i = 0; i < 3; i++) { w.finish(); await tick(20); }
  assert.equal(w.running.size, 1, 'まとめた 1 回');
  await w.reopen();
  await until(() => w.running.size === 1, '続く');
  assert.equal(w.calls.resume.length, 1);
  w.state.auto = false;
  await w.reopen();
  await tick(30);
  assert.equal(w.running.size, 0);
  assert.ok(listChanges(root).every((c) => !c.pending));
});

test('テスト先を替えたときは失敗と書かず、戻ったら続ける', async (t) => {
  const root = temp(t), other = temp(t), w = world(t, root);
  for (let i = 1; i <= 4; i++) { await w.flow.start(sha(BASE + i), 'watch', { flow: true, onlyIfNew: true, background: true, foreground: false }); await nextMs(); }
  await until(() => w.running.size === 3, '3 件が動く');
  w.state.root = other; w.state.epoch++;
  await tick(20);
  const waiting = listChanges(root).find((c) => c.head === sha(BASE + 4))!;
  assert.equal(waiting.error, undefined);
  assert.ok(waiting.pending);
  for (const id of [...w.running]) { w.running.delete(id); w.runs.get(id)!.automation!.status = 'stopped'; w.flow.ended(id, { root, interrupted: true }); }
  w.state.root = root; w.state.epoch++;
  await w.flow.opened(root);
  await until(() => w.calls.resume.length === 3, '3 件が続く');
  w.finish();
  await until(() => w.calls.start.length === 4, '待っていた分も始まる');
});

test('席を外した: 動いている 3 件は最後まで流し、待っている分は始めない。戻ったら動いている確認を待たずに続ける', async (t) => {
  const root = temp(t), w = world(t, root);
  for (let i = 1; i <= 5; i++) { await w.flow.start(sha(BASE + i), 'watch', { flow: true, onlyIfNew: true, background: true, foreground: false }); await nextMs(); }
  await until(() => w.running.size === 3, '3 件が動く');
  w.state.absent = true;
  w.finish(); w.finish();
  await until(() => w.flow.list().filter((c) => /席に戻ったら/.test(c.message)).length === 2, '2 件は席に戻るのを待つ');
  assert.equal(w.running.size, 1);
  assert.equal(w.calls.start.length, 3);
  w.state.absent = false;
  await w.flow.returned(root);
  await until(() => w.running.size === 3, '残りの 2 件も並んで動く');
  assert.deepEqual(w.calls.resume, [], '動いている確認は二重に始めない');
});

test('前の版: 置き換わった変更は結果か理由つきで開け、一覧の本体には混ざらない', async (t) => {
  const root = temp(t), w = world(t, root);
  for (let i = 1; i <= 3; i++) { await w.flow.start(sha(BASE + i), 'ui', { flow: false, keepOthers: true }); await nextMs(); }
  const [c, b, a] = listChanges(root);
  const at = new Date().toISOString();
  saveChange(root, { ...a!, superseded: { head: b!.head, at } });
  saveChange(root, { ...b!, error: 'AI の確認計画を読み取れませんでした', superseded: { head: c!.head, at } });
  assert.deepEqual(w.flow.list().map((x) => x.id), [c!.id]);
  assert.deepEqual(w.flow.old(0), { total: 2, changes: [] });
  const old = w.flow.old();
  assert.deepEqual(old.changes.map((x) => x.state).sort(), ['failed', 'skipped']);
  assert.match(old.changes.find((x) => x.state === 'skipped')!.message, /新しい版 0000000 に替わったので、確認していません/);
  assert.equal(w.flow.old(1).changes.length, 1);
  assert.deepEqual([...w.flow.old(1).changes, ...w.flow.old(1, 1).changes].map((x) => x.id), old.changes.map((x) => x.id), '続きから読める');
  assert.deepEqual(w.flow.old(20, 2).changes, []);
  assert.equal(w.flow.get(a!.id)?.state, 'skipped');
});
