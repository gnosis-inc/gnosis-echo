// タスクの節（目的と役柄だけを書き、AI が利用者として触る）の形と検査。#1001 の設計の 1 章
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { Project, CaseResult, TASK_LIMITS, TestGraph, featureResults, graphHasTask, planTest, readTestGraph, taskResultOf, writeTestGraph } from '../dist/index.js';

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-task-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [{ id: 'member', label: '一般' }] });
  return p;
}

const task = { goal: '先月のタクシー代を経費として申請し、承認待ちにする', persona: '経理に入って 2 週目。この画面は初めて', start: '/' };

function expenseTest(patch = (g) => g) {
  return patch({
    id: 'expense-first-time',
    title: 'はじめての人が経費を申請できる',
    purpose: '説明なしで経費を 1 件申請し、上長に回せる',
    features: ['経費の申請'],
    nodes: [
      { id: 't1', as: 'member', task },
      {
        id: 'c1',
        after: ['t1'],
        check: {
          confirms: '経費の申請',
          causedBy: 't1',
          steps: [
            { action: 'goto', path: '/expenses', describe: '申請の一覧を開く' },
            { action: 'expectVisible', text: '承認待ち', describe: '一覧に承認待ちが出る' },
          ],
        },
      },
    ],
  });
}

test('タスクの節は手を持たず、止める条件は既定で埋まる。確認の原因にできる', () => {
  const p = makeProject();
  writeTestGraph(p, expenseTest());
  const { plan, problems } = planTest(p, 'expense-first-time');
  assert.deepEqual(problems, []);
  const t1 = plan.units[0];
  assert.equal(t1.kind, 'task');
  assert.deepEqual(t1.steps, []);
  assert.deepEqual(t1.task.limits, TASK_LIMITS.default);
  assert.equal(t1.task.goal, task.goal);
  assert.match(t1.title, /^タスク: /);
  assert.equal(plan.units[1].check.causedBy, 't1');
});

test('書いた上限だけ既定を上書きし、上限を超える値は読めない', () => {
  const p = makeProject();
  writeTestGraph(p, expenseTest((g) => ({ ...g, nodes: [{ ...g.nodes[0], task: { ...task, limits: { actions: 20 } } }, g.nodes[1]] })));
  const { plan } = planTest(p, 'expense-first-time');
  assert.deepEqual(plan.units[0].task.limits, { ...TASK_LIMITS.default, actions: 20 });
  const bad = expenseTest((g) => ({ ...g, nodes: [{ ...g.nodes[0], task: { ...task, limits: { minutes: 999 } } }, g.nodes[1]] }));
  assert.equal(TestGraph.safeParse(bad).success, false);
});

test('goal と persona は空にできず、task は use・steps・check と一緒に書けない', () => {
  assert.equal(TestGraph.safeParse(expenseTest((g) => ({ ...g, nodes: [{ id: 't1', task: { goal: ' ', persona: 'x' } }] }))).success, false);
  assert.equal(TestGraph.safeParse(expenseTest((g) => ({ ...g, nodes: [{ id: 't1', task: { goal: 'x' } }] }))).success, false);
  const both = TestGraph.safeParse(expenseTest((g) => ({ ...g, nodes: [{ id: 't1', task, steps: [{ action: 'goto', path: '/', describe: '開く' }] }] })));
  assert.equal(both.success, false);
  assert.match(both.error.issues[0].message, /task/);
});

test('タスクの後ろの同じアカウントの節は goto から始める', () => {
  const p = makeProject();
  writeTestGraph(
    p,
    expenseTest((g) => ({ ...g, nodes: [g.nodes[0], { ...g.nodes[1], check: { ...g.nodes[1].check, steps: g.nodes[1].check.steps.slice(1) } }] })),
  );
  const { problems } = planTest(p, 'expense-first-time');
  assert.ok(problems.some((m) => m.startsWith('c1:') && m.includes('goto')), problems.join('\n'));
});

test('タスクの confirms は機能の確認に数え、結果は機能ごとに入る', () => {
  const p = makeProject();
  writeTestGraph(p, expenseTest((g) => ({ ...g, nodes: [{ ...g.nodes[0], task: { ...task, confirms: '経費の申請' } }] })));
  const { plan, problems } = planTest(p, 'expense-first-time');
  assert.deepEqual(problems, []);
  assert.deepEqual(featureResults(plan, { t1: 'failed' }), [{ feature: '経費の申請', status: 'failed', checks: ['t1'] }]);
  // 知らない機能は問題にする
  writeTestGraph(p, expenseTest((g) => ({ ...g, nodes: [{ ...g.nodes[0], task: { ...task, confirms: '別の機能' } }, g.nodes[1]] })));
  assert.ok(planTest(p, 'expense-first-time').problems.some((m) => m.includes('別の機能')));
});

test('始まる画面の分からないタスクは注意、共通のセッションでは書けない', () => {
  const p = makeProject();
  writeTestGraph(p, expenseTest((g) => ({ ...g, nodes: [{ ...g.nodes[0], task: { goal: task.goal, persona: task.persona } }, g.nodes[1]] })));
  const r = planTest(p, 'expense-first-time');
  assert.deepEqual(r.problems, []);
  assert.ok(r.warnings.some((m) => m.startsWith('t1:') && m.includes('start')), r.warnings.join('\n'));
  writeTestGraph(p, expenseTest((g) => ({ ...g, nodes: [{ id: 't1', in: 'common', task }, g.nodes[1]] })));
  assert.ok(planTest(p, 'expense-first-time').problems.some((m) => m.includes('common')));
});

