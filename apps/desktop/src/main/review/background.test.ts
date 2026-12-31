import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { seeAway, shownCount, unreadCount } from './away-watch.ts';
import { BackgroundReview, BackgroundTabs, BackgroundTests, backgroundAccount, hasWork } from './background.ts';
import { ChangeFlow, type ChangeFlowDeps } from './change-flow.ts';
import { listChanges, newChange, saveChange } from './changes.ts';
import { changeUrl } from './github.ts';
import type { ReviewPr, ReviewRun } from './types.ts';

const BASE = 'f'.repeat(40);
const sha = (c: string) => c.repeat(40);
const pr = (head: string): ReviewPr => ({ url: changeUrl(head), repo: '', number: 0, title: head.slice(0, 1), head, base: BASE, ancestor: BASE, merged: true, state: 'merged', change: { branch: 'main' }, files: [{ path: 'src/x.ts', status: 'modified' }] });
const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok(), '待っても変わらなかった'); };

/** 変更が溜まったテスト先 2 つと、AI の代わりに手で終わらせる裏の持ち場 */
function setup(t: TestContext, over: Partial<ChangeFlowDeps> = {}) {
  const make = (...shas: string[]) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bg-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    shas.forEach((s, i) => saveChange(root, { ...newChange(pr(s), root, 'http://localhost:3000', 'watch'), at: new Date(1_800_000_000_000 + i * 1000).toISOString(), away: 'new' }));
    return root;
  };
  const one = make(sha('a'), sha('b')), two = make(sha('c'));
  const runs = new Map<string, ReviewRun>();
  const state = { on: [one, two], auto: { merge: true, commit: true }, absent: false, ready: true, owned: null as string | null, started: [] as string[], resumed: [] as string[], cancelled: 0 };
  const review: BackgroundReview = new BackgroundReview({
    targets: () => state.on, auto: () => state.auto, absent: () => state.absent, ready: () => state.ready,
    station: () => ({ opened: (root) => flow.opened(root), idle: () => state.owned === null && !flow.working }),
    cancelTests: () => { state.cancelled++; }, changed: () => {},
  });
  review.pollMs = 5;
  const current = () => { if (!review.root) throw new Error('none'); return review.root; };
  const base: ChangeFlowDeps = {
    root: current, epoch: () => review.epoch, baseUrl: () => 'http://localhost:3000',
    fetch: async (ref) => pr(ref.slice('echo-change:'.length)),
    openTab: async (p) => `t-${p.head[0]}`, showTab: () => false, activeTab: () => 't-human', activateTab: () => {}, lookTab: async () => {},
    autoStart: async (url) => {
      const id = randomUUID(), p = pr(url.slice('echo-change:'.length));
      runs.set(id, { id, at: new Date().toISOString(), pr: p, settings: { after: 'http://localhost:3000', afterSha: '', role: 'default', data: '', screens: [] }, targets: [], unmapped: [], automation: { status: 'running', message: '', model: 'm', account: 'default', skipped: [], tests: [], log: [] } });
      state.owned = id; state.started.push(p.head[0]);
      return runs.get(id)!;
    },
    autoResume: async (id) => { state.owned = id; state.resumed.push(runs.get(id)!.pr.head[0]); return runs.get(id)!; },
    absent: () => state.absent, auto: () => state.auto, setAuto: () => {}, owns: (id) => state.owned === id, busy: () => state.owned !== null, stop: () => {},
    readRun: (_root, id) => runs.get(id) ?? null, changed: () => {}, unread: true,
    ...over,
  };
  const make2 = (d: Partial<ChangeFlowDeps>) => { const f = new ChangeFlow({ ...base, ...d }); f['turns'].pollMs = 5; return f; };
  const flow = make2({});
  /** 動いている確認を終わらせる。interrupted = 人がテスト先を開いて切れた */
  const finish = (root: string, interrupted = false) => { const id = state.owned!; if (!interrupted) runs.get(id)!.automation!.status = 'done'; state.owned = null; flow.ended(id, { root, interrupted }); };
  return { one, two, state, review, flow, finish, make: make2 };
}

test('裏の確認: on のテスト先を 1 つずつ、古い変更から確かめ、終わった分だけを件数に数える', async (t) => {
  const r = setup(t);
  assert.equal(unreadCount(r.one), 0);
  const done = r.review.kick();
  await until(() => r.state.started.length === 1 && r.state.owned !== null);
  assert.equal(r.review.root, r.one);
  assert.equal(unreadCount(r.one), 0, '確かめている間は数えない');
  r.finish(r.one);
  await until(() => r.state.started.length === 2 && r.state.owned !== null);
  assert.equal(unreadCount(r.one), 1);
  r.finish(r.one);
  await until(() => r.state.started.length === 3 && r.state.owned !== null);
  assert.equal(r.review.root, r.two);
  r.finish(r.two);
  await done;
  assert.deepEqual(r.state.started, ['a', 'b', 'c']);
  assert.equal(r.review.root, null);
  assert.deepEqual([unreadCount(r.one), unreadCount(r.two)], [2, 1]);
  // 終わったものは、次の回で確かめ直さない
  await r.review.kick();
  assert.equal(r.state.started.length, 3);
  // 一覧を見たら消える
  assert.equal(seeAway(r.one, () => true), true);
  assert.equal(unreadCount(r.one), 0);
  assert.equal(seeAway(r.one, () => true), false);
});

