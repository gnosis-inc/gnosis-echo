import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PLAN_CHUNK_CHARS, PLAN_CHUNK_FILES, PLAN_OTHER_FILES, PLAN_SKIPPED_MAX, chunkCaps, planChunks, planPr, validateReviewPlan } from './planner.ts';
import { REVIEW_TURNS, inspectReviewTarget } from './agent.ts';
import { AutomaticReview, addPlan, type AutoDeps } from './automatic.ts';
import { besideTabs, type TabPlace } from './beside-tabs.ts';
import { readReview, saveReview, startReview, validateReviewSettings } from './store.ts';
import { unresolvedReviewCount } from './state.ts';
import { reviewActionProblem } from './action-policy.ts';
import { drivePage } from '../browser/page-driver.ts';
import { reviewTestResults } from './test-results.ts';
import type { ReviewContext } from './context.ts';
import type { BrowserState } from '../browser/browser-host.ts';
import type { AiProvider, AgentToolCall } from '@gnosis-echo/ai';
import type { ReviewPr, ReviewTarget } from './types.ts';
const pr: ReviewPr = { url: 'https://github.com/example/app/pull/12', repo: 'example/app', number: 12, title: 'Notifications', ancestor: 'a'.repeat(40), head: 'b'.repeat(40), base: 'c'.repeat(40), files: [{ path: 'src/settings.tsx', status: 'modified', patch: '+ persist preference' }, { path: 'api/save.ts', status: 'modified' }, { path: 'README.md', status: 'modified' }] };
const context: ReviewContext = { baseUrl: 'https://example.test/', account: 'default', screens: [{ id: 's-settings', name: 'Settings', path: '/settings' }], map: 's-settings: click Settings', history: 'Previously opened Settings', notes: '', detail: () => 'Navigate with Settings', tests: [{ id: 'persist', title: 'Preference persists', purpose: 'Save and reload', features: ['notifications'], screens: ['s-settings'], problems: [] }] };
const plan = () => ({ screens: [{ name: 'Preferences', screenId: 's-settings', sources: ['src/settings.tsx', 'api/save.ts'], steps: 'Save preference then reload', expected: 'Preference remains', reason: 'Saving was changed' }], tests: [{ id: 'persist', reason: 'Checks the changed save operation' }], skipped: [{ file: 'README.md', reason: 'Documentation only' }] });
const target = (): ReviewTarget => ({ ...validateReviewPlan(plan(), pr, context).screens[0], reasons: ['src/settings.tsx', 'api/save.ts'], evidence: [], results: [] });
const call = (name: string, input: Record<string, unknown> = {}): AgentToolCall => ({ id: randomUUID(), name, input });
function fake(script: AgentToolCall[][]): AiProvider {
  return { model: 'fake', label: 'Test', structured: async () => ({ refused: true }), turn: async () => { const calls = script.shift(); assert.ok(calls, 'unexpected model turn'); return { text: '', calls, raw: {}, usage: { input: 1, output: 1 }, stop: 'tool' }; } };
}

test('automatic plan binds real map/test/change IDs; no-screen changes can skip visual review', () => {
  const good = validateReviewPlan(plan(), pr, context);
  assert.equal(good.screens[0].path, '/settings'); assert.equal(good.tests[0].id, 'persist'); assert.equal(good.skipped[0].file, 'README.md');
  for (const changed of [ { ...plan(), tests: [{ id: 'invented', reason: 'x' }] }, { ...plan(), screens: [{ ...plan().screens[0], screenId: 'invented' }] } ]) assert.throws(() => validateReviewPlan(changed, pr, context));
  // 画面の元にもスキップにも入れたファイルは、計画ごと捨てずに画面の側へ残す（#982 の #9）
  const overlap = validateReviewPlan({ ...plan(), skipped: [{ file: 'src/settings.tsx', reason: 'ignore it' }, { file: 'README.md', reason: 'Docs' }] }, pr, context);
  assert.deepEqual(overlap.skipped.map((x) => x.file), ['README.md']); assert.deepEqual(overlap.screens[0].sources, ['src/settings.tsx', 'api/save.ts']);
  const api = validateReviewPlan({ screens: [], tests: plan().tests, skipped: pr.files.map((f) => ({ file: f.path, reason: 'No visual effect; check persistence with the existing test' })) }, pr, context);
  assert.equal(api.screens.length, 0); assert.equal(api.tests.length, 1);
  const newer = validateReviewPlan({ ...plan(), screens: [{ ...plan().screens[0], screenId: '' }] }, pr, context);
  assert.equal(newer.screens[0].path, '/');
});

test('計画に変更に無いファイル名が混ざっても、その名前だけ除いて始める。1 つも残らなければ断る（#1683）', () => {
  const mixed = validateReviewPlan({ ...plan(), screens: [{ ...plan().screens[0], sources: ['src/setting.tsx', 'src/settings.tsx'] }, { ...plan().screens[0], name: 'Guess', sources: ['nowhere.ts'] }] }, pr, context);
  assert.deepEqual(mixed.screens.map((x) => [x.name, x.sources]), [['Preferences', ['src/settings.tsx']]]);
  assert.throws(() => validateReviewPlan({ ...plan(), screens: [{ ...plan().screens[0], sources: ['nowhere.ts'] }] }, pr, context));
});

test('名前に .. を含むだけのファイル（[...slug]）は確認の対象にでき、親フォルダへ出るパスは断る（#1683）', () => {
  const screen = { id: 's', name: 'S', path: '/', steps: 'x', expected: 'y' };
  const settings = (source: string) => ({ after: 'https://example.test/', afterSha: '', role: '', data: '', screens: [{ ...screen, sources: [source] }] });
  assert.deepEqual(validateReviewSettings(settings('app/api/[...all]/route.ts')).screens[0].sources, ['app/api/[...all]/route.ts']);
  for (const bad of ['../secret.ts', 'app/../../secret.ts', '/etc/passwd']) assert.throws(() => validateReviewSettings(settings(bad)));
});

