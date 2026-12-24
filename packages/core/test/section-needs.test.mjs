// テストの節が始まる前に居るはずの画面と、その目印（#986）。目印の選び方・計画への載せ方・端末の条件・from を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { Project, MAX_MARKS, TestGraph, planTest, routeTo, screenMarks, writeScreen, writeTestGraph } from '../dist/index.js';

const click = (role, name) => ({ action: 'click', role, name, describe: `「${name}」を押す` });
const expectVisible = (role, name) => ({ action: 'expectVisible', role, name, describe: `「${name}」が出る` });
const sig = (path, lines) => [path, ...lines].join('\n');

/**
 * トップ（欄が開いている）とトップ（欄が閉じている）は同じ path。欄が開いている方だけが一覧の欄の要素を持つ。
 * 欄を開く手はスマホだけ（PC では最初から開いている）
 */
function model() {
  return {
    screens: [
      {
        id: 's-closed',
        title: 'トップ（欄が閉じている）',
        path: '/',
        start: true,
        signature: sig('/', ['- banner', '- textbox "メッセージ"', '- button "欄を開く"']),
        hands: [{ id: 'h-open', kind: 'move', title: '欄を開く', to: 's-open', devices: ['iPhone 15'], steps: [click('button', '欄を開く')] }],
      },
      {
        id: 's-open',
        title: 'トップ（一覧の欄）',
        path: '/',
        signature: sig('/', [
          '- banner',
          '- textbox "メッセージ"',
          '- tab "一覧"',
          '- textbox "一覧を検索する": 前のテストの語',
          '- button "追加"',
          '- button "行 #"',
          '- heading "一覧"',
          '- link "{{name}} を開く"',
        ]),
        hands: [
          { id: 'h-add', kind: 'op', title: '追加する', to: 's-open', steps: [click('button', '追加'), { action: 'fill', role: 'textbox', name: '名前', value: 'x', describe: '入れる' }] },
          { id: 'h-to-item', kind: 'move', title: '項目へ', to: 's-item', steps: [click('link', '{{name}} を開く')] },
        ],
      },
      {
        id: 's-item',
        title: '項目',
        path: '/items',
        signature: sig('/items', ['- heading "項目"', '- button "閉じる"', '- button "2026年の版"']),
        hands: [],
      },
    ],
  };
}

test('目印: 手が最初に触る要素 → 同じ path の別の画面に無い要素（画面の作りが先）の順。値・数字・{{}} は選ばない', () => {
  const marks = screenMarks(model(), 's-open');
  assert.deepEqual(marks, [
    { role: 'button', name: '追加' },
    { role: 'tab', name: '一覧' },
    { role: 'textbox', name: '一覧を検索する' },
    { role: 'heading', name: '一覧' },
  ]);
  // 欄が閉じた画面の要素（メッセージ）は、開いた画面にもあるので見分けにならない
  assert.ok(!marks.some((m) => m.name === 'メッセージ'));
});

test('目印: 端末の条件がある手が触る要素は、その端末だけの目印にする', () => {
  const marks = screenMarks(model(), 's-closed');
  assert.deepEqual(marks.find((m) => m.name === '欄を開く'), { role: 'button', name: '欄を開く', devices: ['iPhone 15'] });
  // 同じ要素を触る手が端末ごとにあれば合わせる。条件の無い手が 1 つでもあれば全部の端末
  const m = model();
  const open = (id, devices) => ({ id, kind: 'move', title: id, to: 's-open', ...(devices ? { devices } : {}), steps: [click('button', '欄を開く')] });
  m.screens[0].hands = [open('h-a', ['iPhone 15']), open('h-b', ['Pixel 7'])];
  assert.deepEqual(screenMarks(m, 's-closed').find((x) => x.name === '欄を開く').devices, ['iPhone 15', 'Pixel 7']);
  m.screens[0].hands.push(open('h-c'));
  assert.equal(screenMarks(m, 's-closed').find((x) => x.name === '欄を開く').devices, undefined);
});

test('目印: 同じ path の別の画面が無ければ、画面の作りの要素だけ（一覧の行のボタンは選ばない）', () => {
  assert.deepEqual(screenMarks(model(), 's-item'), [{ role: 'heading', name: '項目' }]);
});

test('目印: 確認の節が確かめる要素は選ばない。画面に書いた marks があればそれを使う。上限がある', () => {
  const m = model();
  assert.ok(!screenMarks(m, 's-open', { exclude: [{ role: 'tab', name: '一覧' }] }).some((x) => x.name === '一覧' && x.role === 'tab'));
  m.screens[2].marks = [{ role: 'button', name: '閉じる', devices: ['pc'] }];
  assert.deepEqual(screenMarks(m, 's-item'), [{ role: 'button', name: '閉じる', devices: ['pc'] }]);
  m.screens[1].signature = sig('/', Array.from({ length: 10 }, (_, i) => `- tab "タブ${'あいうえおかきくけこ'[i]}"`));
  assert.equal(screenMarks(m, 's-open').length, MAX_MARKS);
  assert.deepEqual(screenMarks(m, 's-none'), []);
});

