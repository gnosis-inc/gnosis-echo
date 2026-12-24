import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkChanges, checkProject, matchesAny, itemsOf, mergeItems, screenHasTested, testedItem, regressionItem, runRegression, runTaskTests, screenEngine, screenCovers, screenDigest, screenLine, screenNeeded, screenPassed, screenProjectsFor, screenRecord, taskTests, validScreen } from '../src/screen.mjs';

const RULES = [{ paths: ['apps/desktop/', 'packages/core/'], project: 'echo-test/desktop' }, { paths: ['apps/site/'], project: 'echo-test/site' }];
const head = 'a'.repeat(40);
const TEST_FILES = ['packages/*/test/*.test.mjs', 'apps/desktop/src/**/*.test.ts'];

test('変わったファイルが当たるプロジェクトだけ。リスク 0・変わること無し・画面に関わらない変更は確かめが要らない', () => {
  assert.deepEqual(screenProjectsFor(['apps/desktop/src/a.ts', 'packages/core/src/b.ts'], RULES), ['echo-test/desktop']);
  assert.deepEqual(screenProjectsFor(['apps/site/x.astro', 'apps/desktop/y.ts'], RULES).sort(), ['echo-test/desktop', 'echo-test/site']);
  assert.deepEqual(screenProjectsFor(['docs/a.md', 'packages/code-review/x.mjs'], RULES), []);
  assert.equal(screenNeeded({ level: 1, changes: ['x'], projects: ['echo-test/desktop'] }), true);
  assert.equal(screenNeeded({ level: 0, changes: ['x'], projects: ['echo-test/desktop'] }), false);
  assert.equal(screenNeeded({ level: 2, changes: [], projects: ['echo-test/desktop'] }), false);
  assert.equal(screenNeeded({ level: 3, changes: ['x'], projects: [] }), false);
});

test('変わること 1 つが、echo のテストとして正しいタスクの節 1 つになる', async (t) => {
  // core のビルドが無い範囲の CI（文書だけの変更など）では、形の検査を core に頼めないので飛ばす
  const core = await import('@gnosis-echo/core').catch(() => null);
  if (!core) return t.skip('@gnosis-echo/core がビルドされていない');
  const { Project, planTest, writeTestGraph } = core;
  const p = new Project(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-screen-')));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599' });
  const tests = taskTests(['ブックマークのフォルダを並べ替えられる', '並べた順が閉じても残る'], 'review-screen-abc');
  assert.deepEqual(tests.map((g) => g.id), ['review-screen-abc-1', 'review-screen-abc-2']);
  for (const g of tests) {
    writeTestGraph(p, g);
    const { plan, problems } = planTest(p, g.id);
    assert.deepEqual(problems, []);
    assert.equal(plan.units[0].kind, 'task');
  }
  assert.match(tests[0].nodes[0].task.done, /ブックマークのフォルダを並べ替えられる/);
  // 到達点は「一文のとおりになっているのを画面で見た」（#1271）。画面に写らない性質は問わない（#1208）
  assert.match(tests[0].nodes[0].task.done, /画面で見た/);
  assert.match(tests[0].nodes[0].task.done, /画面に写らない性質は問わない/);
});

test('run --json の結果から、テストごとにできた・できなかった・判断できなかったを取り出す', () => {
  const summary = { cases: [
    { testId: 'r-1', units: [{ kind: 'task', task: { result: 'done' } }] },
    { testId: 'r-2', units: [{ kind: 'task', task: { result: 'not-done', note: '並べ替えのボタンが無い' } }] },
    { testId: 'r-3', error: 'アプリが動いていません', units: [] },
  ] };
  const items = itemsOf(['a', 'b', 'c', 'd'], ['r-1', 'r-2', 'r-3', 'r-4'], summary);
  assert.deepEqual(items.map((x) => x.result), ['done', 'not-done', 'not-judged', 'not-judged']);
  assert.equal(items[1].note, '並べ替えのボタンが無い');
  assert.equal(items[3].note, 'テストが回りませんでした');
  assert.deepEqual(itemsOf(['a'], ['r-1'], null).map((x) => x.result), ['not-judged'], '結果が読めなければ判断できなかった');
  const r = screenRecord({ url: 'https://github.com/example/widget/pull/7', head, projects: ['echo-test/desktop'], items });
  assert.ok(validScreen(r));
  assert.equal(screenPassed(r), false);
  assert.equal(screenLine(r), '画面 1/4');
  assert.notEqual(screenDigest(r), screenDigest({ ...r, items: r.items.map((x) => ({ ...x, result: 'done' })) }), '結果を書き換えると指紋が変わる');
  assert.equal(validScreen({ ...r, items: [] }), false, '確かめが 0 件の記録は無効');
});