test('手数が尽きる前に結論を出すよう知らせ、それでも尽きたら理由と最後の操作を残す（#1683）', async () => {
  let turns = 0, notices = 0;
  const ai: AiProvider = { ...fake([]), turn: async (req) => {
    turns++;
    notices = req.messages.filter((m) => m.role === 'user' && JSON.stringify(m.parts).includes('Budget notice from echo:')).length;
    return { text: '', calls: [turns % 2 ? call('read_screen') : call('act', { action: 'click', name: 'Next', describe: `Click ${turns}` })], raw: {}, usage: { input: 1, output: 1 }, stop: 'tool' };
  } };
  const result = await inspectReviewTarget({ ai, pr, target: target(), context, lang: 'ja', read: async () => ({ url: 'https://example.test/', title: 'x', outline: 'button Next' }), screenshot: async () => null, act: async () => ({ ok: true }), progress: () => {}, stopped: () => false });
  assert.equal(turns, REVIEW_TURNS);
  assert.equal(notices, 1);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.actual, new RegExp(`${REVIEW_TURNS} 手.*最後の操作: Click ${REVIEW_TURNS}`));
});

test('書きかけの画面を残したまま別のタブで確かめ、元のタブに戻れる。切り替える前の画面は結論の根拠にならない（#1797）', async () => {
  const pages: Record<string, string> = { t1: 'Document B draft name', t2: 'Document A total 600' };
  const open = ['t1'], acted: string[] = [];
  let at = 't1', refused = '';
  const ai = fake([
    [call('read_screen')],
    [call('act', { action: 'fill', role: 'textbox', name: 'Name', value: 'draft', describe: 'Edit B' })],
    [call('tab', { action: 'open', url: '/doc/a' })],
    [call('finish', { outcome: 'expected', actual: 'x', quote: 'Document B draft' })],
    [call('tab', { action: 'use', id: 't1' })],
    [call('act', { action: 'click', role: 'button', name: 'Save', describe: 'Save B' })],
    [call('finish', { outcome: 'expected', actual: 'Draft survived', quote: 'Document B draft' })],
  ]);
  const turn = ai.turn;
  ai.turn = async (req) => { refused += JSON.stringify(req.messages.at(-1)); return turn(req); };
  const result = await inspectReviewTarget({
    ai, pr, target: target(), context, lang: 'en', screenshot: async () => null, progress: () => {}, stopped: () => false,
    read: async () => ({ url: `https://example.test/${at}`, title: at, outline: pages[at] }),
    act: async (step) => { acted.push(`${at}:${step.action}`); return { ok: true }; },
    tabs: {
      list: () => open.map((id) => ({ id, title: id, url: id, first: id === 't1', current: id === at })),
      open: async (url) => { assert.equal(url, 'https://example.test/doc/a'); open.push('t2'); at = 't2'; return null; },
      use: (id) => { at = id; return null; },
    },
  });
  assert.deepEqual(acted, ['t1:fill', 't1:click']);
  assert.match(refused, /cite an exact excerpt/);
  assert.equal(result.outcome, 'expected');
});

test('証拠は AI が最後に見ていた足したタブで撮り、その後で片付けて始めのタブに戻る。撮れなくても残さない（#1797）', async (t) => {
  for (const fails of [false, true]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-review-tabs-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const selected = validateReviewPlan(plan(), pr, context);
    const run = startReview(root, pr, { after: context.baseUrl, afterSha: '', role: 'default', data: '', screens: selected.screens });
    run.unmapped = [];
    run.automation = { status: 'waiting', message: 'Ready', model: 'fake', account: 'default', tests: [], skipped: selected.skipped, log: [] };
    saveReview(root, run);
    const place: TabPlace = { tab: 't1', at: 't1', extra: [] }, log: string[] = [];
    const urls = new Map([['t1', new URL('/settings', context.baseUrl).toString()]]);
    const tabs = besideTabs<TabPlace>({
      first: () => place, current: () => place, problem: () => null, refuse: () => null,
      tabState: (id) => (urls.has(id) ? ({ url: urls.get(id), title: id, loading: false } as BrowserState) : null),
      openBeside: (_tab, url) => { urls.set('t2', url); return 't2'; },
      close: (id) => { log.push(`close ${id}`); urls.delete(id); },
    });
    const ai = fake([[call('tab', { action: 'open', url: '/doc/a' })], [call('read_screen')], [call('finish', { outcome: 'expected', actual: 'Opened beside', quote: 'Page t2' })]]);
    const automatic = new AutomaticReview({
      root: () => root, epoch: () => 1, ai: () => ai, lang: () => 'en', context: () => context, busy: () => false, tabs,
      open: async () => {}, read: async () => { const at = tabs.at(); return { url: urls.get(at)!, title: at, outline: `Page ${at}` }; }, act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {},
      capture: async (id, targetId) => {
        log.push(`capture ${tabs.at()}`);
        if (fails) throw new Error('撮れない');
        const current = readReview(root, id); current.targets.find((x) => x.id === targetId)!.evidence.push({ id: randomUUID(), at: new Date().toISOString(), side: 'after', sha: '', versionSource: 'unknown', url: urls.get(tabs.at())!, image: 'data:image/jpeg;base64,YQ==', width: 10, height: 10, conditions: '{}', history: [] }); return saveReview(root, current);
      },
      tests: async () => [], testResults: () => [],
    });
    await automatic.resume(run.id);
    while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(log, ['capture t2', 'close t2']);
    assert.deepEqual(place, { tab: 't1', at: 't1', extra: [] });
    assert.deepEqual(readReview(root, run.id).targets[0].evidence.map((e) => new URL(e.url).pathname), fails ? [] : ['/doc/a']);
  }
});