test('目的に書いた値も、前で作られていなければ問題にする', () => {
  const p = makeProject();
  writeTestGraph(p, expenseTest((g) => ({ ...g, nodes: [{ ...g.nodes[0], task: { ...task, goal: '「{{title}}」を申請する' } }, g.nodes[1]] })));
  assert.ok(planTest(p, 'expense-first-time').problems.some((m) => m.includes('title')));
});

test('結果の形: 理由の種類から「できなかった / 判断できなかった」を決め、節の結果に task を持てる', () => {
  assert.equal(taskResultOf(undefined), 'done');
  assert.equal(taskResultOf('stuck'), 'not-done');
  assert.equal(taskResultOf('verifier-rejected'), 'not-done');
  assert.equal(taskResultOf('app-not-running'), 'not-judged');
  assert.equal(taskResultOf('login-wall'), 'not-judged');
  const parsed = CaseResult.parse({
    caseId: 'expense-first-time',
    title: 'x',
    status: 'failed',
    startedAt: '2026-11-21T00:00:00Z',
    finishedAt: '2026-11-21T00:05:00Z',
    steps: [{ index: 0, action: 'click', describe: '「申請」を押す', status: 'passed', tStartMs: 0, tEndMs: 1, by: 'ai', why: '申請の入口に見えた' }],
    units: [
      {
        key: 't1',
        title: 'タスク',
        kind: 'task',
        account: 'member',
        status: 'failed',
        task: {
          result: 'not-done',
          reason: 'limit-actions',
          actions: 50,
          looks: 61,
          ms: 300000,
          ai: { calls: 70, input: 1_500_000, output: 9000, model: 'm' },
          path: ['/', '/expenses'],
          stuck: [{ hand: 12, screen: '/expenses/new', kind: 'not-found', note: '「上長に回す」ボタンが見つからない' }],
          impression: '入力はすぐ分かったが、回す所が見つからなかった。',
          compared: { runs: [{ runId: 'r1', at: '2026-11-20T00:00:00Z' }], median: { actions: 20, ms: 90000 }, slower: true, newStuck: ['/expenses/new'], past: { done: 1, total: 1 }, range: [20, 20] },
        },
      },
    ],
  });
  assert.equal(parsed.units[0].task.result, 'not-done');
  assert.equal(parsed.steps[0].by, 'ai');
});

test('端末を省いた節と実行の端末を書いた節は同じブラウザになりうるので、task の後ろなら goto から始める', () => {
  const p = makeProject();
  const bare = (g) => g.nodes[1].check.steps.slice(1);
  // task は端末を書き、後ろの確認は省いた。逆も同じ
  for (const [taskOn, checkOn] of [['pc', undefined], [undefined, 'pc']]) {
    writeTestGraph(
      p,
      expenseTest((g) => ({
        ...g,
        nodes: [
          { ...g.nodes[0], ...(taskOn ? { on: taskOn } : {}) },
          { ...g.nodes[1], ...(checkOn ? { on: checkOn } : {}), check: { ...g.nodes[1].check, steps: bare(g) } },
        ],
      })),
    );
    const { problems } = planTest(p, 'expense-first-time');
    assert.ok(problems.some((m) => m.startsWith('c1:') && m.includes('goto')), `${taskOn}/${checkOn}: ${problems.join('\n')}`);
  }
});

test('同じブラウザになりうるだけの節が間にあっても、その先の task を見る（実行の端末によっては別のブラウザ）', () => {
  const p = makeProject();
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [{ id: 'member', label: '一般' }, { id: 'admin', label: '管理者' }] });
  writeTestGraph(p, {
    id: 'mixed',
    title: '端末の混ざったテスト',
    purpose: 'task の後ろを見分ける',
    features: ['経費の申請'],
    nodes: [
      { id: 't1', as: 'member', on: 'pc', task },
      { id: 'a1', after: ['t1'], as: 'admin', steps: [{ action: 'goto', path: '/', describe: '開く' }] },
      // member・端末省略の goto（実行の端末が iPhone なら PC のブラウザの画面を決め直さない）
      { id: 'm1', after: ['a1'], as: 'member', steps: [{ action: 'goto', path: '/', describe: '開く' }] },
      // member・pc の確認（goto 無し）は t1 の後ろになりうる
      { id: 'c1', after: ['m1'], as: 'member', on: 'pc', check: { confirms: '経費の申請', causedBy: 't1', steps: [{ action: 'expectVisible', text: '承認待ち', describe: '承認待ちが出る' }] } },
    ],
  });
  const { problems } = planTest(p, 'mixed');
  assert.ok(problems.some((m) => m.startsWith('c1:') && m.includes('goto')), problems.join('\n'));
  assert.ok(!problems.some((m) => m.startsWith('m1:') || m.startsWith('a1:')), problems.join('\n'));
});

test('タスクの節のあるテストを見分ける。入れ子で使うテストの中も見て、循環しても止まる', () => {
  const p = makeProject();
  writeTestGraph(p, expenseTest());
  const save = (id, nodes) => writeTestGraph(p, { id, title: id, purpose: id, features: ['経費の申請'], nodes });
  save('plain', [{ id: 'a', steps: [{ action: 'goto', path: '/', describe: '開く' }] }]);
  save('outer', [{ id: 'a', use: 'expense-first-time' }]);
  save('loop', [{ id: 'a', use: 'loop' }]);
  const has = (id) => graphHasTask(p, readTestGraph(p, id));
  assert.deepEqual(['expense-first-time', 'plain', 'outer', 'loop'].map(has), [true, false, true, false]);
});