test('echo 自身のプロジェクトは echo-test の準備（その版のビルド）を通して回し、置いたテストと結果のファイルは残さない（落ちても消す）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-screen-run-'));
  for (const p of ['echo-test/desktop', 'other']) {
    fs.mkdirSync(path.join(root, p, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(root, p, 'project.yaml'), 'name: x\n');
  }
  const seen = [], seenLang = [];
  const run = (_cmd, args, opts) => {
    if (args[0] === '-e') throw new Error('port free');
    seenLang.push(opts?.env?.GNOSIS_ECHO_LANG);
    const ids = args.filter((_, i) => args[i - 1] === '--test');
    const body = JSON.stringify({ cases: ids.map((id, i) => ({ testId: id, units: [{ task: { result: i ? 'not-done' : 'done' } }] })) });
    seen.push({ args, files: fs.readdirSync(path.join(root, args.includes('other') ? 'other' : 'echo-test/desktop', 'tests')) });
    const out = args[args.indexOf('--json-out') + 1];
    if (args.includes('--json-out')) fs.writeFileSync(out, body);
    const e = new Error('exit 1');
    e.stdout = args.includes('--json-out') ? '' : body;
    throw e;
  };
  const items = runTaskTests({ root, project: 'echo-test/desktop', changes: ['一', '二'], ai: 'codex', run });
  assert.deepEqual(items.map((x) => [x.result, x.project]), [['done', 'echo-test/desktop'], ['not-done', 'echo-test/desktop']]);
  assert.deepEqual(seen[0].args.slice(0, 3), ['scripts/ci.mjs', 'echo-test', 'desktop']);
  assert.equal(seen[0].args[seen[0].args.indexOf('--ai') + 1], 'codex', '手元の AI の CLI に頼む（echo のアプリは要らない）');
  assert.ok(!seen[0].args.includes('--app'), 'タスクはアプリに聞かない');
  assert.equal(seen[0].files.length, 2);
  assert.deepEqual(fs.readdirSync(path.join(root, 'echo-test/desktop/tests')), [], '回した後は残さない');
  assert.ok(!fs.existsSync(seen[0].args[seen[0].args.indexOf('--json-out') + 1]), '結果のファイルも残さない');
  const other = runTaskTests({ root, project: 'other', changes: ['一'], run });
  assert.equal(other[0].result, 'done');
  assert.deepEqual(seen[1].args.slice(0, 2), ['packages/cli/dist/bin.js', 'run'], 'ほかのプロジェクトは CLI の run を直接');
  assert.throws(() => runTaskTests({ root, project: 'echo-test/none', changes: ['一'], run }), /project.yaml/);
  if (!process.env.GNOSIS_ECHO_LANG) assert.deepEqual(seenLang, ['ja', 'ja'], '審判の理由・振り返りは日本語で答えさせる（手元のロケールによらない）');
});

test('LP の確かめは、4321 番を別のサーバーが使っていたら回さない（別のブランチの LP を確かめない）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-screen-site-'));
  fs.mkdirSync(path.join(root, 'echo-test/site/tests'), { recursive: true });
  fs.writeFileSync(path.join(root, 'echo-test/site/project.yaml'), 'name: x\n');
  assert.throws(() => runTaskTests({ root, project: 'echo-test/site', changes: ['一'], run: () => '' }), /4321/);
});