test('待つ道具は 1 手で済み、止められたらすぐ終わる（#1683）', async () => {
  let stop = false;
  const started = Date.now();
  setTimeout(() => { stop = true; }, 100);
  const result = await inspectReviewTarget({ ai: fake([[call('wait', { seconds: 30 })]]), pr, target: target(), context, lang: 'ja', read: async () => { throw new Error('読まない'); }, screenshot: async () => null, act: async () => ({ ok: true }), progress: () => {}, stopped: () => stop });
  assert.ok(Date.now() - started < 5000);
  assert.equal(result.actual, '自動確認を停止しました');
});

test('agent reads and navigates the real page; unsupported claims and external navigation cannot pass', async () => {
  let acts = 0, reads = 0;
  const result = await inspectReviewTarget({
    ai: fake([
      [call('finish', { outcome: 'expected', actual: 'Made up', quote: 'Preference remains' })],
      [call('act', { action: 'click', role: 'button', name: 'Save', describe: 'Premature click' })],
      [call('read_screen')],
      [call('act', { action: 'goto', path: 'https://elsewhere.test', describe: 'Leave app' })],
      [call('act', { action: 'click', role: 'button', name: 'Settings', describe: 'Open Settings' })],
      [call('finish', { outcome: 'expected', actual: 'Preference remains after reload', quote: 'Email notifications enabled' })],
    ]), pr, target: target(), context, lang: 'en', read: async () => { reads++; return { url: 'https://example.test/settings', title: 'Settings', outline: 'button Settings\nEmail notifications enabled' }; }, screenshot: async () => null, act: async () => { acts++; return { ok: true }; }, progress: () => {}, stopped: () => false,
  });
  assert.equal(acts, 1); assert.equal(reads, 2); assert.equal(result.outcome, 'expected');
});

test('automatic run saves evidence and AI observation, runs existing tests, and keeps unknown revisions unresolved', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-review-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const selected = validateReviewPlan(plan(), pr, context);
  const run = startReview(root, pr, { after: context.baseUrl, afterSha: '', role: 'default', data: '', screens: selected.screens });
  run.unmapped = [];
  run.automation = { status: 'waiting', message: 'Ready', model: 'fake', account: 'default', tests: selected.tests, skipped: selected.skipped, log: [] };
  saveReview(root, run);
  let testCalls = 0, opens = 0;
  const deps: AutoDeps = {
    root: () => root, epoch: () => 1, ai: () => fake([[call('read_screen')], [call('finish', { outcome: 'expected', actual: 'Preference remains after reload', quote: 'Email notifications enabled' })]]), lang: () => 'en', context: () => context, busy: () => false,
    open: async () => { opens++; }, read: async () => ({ url: context.baseUrl, title: 'Settings', outline: 'Email notifications enabled' }), act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {},
    capture: async (id, targetId) => { const current = readReview(root, id); current.targets.find((x) => x.id === targetId)!.evidence.push({ id: randomUUID(), at: new Date().toISOString(), side: 'after', sha: '', versionSource: 'unknown', url: context.baseUrl, image: 'data:image/jpeg;base64,YQ==', width: 10, height: 10, conditions: '{}', history: [] }); return saveReview(root, current); },
    tests: async (ids) => { testCalls++; assert.deepEqual(ids, ['persist']); return [{ ...selected.tests[0], state: 'passed', runId: 'real-run' }]; },
    testResults: () => assert.fail('no interrupted execution'),
  };
  const automatic = new AutomaticReview(deps);
  await automatic.resume(run.id);
  while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
  const saved = readReview(root, run.id);
  assert.equal(opens, 1); assert.equal(testCalls, 1); assert.equal(saved.automation!.status, 'done');
  assert.equal(saved.targets[0].results[0].method, 'ai'); assert.equal(saved.targets[0].results[0].observed, 'expected');
  assert.equal(saved.targets[0].results[0].state, 'judgement'); assert.equal(saved.targets[0].results[0].evidence.length, 1);
  assert.equal(saved.automation!.tests[0].state, 'passed'); assert.equal(unresolvedReviewCount(saved), 1);
  await automatic.resume(run.id); while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
  assert.equal(opens, 1); assert.equal(testCalls, 1, 'resume must not rerun completed tests');
});

test('地図に無い新しい画面は、確認できたときに見たパスへ直り、保存した確認も読み直せる（#984）', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-review-path-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const selected = validateReviewPlan({ ...plan(), screens: [{ ...plan().screens[0], screenId: '' }] }, pr, context);
  assert.equal(selected.screens[0].path, '/');
  const run = startReview(root, pr, { after: context.baseUrl, afterSha: '', role: 'default', data: '', screens: selected.screens });
  run.unmapped = [];
  run.automation = { status: 'waiting', message: 'Ready', model: 'fake', account: 'default', tests: [], skipped: selected.skipped, log: [] };
  saveReview(root, run);
  const seen = new URL('/settings/notifications?token=once', context.baseUrl).toString();
  const deps: AutoDeps = {
    root: () => root, epoch: () => 1, ai: () => fake([[call('read_screen')], [call('finish', { outcome: 'expected', actual: 'Preference remains after reload', quote: 'Email notifications enabled' })]]), lang: () => 'en', context: () => context, busy: () => false,
    open: async () => {}, read: async () => ({ url: seen, title: 'Settings', outline: 'Email notifications enabled' }), act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {},
    capture: async (id, targetId) => { const current = readReview(root, id); current.targets.find((x) => x.id === targetId)!.evidence.push({ id: randomUUID(), at: new Date().toISOString(), side: 'after', sha: '', versionSource: 'unknown', url: seen, image: 'data:image/jpeg;base64,YQ==', width: 10, height: 10, conditions: '{}', history: [] }); return saveReview(root, current); },
    tests: async () => [], testResults: () => assert.fail('no interrupted execution'),
  };
  const automatic = new AutomaticReview(deps);
  await automatic.resume(run.id);
  while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
  const saved = readReview(root, run.id);
  assert.equal(saved.targets[0].path, '/settings/notifications');
  assert.equal(saved.settings.screens[0].path, '/settings/notifications');
});

