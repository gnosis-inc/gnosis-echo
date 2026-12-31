import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { changeSummary, changeView, findChange, listChanges, newChange, readChange, readChangeAuto, saveChange, validateChange, writeChangeAuto } from './changes.ts';
import { AiMeter } from './ai-meter.ts';
import { ChangeFlow, type ChangeFlowDeps } from './change-flow.ts';
import { changeUrl } from './github.ts';
import type { ReviewPr, ReviewRun } from './types.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const commit = (sha: string, branch = 'feat/x', title = 'feat: x'): ReviewPr => ({ url: changeUrl(sha), repo: '', number: 0, title, head: sha, base: C, ancestor: C, merged: false, state: 'open', change: { branch }, files: [{ path: 'src/x.ts', status: 'modified' }] });
const run = (id: string, pr: ReviewPr, automation?: Partial<NonNullable<ReviewRun['automation']>>, targets: ReviewRun['targets'] = []): ReviewRun => ({
  id, at: new Date().toISOString(), pr, settings: { after: 'http://localhost:3000', afterSha: '', role: 'default', data: '', screens: [] }, targets, unmapped: ['README.md'],
  ...(automation ? { automation: { status: 'running', message: 'AI が確認中: 設定', model: 'm', account: 'default', skipped: [{ file: 'src/api.ts', reason: 'no ui' }], tests: [{ id: 't1', title: 'T', reason: '', state: 'passed' }, { id: 't2', title: 'U', reason: '', state: 'pending' }], log: [{ at: '2026-11-08T00:00:00.000Z', text: 'AI が確認中: 設定' }], ...automation } } : {}),
});
function temp(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-changes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('変更の保存: 書いて読み戻せ、壊れた・名前の違うものは断る。設定の既定は off', async (t) => {
  const root = temp(t);
  // 許可はアプリの保存領域にテスト先の鍵で（プロジェクトのフォルダには置かない）
  const userData = path.join(root, 'userData');
  const off = { merge: false, commit: false }, both = { merge: true, commit: true };
  assert.deepEqual(readChangeAuto(userData, 'k1'), off);
  assert.deepEqual(writeChangeAuto(userData, 'k1', true), both);
  assert.deepEqual(readChangeAuto(userData, 'k1'), both);
  assert.deepEqual(readChangeAuto(userData, 'k2'), off);
  assert.deepEqual(readChangeAuto(userData, ''), off);
  assert.deepEqual(readChangeAuto(userData, 'constructor'), off);
  // 片方だけ変える
  writeChangeAuto(userData, 'k1', false, 'commit');
  assert.deepEqual(readChangeAuto(userData, 'k1'), { merge: true, commit: false });
  writeChangeAuto(userData, 'k1', false);
  assert.deepEqual(readChangeAuto(userData, 'k1'), off);
  // 1 つの設定だった頃の保存（true）は両方とも入。片方を切っても、もう片方は入のまま
  fs.writeFileSync(path.join(userData, 'changes-auto.json'), JSON.stringify({ k1: true }));
  assert.deepEqual(readChangeAuto(userData, 'k1'), both);
  assert.deepEqual(writeChangeAuto(userData, 'k1', false, 'merge'), { merge: false, commit: true });
  assert.equal(fs.existsSync(path.join(root, '_local', 'changes', 'settings.json')), false);
  const change = saveChange(root, newChange(commit(A), root, 'http://localhost:3000', 'hook'));
  assert.equal(change.label, 'aaaaaaa');
  assert.equal(change.branch, 'feat/x');
  assert.deepEqual(readChange(root, change.id), change);
  assert.equal(findChange(root, changeUrl(A))?.id, change.id);
  assert.equal(findChange(root, changeUrl(B)), undefined);
  assert.throws(() => readChange(root, '../x'));
  // 相手が置いた FIFO・リンクは読まない（readFileSync で固まらない）
  if (process.platform !== 'win32') {
    const { execFileSync } = await import('node:child_process');
    const { changesDir } = await import('./changes.ts');
    const fifo = path.join(changesDir(root), '2b4f2c7e-0000-4000-8000-000000000009.json');
    execFileSync('mkfifo', [fifo]);
    assert.throws(() => readChange(root, '2b4f2c7e-0000-4000-8000-000000000009'), /正しくありません/);
    assert.equal(listChanges(root).length, 1);
    fs.rmSync(fifo);
  }
  assert.throws(() => validateChange({ ...change, url: 'file:///etc/passwd' }));
  assert.throws(() => validateChange({ ...change, head: B }));
  assert.throws(() => validateChange({ ...change, trigger: 'evil' }));
  assert.ok(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').includes('_local/'));
});

test('行の数え方と状態: AI が流した・人が触る・判定だけ。止めたときは最後の操作を添える', (t) => {
  const root = temp(t);
  const change = saveChange(root, newChange(commit(A), root, 'http://x', 'cli'));
  const at = new Date().toISOString();
  const targets: ReviewRun['targets'] = [
    { id: '1', name: 'A', path: '/a', sources: [], steps: '', expected: '', reasons: [], evidence: [], results: [{ at, state: 'judgement', observed: 'expected', actual: '', evidence: [], method: 'ai', versionSource: 'unknown' }] },
    { id: '2', name: 'B', path: '/b', sources: [], steps: '', expected: '', reasons: [], evidence: [], results: [{ at, state: 'blocked', observed: 'blocked', actual: 'login', evidence: [], method: 'ai', versionSource: 'unknown' }] },
    { id: '3', name: 'C', path: '/c', sources: [], steps: '', expected: '', reasons: [], evidence: [], results: [] },
  ];
  const r = run('r1', commit(A), { status: 'waiting', message: '人の対応が必要な項目があります' }, targets);
  assert.deepEqual(changeSummary(r), { needsReview: 3, ai: 1, human: 2, judgement: 2, tests: 2, testsPassed: 1 });
  // 人が判断した画面は「人」に数える（AI の実績にしない）
  const manual = run('r2', commit(A), {}, [{ ...targets[0], results: [{ at, state: 'expected', actual: '', evidence: [], method: 'manual', versionSource: 'user' }] }]);
  assert.deepEqual(changeSummary(manual), { needsReview: 0, ai: 0, human: 1, judgement: 2, tests: 2, testsPassed: 1 });
  assert.equal(changeView(change, null, false, root).state, 'idle');
  assert.equal(changeView(change, null, true, root).state, 'planning');
  assert.equal(changeView({ ...change, error: 'AI なし' }, r, false, root).state, 'failed');
  const waiting = changeView(change, r, false, root);
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.current, true);
  assert.equal(changeView({ ...change, root: path.join(root, 'other') }, r, false, root).current, false);
  const stopped = changeView(change, run('r1', commit(A), { status: 'stopped', message: '自動確認を停止しました', log: [{ at, text: 'AI が確認中: 設定' }, { at, text: '自動確認を停止しました' }] }), false, root);
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.message, '自動確認を停止しました · AI が確認中: 設定');
});

