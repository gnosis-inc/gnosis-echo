import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { routeTo, routeChangeConflicts, withRoutes, describeRoute, setReset, readResets, removeReset } from '../dist/index.js';

const move = (id, to, changes) => ({ id, kind: 'move', title: id, to, changes, steps: [{ action: 'click', role: 'button', name: id, describe: id }] });
function model(alternative = true) {
  return { screens: [
    { id: 's-start', title: '開始', path: '/', start: true, hands: [move('h-select', 's-home', ['テナント選択']), ...(alternative ? [move('h-menu', 's-menu')] : [])] },
    { id: 's-menu', title: 'メニュー', path: '/menu', hands: [move('h-home', 's-home')] },
    { id: 's-home', title: 'ホーム', path: '/home', hands: [{ ...move('h-op', 's-home', ['テナント選択']), kind: 'op' }] },
  ] };
}
function unit() {
  return { key: 'op', title: '選択', kind: 'op', account: 'default', after: [], steps: [{ step: { action: 'click', role: 'button', name: '選択', describe: '選択' }, sourceNode: 'h-op', sourceTitle: '選択' }], cleanup: [], makes: {}, source: { test: 't', node: 'op', op: 'h-op' }, at: { from: 's-home', to: 's-home' } };
}

test('同じ状態を変えない長い経路を優先する', () => {
  const m = model();
  assert.deepEqual(routeTo(m, undefined, 's-home', 'default', { avoidChanges: ['テナント選択'] }).map((f) => f.sourceNode), ['s-start', 'h-menu', 'h-home']);
  const problems = [];
  const [u] = withRoutes([unit()], m, problems);
  assert.deepEqual(problems, []);
  assert.equal(u.route, 3);
  assert.equal(u.steps.at(-1).sourceNode, 'h-op');
});

test('回避できない二重変更は、保存前の検査で理由を返す。既に対象画面なら重複しない', () => {
  const m = model(false);
  const route = routeTo(m, undefined, 's-home', 'default', { avoidChanges: ['テナント選択'] });
  assert.deepEqual(routeChangeConflicts(m, route, ['テナント選択']), ['テナント選択']);
  const problems = [];
  withRoutes([unit()], m, problems);
  assert.match(problems.join('\n'), /テナント選択.*二重/);
  assert.deepEqual(routeTo(m, 's-home', 's-home', 'default', { avoidChanges: ['テナント選択'] }), []);
});

test('回避経路のアカウント制限を守り、行き方の表示にも状態と気づきを添える', () => {
  const m = model();
  m.screens[1].accounts = ['admin'];
  m.screens[0].hands[0].insights = [{ id: 'i-note', kind: 'run', effect: 'info', title: '選択は一度だけ', status: 'active', source: { by: 'ai' }, at: '2026-10-22' }];
  assert.equal(routeTo(m, undefined, 's-home', 'default', { avoidChanges: ['テナント選択'] })[1].sourceNode, 'h-select');
  assert.match(describeRoute(m, 's-home', 'default'), /変える状態: テナント選択/);
  assert.match(describeRoute(m, 's-home', 'default'), /選択は一度だけ/);
});

const RESET = { state: 'テナント選択', steps: [{ action: 'goto', path: '/pick', describe: '選び直す画面を開く' }], to: 's-start' };

test('戻し方: 状態を変える手を使うテストは最初に戻り、戻した画面から行き方を辿る', () => {
  const m = { ...model(false), resets: [RESET] };
  const problems = [];
  const [u] = withRoutes([{ ...unit(), source: { test: 't', node: 'n', op: 'h-select' }, at: { from: 's-start', to: 's-home' } }], m, problems);
  assert.deepEqual(problems, []);
  assert.equal(u.steps[0].sourceNode, 'reset:テナント選択');
  // 開始画面を開き直さない（Cookie が残っていると選ぶ画面に戻れない）
  assert.equal(u.steps.some((f) => f.step.action === 'goto' && f.step.path === '/'), false);
  assert.equal(u.route, 1);
});