test('操作の後で別の画面へ移っても、書き戻すのは着いた画面のパス。決めてあるパスは直さない（#984）', async (t) => {
  for (const [startPath, expectedPath] of [['/', '/settings/notifications'], ['/chosen', '/chosen']] as const) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-review-nav-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const selected = validateReviewPlan({ ...plan(), screens: [{ ...plan().screens[0], screenId: '' }] }, pr, context);
    selected.screens[0].path = startPath;
    const run = startReview(root, pr, { after: context.baseUrl, afterSha: '', role: 'default', data: '', screens: selected.screens });
    run.unmapped = [];
    run.automation = { status: 'waiting', message: 'Ready', model: 'fake', account: 'default', tests: [], skipped: selected.skipped, log: [] };
    saveReview(root, run);
    let url = new URL('/settings/notifications', context.baseUrl).toString();
    const deps: AutoDeps = {
      root: () => root, epoch: () => 1,
      ai: () => fake([[call('read_screen')], [call('act', { action: 'fill', role: 'textbox', name: 'Email', value: 'a@b.test', describe: 'Fill' })], [call('act', { action: 'click', role: 'button', name: 'Save', describe: 'Save' })], [call('finish', { outcome: 'expected', actual: 'Saved and moved to the list', quote: 'Email notifications enabled' })]]),
      lang: () => 'en', context: () => context, busy: () => false,
      open: async () => {}, read: async () => ({ url, title: 'Page', outline: 'Email notifications enabled' }), act: async (step) => { if (step.action === 'click') url = new URL('/settings/list', context.baseUrl).toString(); return { ok: true }; }, screenshot: async () => null, endPage: () => {}, cancelTests: () => {},
      capture: async (id, targetId) => { const current = readReview(root, id); current.targets.find((x) => x.id === targetId)!.evidence.push({ id: randomUUID(), at: new Date().toISOString(), side: 'after', sha: '', versionSource: 'unknown', url, image: 'data:image/jpeg;base64,YQ==', width: 10, height: 10, conditions: '{}', history: [] }); return saveReview(root, current); },
      tests: async () => [], testResults: () => assert.fail('no interrupted execution'),
    };
    const automatic = new AutomaticReview(deps);
    await automatic.resume(run.id);
    while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
    const saved = readReview(root, run.id);
    assert.equal(saved.targets[0].path, expectedPath);
    assert.equal(saved.settings.screens[0].path, expectedPath);
  }
});

test('review actions on the test target are free; only leaving it, logging out and secret fields stop', () => {
  const step = { action: 'click', describe: 'Open the next screen', selector: '#safe-looking' };
  const target = { name: 'Delete permanently', type: 'button', autocomplete: '', href: '', dialog: '' };
  // 送信・削除などの「危ない操作」という区別は持たない（テスト先は試すための環境）
  assert.equal(reviewActionProblem(step, target, context.baseUrl), null);
  assert.equal(reviewActionProblem(step, { ...target, name: '送信' }, context.baseUrl), null);
  assert.equal(reviewActionProblem(step, { ...target, name: 'OK', dialog: 'このデータを削除します' }, context.baseUrl), null);
  assert.equal(reviewActionProblem({ action: 'press', describe: 'Send', key: 'Control+Enter' }, null, context.baseUrl), null);
  assert.equal(reviewActionProblem({ action: 'press', describe: 'Confirm', key: 'Enter' }, null, context.baseUrl), null);
  assert.ok(reviewActionProblem(step, { ...target, name: 'Help', href: 'https://elsewhere.test' }, context.baseUrl));
  assert.ok(reviewActionProblem({ action: 'goto', describe: 'Log out', path: '/logout' }, null, context.baseUrl));
  assert.ok(reviewActionProblem({ action: 'fill', describe: 'Search', value: 'x' }, { ...target, name: '', type: 'password' }, context.baseUrl));
});

test('withheld screenshots retain masked live text, and cancellation prevents queued actions', async () => {
  let stopped = false, acts = 0;
  const ai = fake([[call('read_screen')], [call('act', { action: 'click', name: 'Save', describe: 'Save' })]]);
  const turn = ai.turn!;
  let turns = 0;
  ai.turn = async (request) => {
    const response = await turn(request);
    if (++turns === 2) { assert.match(JSON.stringify(request.messages), /Email notifications enabled/); assert.match(JSON.stringify(request.messages), /Screenshot unavailable/); stopped = true; }
    return response;
  };
  const observation = await inspectReviewTarget({ ai, pr, target: target(), context, lang: 'en', read: async () => ({ url: context.baseUrl, title: 'Settings', outline: 'Email notifications enabled' }), screenshot: async () => { throw new Error('Image withheld'); }, act: async () => { acts++; return { ok: true }; }, stopped: () => stopped, progress: () => {} });
  assert.equal(acts, 0); assert.equal(observation.outcome, 'blocked');
});

test('the browser driver refuses a secret field before sending input', async () => {
  const wc = { executeJavaScriptInIsolatedWorld: async () => ({ same: true, target: { name: 'Password', type: 'password', autocomplete: '', href: '', dialog: '' } }) } as unknown as import('electron').WebContents;
  const step = { action: 'fill', describe: 'Type', role: 'textbox', name: 'Password', value: 'x' } as const;
  const result = await drivePage(wc, step, { baseUrl: context.baseUrl, go: async () => assert.fail('unexpected navigation'), navigate: () => assert.fail('unexpected navigation') }, () => false, (target) => reviewActionProblem(step, target, context.baseUrl));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /パスワード|Passwords/);
});