/** 流れの相手（アプリの代わり）。開いたタブ・始めた確認・止めた回数を覚える */
function fakeDeps(root: string, over: Partial<ChangeFlowDeps> = {}) {
  const runs = new Map<string, ReviewRun>();
  const calls = { looked: [] as string[], openTab: [] as string[], autoStart: [] as string[], pinned: [] as string[], stop: 0, activated: [] as string[], changed: 0 };
  let active = 't-human';
  let owned: string | null = null;
  let auto = { merge: false, commit: false };
  const deps: ChangeFlowDeps = {
    root: () => root, epoch: () => 1, baseUrl: () => 'http://localhost:3000',
    fetch: async (ref) => commit(ref.startsWith('echo-change:') ? ref.slice('echo-change:'.length) : ref, ref.includes(B) ? 'feat/x' : 'feat/x'),
    openTab: async (pr) => { calls.openTab.push(pr.url); active = `t-ai-${pr.head.slice(0, 1)}`; return active; },
    showTab: (url) => calls.openTab.includes(url),
    activeTab: () => active,
    activateTab: (id) => { calls.activated.push(id); active = id; },
    autoStart: async (url, tabId) => { calls.autoStart.push(url); calls.pinned.push(tabId); const id = randomUUID(); const r = run(id, commit(url.slice('echo-change:'.length)), {}); runs.set(id, r); owned = id; return r; },
    auto: () => auto, setAuto: (on, kind) => { auto = kind ? { ...auto, [kind]: on } : { merge: on, commit: on }; },
    owns: (id) => owned === id, busy: () => false, stop: () => { calls.stop++; owned = null; },
    readRun: (_root, id) => runs.get(id) ?? null,
    lookTab: async (r, target) => { calls.looked.push(`${r.id}:${target.id}`); },
    changed: () => { calls.changed++; },
    ...over,
  };
  return { deps, calls, runs, release: () => { owned = null; } };
}

test('流れ: コミットを変更にして AI のタブを開き流し始める。自動のトリガーは人のタブを奪わず、同じ変更は 2 度流さない', async (t) => {
  const root = temp(t);
  const { deps, calls } = fakeDeps(root);
  const flow = new ChangeFlow(deps);
  const first = await flow.start(A, 'hook', { flow: true, onlyIfNew: true, foreground: false });
  assert.equal(first.started, true);
  assert.equal(first.change.state, 'running');
  assert.deepEqual(calls.openTab, [changeUrl(A)]);
  assert.deepEqual(calls.autoStart, [changeUrl(A)]);
  // 縛るのは開いた AI のタブ。人が見ていたタブに戻す
  assert.deepEqual(calls.pinned, ['t-ai-a']);
  assert.deepEqual(calls.activated, ['t-human']);
  const again = await flow.start(A, 'hook', { flow: true, onlyIfNew: true });
  assert.equal(again.started, false);
  assert.equal(calls.autoStart.length, 1);
  assert.equal(flow.list().length, 1);
  assert.match(flow.list()[0].run ?? '', /^[a-f0-9-]{36}$/);
});

test('流れ: 自動の確認が裏で開いたタブは、終わったら片付ける。前からあったタブ・人が始めた確認のタブは片付けない', async (t) => {
  const root = temp(t);
  const begun: string[] = [], ended: string[] = [];
  const open = ['t-human'];
  const { deps, runs, release } = fakeDeps(root, { tabIds: () => open, beginAutoTab: (id) => { begun.push(id); }, endAutoTab: (id) => { ended.push(id); } });
  const flow = new ChangeFlow(deps);
  const finish = (sha: string) => { const id = [...runs.values()].find((r) => r.pr.head === sha)!.id; release(); flow.ended(id); };
  await flow.start(A, 'watch', { flow: true, foreground: false });
  assert.deepEqual(begun, ['t-ai-a']);
  assert.deepEqual(ended, [], '動いている間は片付けない');
  finish(A);
  finish(A);
  assert.deepEqual(ended, ['t-ai-a']);
  open.push('t-ai-b');
  await flow.start(B, 'watch', { flow: true, foreground: false });
  finish(B);
  await flow.start(C, 'ui', { flow: true });
  finish(C);
  assert.deepEqual(begun, ['t-ai-a']);
  assert.deepEqual(ended, ['t-ai-a']);
});