test('裏の確認: off のテスト先は確かめない。人の作業が動いている間は始めず、空いたら始める', async (t) => {
  const r = setup(t);
  r.state.on = [r.two];
  r.state.ready = false;
  await r.review.kick();
  assert.deepEqual(r.state.started, []);
  r.state.ready = true;
  const done = r.review.kick();
  await until(() => r.state.owned !== null);
  r.finish(r.two);
  await done;
  assert.deepEqual(r.state.started, ['c']);
  assert.ok(hasWork(r.one, r.state.auto));
});

test('裏の確認: 取り込みだけが入のテスト先では、手元のコミットは確かめず、取り込んだ PR だけを確かめる', async (t) => {
  const r = setup(t);
  r.state.on = [r.one];
  r.state.auto = { merge: true, commit: false };
  assert.equal(hasWork(r.one, r.state.auto), false);
  await r.review.kick();
  assert.deepEqual(r.state.started, []);
  const merged = listChanges(r.one).find((c) => c.head === sha('b'))!;
  saveChange(r.one, { ...merged, label: '#12' });
  assert.equal(hasWork(r.one, r.state.auto), true);
  const done = r.review.kick();
  await until(() => r.state.owned !== null);
  r.finish(r.one);
  await done;
  assert.deepEqual(r.state.started, ['b']);
  assert.equal(unreadCount(r.one), 1);
  // 一覧を見ると件数は消え、切の種類の変更には番を待つ印を残さない
  assert.equal(seeAway(r.one, (label) => label.startsWith('#')), true);
  assert.equal(unreadCount(r.one), 0);
  assert.equal(listChanges(r.one).filter((c) => c.away).length, 0);
});

test('裏の確認: 席を外している間は自動の確認を始めず、人が頼んだ分だけ続ける。戻ったら始める', async (t) => {
  const r = setup(t);
  r.state.on = [r.one];
  r.state.absent = true;
  assert.equal(hasWork(r.one, r.state.auto, true), false);
  await r.review.kick();
  assert.deepEqual(r.state.started, []);
  // 自動で頼まれて待っている分も始めない。人が頼んだ分は続ける
  const [b, a] = ['b', 'a'].map((x) => listChanges(r.one).find((c) => c.head === sha(x))!);
  saveChange(r.one, { ...a, pending: { at: a.at, auto: true } });
  assert.equal(hasWork(r.one, r.state.auto, true), false);
  saveChange(r.one, { ...b, pending: { at: b.at, auto: false } });
  const asked = r.review.kick();
  await until(() => r.state.owned !== null);
  r.finish(r.one);
  await asked;
  assert.deepEqual(r.state.started, ['b']);
  assert.equal(unreadCount(r.one), 1);
  r.state.absent = false;
  const back = r.review.kick();
  await until(() => r.state.started.length === 2 && r.state.owned !== null);
  r.finish(r.one);
  await back;
  assert.deepEqual(r.state.started, ['b', 'a']);
});

test('裏の確認: 途中で人がそのテスト先を開いたら手を離し、開いた側が続きから確かめる。件数には数えない', async (t) => {
  const r = setup(t);
  r.state.on = [r.one];
  const done = r.review.kick();
  await until(() => r.state.owned !== null);
  r.review.release(r.two);
  assert.equal(r.review.root, r.one, '別のテスト先を開いても続ける');
  r.review.release(r.one);
  r.state.on = [];
  assert.equal(r.review.root, null);
  assert.equal(r.state.cancelled, 1);
  // 開いた側は、裏が離すまで待ってから続ける（同じ確認を 2 つ動かさない）
  const front = r.make({ root: () => r.one, epoch: () => 100, unread: false });
  const opened = front.opened(r.one);
  await new Promise((x) => setTimeout(x, 30));
  assert.deepEqual(r.state.resumed, []);
  r.finish(r.one, true);
  await done;
  await opened;
  await until(() => r.state.resumed.length === 1);
  assert.deepEqual(r.state.resumed, ['a']);
  assert.equal(unreadCount(r.one), 0);
  assert.equal(listChanges(r.one).filter((c) => c.error).length, 0);
  // 残りも開いた側が並べている。片付けて終える
  const id = r.state.owned!;
  r.state.owned = null;
  front.ended(id, { root: r.one, interrupted: false });
  await until(() => r.state.started.length === 2);
  assert.equal(unreadCount(r.one), 0);
});

