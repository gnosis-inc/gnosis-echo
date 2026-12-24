// 今ある操作（cases/ の木）を遷移図の手に移し替えるところ。再生の結果（前後の画面）は作って渡す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, casePaths, casesToImport, chainValues, fingerprintSource, importCases, loadModel, planTest, readTestGraph, screenFingerprint, writeTestGraph } from '../dist/index.js';

const aria = (lines) => lines.map((l) => `- ${l}`).join('\n');
const cap = (p, lines, title) => {
  const a = aria(lines);
  const signature = fingerprintSource(p, a);
  return { id: 'x', url: `https://example.test${p}`, path: p, title, depth: 0, fingerprint: screenFingerprint(signature), signature, ariaExcerpt: a, controls: [], via: [], storage: { cookies: [], localStorage: {}, sessionStorage: {} } };
};
const TOP = () => cap('/', ['heading "ようこそ"', 'link "一覧"'], 'トップ');
const LIST = () => cap('/list', ['heading "一覧"', 'button "作成"'], '一覧');

/**
 * logged-in（admin、/ を開いて確かめる）
 *   └ n-0001（一覧へ行く）
 *       ├ n-0002（項目を作る。makes・finally）
 *       └ n-0003（人の操作を待つ → 再生できない）
 *           └ n-0004（その先。前が再生できないので載せられない）
 * tests/t-1 が n-0002 を use する
 */