test('流れ: 自動の確認のタブを開いている間に止めても、開いたタブを片付ける', async (t) => {
  const root = temp(t);
  const ended: string[] = [];
  let opened: (() => void) | undefined;
  const { deps, calls } = fakeDeps(root, { tabIds: () => ['t-human'], endAutoTab: (id) => { ended.push(id); } });
  const openTab = deps.openTab;
  deps.openTab = async (...args) => { await new Promise<void>((resolve) => { opened = resolve; }); return openTab(...args); };
  const flow = new ChangeFlow(deps);
  const started = await flow.start(A, 'watch', { flow: true, background: true, foreground: false });
  for (let i = 0; i < 50 && !opened; i++) await new Promise((r) => setTimeout(r, 10));
  flow.stop(started.change.id);
  opened!();
  for (let i = 0; i < 50 && ended.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(ended, ['t-ai-a']);
  assert.deepEqual(calls.activated, ['t-human']);
  assert.equal(calls.autoStart.length, 0);
});

test('流れ: 自動の確認が始められない・始まった時点で終わっているときも、開いたタブを片付ける', async (t) => {
  const root = temp(t);
  const ended: string[] = [];
  const { deps } = fakeDeps(root, { tabIds: () => ['t-human'], endAutoTab: (id) => { ended.push(id); }, autoStart: async () => { throw new Error('AI なし'); } });
  await assert.rejects(new ChangeFlow(deps).start(A, 'watch', { flow: true, foreground: false }), /AI なし/);
  assert.deepEqual(ended, ['t-ai-a']);
  const over = fakeDeps(root, { tabIds: () => ['t-human'], endAutoTab: (id) => { ended.push(id); }, owns: () => false });
  await new ChangeFlow(over.deps).start(B, 'watch', { flow: true, foreground: false });
  assert.deepEqual(ended, ['t-ai-a', 't-ai-b']);
});

test('流れ: 同じブランチの新しいコミットは前の確認を止めて置き換え、一覧には新しい方だけ残る', async (t) => {
  const root = temp(t);
  const { deps, calls } = fakeDeps(root);
  const flow = new ChangeFlow(deps);
  await flow.start(A, 'cli', { flow: true });
  const next = await flow.start(B, 'cli', { flow: true });
  assert.equal(calls.stop, 1);
  assert.equal(next.change.head, B);
  assert.deepEqual(flow.list().map((c) => c.head), [B]);
  const all = listChanges(root);
  assert.equal(all.find((c) => c.head === A)?.superseded?.head, B);
  // 自動のトリガーで AI が無いときは、行だけ足して理由を残す
  const off = await flow.start(C, 'watch', { flow: false });
  assert.equal(off.started, false);
  assert.equal(off.change.state, 'idle');
});

test('流れ: 続きのコミットが来ても、確かめている最中の確認は止めずに最後まで流し、待っている方だけ新しいものに替える（#1683）', async (t) => {
  const root = temp(t);
  let busy = false;
  const { deps, calls, release } = fakeDeps(root, { continues: async () => true, busy: () => busy });
  const flow = new ChangeFlow(deps);
  await flow.start(A, 'watch', { flow: true });
  busy = true;
  await flow.start(B, 'watch', { flow: true, background: true });
  await flow.start(C, 'watch', { flow: true, background: true });
  assert.equal(calls.stop, 0);
  assert.deepEqual(Object.fromEntries(flow.list().map((c) => [c.head, c.state])), { [A]: 'running', [C]: 'queued' });
  assert.equal(listChanges(root).find((c) => c.head === B)?.superseded?.head, C);
  busy = false; release();
  for (let i = 0; i < 100 && calls.autoStart.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.autoStart, [changeUrl(A), changeUrl(C)]);
});

test('流れ: 取り込んだ PR / MR はそれぞれ別の変更なので、待っていても終わっていても置き換えず、順に全部確かめる（#1683）', async (t) => {
  const root = temp(t);
  let busy = false;
  const refs: Record<string, string> = { [A]: '!1', [B]: '!2', [C]: '!3' };
  const { deps, calls, release } = fakeDeps(root, { continues: async () => true, busy: () => busy, fetch: async (ref) => { const pr = commit(ref.replace('echo-change:', ''), 'develop'); return { ...pr, change: { branch: 'develop', ref: refs[pr.head] } }; } });
  const flow = new ChangeFlow(deps);
  await flow.start(A, 'watch', { flow: true });
  busy = true;
  await flow.start(B, 'watch', { flow: true, background: true });
  await flow.start(C, 'watch', { flow: true, background: true });
  busy = false; release();
  for (let i = 0; i < 100 && calls.autoStart.length < 3; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.autoStart, [changeUrl(A), changeUrl(B), changeUrl(C)]);
  assert.equal(calls.stop, 0);
  assert.equal(flow.list().length, 3);
});

test('流れ: 開いていない間に見つけて確認の番を待つ PR / MR は、次の取り込みで置き換えない。取り込みの確認が切なら置き換える（#1683）', async (t) => {
  for (const auto of [true, false]) {
    const root = temp(t);
    const fetch = async (ref: string) => { const pr = commit(ref.replace('echo-change:', ''), 'develop'); return { ...pr, change: { branch: 'develop', ref: pr.head === A ? '!1' : '!2' } }; };
    const { deps } = fakeDeps(root, { continues: async () => true, auto: () => ({ merge: auto, commit: !auto }), fetch });
    saveChange(root, { ...newChange(await fetch(A), root, '', 'watch'), away: 'new' });
    await new ChangeFlow(deps).start(B, 'watch', { flow: false });
    assert.equal(Boolean(listChanges(root).find((c) => c.head === A)?.superseded), !auto);
  }
});

test('流れ: 書き直したコミットなら前の確認を止め、止めた理由を渡す（#1683）', async (t) => {
  const root = temp(t);
  const reasons: Array<string | undefined> = [];
  const { deps } = fakeDeps(root, { continues: async () => false });
  const stop = deps.stop;
  deps.stop = (key, reason) => { reasons.push(reason); stop(key, reason); };
  const flow = new ChangeFlow(deps);
  await flow.start(A, 'watch', { flow: true });
  await flow.start(B, 'watch', { flow: true });
  assert.deepEqual(reasons, ['同じブランチの別の版に替わったので、自動確認を止めました']);
  assert.deepEqual(flow.list().map((c) => c.head), [B]);
});

test('流れ: 流し始められなければ理由を行に残し、流し直せる。介入は AI を止めてタブを見せる', async (t) => {
  const root = temp(t);
  let fail = true;
  const { deps, calls } = fakeDeps(root, { autoStart: async () => { if (fail) throw new Error('自動確認には設定で AI を接続してください'); return run(randomUUID(), commit(A), {}); } });
  const flow = new ChangeFlow(deps);
  await assert.rejects(flow.start(A, 'cli', { flow: true }), /AI を接続/);
  const failed = flow.list()[0];
  assert.equal(failed.state, 'failed');
  assert.match(failed.message, /AI を接続/);
  fail = false;
  const retry = await flow.start(A, 'ui', { flow: true });
  assert.equal(retry.started, true);
  assert.equal(retry.change.error, undefined);
  const after = flow.intervene(retry.change.id);
  assert.equal(after.id, retry.change.id);
  assert.ok(calls.openTab.includes(changeUrl(A)));
  assert.throws(() => flow.remove('not-an-id'));
  flow.remove(retry.change.id);
  assert.equal(flow.list().length, 0);
});

test('監視が拾ったコミットは今のテスト先のときだけ。on なら流し、off なら行だけ', async (t) => {
  const root = temp(t);
  const { deps, calls } = fakeDeps(root);
  const flow = new ChangeFlow(deps);
  await flow.detected(path.join(root, 'elsewhere'), A);
  assert.equal(flow.list().length, 0);
  await flow.detected(root, A);
  assert.equal(flow.list()[0].state, 'idle');
  assert.equal(calls.autoStart.length, 0);
  flow.setAuto(true);
  await flow.detected(root, B);
  // 裏で流すので、始まるまで少し待つ
  for (let i = 0; i < 50 && calls.autoStart.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls.autoStart, [changeUrl(B)]);
  assert.deepEqual(flow.list().map((c) => c.head), [B]);
});

test('自動で確かめる: 取り込みとコミットを分ける。まとめて届いた取り込みは途中の PR / MR も 1 件ずつ古い順に流す', async (t) => {
  const D = 'd'.repeat(40), refs: Record<string, string> = { [A]: '#1', [C]: '#3', [D]: '#4' };
  const fetch = async (ref: string) => {
    const head = ref.replace('echo-change:', ''), pr = commit(head, 'develop');
    // 途中のコミットはどのブランチの先頭でもない
    return { ...pr, change: { branch: head === D || head === B ? 'develop' : '', ...(refs[head] ? { ref: refs[head] } : {}) } };
  };
  const make = (kind: 'merge' | 'commit') => {
    const root = temp(t), asked: string[] = [];
    // 新しい順。B は PR / MR でないコミット
    const made = fakeDeps(root, { fetch, continues: async () => true, busy: () => false, owns: () => false,
      between: async (_root, from, to) => { asked.push(`${from}..${to}`); return [D, C, B, A].map((sha) => ({ sha })); } });
    const flow = new ChangeFlow(made.deps);
    flow.setAuto(true, kind);
    return { ...made, root, asked, flow };
  };
  const settle = async (calls: { autoStart: string[] }, n: number) => { for (let i = 0; i < 100 && calls.autoStart.length < n; i++) await new Promise((r) => setTimeout(r, 10)); await new Promise((r) => setTimeout(r, 50)); };
  const E = 'e'.repeat(40);

  const merge = make('merge');
  await merge.flow.detected(merge.root, D, E);
  assert.deepEqual(merge.asked, [`${E}..${D}`]);
  assert.deepEqual(listChanges(merge.root).map((c) => c.label).sort(), ['#1', '#3', '#4']);
  assert.ok(listChanges(merge.root).every((c) => c.branch === 'develop' && !c.superseded));
  await settle(merge.calls, 1);
  assert.ok(merge.calls.autoStart.length > 0);
  // 取り込みだけ入なら、手元のコミットは行だけ
  const before = merge.calls.autoStart.length;
  await merge.flow.detected(merge.root, B, null);
  await settle(merge.calls, before + 1);
  assert.ok(!merge.calls.autoStart.includes(changeUrl(B)));

  // 席を外している間にまとめて届いた取り込みは、途中の PR / MR も全部待たせる。手元のコミットは切なので待たせない
  const gone = make('merge');
  gone.deps.absent = () => true;
  await gone.flow.detected(gone.root, D, E);
  await gone.flow.detected(gone.root, B, null);
  assert.deepEqual(listChanges(gone.root).filter((c) => c.pending).map((c) => c.label).sort(), ['#1', '#3', '#4']);
  await gone.flow.returned(gone.root);
  assert.equal(gone.calls.autoStart.length, 0);

  // 監視より先に一覧が行を作っていても（changes list・「変更」を開いた）、途中の取り込みを流す。人が消した行は拾い直さない
  const listed = make('merge');
  listed.deps.recent = async () => [D, C, A].map((sha) => ({ sha, url: changeUrl(sha), at: new Date().toISOString() }));
  await listed.flow.pickRecent();
  assert.equal(listChanges(listed.root).length, 3);
  listed.flow.remove(findChange(listed.root, changeUrl(A))!.id);
  await listed.flow.detected(listed.root, D, E);
  const rows = listChanges(listed.root);
  assert.deepEqual(rows.map((c) => c.label).sort(), ['#3', '#4']);
  assert.ok(rows.every((c) => c.branch === 'develop' && !c.superseded && (c.run || c.pending)));

  const local = make('commit');
  await local.flow.detected(local.root, D, E);
  assert.deepEqual(local.asked, []);
  await settle(local.calls, 1);
  assert.deepEqual(local.calls.autoStart, []);
  assert.deepEqual(listChanges(local.root).map((c) => c.label), ['#4']);
  await local.flow.detected(local.root, B, D);
  await settle(local.calls, 1);
  assert.deepEqual(local.calls.autoStart, [changeUrl(B)]);
  // hook（changes start --auto）も同じ決まり
  const hook = await local.flow.start(C, 'hook', { flow: true, auto: true });
  assert.equal(hook.started, false);
  assert.match(hook.reason ?? '', /自動で確かめる/);
});

test('流れ: 確認項目を作っている最中に介入・止めると AI を止め、タブを引き取った後に AI が動き出さない', async (t) => {
  const root = temp(t);
  let release: (() => void) | null = null;
  const stopped = { count: 0 };
  let made: ReviewRun | null = null;
  const { deps } = fakeDeps(root, {
    autoStart: (url) => new Promise((resolve) => { release = () => { made = run(randomUUID(), commit(url.slice('echo-change:'.length)), { status: 'stopped', message: '自動確認を停止しました' }); resolve(made); }; }),
    owns: (id) => made?.id === id,
    readRun: (_root, id) => (made?.id === id ? made : null),
    stop: () => { stopped.count++; },
  });
  const flow = new ChangeFlow(deps);
  const started = await flow.start(A, 'ui', { flow: true, background: true });
  assert.equal(started.change.state, 'planning');
  for (let i = 0; i < 50 && !release; i++) await new Promise((r) => setTimeout(r, 10));
  // 準備中の介入: 止める要求が AI に届く
  flow.intervene(started.change.id);
  assert.equal(stopped.count, 1);
  assert.throws(() => flow.remove(started.change.id), /止めてください/);
  release!();
  for (let i = 0; i < 50 && flow.list()[0]?.state === 'planning'; i++) await new Promise((r) => setTimeout(r, 10));
  // 計画が返っても、止めた印のまま（AutomaticReview の stop で止まる）
  assert.ok(stopped.count >= 2);
  assert.equal(flow.list()[0].state, 'stopped');
});

test('流れ: ほかの確認が終わるのを待っているだけの変更を止めても、その確認は止めない（印だけ立てて自分は始めない）', async (t) => {
  const root = temp(t);
  let busy = true;
  const { deps, calls } = fakeDeps(root, { busy: () => busy });
  const flow = new ChangeFlow(deps);
  const started = await flow.start(A, 'ui', { flow: true, background: true });
  assert.equal(started.change.state, 'queued');
  flow.stop(started.change.id);
  // 待っているだけなので、共有の AI は止めない
  assert.equal(calls.stop, 0);
  busy = false;
  for (let i = 0; i < 50 && flow.list()[0]?.state === 'queued'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.autoStart.length, 0);
  // 人が止めたのは失敗ではない。行は「まだ確かめていません」に戻る（誤りを残さない）
  assert.equal(flow.list()[0].state, 'idle');
  assert.doesNotMatch(flow.list()[0].message, /停止/);
});

test('流れ: ほかの確認が動いている間は断らず順番を待ち、終わったら押したときのアカウントで始める（#1559）', async (t) => {
  const root = temp(t);
  let busy = true, account = 'admin';
  const opened: Array<string | undefined> = [];
  const { deps, calls } = fakeDeps(root, { busy: () => busy, tabAccount: () => account });
  const openTab = deps.openTab;
  deps.openTab = (pr, run, as) => { opened.push(as); return openTab(pr, run, as); };
  const flow = new ChangeFlow(deps);
  const started = await flow.start(A, 'ui', { flow: true, background: true });
  assert.equal(started.change.state, 'queued');
  assert.equal(started.change.planningSince, undefined);
  assert.equal((await flow.start(A, 'ui', { flow: true })).started, false, '2 度並べない');
  account = 'member';
  busy = false;
  for (let i = 0; i < 100 && flow.list()[0]?.state !== 'running'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(flow.list()[0].state, 'running');
  assert.deepEqual(opened, ['admin']);
  assert.equal(calls.autoStart.length, 1);
});

test('一覧: 保存では実行中でも、この起動の AI が持っていなければ「中断」として出す', async (t) => {
  const root = temp(t);
  const { deps, runs } = fakeDeps(root);
  const flow = new ChangeFlow(deps);
  const started = await flow.start(A, 'ui', { flow: true });
  assert.equal(started.change.state, 'running');
  // 別の起動（所有していない）
  const other = new ChangeFlow({ ...deps, owns: () => false });
  assert.equal(other.list()[0].state, 'stopped');
  assert.match(other.list()[0].message, /中断/);
  assert.ok(runs.size === 1);
});

test('見た: 変わった画面ごとに付けて外せ、保存に残る。壊れた印は断る', async (t) => {
  const root = temp(t);
  const target = (id: string) => ({ id, name: id, path: '/', sources: [], steps: '', expected: '', reasons: [], evidence: [], results: [] });
  const runId = randomUUID();
  const { deps, calls } = fakeDeps(root, { readRun: (_root, id) => (id === runId ? run(runId, commit(A), undefined, [target('screen-1'), target('screen-2')]) : null) });
  const flow = new ChangeFlow(deps);
  const change = saveChange(root, { ...newChange(commit(A), root, 'http://localhost:3000', 'ui'), run: runId });
  // その変更に無い画面は断る（CLI の打ち間違いで印が増えない）。外すのは常にできる
  assert.throws(() => flow.see(change.id, 'nope', true), /この変更にありません/);
  assert.deepEqual(flow.see(change.id, 'screen-1', true).seen, ['screen-1']);
  assert.deepEqual(flow.screens(change.id).map((x) => [x.id, x.seen]), [['screen-1', true], ['screen-2', false]]);
  flow.see(change.id, 'screen-2', true);
  flow.see(change.id, 'screen-1', true);
  assert.deepEqual(readChange(root, change.id).seen, ['screen-1', 'screen-2']);
  flow.see(change.id, 'screen-1', false);
  flow.see(change.id, 'screen-2', false);
  assert.equal(readChange(root, change.id).seen, undefined);
  // 見に行く: 終わった確認は確認のアカウントのタブで開く（lookTab）、無い画面は断る
  await flow.look(change.id, 'screen-2');
  assert.deepEqual(calls.looked, [`${runId}:screen-2`]);
  await assert.rejects(flow.look(change.id, 'nope'), /この変更にありません/);
  assert.throws(() => validateChange({ ...change, seen: 'screen-1' }));
  assert.throws(() => validateChange({ ...change, seen: [''] }));
});

test('コードレビューの結果: その変更の版の結果を読み、無ければ前の版を sameHead: false で。git でなければ null', async (t) => {
  const root = temp(t);
  const { execFileSync } = await import('node:child_process');
  const { recordOf, saveResult } = await import('@gnosis-echo/code-review/results');
  const { deps } = fakeDeps(root, {});
  let fetched = 0;
  const flow = new ChangeFlow({ ...deps, fetchShared: async () => { fetched++; return false; } });
  const pr: ReviewPr = { ...commit(A), url: 'https://github.com/example/widget/pull/7', repo: 'example/widget', number: 7 };
  const change = saveChange(root, newChange(pr, root, 'http://localhost:3000', 'ui'));
  assert.equal(flow.codeReview(change.id), null, 'git でないテスト先');
  execFileSync('git', ['init', '-q', root]);
  assert.equal(flow.codeReview(change.id), null, 'まだ回していない');
  saveResult(root, recordOf({ url: pr.url, head: B, at: '2026-11-08T00:00:00.000Z', level: 3, decided: { mustFix: ['前の版の件'] } }));
  assert.deepEqual([flow.codeReview(change.id)?.sameHead, flow.codeReview(change.id)?.record.mustFix], [false, ['前の版の件']]);
  saveResult(root, recordOf({ url: pr.url, head: A, at: '2026-11-07T00:00:00.000Z', level: 1, decided: { userFacingChanges: ['一覧に列が増える'] } }));
  const now = flow.codeReview(change.id);
  assert.equal(now?.sameHead, true, '同じ版があればそれ（時刻が古くても）');
  assert.deepEqual(now?.record.userFacingChanges, ['一覧に列が増える']);
  assert.equal(fetched, 0, '共有する設定でなければ取りに行かない');
  fs.mkdirSync(path.join(root, 'docs/review'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/review/config.yaml'), 'requiredChecks: [result]\nshareResults: true # 共有する\n');
  flow.codeReview(change.id);
  flow.codeReview(change.id);
  assert.equal(fetched, 1, '共有する設定なら取りに行く。1 分に 1 回まで');
});

test('確認項目づくりが上限を超えたら AI を止め、理由を行に残す（作成中のまま止まらない）。作っている間は始めた時刻を出す', async (t) => {
  const root = temp(t);
  const { deps, calls } = fakeDeps(root, { autoStart: () => new Promise<ReviewRun>(() => { /* 返らない */ }) });
  const flow = new ChangeFlow(deps);
  flow.planLimitMs = 50;
  const r = await flow.start(A, 'ui', { flow: true, background: true });
  await new Promise((res) => setTimeout(res, 10));
  const planning = flow.list()[0];
  assert.equal(planning.state, 'planning');
  assert.ok(planning.planningSince && Number.isFinite(Date.parse(planning.planningSince)));
  await new Promise((res) => setTimeout(res, 120));
  const failed = flow.list().find((c) => c.id === r.change.id)!;
  assert.equal(failed.state, 'failed');
  assert.match(failed.message, /確認項目を返しませんでした/);
  assert.equal(calls.stop, 1);
});

test('変わったファイルは AI を使わずに読み、同じ版は覚えておく', async (t) => {
  const root = temp(t);
  let fetched = 0;
  const { deps } = fakeDeps(root, { fetch: async (ref) => { fetched++; return commit(ref.replace('echo-change:', '')); } });
  const flow = new ChangeFlow(deps);
  const change = saveChange(root, newChange(commit(A), root, 'http://localhost:3000', 'ui'));
  assert.deepEqual((await flow.files(change.id)).files, [{ path: 'src/x.ts', status: 'modified' }]);
  await flow.files(change.id);
  assert.equal(fetched, 1);
});

test('流し始めるときに読んだ変更を、AI の確認と「変わったファイル」にそのまま渡す（読み直さない #873）', async (t) => {
  const root = temp(t);
  let fetched = 0;
  const sources: Array<{ pr: ReviewPr; root: string }> = [];
  const { deps } = fakeDeps(root, { fetch: async (ref) => { fetched++; return commit(ref.replace('echo-change:', '')); } });
  const autoStart = deps.autoStart;
  deps.autoStart = (url, tabId, source) => { sources.push(source); return autoStart(url, tabId, source); };
  const flow = new ChangeFlow(deps);
  const { change } = await flow.start(A, 'ui', { flow: true });
  assert.equal(sources[0]?.pr.url, changeUrl(A));
  assert.equal(sources[0]?.root, root);
  await flow.files(change.id);
  assert.equal(fetched, 1);
});

test('拾う: 最近のコミットを、行の無いものだけ行にする（AI は流さない・2 度目は足さない）', async (t) => {
  const root = temp(t);
  const { deps, calls } = fakeDeps(root, { recent: async () => [A, B].map((sha) => ({ sha, url: changeUrl(sha), at: new Date().toISOString() })) });
  const flow = new ChangeFlow(deps);
  assert.equal(await flow.pickRecent(), 2);
  assert.equal(await flow.pickRecent(), 0);
  assert.deepEqual(flow.list().map((c) => c.state), ['idle', 'idle']);
  assert.equal(calls.autoStart.length, 0);
});

test('拾う: 人が消した行は拾い直さず、拾った行はコミットの時刻で新しい順に並ぶ', async (t) => {
  const root = temp(t);
  const at = (d: number) => new Date(Date.UTC(2026, 10, d)).toISOString();
  const { deps } = fakeDeps(root, { recent: async () => [{ sha: A, url: changeUrl(A), at: at(3) }, { sha: B, url: changeUrl(B), at: at(2) }] });
  const flow = new ChangeFlow(deps);
  await flow.pickRecent();
  assert.deepEqual(flow.list().map((c) => c.head), [A, B]);
  flow.remove(flow.list()[0].id);
  assert.equal(await flow.pickRecent(), 0);
  assert.deepEqual(flow.list().map((c) => c.head), [B]);
});

test('拾う: 手動で作った行を消しても、あとで拾い直さない', async (t) => {
  const root = temp(t);
  const { deps } = fakeDeps(root, { recent: async () => [{ sha: A, url: changeUrl(A), at: new Date().toISOString() }] });
  const flow = new ChangeFlow(deps);
  await flow.start(A, 'cli', { flow: false });
  await flow.pickRecent();
  flow.remove(flow.list()[0].id);
  assert.equal(await flow.pickRecent(), 0);
  assert.equal(flow.list().length, 0);
});

test('拾う: 先に拾っただけの新しいコミットも、自動が on なら監視が流す', async (t) => {
  const root = temp(t);
  const { deps, calls } = fakeDeps(root, { recent: async () => [{ sha: A, url: changeUrl(A), at: new Date().toISOString() }] });
  const flow = new ChangeFlow(deps);
  flow.setAuto(true);
  await flow.pickRecent();
  assert.equal(calls.autoStart.length, 0);
  await flow.detected(root, A);
  for (let i = 0; i < 50 && calls.autoStart.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls.autoStart, [changeUrl(A)]);
});

test('拾う: 先に拾った新しいコミットを監視が流すとき、同じブランチの古い確認を止めて置き換える', async (t) => {
  const root = temp(t);
  // 拾った行の at はコミットの時刻で、流している行（作った時刻）より古いこともある。それでも監視が流す HEAD が新しい方
  const older = new Date(Date.now() - 3_600_000).toISOString();
  const { deps, calls } = fakeDeps(root, { recent: async () => [{ sha: B, url: changeUrl(B), at: older }] });
  const flow = new ChangeFlow(deps);
  flow.setAuto(true);
  await flow.start(A, 'watch', { flow: true });
  await flow.pickRecent();
  assert.equal(calls.stop, 0);
  await flow.detected(root, B);
  for (let i = 0; i < 50 && calls.autoStart.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.stop, 1);
  assert.deepEqual(calls.autoStart, [changeUrl(A), changeUrl(B)]);
  assert.equal(listChanges(root).find((c) => c.head === A)?.superseded?.head, B);
  assert.deepEqual(flow.list().map((c) => c.head), [B]);
});

test('拾う: 先に拾った古いコミットを人が流しても、同じブランチのほかの確認は止めない', async (t) => {
  const root = temp(t);
  const older = new Date(Date.now() - 3_600_000).toISOString();
  const { deps, calls } = fakeDeps(root, { recent: async () => [{ sha: B, url: changeUrl(B), at: older }] });
  const flow = new ChangeFlow(deps);
  await flow.start(A, 'watch', { flow: true });
  await flow.pickRecent();
  await flow.start(B, 'ui', { flow: true });
  assert.equal(calls.stop, 0);
  assert.equal(listChanges(root).find((c) => c.head === A)?.superseded, undefined);
});

test('要約: 保存して同じ版なら AI を呼び直さない。取り直した版が違えば作らず保存もしない。失敗は続けて頼み直さない', async (t) => {
  const root = temp(t);
  let asked = 0, fail = false;
  const { deps } = fakeDeps(root, { lang: () => 'ja', summarize: async () => { asked++; if (fail) throw new Error('x'); return { text: '列が増えます。', lang: 'ja' }; } });
  const flow = new ChangeFlow(deps);
  const id = (await flow.start(A, 'cli', { flow: false })).change.id;
  assert.equal(await flow.summary(id), '列が増えます。');
  assert.equal(await new ChangeFlow(deps).summary(id), '列が増えます。');
  assert.equal(asked, 1);
  // 言語が変わったら作り直す
  assert.equal(await new ChangeFlow({ ...deps, lang: () => 'en' }).summary(id), '列が増えます。');
  assert.equal(asked, 2);
  // 取り直した版が違う（PR が更新された）なら要約しない・保存しない
  const stale = saveChange(root, newChange(commit(C), root, 'http://localhost:3000', 'ui'));
  const moved = new ChangeFlow({ ...deps, fetch: async () => commit(B) });
  assert.equal(await moved.summary(stale.id), null);
  assert.equal(asked, 2);
  // 失敗した版は続けて頼み直さない
  fail = true;
  const next = saveChange(root, newChange(commit(B), root, 'http://localhost:3000', 'ui'));
  const failing = new ChangeFlow(deps);
  assert.equal(await failing.summary(next.id).catch(() => 'error'), 'error');
  assert.equal(await failing.summary(next.id), null);
  assert.equal(asked, 3);
});

test('見立て: 記録の無い変更は 1 回だけ作って版ごとに保存し、その版のコードレビューの記録（ユースケースつき）があれば作らない。消すと一緒に消える', async (t) => {
  const root = temp(t);
  const { execFileSync } = await import('node:child_process');
  const { recordOf, saveResult } = await import('@gnosis-echo/code-review/results');
  const made = { risk: 1, userFacingChanges: [], findings: [], useCases: [{ useCase: 'ログイン', level: 1, brief: 'b' }], opinions: [], reviewers: { called: ['ログイン'], skipped: [], failed: [] } };
  let asked = 0;
  const pr: ReviewPr = { ...commit(A), url: 'https://github.com/example/widget/pull/7', repo: 'example/widget', number: 7 };
  const { deps: base } = fakeDeps(root, { lang: () => 'ja', assess: async () => { asked++; return { assessment: made, lang: 'ja' }; } });
  const deps: ChangeFlowDeps = { ...base, fetch: async (ref) => (ref === pr.url ? pr : base.fetch(ref, root)) };
  const flow = new ChangeFlow(deps);
  const change = saveChange(root, newChange(pr, root, 'http://localhost:3000', 'ui'));
  const other = saveChange(root, newChange(commit(B), root, 'http://localhost:3000', 'ui'));
  execFileSync('git', ['init', '-q', root]);
  assert.deepEqual(await flow.assessment(change.id), made);
  assert.deepEqual(await new ChangeFlow(deps).assessment(change.id), made);
  assert.equal(asked, 1);
  // 前の版の記録・ユースケースの無い記録では足りない（作ったものを返す）
  saveResult(root, recordOf({ url: pr.url, head: A, level: 1, decided: { userFacingChanges: ['x'] } }));
  assert.deepEqual(await flow.assessment(change.id), made);
  // その版の記録にユースケースがあれば、記録を出すので作らない
  saveResult(root, recordOf({ url: other.url, head: B, level: 2, assessment: { useCases: [{ useCase: 'ux', level: 2, brief: 'b' }] } }));
  assert.equal(await flow.assessment(other.id), null);
  assert.equal(asked, 1);
  flow.remove(change.id);
  assert.equal(fs.existsSync(path.join(root, '_local/changes', `${change.id}.assess.json`)), false);
});

test('流れ: 変更の読み出しとタブを開いた時間を AI の確認に渡す（#995 段ごとの時間）', async (t) => {
  const root = temp(t);
  let spent: unknown;
  const { deps } = fakeDeps(root, { autoStart: async (url, _tab, source) => { spent = source.spent; return run(randomUUID(), commit(url.slice('echo-change:'.length)), {}); } });
  await new ChangeFlow(deps).start(A, 'ui', { flow: true });
  const s = spent as { fetch: number; tab: number };
  assert.equal(typeof s.fetch, 'number'); assert.equal(typeof s.tab, 'number');
});

test('席を外している間: 監視と hook の確認は始めずに待たせ、戻ったら古い順に続ける。人が押した確認はいつでも始まる', async (t) => {
  const root = temp(t);
  let absent = true;
  const { deps, calls } = fakeDeps(root, { absent: () => absent, fetch: async (ref) => { const sha = ref.replace('echo-change:', ''); return commit(sha, sha === A ? 'feat/a' : 'feat/b'); } });
  deps.setAuto(true);
  const flow = new ChangeFlow(deps);
  await flow.detected(root, A);
  await new Promise((r) => setTimeout(r, 5));
  const r = await flow.start(B, 'hook', { flow: true, onlyIfNew: true, background: true });
  assert.equal(r.started, false);
  assert.match(r.reason ?? '', /席を外している/);
  // 開き直しても（自動更新など）、いない間は始めない
  await flow.opened(root);
  assert.equal(calls.autoStart.length, 0);
  assert.deepEqual(flow.list().map((c) => [c.state, c.message]), [['queued', '席に戻ったら、自動で始めます'], ['queued', '席に戻ったら、自動で始めます']]);
  absent = false;
  await flow.returned(root);
  for (let i = 0; i < 60 && calls.autoStart.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(calls.autoStart, [changeUrl(A), changeUrl(B)]);
  const pressed = fakeDeps(temp(t), { absent: () => true });
  assert.equal((await new ChangeFlow(pressed.deps).start(A, 'ui', { flow: true })).started, true);
});

test('席を外している間に待たせた確認をやめると、戻っても始めない', async (t) => {
  const root = temp(t);
  let absent = true;
  const { deps, calls } = fakeDeps(root, { absent: () => absent });
  deps.setAuto(true);
  const flow = new ChangeFlow(deps);
  await flow.detected(root, A);
  assert.equal(flow.stop(flow.list()[0].id).state, 'idle');
  absent = false;
  await flow.returned(root);
  assert.equal(calls.autoStart.length, 0);
});

test('順番を待っている間に席を外した・AI の確認を切にした自動の確認は始めない。人が押したものは始まる', async (t) => {
  const setup = () => {
    const root = temp(t), state = { absent: false, busy: true };
    const { deps, calls } = fakeDeps(root, { absent: () => state.absent, busy: () => state.busy });
    deps.setAuto(true);
    return { root, state, deps, calls, flow: new ChangeFlow(deps) };
  };
  const wait = async (ok: () => boolean) => { for (let i = 0; i < 60 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(ok()); };

  const left = setup();
  await left.flow.detected(left.root, A);
  assert.match(left.flow.list()[0].message, /ほかの AI の操作/);
  left.state.absent = true; left.state.busy = false;
  await wait(() => /席に戻ったら/.test(left.flow.list()[0].message));
  assert.equal(left.calls.autoStart.length, 0);
  assert.equal(listChanges(left.root)[0].error, undefined);
  left.state.absent = false;
  await left.flow.returned(left.root);
  await wait(() => left.calls.autoStart.length === 1);

  for (const trigger of ['watch', 'hook'] as const) {
    const off = setup();
    await off.flow.start(A, trigger, { flow: true, onlyIfNew: true, background: true, foreground: false });
    off.deps.setAuto(false); off.state.busy = false;
    await wait(() => off.flow.list()[0].state === 'idle');
    assert.equal(off.calls.autoStart.length, 0);
    assert.deepEqual(listChanges(off.root).map((c) => [c.pending, c.error]), [[undefined, undefined]]);
  }

  const pressed = setup();
  const press = pressed.flow.start(A, 'ui', { flow: true });
  await new Promise((r) => setTimeout(r, 50));
  pressed.state.absent = true; pressed.deps.setAuto(false); pressed.state.busy = false;
  await press;
  assert.deepEqual(pressed.calls.autoStart, [changeUrl(A)]);
});

test('使ったトークンは、その確認の中で呼んだ AI の分だけを変更の行に足し、置き換わった変更も調査に出す', async (t) => {
  const root = temp(t), meter = new AiMeter();
  const base = fakeDeps(root, { meter });
  const begin = base.deps.autoStart;
  const { deps } = base;
  deps.autoStart = async (...args) => {
    meter.add({ input: 100, output: 20 });
    // 返した後も続く確認の分
    setTimeout(() => meter.add({ input: 1000, output: 0 }), 5);
    return begin(...args);
  };
  const flow = new ChangeFlow(deps);
  await flow.start(A, 'ui', { flow: true });
  meter.add({ input: 5_000_000, output: 0 });
  await new Promise((r) => setTimeout(r, 30));
  const id = findChange(root, changeUrl(A))!.run!;
  base.release();
  flow.ended(id);
  flow.ended(id);
  assert.equal(readChange(root, findChange(root, changeUrl(A))!.id).tokens, 1120);
  await flow.start(B, 'watch', { flow: false });
  assert.deepEqual(flow.checks(root).map((c) => [c.label, c.tokens, c.superseded]), [['aaaaaaa', 1120, true]]);
});