test('変わることを複数のプロジェクトで確かめたら、どれかでできていれば「できた」。いまの変わることを全部確かめたかを見る', () => {
  const desktop = [{ result: 'done', note: '', project: 'echo-test/desktop' }, { result: 'not-done', note: 'アプリに無い', project: 'echo-test/desktop' }];
  const site = [{ result: 'not-done', note: 'LP に無い', project: 'echo-test/site' }, { result: 'done', note: '', project: 'echo-test/site' }];
  const items = mergeItems(['アプリの変更', 'LP の変更'], [desktop, site]);
  assert.deepEqual(items.map((x) => [x.result, x.project]), [['done', 'echo-test/desktop'], ['done', 'echo-test/site']]);
  assert.deepEqual(mergeItems(['x'], [[{ result: 'not-judged', note: '' }], [{ result: 'not-done', note: 'だめ' }]]).map((x) => x.result), ['not-done']);
  const r = screenRecord({ url: 'https://github.com/example/widget/pull/7', head, projects: ['echo-test/desktop', 'echo-test/site'], items });
  assert.ok(validScreen(r));
  assert.equal(screenCovers(r, ['アプリの変更', 'LP の変更']), true);
  assert.equal(screenCovers(r, ['アプリの変更', '増えた変更']), false, '同じ版のレビューし直しで増えた変わることは、確かめ直す');
});

test('画面に出ない変更は画面で使わせず、既存の画面のテストが全部通れば「画面に影響が無い」でできた', () => {
  const tasked = [];
  const reg = [];
  const items = checkProject({
    root: '/r',
    project: 'echo-test/desktop',
    changes: ['画面の一', 'CLI の二', '画面の三'],
    offScreen: ['CLI の二'],
    tasks: ({ changes, ai }) => (assert.equal(ai, 'claude'), tasked.push(changes), changes.map((c) => ({ change: c, result: 'done', note: '', project: 'echo-test/desktop' }))),
    regression: (opts) => (reg.push(opts), { result: 'done', note: '既存 5 本が通った' }),
  });
  assert.deepEqual(tasked, [['画面の一', '画面の三']], '画面に出るものだけをタスクにする');
  assert.equal(reg[0].build, false, 'タスクで作ったビルドを使い回す');
  assert.deepEqual(items.map((x) => [x.change, x.result]), [['画面の一', 'done'], ['CLI の二', 'done'], ['画面の三', 'done']]);
  // 画面に出るものが無ければ、既存のテストの回でビルドする
  const only = [];
  checkProject({ root: '/r', project: 'p', changes: ['x'], offScreen: ['x'], tasks: () => assert.fail('呼ばない'), regression: (o) => (only.push(o), { result: 'done', note: '' }) });
  assert.equal(only[0].build, true);
});

test('既存の画面のテスト: 全部通ればできた、落ちたらできなかった、無い・読めないなら判断できなかった（通ったことにしない）', () => {
  assert.equal(regressionItem({ cases: [{ testId: 'a', status: 'passed' }, { testId: 'b', status: 'passed' }] }).result, 'done');
  const bad = regressionItem({ cases: [{ testId: 'a', status: 'passed' }, { testId: 'b', status: 'failed' }] });
  assert.equal(bad.result, 'not-done');
  assert.match(bad.note, /b/);
  assert.equal(regressionItem({ cases: [] }).result, 'not-judged');
  assert.equal(regressionItem(null).result, 'not-judged');
});

test('画面に出ない変更は、関わるプロジェクトの全部で影響が無いときだけできた（どれか 1 つでは足りない）', () => {
  const off = (result, project) => ({ change: 'c', result, note: project, project, offScreen: true });
  assert.equal(mergeItems(['c'], [[off('done', 'a')], [off('not-done', 'b')]])[0].result, 'not-done');
  assert.equal(mergeItems(['c'], [[off('done', 'a')], [off('done', 'b')]])[0].result, 'done');
  // 画面に出る変更は今までどおり、どれか 1 つでできれば良い
  const on = (result) => ({ change: 'c', result, note: '' });
  assert.equal(mergeItems(['c'], [[on('not-done')], [on('done')]])[0].result, 'done');
});