test('failed regressions wait for explicit resume, preserve failures, and reconcile interrupted runs', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-review-resume-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = startReview(root, pr, { after: context.baseUrl, afterSha: '', role: 'default', data: '', screens: [] });
  run.unmapped = [];
  run.automation = { status: 'waiting', message: '', model: 'fake', account: 'default', tests: validateReviewPlan(plan(), pr, context).tests, skipped: [], log: [] };
  saveReview(root, run);
  let calls = 0, reconciled = 0;
  const execution = { runId: 'run-1', testIds: ['persist'], cases: [{ caseId: 'persist', testId: 'persist' }] };
  const result = (state: 'failed' | 'passed') => ({ ...run.automation!.tests[0], state, runId: `run-${calls}`, detail: state === 'failed' ? 'Open application: net::ERR_ABORTED' : '' });
  const deps: AutoDeps = {
    root: () => root, epoch: () => 1, ai: () => fake([]), lang: () => 'en', context: () => context, busy: () => false,
    open: async () => assert.fail('no visual targets'), read: async () => null, act: async () => ({ ok: true }), screenshot: async () => null, capture: async () => assert.fail('no visual targets'), endPage: () => {}, cancelTests: () => {},
    tests: async (_ids, started) => {
      calls++;
      started({ ...execution, runId: `run-${calls}` });
      assert.equal(readReview(root, run.id).automation!.testExecution!.runId, `run-${calls}`, 'execution is saved before completion');
      if (calls === 2) throw new Error('App interrupted');
      return [result(calls === 1 ? 'failed' : 'passed')];
    },
    testResults: (tests, current) => {
      reconciled++;
      assert.equal(current.runId, 'run-2');
      // Reconcile a missing result through the actual aggregation path.
      return reviewTestResults({ listRuns: () => [], readCaseResult: () => null }, tests, current);
    },
  };
  const resume = async () => {
    const automatic = new AutomaticReview(deps); await automatic.resume(run.id);
    const deadline = Date.now() + 2000;
    while (automatic.busy) { assert.ok(Date.now() < deadline, 'review did not settle'); await new Promise((r) => setTimeout(r, 5)); }
    return readReview(root, run.id);
  };
  let saved = await resume();
  assert.equal(calls, 1, 'no automatic retry'); assert.equal(saved.automation!.status, 'waiting');
  assert.deepEqual(saved.automation!.tests[0].attempts!.map((a) => a.state), ['failed']);
  saved = await resume();
  assert.equal(calls, 2); assert.equal(saved.automation!.testExecution!.runId, 'run-2');
  saved = await resume();
  assert.equal(reconciled, 1); assert.equal(calls, 3); assert.equal(saved.automation!.status, 'done');
  assert.equal(saved.automation!.testExecution, undefined);
  assert.deepEqual(saved.automation!.tests[0].attempts!.map((a) => [a.runId, a.state]), [['run-1', 'failed'], ['run-2', 'blocked'], ['run-3', 'passed']]);
  assert.match(saved.automation!.tests[0].attempts![0].detail!, /ERR_ABORTED/);
  await resume(); assert.equal(calls, 3, 'a successful test stays completed');

  saved.automation!.testExecution = { ...execution, runId: '../outside' }; saveReview(root, saved);
  assert.throws(() => readReview(root, run.id), /正しくありません|invalid/);
});

test('計画に渡す変更は、差分の抜粋が無いファイルをパスだけにし、生成物を後ろに回して上限で切る（#873）', () => {
  const vendor = Array.from({ length: PLAN_OTHER_FILES }, (_, i) => ({ path: `vendor/f${i}.ts`, status: 'added' }));
  const many: ReviewPr = { ...pr, files: [pr.files[0], { path: 'package-lock.json', status: 'modified' }, ...vendor, { path: 'mail/template.html', status: 'modified' }, { path: 'new.ts', previous: 'old.ts', status: 'renamed' }] };
  const sent = planPr(many);
  assert.deepEqual(sent.files.map((f) => f.path), ['src/settings.tsx']);
  assert.equal(sent.otherFiles.length, PLAN_OTHER_FILES);
  assert.deepEqual(sent.otherFiles.slice(0, 3), ['mail/template.html', 'new.ts', 'package-lock.json']);
  assert.equal(sent.otherFiles.includes(`vendor/f${PLAN_OTHER_FILES - 1}.ts`), false);
  assert.equal(sent.otherFilesOmitted, 3);
  assert.deepEqual(planPr(pr).otherFiles, ['api/save.ts', 'README.md']);
  assert.equal('otherFilesOmitted' in planPr(pr), false);
  // 上限を守らない接続のスキップは上限で切る（残りは未分類）
  const files = Array.from({ length: PLAN_SKIPPED_MAX + 5 }, (_, i) => ({ path: `docs/${i}.md`, status: 'modified', patch: '+x' }));
  const wide: ReviewPr = { ...pr, files };
  assert.equal(validateReviewPlan({ screens: [], tests: [], skipped: files.map((f) => ({ file: f.path, reason: 'Docs' })) }, wide, context).skipped.length, PLAN_SKIPPED_MAX);
});