test('戻し方: 行き方の中で変える場合も戻す。入れ直しても二重にならない。関係ないテストと別のアカウントには足さない', () => {
  const m = { ...model(false), resets: [RESET] };
  const opAtHome = { ...unit(), source: { test: 't', node: 'n', op: 'h-other' }, at: { from: 's-home', to: 's-home' } };
  const [a] = withRoutes([opAtHome], m);
  assert.equal(a.steps[0].sourceNode, 'reset:テナント選択');
  assert.equal(a.steps.some((f) => f.sourceNode === 'h-select'), true);
  const [again] = withRoutes([a], m);
  assert.equal(again.steps.filter((f) => f.sourceNode === 'reset:テナント選択').length, 1);
  const plain = { key: 'p', title: 'p', kind: 'op', account: 'default', after: [], steps: [{ step: { action: 'click', role: 'button', name: 'x', describe: 'x' }, sourceNode: 'n', sourceTitle: 'x' }], cleanup: [], makes: {}, source: { test: 't', node: 'p' } };
  assert.equal(withRoutes([plain], m)[0].steps.length, 1);
  const two = withRoutes([opAtHome, { ...plain, account: 'admin' }], m);
  assert.equal(two[1].steps.some((f) => f.sourceNode.startsWith('reset:')), false);
});

test('戻し方: 戻した先からの行き方が変える状態も戻す。アカウントの条件を守る。直接書いた節でも二重にしない', () => {
  const op = (id, to, changes) => ({ ...move(id, to, changes), kind: 'op' });
  const m = { screens: [
    { id: 's-start', title: '開始', path: '/', start: true, hands: [move('h-a', 's-goal', ['A'])] },
    { id: 's-back', title: '戻り先', path: '/back', hands: [move('h-b', 's-goal', ['B'])] },
    { id: 's-goal', title: '先', path: '/goal', hands: [op('h-op', 's-goal')] },
  ], resets: [
    { state: 'A', steps: [{ action: 'goto', path: '/back', describe: 'A' }], to: 's-back' },
    { state: 'B', steps: [{ action: 'goto', path: '/b', describe: 'B' }], to: 's-back' },
  ] };
  const u = { ...unit(), source: { test: 't', node: 'n', op: 'h-op' }, at: { from: 's-goal', to: 's-goal' } };
  assert.deepEqual(withRoutes([u], m)[0].steps.filter((f) => f.sourceNode.startsWith('reset:')).map((f) => f.sourceNode), ['reset:A', 'reset:B']);
  m.resets[0].accounts = ['admin'];
  assert.equal(withRoutes([u], m)[0].steps.some((f) => f.sourceNode === 'reset:A'), false);
  m.resets[0].accounts = undefined;
  const direct = { key: 'd', title: 'd', kind: 'op', account: 'default', after: [], steps: [{ step: { action: 'click', role: 'button', name: 'x', describe: 'x' }, sourceNode: 'd', sourceTitle: 'd' }], cleanup: [], makes: {}, source: { test: 't', node: 'd' } };
  const once = withRoutes([direct, u], m);
  const twice = withRoutes(once, m);
  assert.equal(twice[0].steps.filter((f) => f.sourceNode === 'reset:A').length, 1);
});

test('戻し方の保存: 置き換えは同じ位置で。壊れたファイルは上書きしない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-resets-'));
  const project = { root: dir };
  const r = (state, describe) => ({ state, steps: [{ action: 'goto', path: '/', describe }] });
  setReset(project, r('A', '1'));
  setReset(project, r('B', '1'));
  setReset(project, r('A', '2'));
  assert.deepEqual(readResets(project).resets.map((x) => [x.state, x.steps[0].describe]), [['A', '2'], ['B', '1']]);
  const file = path.join(dir, 'model', 'resets.yaml');
  fs.writeFileSync(file, '- state: A\n- nonsense\n');
  const broken = fs.readFileSync(file, 'utf8');
  assert.throws(() => setReset(project, r('C', '1')));
  assert.throws(() => removeReset(project, 'A'));
  assert.equal(fs.readFileSync(file, 'utf8'), broken);
  assert.ok(readResets(project).problems.length > 0);
});