test('runRegression: echo 自身のプロジェクトは echo-test を --test なし（全部）で回し、ビルド済みなら --no-build', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-reg-'));
  fs.mkdirSync(path.join(root, 'echo-test/desktop'), { recursive: true });
  fs.writeFileSync(path.join(root, 'echo-test/desktop/project.yaml'), 'name: x\n');
  const seen = [];
  const run = (_cmd, args) => {
    seen.push(args);
    fs.writeFileSync(args[args.indexOf('--json-out') + 1], JSON.stringify({ cases: [{ testId: 'a', status: 'passed' }] }));
    return '';
  };
  try {
    assert.equal(runRegression({ root, project: 'echo-test/desktop', build: false, run }).result, 'done');
    assert.deepEqual(seen[0].slice(0, 3), ['scripts/ci.mjs', 'echo-test', 'desktop']);
    assert.ok(seen[0].includes('--no-build'));
    assert.ok(!seen[0].includes('--test'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('既存のテストのうち、読めない・直すところがある・ログインが無いで飛ばしたものがあれば、全部通ったことにしない（タスクの節で飛ばしたものは数えない）', () => {
  const passed = [{ testId: 'a', status: 'passed' }];
  assert.equal(regressionItem({ cases: passed, skipped: [{ id: 't', kind: 'task', reason: 'x' }] }).result, 'done');
  for (const kind of ['unreadable', 'problems', 'login']) {
    const r = regressionItem({ cases: passed, skipped: [{ id: `bad-${kind}`, kind, reason: 'x' }] });
    assert.equal(r.result, 'not-judged', kind);
    assert.match(r.note, new RegExp(`bad-${kind}`));
  }
  // 種類の無い古い出力の飛ばしも、確かめられなかったものとして扱う
  assert.equal(regressionItem({ cases: passed, skipped: [{ id: 'old', reason: 'x' }] }).result, 'not-judged');
});

test('runRegression: 既存のテストの expectAi のために、タスクと同じく手元のアプリの AI に頼む（--app any）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-reg-app-'));
  fs.mkdirSync(path.join(root, 'other'), { recursive: true });
  fs.writeFileSync(path.join(root, 'other/project.yaml'), 'name: x\n');
  let args;
  try {
    runRegression({ root, project: 'other', run: (_c, a) => ((args = a), JSON.stringify({ cases: [{ testId: 'a', status: 'passed' }] })) });
    assert.equal(args[args.indexOf('--app') + 1], 'any');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('確かめの記録には確かめ方（画面に出ない = 既存のテスト）を残し、今の分け方と違えば前の確かめを使わない', () => {
  const items = mergeItems(['CLI', '画面'], [[{ change: 'CLI', result: 'done', note: '', offScreen: true }, { change: '画面', result: 'done', note: '' }]]);
  assert.equal(items[0].offScreen, true);
  assert.equal(items[1].offScreen, undefined);
  const r = screenRecord({ url: 'https://github.com/o/r/pull/1', head, projects: ['echo-test/desktop'], items });
  assert.ok(validScreen(r));
  assert.equal(screenCovers(r, ['CLI', '画面'], ['CLI']), true);
  // 同じ文を「画面に出る」に直したら、既存のテストだけの合格では足りない
  assert.equal(screenCovers(r, ['CLI', '画面'], []), false);
  // 逆に「画面に出ない」に変えたら、画面で使った確かめでは足りない（画面に影響が無いかを見ていない）
  assert.equal(screenCovers(r, ['CLI', '画面'], ['CLI', '画面']), false);
});

test('既存のテストが全部通っても、実行が異常終了したら通ったことにしない（結果を書いた後の検査で止まった等）', () => {
  const passed = { cases: [{ testId: 'a', status: 'passed' }] };
  assert.equal(regressionItem(passed).result, 'done');
  const r = regressionItem(passed, new Error('Command failed: gnosis-echo:// の登録が書き換わりました\nstack'));
  assert.equal(r.result, 'not-judged');
  assert.match(r.note, /登録が書き換わりました/);
  // テストが落ちて 0 以外で終わったときは、落ちたテストを出す（今までどおり）
  assert.equal(regressionItem({ cases: [{ testId: 'b', status: 'failed' }] }, new Error('exit 1')).result, 'not-done');
});

test('runRegression: 実行が投げたら、その理由を確かめに渡す', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-reg-exit-'));
  fs.mkdirSync(path.join(root, 'other'), { recursive: true });
  fs.writeFileSync(path.join(root, 'other/project.yaml'), 'name: x\n');
  try {
    const run = () => {
      const e = new Error('Command failed: 後の検査で止まった');
      e.stdout = JSON.stringify({ cases: [{ testId: 'a', status: 'passed' }] });
      throw e;
    };
    assert.equal(runRegression({ root, project: 'other', run }).result, 'not-judged');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('画面で起こせない変わること（#1134）は、根拠のテストが PR の差分にあり、その版にあるテストのファイルならできた', () => {
  const t = { change: '途中の画面をログインと取り違えない', tests: ['packages/runner/test/task.test.mjs'] };
  const files = ['packages/runner/src/task.mjs', 'packages/runner/test/task.test.mjs', 'packages/runner/src/gone.test.mjs', 'packages/runner/src/x.mjs'];
  const ok = testedItem(t, { files, exists: () => true, testFiles: TEST_FILES });
  assert.equal(ok.result, 'done');
  assert.equal(ok.tested, true);
  assert.deepEqual(ok.tests, t.tests);
  assert.match(ok.note, /CI の通過はマージの直前/);
  assert.match(testedItem({ ...t, tests: ['packages/runner/test/other.test.mjs'] }, { files }).note, /差分にありません/, '差分に無い既存のテストは根拠にしない');
  assert.match(testedItem({ ...t, tests: ['packages/runner/src/x.mjs'] }, { files, testFiles: TEST_FILES }).note, /CI が回すテスト（設定の testFiles）に入っていません/);
  assert.match(testedItem({ ...t, tests: ['packages/runner/src/gone.test.mjs'] }, { files, exists: () => false, testFiles: TEST_FILES }).note, /この版にありません/);
  assert.match(testedItem(t, { files }).note, /testFiles）がありません/, '型が設定に無ければ、名前で推し量らず認めない');
  assert.equal(testedItem({ ...t, tests: [] }, { files }).result, 'not-judged');
});

test('テストで確かめるものは画面に回さず、残りだけをプロジェクトごとに確かめる。全部テストなら画面では何も回さない', () => {
  const files = ['packages/runner/test/task.test.mjs'];
  const tested = [{ change: 'B', tests: files }];
  const calls = [];
  const check = (project, changes, offScreen) => (calls.push({ project, changes, offScreen }), changes.map((c) => ({ change: c, result: 'done', note: '', project, ...(offScreen.includes(c) ? { offScreen: true } : {}) })));
  const items = checkChanges({ changes: ['A', 'B', 'C'], offScreen: ['C'], tested, files, testFiles: TEST_FILES, projects: ['echo-test/desktop'], check });
  assert.deepEqual(calls, [{ project: 'echo-test/desktop', changes: ['A', 'C'], offScreen: ['C'] }]);
  assert.deepEqual(items.map((x) => [x.change, x.result, Boolean(x.tested), Boolean(x.offScreen)]), [['A', 'done', false, false], ['B', 'done', true, false], ['C', 'done', false, true]]);
  const r = screenRecord({ url: 'https://github.com/o/r/pull/1', head, projects: ['echo-test/desktop'], items });
  assert.ok(validScreen(r));
  assert.ok(screenHasTested(r));
  assert.equal(screenCovers(r, ['A', 'B', 'C'], ['C'], tested), true);
  assert.equal(screenCovers(r, ['A', 'B', 'C'], ['C'], []), false, 'テストで確かめるのをやめたら、画面で確かめ直す');
  assert.equal(screenCovers(r, ['A', 'B', 'C'], ['C'], [...tested, { change: 'A', tests: files }]), false, '画面で確かめたものをテストに移しても、前の確かめは使わない');
  assert.equal(screenCovers(r, ['A', 'B', 'C'], ['C'], [{ change: 'B', tests: ['packages/runner/test/other.test.mjs'] }]), false, '根拠のテストが変わったら確かめ直す');
  calls.length = 0;
  const only = checkChanges({ changes: ['B'], tested, files, testFiles: TEST_FILES, projects: ['echo-test/desktop'], check });
  assert.equal(calls.length, 0, '全部テストで確かめるなら、ビルドも画面の確かめもしない');
  assert.equal(only[0].result, 'done');
  assert.equal(validScreen({ ...r, items: [{ ...items[1], tests: [] }] }), false, '根拠のテストの無い印は無効');
  assert.equal(validScreen({ ...r, items: [{ ...items[1], offScreen: true }] }), false, '画面に出ないとテストの両方の印は無効');
});

test('CI が回すテストの型: * は 1 段、** は何段でも（CI で一度も走らないテストを根拠にしない）', () => {
  assert.ok(matchesAny('packages/runner/test/task.test.mjs', TEST_FILES));
  assert.ok(!matchesAny('packages/runner/tests/a.test.mjs', TEST_FILES));
  assert.ok(!matchesAny('packages/runner/test/sub/a.test.mjs', TEST_FILES), '* は 1 段だけ');
  assert.ok(matchesAny('apps/desktop/src/a.test.ts', TEST_FILES), '** は 0 段でも');
  assert.ok(matchesAny('apps/desktop/src/main/x/a.test.ts', TEST_FILES));
  assert.ok(!matchesAny('scripts/nested/x.test.mjs', ['scripts/*.test.mjs']));
  assert.ok(!matchesAny('packages/runner/test/a.test.mjs', []));
  assert.ok(!matchesAny('packages/runnerXtest/a.test.mjs', ['packages/runner.test/a.test.mjs']), '. は文字そのもの');
});

test('テストの手の記録から紙芝居のコマを作り、画は中身の名前で 1 つずつ・上限を超えたら置かない（#1271）', async () => {
  const { framesOf, packStories, shotName, MAX_FRAMES } = await import('../src/screen.mjs');
  const png1 = Buffer.from('png-one'), png2 = Buffer.from('png-two-longer');
  const c = {
    testId: 'review-screen-x-1',
    steps: [
      { index: 2, action: 'click', describe: '保存を押す', status: 'passed', by: 'ai', why: '保存できるか見る', screenshot: 'steps/002.png', target: { x: 1, y: 2, w: 3, h: 4 } },
      { index: 1, action: 'goto', describe: '開く', status: 'passed', by: 'ai', screenshot: 'steps/001.png' },
      { index: 3, action: 'click', describe: '後始末', status: 'passed', phase: 'finally', screenshot: 'steps/003.png' },
      { index: 4, action: 'click', describe: '外を指す画', status: 'failed', error: 'だめ', screenshot: '../../secret.png' },
    ],
  };
  const read = (rel) => ({ 'steps/001.png': png1, 'steps/002.png': png2 })[rel] ?? null;
  const frames = framesOf(c, read);
  assert.deepEqual(frames.map((f) => f.describe), ['開く', '保存を押す', '外を指す画'], '番号順・後始末は入れない');
  assert.equal(frames[1].why, '保存できるか見る');
  assert.deepEqual(frames[1].target, { x: 1, y: 2, w: 3, h: 4 });
  assert.equal(frames[2].shot, undefined, 'steps/ の外の画は読まない');
  assert.equal(framesOf({ steps: Array.from({ length: MAX_FRAMES + 5 }, (_, i) => ({ index: i, action: 'click', describe: `${i}`, status: 'passed' })) }).length, MAX_FRAMES);

  const items = [
    { change: '一', result: 'done', note: '', story: { frames } },
    { change: '二', result: 'not-done', note: '', story: { frames: [{ action: 'click', describe: '/Users/me/x を開く', status: 'failed', shot: png1 }] } },
    { change: '三', result: 'done', note: '', offScreen: true },
  ];
  const packed = packStories(items, { text: (s) => s.replace('/Users/me', '~'), limit: png1.length + png2.length });
  assert.deepEqual(packed.files.map((f) => f.name).sort(), [`shots/${shotName(png1)}`, `shots/${shotName(png2)}`].sort(), '同じ画は 1 つだけ');
  assert.equal(packed.items[0].story.frames[0].shot, shotName(png1));
  assert.equal(packed.items[1].story.frames[0].shot, shotName(png1), '同じ画を指す');
  assert.equal(packed.items[1].story.frames[0].describe, '~/x を開く', '文はパスを伏せる');
  assert.ok(!JSON.stringify(packed.items).includes('"type":"Buffer"'), '記録に画そのものは入れない');
  const r = screenRecord({ url: 'https://github.com/example/widget/pull/7', head, projects: ['echo-test/desktop'], items: packed.items });
  assert.ok(validScreen(r), '紙芝居つきの記録も正しい形');
  const small = packStories(items, { limit: png1.length });
  assert.equal(small.files.length, 1);
  assert.equal(small.items[0].story.frames[1].shot, undefined, '上限を超えた画は置かず、コマは残す');
  assert.equal(small.items[0].story.frames[1].describe, '保存を押す');
  assert.ok(!validScreen({ ...r, items: [{ ...r.items[0], story: { frames: [{ action: 'click', describe: 'x', status: 'passed', shot: '../a.png' }] } }] }), '画の名前の形が違えば読まない');
});

test('echo-test の証拠は写した先へ読み替える。写した先の外は読まない（#1271）', async () => {
  const { caseDir } = await import('../src/screen.mjs');
  const ev = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-screen-ev-'));
  fs.writeFileSync(path.join(ev, 'home.txt'), '/tmp/home-x\n');
  assert.equal(caseDir({ dir: '/tmp/home-x/Library/evidence/k/run/case' }, ev), path.join(ev, 'Library/evidence/k/run/case'));
  assert.equal(caseDir({ dir: '/elsewhere/case' }, ev), null);
  assert.equal(caseDir({ dir: '/r/runs/case' }, null), '/r/runs/case', 'echo-test でなければそのまま');
  assert.equal(caseDir({ dir: 'rel' }, null), null);
  fs.rmSync(ev, { recursive: true, force: true });
});

test('タスクの結果から振り返り（審判・感想・詰まった所・通った画面）を取り、コマには人が開ける URL（クエリ無し）を残す（#1271）', async () => {
  const { itemsOf, reviewOf, frameUrl, packStories } = await import('../src/screen.mjs');
  assert.equal(frameUrl('http://127.0.0.1:4390/notes?token=abc#x'), 'http://127.0.0.1:4390/notes', 'クエリ・# は落とす');
  assert.equal(frameUrl('file:///etc/passwd'), undefined);
  assert.equal(frameUrl('not a url'), undefined);
  const task = { result: 'done', verdict: { ok: true, reason: '足した行が一覧に出ている' }, impression: '迷わず使えた', stuck: [{ hand: 1, kind: 'not-found', note: '保存が見つからない', screen: '/notes' }, { hand: -1, kind: 'other', note: '外' }], path: ['/', '/notes'] };
  assert.deepEqual(reviewOf(task), { verdict: { ok: true, reason: '足した行が一覧に出ている' }, impression: '迷わず使えた', stuck: [{ hand: 1, kind: 'not-found', note: '保存が見つからない', screen: '/notes' }], path: ['/', '/notes'] });
  assert.deepEqual(reviewOf(undefined), {});
  const summary = { cases: [{ testId: 't-1', units: [{ task }], steps: [{ index: 0, action: 'goto', describe: '開く', status: 'passed', by: 'ai', url: 'http://h/notes?q=1', screenshot: 'steps/000.png' }] }] };
  const [item] = itemsOf(['変更'], ['t-1'], summary, () => Buffer.from('p'));
  assert.equal(item.story.frames[0].url, 'http://h/notes');
  assert.equal(item.story.verdict.reason, '足した行が一覧に出ている');
  const packed = packStories([item], { text: (s) => s.replace('一覧', 'リスト') });
  assert.equal(packed.items[0].story.verdict.reason, '足した行がリストに出ている', '振り返りの文もパスを伏せる対象');
  assert.ok(validScreen(screenRecord({ url: 'https://github.com/example/widget/pull/7', head, projects: ['p'], items: packed.items })));
  const bad = { ...packed.items[0], story: { ...packed.items[0].story, verdict: { ok: 'yes', reason: 'x' } } };
  assert.ok(!validScreen(screenRecord({ url: 'https://github.com/example/widget/pull/7', head, projects: ['p'], items: [bad] })));
});

test('できたの条件は「変更の一文のとおりになっているのを画面で見た」（壊れていないだけでは できた にしない #1271）', () => {
  const [g] = taskTests(['並べた順が閉じても残る'], 'p');
  assert.match(g.nodes[0].task.done, /「並べた順が閉じても残る」の一文のとおりになっているのを画面で見た/);
  assert.match(g.nodes[0].task.done, /できなかった/);
});

test('前提を画面で作れないと AI が答えた項目は「判断できなかった」に分け、マージを止めない。確かめが回らなかった判断できなかったは止める（#1271）', () => {
  const head = 'a'.repeat(40);
  const summary = { cases: [
    { testId: 't1', units: [{ task: { result: 'done' } }] },
    { testId: 't2', units: [{ task: { result: 'not-judged', reason: 'cannot-set-up', note: '前の版を画面で作れない' } }] },
  ] };
  const items = itemsOf(['一', '二'], ['t1', 't2'], summary);
  assert.deepEqual(items.map((x) => [x.result, Boolean(x.cannotSetUp)]), [['done', false], ['not-judged', true]]);
  const r = screenRecord({ url: 'https://x/pull/1', head, projects: ['echo-test/desktop'], items });
  assert.ok(validScreen(r));
  assert.equal(screenPassed(r), true, '前提を作れない判断できなかったでは止めない');
  assert.equal(screenCovers(r, ['一', '二']), true);
  assert.match(screenLine(r), /画面 1\/2（前提を作れず判断できなかった 1）/);
  const noAi = itemsOf(['一'], ['t1'], { cases: [{ testId: 't1', units: [{ task: { result: 'not-judged', reason: 'no-ai' } }] }] });
  assert.equal(screenPassed(screenRecord({ url: 'u', head, projects: [], items: noAi })), false, 'AI につながらないのは確かめが回っていないので止める');
  assert.equal(screenPassed(screenRecord({ url: 'u', head, projects: [], items: itemsOf(['一'], ['t1'], null) })), false, 'テストが回らなかったのも止める');
  assert.equal(validScreen({ ...r, items: [{ ...items[0], cannotSetUp: true }] }), false, 'できたに前提を作れないの印は付かない');
  assert.equal(mergeItems(['二'], [[items[1]], [{ change: '二', result: 'not-judged', note: 'x' }]])[0].cannotSetUp, true);
  assert.match(JSON.stringify(taskTests(['一'], 'p')), /cannot_set_up/, 'AI に前提を作れないときの答え方を伝える');
});

test('AI の手の画面の名前をコマに残す（URL の変わらないアプリでも辿れる。#1271）', async () => {
  const { framesOf, packStories } = await import('../src/screen.mjs');
  const frames = framesOf({ steps: [{ index: 0, action: 'click', describe: '押す', status: 'passed', by: 'ai', screen: '設定' }] });
  assert.equal(frames[0].screen, '設定');
  const packed = packStories([{ change: '一', result: 'done', note: '', story: { frames } }]);
  assert.ok(validScreen(screenRecord({ url: 'u', head: 'b'.repeat(40), projects: [], items: packed.items })));
  assert.equal(packed.items[0].story.frames[0].screen, '設定');
});

test('画面確認は許可した AI だけを使い、両方なら Claude から始める', () => {
  assert.equal(screenEngine(['claude']), 'claude');
  assert.equal(screenEngine(['codex']), 'codex');
  assert.equal(screenEngine(['codex', 'claude']), 'claude,codex');
  assert.equal(screenEngine(['claude', 'codex']), 'claude,codex');
  assert.throws(() => screenEngine([]));
});