test('変更の流れが読んだ変更をそのまま使い、読み直さない。段ごとの時間を進み具合に残す（#873）', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-source-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let fetched = 0, planned = '';
  const ai: AiProvider = { model: 'fake', label: 'Test', structured: async (req) => { planned = req.text; return { refused: false, text: JSON.stringify(plan()) }; }, turn: async () => ({ text: '', calls: [], raw: {}, usage: { input: 1, output: 1 }, stop: 'end' }) };
  const deps: AutoDeps = {
    root: () => root, epoch: () => 1, ai: () => ai, lang: () => 'en', context: () => context, busy: () => false,
    fetch: async () => { fetched++; return pr; },
    open: async () => { throw new Error('stop here'); }, read: async () => null, act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {},
    capture: async () => assert.fail('no capture'), tests: async () => [], testResults: () => [],
  };
  const automatic = new AutomaticReview(deps);
  const run = await automatic.start(pr.url, undefined, true, { pr, root });
  while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
  assert.equal(fetched, 0);
  assert.match(run.automation!.log[0].text, /^確認項目を作りました: 差分の読み出し [\d.]+ 秒・資料 [\d.]+ 秒・AI [\d.]+ 秒（変わったファイル 3 件）$/);
  assert.deepEqual(JSON.parse(planned).pr.otherFiles, ['api/save.ts', 'README.md']);
  // 別の変更・別のテスト先で読んだ変更は使わず読む
  for (const source of [{ pr: { ...pr, url: 'https://github.com/example/app/pull/13' }, root }, { pr, root: `${root}-other` }]) {
    await automatic.start(pr.url, undefined, true, source);
    while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(fetched, 2);
});

/** 大きな変更（ファイルが PLAN_CHUNK_FILES 以上・抜粋の合計が PLAN_CHUNK_CHARS の 2 倍を超える）。src/a〜src/h に抜粋（1 ファイルは取得の上限 1 万字まで）、vendor/ はパスだけ */
const excerpts = () => 'abcdefgh'.split('').map((n) => ({ path: `src/${n}.tsx`, status: 'modified', patch: `+${n}`.padEnd(Math.ceil(PLAN_CHUNK_CHARS * 2.4 / 8), 'x') }));
const vendor = (n: number) => Array.from({ length: n }, (_, i) => ({ path: i ? `vendor/lib${i}.js` : 'vendor/lib.js', status: 'modified' }));
const bigPr = (): ReviewPr => ({ ...pr, files: [...excerpts(), ...vendor(PLAN_CHUNK_FILES - 8)] });
const screenOf = (name: string, sources: string[], screenId = '') => ({ name, screenId, sources, steps: `Open ${name}`, expected: `${name} works`, reason: `${name} changed` });

test('大きな変更は抜粋をパス順に分け、抜粋の無いファイルは 1 回目にだけ入れる。小さい変更は分けない（#995）', () => {
  assert.equal(planChunks(pr).length, 1);
  // 抜粋が多くても、ファイルが少なければ 1 回で頼む（1 分に収まり、分けても速くならない）
  assert.equal(planChunks({ ...pr, files: [...excerpts(), ...vendor(PLAN_CHUNK_FILES - 9)] }).length, 1);
  const chunks = planChunks(bigPr());
  assert.equal(chunks.length, 3);
  // 抜粋は回ごとに 1 回だけ。ほかの回のファイルはパスだけ（AI には otherFiles として見える）
  assert.deepEqual(chunks.map((c) => c.files.filter((f) => f.patch).map((f) => f.path)), [['src/a.tsx', 'src/b.tsx', 'src/c.tsx'], ['src/d.tsx', 'src/e.tsx', 'src/f.tsx'], ['src/g.tsx', 'src/h.tsx']]);
  assert.deepEqual(planPr(chunks[2]).otherFiles, ['src/a.tsx', 'src/b.tsx', 'src/c.tsx', 'src/d.tsx', 'src/e.tsx', 'src/f.tsx']);
  assert.ok(planPr(chunks[0]).otherFiles.includes('vendor/lib.js')); assert.equal(planPr(chunks[1]).otherFiles.includes('vendor/lib.js'), false);
  assert.deepEqual(chunkCaps(3), { screens: 4, tests: 10, skipped: 20 });
  // 回ごとの上限を守らない接続でも、回の上限で切る
  const many = { screens: Array.from({ length: 6 }, (_, i) => screenOf(`S${i}`, ['src/a.tsx'])), tests: [], skipped: [] };
  assert.equal(validateReviewPlan(many, chunks[0], context, chunkCaps(3)).screens.length, 4);
});

test('後から届いた回を足す: 同じ既存画面でも別の画面として足し（手順を消さない）、テスト・スキップを重ねず、未分類を数え直す（#995）', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-add-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const big = bigPr();
  const first = validateReviewPlan({ screens: [screenOf('Settings', ['src/a.tsx'], 's-settings')], tests: [{ id: 'persist', reason: 'a' }], skipped: [{ file: 'src/b.tsx', reason: 'Docs' }] }, big, context);
  const run = startReview(root, big, { after: context.baseUrl, afterSha: '', role: 'default', data: '', screens: first.screens }, false);
  run.automation = { status: 'running', message: '', model: 'fake', account: 'default', tests: first.tests, skipped: first.skipped, log: [] };
  run.unmapped = run.unmapped.filter((f) => f !== 'src/b.tsx');
  const later = validateReviewPlan({ screens: [screenOf('Settings again', ['src/c.tsx'], 's-settings'), screenOf('New page', ['src/d.tsx'])], tests: [{ id: 'persist', reason: 'again' }], skipped: [{ file: 'src/e.tsx', reason: 'Styles' }] }, big, context);
  assert.equal(addPlan(run, later), 2);
  // 前からある画面には触らず、後の回の手順は別の画面に残る
  assert.deepEqual(run.targets.map((x) => [x.name, x.reasons, x.steps]), [['Settings', ['src/a.tsx'], 'Open Settings'], ['Settings again', ['src/c.tsx'], 'Open Settings again'], ['New page', ['src/d.tsx'], 'Open New page']]);
  assert.equal(run.automation.tests.length, 1);
  assert.deepEqual(run.automation.skipped.map((x) => x.file), ['src/b.tsx', 'src/e.tsx']);
  assert.deepEqual(run.unmapped.slice(0, 4), ['src/f.tsx', 'src/g.tsx', 'src/h.tsx', 'vendor/lib.js']);
  run.unmapped = run.unmapped.filter(Boolean);
  // 保存して読み直せる形のまま
  saveReview(root, run); assert.equal(readReview(root, run.id).targets.length, 3);
  // 保存の検査を通らない画面（関わるファイルが 100 件を超える）は足さず、前の記録を読めるまま残す
  const many = { ...later.screens[1], id: randomUUID(), sources: Array.from({ length: 101 }, (_, i) => `src/x${i}.tsx`) };
  assert.throws(() => addPlan(run, { screens: [many], tests: [{ id: 'persist', title: 'P', reason: 'x', state: 'pending' }], skipped: [] }));
  assert.equal(run.settings.screens.length, 3); assert.equal(run.targets.length, 3);
  // 画面が上限に達したら足さない（ファイルは未分類に残る）
  while (run.settings.screens.length < 12) addPlan(run, { screens: [{ ...later.screens[1], id: randomUUID(), sources: ['src/d.tsx'] }], tests: [], skipped: [] });
  assert.equal(run.targets.length, 12);
  assert.equal(addPlan(run, { screens: [{ ...later.screens[1], id: randomUUID(), sources: ['src/f.tsx'] }], tests: [], skipped: [] }), 0);
  assert.ok(run.unmapped.includes('src/f.tsx'));
});