test('端末の条件がある手は、その端末と決まっているときだけ行き方に使う', () => {
  const m = model();
  assert.equal(routeTo(m, 's-closed', 's-open', 'default'), null);
  assert.equal(routeTo(m, 's-closed', 's-open', 'default', { device: 'pc' }), null);
  assert.deepEqual(routeTo(m, 's-closed', 's-open', 'default', { device: 'iPhone 15' }).map((f) => f.step.name), ['欄を開く']);
});

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-needs-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', devices: ['pc', 'iPhone 15'] });
  const m = model();
  // 計画で行き方が組めるように、閉じた画面から開いた画面へ PC でも通れる移動を足す
  m.screens[0].hands.push({ id: 'h-open-pc', kind: 'move', title: 'トップを開く', to: 's-open', steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] });
  for (const s of m.screens) writeScreen(p, s);
  return p;
}

test('計画: 手を使う節は手の画面、確認の節は前の節が終わった画面を前提にする。確認が確かめる要素は目印にしない', () => {
  const p = makeProject();
  writeTestGraph(p, {
    id: 'add',
    title: '追加',
    purpose: '追加すると一覧に出る',
    features: ['追加'],
    nodes: [
      { id: 'a1', use: 'h-add' },
      { id: 'c1', after: ['a1'], check: { confirms: '追加', causedBy: 'a1', steps: [expectVisible('tab', '一覧')] } },
      { id: 'x1', after: ['c1'], steps: [click('button', '追加')] },
      { id: 'x2', after: ['x1'], steps: [click('button', '追加')] },
    ],
  });
  const { plan, problems } = planTest(p, 'add');
  assert.deepEqual(problems, []);
  const u = Object.fromEntries(plan.units.map((x) => [x.key, x]));
  assert.equal(u.a1.needs.screen, 's-open');
  assert.equal(u.a1.needs.title, 'トップ（一覧の欄）');
  assert.ok(u.a1.needs.marks.some((m) => m.role === 'tab' && m.name === '一覧'));
  // 確認の節: 手の行き先（s-open）。確かめる tab「一覧」は目印から外す
  assert.equal(u.c1.needs.screen, 's-open');
  assert.ok(!u.c1.needs.marks.some((m) => m.role === 'tab' && m.name === '一覧'));
  // その場の手の節は前の節の終わり（確認は画面を動かさない）。その後は画面が分からないので前提を付けない
  assert.equal(u.x1.needs.screen, 's-open');
  assert.equal(u.x2.needs, undefined);
});

test('計画: from を書いた節は、その画面までの行き方を前に足し、その画面を前提にする。無い画面は問題にする', () => {
  const p = makeProject();
  writeTestGraph(p, {
    id: 'from',
    title: 'from',
    purpose: '節の始まりの画面を書く',
    features: ['一覧'],
    nodes: [
      { id: 'c1', from: 's-open', check: { confirms: '一覧', waiver: '最初からある', steps: [expectVisible('heading', '一覧')] } },
      { id: 'c2', after: ['c1'], check: { confirms: '一覧', waiver: '最初からある', steps: [expectVisible('button', '追加')] } },
    ],
  });
  const { plan, problems } = planTest(p, 'from');
  assert.deepEqual(problems, []);
  const [c1, c2] = plan.units;
  assert.deepEqual(c1.steps.map((f) => f.step.action), ['goto', 'goto', 'expectVisible']);
  assert.equal(c1.route, 2);
  assert.equal(c1.needs.screen, 's-open');
  // 確かめるだけの節は、終わっても同じ画面に居る
  assert.equal(c2.needs.screen, 's-open');
  assert.ok(!c2.needs.marks.some((m) => m.name === '追加'));

  writeTestGraph(p, { id: 'bad', title: 'bad', purpose: '無い画面', features: ['一覧'], nodes: [{ id: 'c1', from: 's-nope', check: { confirms: '一覧', steps: [expectVisible('heading', '一覧')] } }] });
  assert.ok(planTest(p, 'bad').problems.some((x) => x.includes('s-nope')));
});

test('from は use・in: common と一緒に書けない', () => {
  const base = { id: 't', title: 't', purpose: 'p', features: ['f'] };
  assert.equal(TestGraph.safeParse({ ...base, nodes: [{ id: 'a', use: 'h-add', from: 's-open' }] }).success, false);
  assert.equal(TestGraph.safeParse({ ...base, nodes: [{ id: 'a', in: 'common', from: 's-open', steps: [click('button', 'x')] }] }).success, false);
  assert.equal(TestGraph.safeParse({ ...base, nodes: [{ id: 'a', from: 's-open', steps: [click('button', 'x')] }] }).success, true);
});

test('タスクの節: from と task.start は一緒に書けない。from だけなら行き方が入り、「始まる画面が無い」と言わない', () => {
  const base = { id: 't', title: 't', purpose: 'p', features: ['f'] };
  const task = { goal: '一覧から項目を開く', persona: '初めて使う人' };
  assert.equal(TestGraph.safeParse({ ...base, nodes: [{ id: 'a', from: 's-open', task: { ...task, start: '/' } }] }).success, false);
  const p = makeProject();
  writeTestGraph(p, { ...base, id: 'task', nodes: [{ id: 'a', from: 's-open', task: { ...task, confirms: 'f' } }] });
  const { plan, problems, warnings } = planTest(p, 'task');
  assert.deepEqual(problems, []);
  assert.ok(!warnings.some((w) => w.includes('タスクの節が始まる画面がありません')), warnings.join('\n'));
  assert.equal(plan.units[0].needs.screen, 's-open');
  assert.ok(plan.units[0].route > 0);
});