test('裏の確認: 始められなかった変更は理由を残して件数に数え、くり返さない', async (t) => {
  let tries = 0;
  const r = setup(t, { openTab: async () => { tries++; throw new Error('ログインできません'); } });
  r.state.on = [r.two];
  await r.review.kick();
  await r.review.kick();
  assert.equal(tries, 1);
  assert.equal(unreadCount(r.two), 1);
  assert.match(listChanges(r.two)[0].error ?? '', /ログインできません/);
});

test('裏の確認: 前に出しているテスト先にタブが無くても、裏で開いたタブを終わったら片付ける', async (t) => {
  const closed: string[] = [];
  const r = setup(t, { activeTab: () => null, endAutoTab: (id) => { closed.push(id); } });
  r.state.on = [r.two];
  const done = r.review.kick();
  await until(() => r.state.owned !== null && Boolean(listChanges(r.two)[0].run));
  assert.deepEqual(closed, []);
  r.finish(r.two);
  await done;
  assert.deepEqual(closed, ['t-c']);
});

test('裏の確認のテスト: 流している間も人の作業は断らず、人がテストを始めたら手を離して止まるまで待つ', async () => {
  let busy = false, released = 0, stop = () => {};
  const tests: BackgroundTests = new BackgroundTests({ busy: () => busy, cancel: () => stop(), release: () => { released++; tests.cancel(); } });
  tests.pollMs = 2;
  assert.equal(tests.yield(), null, '流していなければ待たずに始める');
  // 人が始めたテストは断る理由になり、裏の側からは止めない
  busy = true;
  let cancelled = false;
  stop = () => { cancelled = true; };
  assert.equal(tests.blocksPeople, true);
  tests.cancel();
  assert.equal(cancelled, false);
  // 裏の確認のテスト
  const order: string[] = [];
  const work = tests.run(() => new Promise<void>((done) => { stop = () => setTimeout(() => { busy = false; order.push('止まった'); done(); }, 10); }));
  assert.equal(tests.blocksPeople, false, '会話・ログイン・切り替えは断らない');
  await tests.yield()!.then(() => order.push('人のテストを始める'));
  await work;
  assert.deepEqual(order, ['止まった', '人のテストを始める']);
  assert.equal(released, 1);
  assert.equal(tests.yield(), null);
  // 失敗しても、流している印を残さない
  await assert.rejects(tests.run(async () => { throw new Error('落ちた'); }));
  assert.equal(tests.yield(), null);
});

test('裏の確認が使うアカウント: ログインを保存したもの → 登録したもの → 無し（既定）の順', () => {
  const accounts = [{ id: 'default', implicit: true }, { id: 'member' }, { id: 'admin' }];
  assert.equal(backgroundAccount(accounts, (id) => id === 'admin'), 'admin');
  assert.equal(backgroundAccount(accounts, (id) => id !== 'default'), 'member');
  assert.equal(backgroundAccount(accounts, () => false), 'member');
  assert.equal(backgroundAccount([accounts[0]], () => false), undefined);
});

test('裏の確認: 終わったと知らせるときには、もう件数に数えている（知らせで数え直す左上の数字が 1 つ遅れない）', async (t) => {
  let shown = 0;
  const r = setup(t, { changed: () => { shown = unreadCount(r.one); } });
  r.state.on = [r.one];
  const done = r.review.kick();
  for (const n of [1, 2]) {
    await until(() => r.state.started.length === n && r.state.owned !== null);
    r.finish(r.one);
    assert.equal(shown, n);
  }
  await done;
});

test('裏の確認のタブ: 自分で開いたタブだけを閉じ、人が開いていたその変更のタブは使っても残す', async () => {
  const calls: string[] = [];
  const tabs = new BackgroundTabs({ begin: (id) => calls.push(`begin ${id}`), end: (id) => calls.push(`end ${id}`), endLease: async (lease) => { calls.push(`lease ${lease}`); } });
  tabs.begin('human');
  await tabs.close('human');
  assert.deepEqual(calls, [], '人のタブには、AI のタブの印も付けず、閉じもしない');
  tabs.opened('own');
  tabs.begin('own');
  await tabs.close('own');
  tabs.opened('leased', 'review#1');
  await tabs.close('leased');
  assert.deepEqual(calls, ['begin own', 'end own', 'lease review#1']);
  // 閉じた後に同じ id を人が使っていても、もう閉じない
  await tabs.close('own');
  assert.equal(calls.length, 3);
});

test('左上の件数: 自動の確認が無効なテスト先には、まだ見ていない変更が残っていても出さない', (t) => {
  const r = setup(t);
  for (const c of listChanges(r.one)) saveChange(r.one, { ...c, unread: true });
  assert.equal(shownCount(r.one, () => true), 2);
  assert.equal(shownCount(r.one, () => false), 0);
  assert.equal(unreadCount(r.one), 2, '印は残るので、有効に戻せばまた出る');
  assert.equal(shownCount(r.one, () => { throw new Error('設定が読めない'); }), 0);
});