test('分けて頼んだ回は、最初に届いた回で始め、残りは届いた順に足して全部確かめる。失敗した回・上限を超えた回は記録に残して進む（#995）', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-chunks-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const big = bigPr();
  const answers: Record<number, unknown> = {
    0: { screens: [screenOf('A', ['src/a.tsx'], 's-settings')], tests: [{ id: 'persist', reason: 'a' }], skipped: [] },
    1: { screens: [screenOf('D', ['src/d.tsx'])], tests: [], skipped: [] },
    2: { screens: [screenOf('G', ['src/g.tsx'])], tests: [{ id: 'persist', reason: 'g' }], skipped: [{ file: 'src/h.tsx', reason: 'Styles' }] },
  };
  // 届く順は手で決める（時間に頼らない）。2 回目は届く・失敗する・届かない
  const runWith = async (second: 'ok' | 'fail' | 'hang') => {
    const pending = new Map<number, () => void>();
    const ai: AiProvider = { model: 'fake', label: 'Test', turn: async () => ({ text: '', calls: [{ id: randomUUID(), name: 'finish', input: { outcome: 'expected', actual: 'Looks right', quote: 'Page' } }], raw: {}, usage: { input: 1, output: 1 }, stop: 'tool' }), structured: (req) => {
      const part = Number(/this is part (\d+)/.exec(req.system)?.[1]) - 1;
      return new Promise((resolve, reject) => pending.set(part, () => part === 1 && second === 'fail' ? reject(new Error('AI is busy')) : resolve({ refused: false, text: JSON.stringify(answers[part]) })));
    } };
    const arrive = async (part: number) => { while (!pending.has(part)) await new Promise((r) => setImmediate(r)); pending.get(part)!(); };
    const opened: string[] = [];
    let tested = 0;
    const deps: AutoDeps = {
      root: () => root, epoch: () => 1, ai: () => ai, lang: () => 'en', context: () => context, busy: () => false,
      // 最初の画面を確かめている間に、残りの回が届く
      open: async (_run, target) => { opened.push(target.name); if (target.name === 'G') { if (second !== 'hang') await arrive(1); await arrive(0); } }, read: async () => ({ url: context.baseUrl, title: 'Page', outline: 'Page' }), act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {},
      capture: async (id) => readReview(root, id), tests: async (ids) => { tested++; return ids.map((id) => ({ id, title: 'Preference persists', reason: '', state: 'passed' as const })); }, testResults: () => [],
    };
    const automatic = new AutomaticReview(deps);
    automatic.planLimitMs = second === 'hang' ? 300 : 60_000;
    const started = automatic.start(big.url, undefined, true, { pr: big, root, spent: { fetch: 0.1, tab: 0.4 } });
    await arrive(2);
    const run = await started;
    // 最初に届いた回（3 回目）だけで始まる
    assert.deepEqual(run.targets.map((x) => x.name), ['G']);
    assert.deepEqual(run.automation!.planned, { done: 1, total: 3 });
    assert.match(run.automation!.log[0].text, new RegExp(`^確認項目を作りました: 差分の読み出し 0.1 秒・タブ 0.4 秒・資料 [\\d.]+ 秒・AI [\\d.]+ 秒（変わったファイル ${PLAN_CHUNK_FILES} 件）$`));
    while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
    return { saved: readReview(root, run.id), opened, tested };
  };
  const ok = await runWith('ok');
  assert.deepEqual(ok.opened, ['G', 'D', 'A']);
  assert.equal(ok.tested, 1, 'existing tests run once, after every part arrived');
  assert.deepEqual(ok.saved.automation!.planned, { done: 3, total: 3 });
  assert.deepEqual(ok.saved.automation!.tests.map((x) => x.id), ['persist']);
  assert.deepEqual(ok.saved.automation!.skipped.map((x) => x.file), ['src/h.tsx']);
  assert.deepEqual(ok.saved.automation!.log.filter((l) => l.text.startsWith('確認項目を足しました')).map((l) => l.text.replace(/AI [\d.]+ 秒/, 'AI n 秒')), ['確認項目を足しました（2/3）: AI n 秒・画面 1', '確認項目を足しました（3/3）: AI n 秒・画面 1']);
  const failed = await runWith('fail');
  assert.deepEqual(failed.opened, ['G', 'A']);
  assert.ok(failed.saved.automation!.log.some((l) => l.text === '確認項目の一部を作れませんでした: AI is busy'));
  assert.ok(failed.saved.unmapped.includes('src/d.tsx'));
  const hung = await runWith('hang');
  assert.deepEqual(hung.opened, ['G', 'A']);
  assert.ok(hung.saved.automation!.log.some((l) => l.text.startsWith('確認項目の一部が')));
  assert.ok(hung.saved.automation!.log.some((l) => l.text === '確かめる画面を探しています（2/3）'));
  assert.notEqual(hung.saved.automation!.status, 'running');
  // 止まる前に届かなかった回は、再開しても待たない
  const stale = readReview(root, hung.saved.id);
  stale.automation = { ...stale.automation!, status: 'stopped', planned: { done: 1, total: 3 } };
  saveReview(root, stale);
  const again = new AutomaticReview({ root: () => root, epoch: () => 1, ai: () => ({ model: 'fake', label: 'Test', structured: async () => assert.fail('no plan'), turn: async () => assert.fail('no turn') }), lang: () => 'en', context: () => context, busy: () => false, open: async () => {}, read: async () => null, act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {}, capture: async (id) => readReview(root, id), tests: async () => [], testResults: () => [] });
  const resumed = await again.resume(stale.id);
  assert.equal(resumed.automation!.planned, undefined);
  while (again.busy) await new Promise((r) => setTimeout(r, 5));
});