function makeProject() {
  const p = new Project(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-import-')));
  p.writeConfig({ name: 'サンプル', baseUrl: 'https://example.test', accounts: [{ id: 'admin', label: '管理者' }] });
  p.writeNode({ id: 'logged-in', title: '管理者でログイン済み', as: 'admin', steps: [{ action: 'goto', path: '/', describe: '開く' }, { action: 'expectVisible', text: 'ようこそ', describe: '出ている' }] });
  p.writeNode({ id: 'n-0001', title: '一覧へ行く', from: 'logged-in', steps: [{ action: 'click', role: 'link', name: '一覧', describe: '一覧を押す' }] });
  p.writeNode({
    id: 'n-0002',
    title: '項目を作る',
    from: 'n-0001',
    test: true,
    makes: { item: 'echo-test-{{token}}-item' },
    steps: [{ action: 'click', role: 'button', name: '作成', describe: '作成' }, { action: 'fill', role: 'textbox', name: '名前', value: '{{item}}', describe: '名前' }],
    finally: [{ action: 'click', role: 'button', name: '{{item}} を削除', describe: '消す' }],
  });
  p.writeNode({ id: 'n-0003', title: '人に頼む', from: 'n-0001', steps: [{ action: 'awaitUser', message: 'やって', describe: '人がやる' }] });
  p.writeNode({ id: 'n-0004', title: 'その先', from: 'n-0003', test: true, steps: [{ action: 'expectVisible', text: 'できた', describe: 'できた' }] });
  writeTestGraph(p, {
    id: 't-1',
    title: '項目を作れる',
    purpose: '作った項目が一覧に出ること',
    features: ['作成'],
    nodes: [
      { id: 'make', use: 'n-0002', after: [] },
      { id: 'see', after: ['make'], check: { confirms: '作成', steps: [{ action: 'expectVisible', text: '{{item}}', describe: '出る' }], causedBy: 'make' } },
    ],
  });
  return p;
}

const ids = () => {
  let n = 0;
  return (kind) => `${kind === 'screen' ? 's' : 'h'}-${String(++n).padStart(4, '0')}`;
};

test('casesToImport / casePaths / chainValues: 木の順・道・値', () => {
  const p = makeProject();
  assert.deepEqual(casesToImport(p), ['logged-in', 'n-0001', 'n-0002', 'n-0003', 'n-0004']);
  assert.deepEqual(casePaths(p), [
    { account: 'admin', ids: ['logged-in', 'n-0001', 'n-0002'] },
    { account: 'admin', ids: ['logged-in', 'n-0001', 'n-0003', 'n-0004'] },
  ]);
  assert.deepEqual(chainValues(p, ['logged-in', 'n-0001', 'n-0002'], 'ab12'), { token: 'ab12', item: 'echo-test-ab12-item' });
});

test('importCases: 前後の画面から画面と手を作る。移動と操作の区別、載せられなかった操作、use はそのまま通る、cases/ は消える', () => {
  const p = makeProject();
  const summary = importCases(
    p,
    [
      { id: 'logged-in', account: 'admin', before: TOP(), beforeIsStart: true, after: TOP() },
      { id: 'n-0001', account: 'admin', before: TOP(), after: LIST() },
      { id: 'n-0002', account: 'admin', before: LIST(), after: LIST() },
      { id: 'n-0003', account: 'admin', before: LIST(), after: null, error: '1 手目「人がやる」: 人の操作を待つ手は、移し替えでは再生できません' },
      { id: 'n-0004', account: 'admin', before: null, after: null, error: '前の操作が再生できなかった' },
    ],
    { newId: ids(), now: '2026-10-20T02:00:00.000Z' },
  );
  assert.deepEqual(summary.problems, []);
  assert.equal(summary.placed.length, 4);
  assert.equal(summary.unplaced.length, 1);
  assert.deepEqual(summary.screensAdded.map((s) => s.title), ['トップ', '一覧']);
  const { model } = loadModel(p);
  const top = model.screens.find((s) => s.start);
  const list = model.screens.find((s) => s.title === '一覧');
  assert.equal(top.path, '/');
  assert.deepEqual(top.accounts, ['admin']);
  assert.equal(top.origin.by, 'import');
  // logged-in: 変えない・同じ画面に戻る → 操作（id は元のまま）
  const li = top.hands.find((h) => h.id === 'logged-in');
  assert.equal(li.kind, 'op');
  assert.equal(li.to, top.id);
  // n-0001: 変えない・別の画面へ → 移動
  const go = top.hands.find((h) => h.id === 'n-0001');
  assert.equal(go.kind, 'move');
  assert.equal(go.to, list.id);
  assert.deepEqual(go.accounts, ['admin']);
  // n-0002: 入力・makes・finally → 操作（一覧から一覧へ）
  const mk = list.hands.find((h) => h.id === 'n-0002');
  assert.equal(mk.kind, 'op');
  assert.deepEqual(mk.makes, { item: 'echo-test-{{token}}-item' });
  assert.equal(mk.cleanup.length, 1);
  assert.equal(mk.to, list.id);
  assert.equal(mk.origin.from, 'n-0002');
  // n-0003: 途中で止まった → 前の画面に置き、行き先は無し、注記
  const ask = list.hands.find((h) => h.id === 'n-0003');
  assert.equal(ask.kind, 'op');
  assert.equal(ask.to, undefined);
  assert.match(ask.origin.note, /再生が途中で止まった/);
  // n-0004: 載せられなかった → 開始画面に、根からの手の列ごと
  const far = top.hands.find((h) => h.id === 'n-0004');
  assert.equal(far.kind, 'op');
  assert.match(far.origin.note, /載せられなかった/);
  assert.equal(far.steps.length, 2 + 1 + 1 + 1, 'logged-in 2 手 + n-0001 1 手 + n-0003 1 手 + 自分 1 手');
  // cases/ は消える
  assert.equal(fs.existsSync(p.casesDir), false);
  // テストは use そのままで遷移図の手を使って展開できる（行き方が前に入る）
  const { plan, problems } = planTest(p, 't-1');
  assert.deepEqual(problems, []);
  const make = plan.units.find((u) => u.key === 'make');
  assert.equal(make.at.from, list.id);
  assert.equal(make.route, 2, '開始画面を開く + 一覧へ行く');
  assert.equal(make.steps[1].sourceNode, 'n-0001');
  // 手元の情報と写し
  assert.equal(fs.existsSync(path.join(p.root, '_local', 'model', 'admin.json')), true);
});

test('importCases: 手の id が重なるときだけ新しい id にして、テストの use を付け替える。開始画面が無い載せられなかった操作には開始画面を作る', () => {
  const p = makeProject();
  // 先に同じ id の画面がある（重なる）
  fs.mkdirSync(path.join(p.root, 'model', 'screens'), { recursive: true });
  fs.writeFileSync(path.join(p.root, 'model', 'screens', 'n-0002.yaml'), 'id: n-0002\ntitle: 既にある\npath: /x\nstart: true\nhands: []\n');
  const summary = importCases(p, [{ id: 'n-0002', account: 'admin', before: null, after: null, error: '再生していない' }], { newId: ids() });
  assert.equal(summary.unplaced[0].hand, 'h-0001');
  assert.deepEqual(summary.retargeted, [{ test: 't-1', from: 'n-0002', to: 'h-0001' }]);
  assert.equal(readTestGraph(p, 't-1').nodes[0].use, 'h-0001');
  const { model } = loadModel(p);
  assert.equal(model.screens.filter((s) => s.start).length, 1, '開始画面は既にあるものを使う');
  assert.equal(model.screens.find((s) => s.start).hands[0].id, 'h-0001');
  // 残った cases（移していないもの）はそのまま
  assert.equal(fs.existsSync(p.nodePath('n-0001')), true);
  assert.equal(fs.existsSync(p.nodePath('n-0002')), false);
});
