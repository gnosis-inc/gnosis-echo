import assert from 'node:assert/strict';
import { test } from 'node:test';
import { covers, failureState, mergeState, parseState, renderBody, splitByMain } from './main-red.mjs';

const commit = { sha: 'abcdef1234567890', prs: [912], runUrl: 'https://example.com/run/1' };
const ubuntu = (over) => ({ os: 'ubuntu-latest', areas: ['core', 'runner'], ok: true, failedStep: null, tests: [], ...over });

test('本文の印から状態を読み戻せる（--> を含む名前でも切れない）', () => {
  const state = { tests: [{ name: '日付 --> 表示 `x`', file: 'packages/core/test/a.test.mjs', os: 'ubuntu-latest' }], steps: [], needs: { areas: ['core'], os: ['ubuntu-latest'] }, first: commit, last: commit };
  const body = renderBody(state);
  assert.match(body, /#912/);
  assert.match(body, /packages\/core\/test\/a\.test\.mjs/);
  assert.deepEqual(parseState(body), state);
  assert.equal(parseState('印なし'), null);
});

test('落ちたテストを、今の main でも落ちているものと分ける（名前・ファイル・OS で比べる）', () => {
  const state = { tests: [{ name: 'a', file: 'x.test.mjs', os: 'ubuntu-latest' }, { name: 'w', file: 'x.test.mjs', os: 'windows-latest' }] };
  const os = 'ubuntu-latest';
  const r = splitByMain([{ name: 'a', file: 'x.test.mjs' }, { name: 'a', file: 'y.test.mjs' }, { name: 'b', file: 'x.test.mjs' }], state, os);
  assert.deepEqual(r.onMain, [{ name: 'a', file: 'x.test.mjs' }]);
  assert.equal(r.own.length, 2);
  assert.equal(splitByMain([{ name: 'a', file: 'x.test.mjs' }], null, os).own.length, 1);
  // main では Windows だけ落ちる → ubuntu の失敗は main 由来にしない
  assert.equal(splitByMain([{ name: 'w', file: 'x.test.mjs' }], state, 'ubuntu-latest').onMain.length, 0);
  assert.equal(splitByMain([{ name: 'w', file: 'x.test.mjs' }], state, 'windows-latest').onMain.length, 1);
  // OS が分からないときは断定しない
  assert.equal(splitByMain([{ name: 'a', file: 'x.test.mjs' }], state, undefined).onMain.length, 0);
  assert.equal(splitByMain([{ name: 'a', file: 'x.test.mjs' }], { tests: [{ name: 'a', file: 'x.test.mjs' }] }, os).onMain.length, 0);
});

test('赤の状態: テストの範囲と OS を、直ったと言うのに要る範囲にする', () => {
  const s = failureState([
    ubuntu({ ok: false, failedStep: 'npm test', tests: [{ name: 't', file: 'packages/runner/test/a.test.mjs' }, { name: 's', file: 'scripts/ci.test.mjs' }] }),
    { os: 'windows-latest', areas: ['core'], ok: false, failedStep: 'npm run build', tests: [] },
  ]);
  assert.deepEqual(s.needs, { areas: ['runner', 'core'], os: ['ubuntu-latest', 'windows-latest'] });
  assert.deepEqual(s.steps, [{ step: 'npm run build', os: 'windows-latest' }]);
  assert.equal(s.tests.length, 2);
});

test('結果が無いまま落ちた（ジョブが動かない等）なら、全部で緑になるまで閉じない', () => {
  const s = failureState([]);
  assert.deepEqual(s.needs.areas, ['all']);
  assert.equal(covers(s.needs, [ubuntu({ areas: ['core', 'runner', 'cli'] })]), false);
  assert.equal(covers(s.needs, [ubuntu({ areas: ['all'] }), { os: 'windows-latest', areas: ['all'], ok: true }]), true);
});

test('緑でも、落ちていた範囲・OS を回していなければ直ったと言わない', () => {
  const needs = { areas: ['runner'], os: ['ubuntu-latest'] };
  assert.equal(covers(needs, []), false); // 文書だけの push（テストが飛ばされた）
  assert.equal(covers(needs, [ubuntu({ areas: ['site', 'dogfood'] })]), false);
  assert.equal(covers(needs, [ubuntu({ areas: ['core', 'runner'] })]), true);
  assert.equal(covers({ areas: ['runner'], os: ['windows-latest'] }, [ubuntu()]), false);
});

test('次の赤を重ねるとき、今回回していない範囲で落ちていたテストは残す', () => {
  const prev = { tests: [{ name: 'r', file: 'packages/runner/test/a.test.mjs', os: 'ubuntu-latest' }, { name: 'c', file: 'packages/core/test/a.test.mjs', os: 'ubuntu-latest' }], steps: [], needs: { areas: ['runner', 'core'], os: ['ubuntu-latest'] } };
  const results = [ubuntu({ areas: ['core'], ok: false, failedStep: 'npm test', tested: true, tests: [{ name: 'n', file: 'packages/core/test/b.test.mjs' }] })];
  const m = mergeState(prev, failureState(results), results);
  assert.deepEqual(m.tests.map((t) => t.name).sort(), ['n', 'r']); // c は core を回して落ちなかったので外す
  assert.deepEqual(m.needs.areas.sort(), ['core', 'runner']);
});

test('グループに分けた回: そのグループの結果でなければ、その範囲を回したとは言わない', () => {
  const g = (group, over) => ubuntu({ group, areas: ['all'], ...over });
  const needs = { areas: ['runner', 'scripts'], os: ['ubuntu-latest'] };
  // repo の結果は areas が all でも runner を回していない
  assert.equal(covers(needs, [g('repo')]), false);
  assert.equal(covers(needs, [g('repo'), g('runner')]), true);
  // 全部が要るときは、全部のグループが全部を回していること
  const all = { areas: ['all'], os: ['ubuntu-latest'] };
  assert.equal(covers(all, [g('repo'), g('runner')]), false);
  assert.equal(covers(all, [g('repo'), g('runner'), g('desktop')]), true);
  assert.equal(covers(all, [g('repo'), g('runner'), g('desktop', { areas: ['desktop'] })]), false);
  // 前の赤のうち、今回そのグループが回していない範囲のテストは残す
  const prev = { tests: [{ name: 'r', file: 'packages/runner/test/a.test.mjs', os: 'ubuntu-latest' }, { name: 's', file: 'scripts/x.test.mjs', os: 'ubuntu-latest' }], steps: [], needs: { areas: ['runner'], os: ['ubuntu-latest'] } };
  const results = [g('repo', { ok: false, failedStep: 'x', tests: [{ name: 'c', file: 'packages/core/test/c.test.mjs' }] })];
  const m = mergeState(prev, failureState(results), results);
  assert.deepEqual(m.tests.map((t) => t.name).sort(), ['c', 'r']);
});

test('ビルドで止まった回はテストを回していないので、前の落ちたテストを消さない', () => {
  const prev = { tests: [{ name: 'c', file: 'packages/core/test/c.test.mjs', os: 'ubuntu-latest' }], steps: [], needs: { areas: ['core'], os: ['ubuntu-latest'] } };
  const results = [ubuntu({ group: 'repo', areas: ['core'], ok: false, failedStep: 'npm run build', tests: [] })];
  assert.deepEqual(mergeState(prev, failureState(results), results).tests.map((t) => t.name), ['c']);
});

test('結果の届かなかったジョブも、直ったと言うのに要る範囲に入れる', () => {
  const expected = { include: [{ os: 'ubuntu-latest', group: 'repo' }, { os: 'ubuntu-latest', group: 'desktop' }] };
  const results = [ubuntu({ group: 'repo', areas: ['core', 'desktop'], ok: false, failedStep: 'x', tests: [{ name: 'c', file: 'packages/core/test/c.test.mjs' }] })];
  const s = failureState(results, { expected, planned: ['core', 'desktop'] });
  assert.deepEqual(s.needs.areas.sort(), ['core', 'desktop']);
  assert.ok(s.steps.some((x) => /desktop/.test(x.step)));
  // core の緑だけでは閉じない。desktop のグループも緑なら閉じる
  assert.equal(covers(s.needs, [ubuntu({ group: 'repo', areas: ['core'] })]), false);
  assert.equal(covers(s.needs, [ubuntu({ group: 'repo', areas: ['core'] }), ubuntu({ group: 'desktop', areas: ['desktop'] })]), true);
  // 全部の範囲の回で結果が欠けたら、全部を要る
  assert.deepEqual(failureState(results, { expected, planned: ['all'] }).needs.areas.includes('all'), true);
});

test('冒頭のスクリプトのテストで止まった回は、ワークスペースのテストを回していないので前の失敗を残す', () => {
  const prev = { tests: [{ name: 'c', file: 'packages/core/test/c.test.mjs', os: 'ubuntu-latest' }, { name: 's', file: 'scripts/x.test.mjs', os: 'ubuntu-latest' }, { name: 'cr', file: 'packages/code-review/a.test.mjs', os: 'ubuntu-latest' }], steps: [], needs: { areas: ['core'], os: ['ubuntu-latest'] } };
  const stopped = [ubuntu({ group: 'repo', areas: ['all'], ok: false, failedStep: 'node --test', tested: false, tests: [{ name: 's2', file: 'scripts/y.test.mjs' }] })];
  // core と code-review（後のワークスペースのテスト）は回していないので残す。冒頭のスクリプトのテストは回したので、今回落ちなかった s は消える
  assert.deepEqual(mergeState(prev, failureState(stopped), stopped).tests.map((t) => t.name).sort(), ['c', 'cr', 's2']);
  const reached = [ubuntu({ group: 'repo', areas: ['all'], ok: false, failedStep: 'npm test', tested: true, tests: [{ name: 's2', file: 'scripts/y.test.mjs' }] })];
  assert.deepEqual(mergeState(prev, failureState(reached), reached).tests.map((t) => t.name), ['s2']);
});