test('確認が途中で終わったら（開けない画面）、後から届いた回は足さない（#995）', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-chunks-closed-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const big = bigPr();
  let late: (() => void) | undefined;
  const ai: AiProvider = { model: 'fake', label: 'Test', turn: async () => assert.fail('no turn'), structured: (req) => {
    const part = Number(/this is part (\d+)/.exec(req.system)?.[1]) - 1;
    const answer = { screens: [screenOf(`P${part}`, [['src/a.tsx', 'src/d.tsx', 'src/g.tsx'][part]])], tests: [], skipped: [] };
    if (part === 0) return Promise.resolve({ refused: false, text: JSON.stringify(answer) });
    return new Promise((resolve) => { if (part === 1) late = () => resolve({ refused: false, text: JSON.stringify(answer) }); });
  } };
  const deps: AutoDeps = { root: () => root, epoch: () => 1, ai: () => ai, lang: () => 'en', context: () => context, busy: () => false, open: async () => { throw new Error('ログイン画面で止まりました'); }, read: async () => null, act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {}, capture: async (id) => readReview(root, id), tests: async () => [], testResults: () => [] };
  const automatic = new AutomaticReview(deps);
  const run = await automatic.start(big.url, undefined, true, { pr: big, root });
  while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
  while (!late) await new Promise((r) => setImmediate(r));
  late();
  await new Promise((r) => setTimeout(r, 20));
  const saved = readReview(root, run.id);
  assert.equal(saved.automation!.status, 'waiting');
  assert.deepEqual(saved.targets.map((x) => x.name), ['P0']);
});

test('分けて頼んだ回が全部失敗したら、最初の失敗の理由で失敗する（#995）', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-chunks-fail-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ai: AiProvider = { model: 'fake', label: 'Test', turn: async () => assert.fail('no turn'), structured: async () => { throw new Error('AI is down'); } };
  const deps: AutoDeps = { root: () => root, epoch: () => 1, ai: () => ai, lang: () => 'en', context: () => context, busy: () => false, open: async () => {}, read: async () => null, act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {}, capture: async (id) => readReview(root, id), tests: async () => [], testResults: () => [] };
  const automatic = new AutomaticReview(deps);
  const big = bigPr();
  await assert.rejects(automatic.start(big.url, undefined, true, { pr: big, root }), /AI is down/);
  assert.equal(automatic.busy, false);
});

test('保存の検査を通らない後の回は足さず、その回の失敗として記録に残す。前の記録は読めるまま（#995）', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auto-chunks-invalid-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const big = bigPr();
  const ai: AiProvider = { model: 'fake', label: 'Test', turn: async () => ({ text: '', calls: [{ id: randomUUID(), name: 'finish', input: { outcome: 'expected', actual: 'Looks right', quote: 'Page' } }], raw: {}, usage: { input: 1, output: 1 }, stop: 'tool' }), structured: async (req) => {
    const part = Number(/this is part (\d+)/.exec(req.system)?.[1]) - 1;
    if (part === 2) return { refused: false, text: JSON.stringify({ screens: [screenOf('G', ['src/g.tsx'])], tests: [], skipped: [] }) };
    await new Promise((r) => setTimeout(r, 50));
    // 1 回目は 101 ファイルを 1 画面に結び付ける（保存の上限 100 を超える）
    const sources = part === 0 ? big.files.filter((f) => f.path.startsWith('vendor/')).slice(0, 101).map((f) => f.path) : ['src/d.tsx'];
    return { refused: false, text: JSON.stringify({ screens: [screenOf(`P${part}`, sources)], tests: [], skipped: [] }) };
  } };
  const deps: AutoDeps = { root: () => root, epoch: () => 1, ai: () => ai, lang: () => 'en', context: () => context, busy: () => false, open: async () => {}, read: async () => ({ url: context.baseUrl, title: 'Page', outline: 'Page' }), act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {}, capture: async (id) => readReview(root, id), tests: async () => [], testResults: () => [] };
  const automatic = new AutomaticReview(deps);
  const run = await automatic.start(big.url, undefined, true, { pr: big, root });
  while (automatic.busy) await new Promise((r) => setTimeout(r, 5));
  const saved = readReview(root, run.id);
  assert.deepEqual(saved.targets.map((x) => x.name).sort(), ['G', 'P1']);
  assert.ok(saved.automation!.log.some((l) => l.text.startsWith('確認項目の一部を作れませんでした: ')));
  assert.deepEqual(saved.automation!.planned, { done: 3, total: 3 });
});
