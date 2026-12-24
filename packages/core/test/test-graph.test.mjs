// テスト = 操作と確認の DAG。設計書の例（B がチャットを作る → A の自分のチャットに無い → フィルターで出る）で、
// 展開・値・検査・機能ごとの結果を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {
  Project,
  bindStep,
  downstreamOf,
  featureResults,
  listTestGraphs,
  planTest,
  probeUnits,
  valuesUsed,
  resolveValues,
  writeTestGraph,
} from '../dist/index.js';

const FEATURES = ['複数アカウントのログイン', 'チャットの作成', 'チャットのフィルター'];

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-graph-`));
  p.writeConfig({
    name: 'サンプル',
    baseUrl: 'http://127.0.0.1:4599',
    accounts: [
      { id: 'admin', label: '管理者' },
      { id: 'member', label: '一般' },
    ],
  });
  // 操作（cases/ のノード）。チャットを作る操作は値 chat を作る
  const home = p.createNode({ title: 'トップを開く', test: false, steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] });
  const create = p.createNode({
    from: home.id,
    title: 'チャットを作り、生成完了まで待つ',
    test: false,
    steps: [
      { action: 'fill', role: 'textbox', name: 'メッセージ', value: '{{chat}}', describe: '「{{chat}}」と入れる' },
      { action: 'click', role: 'button', name: '送信', describe: '送信する' },
      { action: 'expectHidden', role: 'button', name: '停止', timeoutMs: 180000, describe: '生成が終わる' },
    ],
  });
  p.writeNode({ ...p.readNode(create.id), makes: { chat: 'echo-test-{{token}}-chat' } });
  const filter = p.createNode({
    from: home.id,
    title: 'フィルターで全てのチャットにする',
    test: false,
    steps: [
      { action: 'click', role: 'button', name: 'チャットを絞り込む', describe: '絞り込みを開く' },
      { action: 'click', role: 'button', name: '全てのチャット', describe: '全てのチャットを選ぶ' },
    ],
  });
  return { p, home: home.id, create: create.id, filter: filter.id };
}

function filterTest(t, patch = (g) => g) {
  return patch({
    id: 'filter-others-chat',
    title: 'フィルターで他の人のチャットを見られる',
    purpose: '管理者がフィルターで他のユーザーのチャットを見られること',
    features: FEATURES,
    nodes: [
      { id: 'b1', use: t.create, as: 'member' },
      {
        id: 'c1',
        after: ['b1'],
        check: { confirms: 'チャットの作成', causedBy: 'b1', steps: [{ action: 'expectVisible', text: '{{chat}}', describe: '一覧に {{chat}} が出る' }] },
      },
      { id: 'a1', after: ['c1'], use: t.home, as: 'admin' },
      {
        id: 'c2',
        after: ['a1'],
        check: { confirms: 'チャットのフィルター', pairOf: 'c3', steps: [{ action: 'expectHidden', text: '{{chat}}', describe: '自分のチャットに {{chat}} が無い' }] },
      },
      { id: 'a2', after: ['c2'], use: t.filter },
      {
        id: 'c3',
        after: ['a2'],
        check: { confirms: 'チャットのフィルター', causedBy: 'a2', steps: [{ action: 'expectVisible', text: '{{chat}}', describe: '{{chat}} が出る' }] },
      },
      {
        id: 'login',
        after: ['c3'],
        check: { confirms: '複数アカウントのログイン', waiver: '両方のアカウントで画面に入れたことが前の節で示されている', steps: [{ action: 'expectVisible', role: 'tab', name: 'データ', describe: '本体に入れている' }] },
      },
    ],
  });
}

test('例のテストを実行順に展開し、アカウントは use した操作・前の節から受け継ぐ', () => {
  const t = makeProject();
  writeTestGraph(t.p, filterTest(t));
  const { plan, problems } = planTest(t.p, 'filter-others-chat');
  assert.deepEqual(problems, []);
  assert.deepEqual(plan.units.map((u) => `${u.key}:${u.account}`), ['b1:member', 'c1:member', 'a1:admin', 'c2:admin', 'a2:admin', 'c3:admin', 'login:admin']);
  // 操作は根からの手を全部持つ（トップを開く → 作る）
  assert.equal(plan.units[0].steps[0].step.action, 'goto');
  assert.equal(plan.units[0].makes.chat, 'echo-test-{{token}}-chat');
  assert.equal(plan.units.find((u) => u.key === 'c2').check.negative, true);
});

test('値は実行ごとの符号で決まり、手の文字に入る', () => {
  const t = makeProject();
  writeTestGraph(t.p, filterTest(t));
  const { plan } = planTest(t.p, 'filter-others-chat');
  const values = resolveValues(plan, 'ab12');
  assert.equal(values.chat, 'echo-test-ab12-chat');
  const step = bindStep(plan.units[0].steps[1].step, values);
  assert.equal(step.value, 'echo-test-ab12-chat');
  assert.equal(step.describe, '「echo-test-ab12-chat」と入れる');
});

test('値を作る節より前で使うと問題にする', () => {
  const t = makeProject();
  writeTestGraph(
    t.p,
    filterTest(t, (g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === 'c1' ? { ...n, after: [] } : n)) })),
  );
  const { problems } = planTest(t.p, 'filter-others-chat');
  assert.ok(problems.some((p) => p.includes('c1') && p.includes('chat') && p.includes('前にありません')), problems.join('\n'));
});

test('原因も対も理由も無い確認・確認の無い機能・知らないアカウントを問題にする', () => {
  const t = makeProject();
  writeTestGraph(
    t.p,
    filterTest(t, (g) => ({
      ...g,
      nodes: g.nodes
        .filter((n) => n.id !== 'login')
        .map((n) => (n.id === 'c3' ? { ...n, check: { ...n.check, causedBy: undefined } } : n.id === 'a1' ? { ...n, as: 'ghost' } : n)),
    })),
  );
  const { problems } = planTest(t.p, 'filter-others-chat');
  const has = (s) => problems.some((p) => p.includes(s));
  assert.ok(has('c3: 確認が何の結果か'), problems.join('\n'));
  assert.ok(has('機能「複数アカウントのログイン」を確かめる確認がありません'));
  assert.ok(has('アカウント「ghost」'));
});

test('循環と、無い after・無い操作を問題にする（投げない）', () => {
  const t = makeProject();
  writeTestGraph(t.p, {
    id: 'loop',
    title: 'ループ',
    purpose: '循環の検査',
    features: ['x'],
    nodes: [
      { id: 'a', after: ['b'], use: 'nope' },
      { id: 'b', after: ['a', 'zz'], check: { confirms: 'x', waiver: '理由', steps: [{ action: 'expectUrl', contains: '/', describe: 'x' }] } },
    ],
  });
  const { problems } = planTest(t.p, 'loop');
  assert.ok(problems.some((p) => p.includes('循環')), problems.join('\n'));
  assert.ok(problems.some((p) => p.includes('「zz」がありません')));
});

test('枝の中に枝: 別のテストを use すると展開して前後をつなぐ', () => {
  const t = makeProject();
  writeTestGraph(t.p, filterTest(t));
  writeTestGraph(t.p, {
    id: 'outer',
    title: '外',
    purpose: 'フィルターのテストの後で、もう一度トップを開ける',
    features: ['トップに戻れる'],
    nodes: [
      { id: 'f', use: 'filter-others-chat' },
      { id: 'top', after: ['f'], use: t.home, as: 'admin' },
      { id: 'ok', after: ['top'], check: { confirms: 'トップに戻れる', causedBy: 'top', steps: [{ action: 'expectUrl', contains: '/', describe: 'トップにいる' }] } },
    ],
  });
  const { plan, problems } = planTest(t.p, 'outer');
  assert.deepEqual(problems, []);
  assert.equal(plan.units[0].key, 'f/b1');
  const top = plan.units.find((u) => u.key === 'top');
  assert.deepEqual(top.after, ['f/login']);
  assert.ok(plan.features.includes('チャットのフィルター') && plan.features.includes('トップに戻れる'));
});

test('入れ子で同じテストを使い回して循環したら問題にする', () => {
  const t = makeProject();
  const self = { id: 'self', title: '自分', purpose: '循環', features: ['x'], nodes: [{ id: 's', use: 'self' }] };
  writeTestGraph(t.p, self);
  const { problems } = planTest(t.p, 'self');
  assert.ok(problems.some((p) => p.includes('循環')), problems.join('\n'));
});

test('結果は機能ごと。落ちた節の後ろは走らない', () => {
  const t = makeProject();
  writeTestGraph(t.p, filterTest(t));
  const { plan } = planTest(t.p, 'filter-others-chat');
  assert.deepEqual(downstreamOf(plan, 'a2'), ['c3', 'login']);
  const status = { b1: 'passed', c1: 'passed', a1: 'passed', c2: 'passed', a2: 'failed', c3: 'notRun', login: 'notRun' };
  const r = Object.fromEntries(featureResults(plan, status).map((f) => [f.feature, f.status]));
  assert.deepEqual(r, { 複数アカウントのログイン: 'unverified', チャットの作成: 'confirmed', チャットのフィルター: 'unverified' });
  const failed = Object.fromEntries(featureResults(plan, { ...status, a2: 'passed', c3: 'failed' }).map((f) => [f.feature, f.status]));
  assert.equal(failed['チャットのフィルター'], 'failed');
});

test('壊れたテストのファイルは一覧で error として返す', () => {
  const t = makeProject();
  fs.mkdirSync(`${t.p.root}/tests`, { recursive: true });
  fs.writeFileSync(`${t.p.root}/tests/bad.yaml`, 'id: bad\ntitle: x\n', 'utf8');
  writeTestGraph(t.p, filterTest(t));
  const entries = listTestGraphs(t.p);
  assert.equal(entries.length, 2);
  assert.equal(entries.find((e) => !e.ok).file, 'bad.yaml');
});

test('読めないテストも題名が書いてあれば題名で返し、古い手で確かめるテスト（manual）は消すよう伝える', () => {
  const t = makeProject();
  fs.mkdirSync(`${t.p.root}/tests`, { recursive: true });
  fs.writeFileSync(`${t.p.root}/tests/t0001.yaml`, 'id: t0001\ntitle: 招待メールが届く\npurpose: 招待メールが届く\nfeatures: [ログイン]\nnodes: []\nmanual: true\n', 'utf8');
  fs.writeFileSync(`${t.p.root}/tests/bad.yaml`, 'id: bad\ntitle: 書きかけ\n', 'utf8');
  fs.writeFileSync(`${t.p.root}/tests/list.yaml`, '- a\n', 'utf8');
  const by = Object.fromEntries(listTestGraphs(t.p).map((e) => [e.file, e]));
  assert.equal(by['t0001.yaml'].title, '招待メールが届く');
  assert.match(by['t0001.yaml'].error, /手で確かめるテスト（manual）の古いファイル/);
  assert.equal(by['bad.yaml'].title, '書きかけ');
  assert.doesNotMatch(by['bad.yaml'].error, /manual/);
  assert.equal(by['list.yaml'].ok, false);
  assert.equal(by['list.yaml'].title, undefined);
});

test('対になる確認は同じ機能を確かめる', () => {
  const t = makeProject();
  writeTestGraph(
    t.p,
    filterTest(t, (g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === 'c2' ? { ...n, check: { ...n.check, confirms: 'チャットの作成' } } : n)) })),
  );
  const { problems } = planTest(t.p, 'filter-others-chat');
  assert.ok(problems.some((p) => p.includes('同じ機能')), problems.join('\n'));
});

test('効き目の流し直しは原因の操作だけを抜き、途中の確認は画面を動かす手だけやる', () => {
  const t = makeProject();
  const back = { action: 'click', role: 'link', name: '自分のチャット', describe: '自分のチャットに戻る' };
  writeTestGraph(
    t.p,
    filterTest(t, (g) => ({
      ...g,
      nodes: g.nodes.map((n) =>
        n.id === 'c1' ? { ...n, check: { ...n.check, steps: [back, ...n.check.steps] } } : n,
      ),
    })),
  );
  const { plan } = planTest(t.p, 'filter-others-chat');
  // c3 の原因は a2（フィルター）。a2 を抜いて c3 まで
  const units = probeUnits(plan, 'c3');
  assert.deepEqual(units.map((u) => u.key), ['b1', 'c1', 'a1', 'c2', 'c3']);
  // 途中の確認は確かめる手を落とし、画面を動かす手は残す
  assert.deepEqual(units[1].steps.map((f) => f.step.action), ['click']);
  assert.equal(units[3].steps.length, 0);
  // 見る確認は丸ごと。確かめる手は待ちが短い
  assert.deepEqual(units[4].steps.map((f) => f.step.timeoutMs), [3000]);
  // 操作は手を変えない
  assert.equal(units[0].steps.length, plan.units[0].steps.length);
  // 「無い」の確認・理由つきの確認・原因の無い確認は対象外
  assert.equal(probeUnits(plan, 'c2'), null);
  assert.equal(probeUnits(plan, 'login'), null);
  assert.equal(probeUnits(plan, 'b1'), null);
});

test('注意: 古い形の操作（cases/）の use と、人の操作を待つ手に頼る節を挙げる（problems にはしない）', () => {
  const t = makeProject();
  writeTestGraph(
    t.p,
    filterTest(t, (g) => ({
      ...g,
      nodes: g.nodes.map((n) =>
        n.id === 'c1' ? { ...n, check: { ...n.check, steps: [{ action: 'awaitUser', describe: '一覧を見る', message: '一覧を見て確かめる' }, ...n.check.steps] } } : n,
      ),
    })),
  );
  const { problems, warnings } = planTest(t.p, 'filter-others-chat');
  assert.deepEqual(problems, []);
  assert.ok(warnings.some((w) => w.startsWith('filter-others-chat/b1:') && w.includes('cases/') && w.includes('model import')));
  assert.ok(warnings.some((w) => w.startsWith('c1:') && w.includes('人の操作を待つ手が 1 個')));
});

test('受信口: take で取り出す値は後ろの節で使え、共通のセッションの節は前の人を引き継がせる', () => {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-graph-inbox-`));
  p.writeConfig({
    name: 'サンプル',
    baseUrl: 'http://127.0.0.1:4599',
    accounts: [{ id: 'admin', label: '管理者' }],
    inboxes: [{ id: 'dev-mail', kind: 'mailpit', url: 'http://localhost:8025' }],
  });
  const graph = {
    id: 't-invite',
    title: '招待',
    purpose: '招待したメンバーがリンクから参加できる',
    features: ['招待'],
    nodes: [
      { id: 'send', as: 'admin', steps: [{ action: 'click', role: 'button', name: '招待を送る', describe: '招待を送る' }] },
      {
        id: 'mail',
        after: ['send'],
        steps: [{ action: 'expectMessage', inbox: 'dev-mail', subject: '招待', take: { name: 'joinUrl', pattern: 'https://\\S+' }, describe: '招待メールが届く' }],
      },
      { id: 'web', after: ['mail'], in: 'common', steps: [{ action: 'goto', path: 'https://mail.example.com/', describe: 'メールの画面を開く' }] },
      {
        id: 'join',
        after: ['web'],
        check: { confirms: '招待', waiver: '参加は戻せない', steps: [{ action: 'goto', path: '{{joinUrl}}', describe: '招待のリンクを開く' }, { action: 'expectVisible', text: '参加しました', describe: '参加できた' }] },
      },
    ],
  };
  writeTestGraph(p, graph);
  const { plan, problems } = planTest(p, 't-invite');
  assert.deepEqual(problems, []);
  assert.deepEqual(plan.units.map((u) => [u.key, u.account]), [['send', 'admin'], ['mail', 'admin'], ['web', '@common'], ['join', 'admin']]);
  assert.equal(plan.units[1].steps[0].step.timeoutMs, 120000, 'メールは既定で 2 分待つ');

  // 取り出す前の節で使うと問題、共通のセッションの節に as は書けない
  writeTestGraph(p, { ...graph, id: 't-bad', nodes: [{ ...graph.nodes[0], steps: [{ action: 'goto', path: '{{joinUrl}}', describe: 'x' }] }, graph.nodes[1], { ...graph.nodes[2], as: 'admin' }, graph.nodes[3]] });
  const bad = planTest(p, 't-bad').problems.join('\n');
  assert.match(bad, /send: 値「joinUrl」は mail が作りますが、この節より前にありません/);
  assert.match(bad, /web: in: common の節に as は書けません/);
});

test('タグ: 小文字にそろえ・重複は 1 つに・形に合わないものと上限超えは落として理由を返す', async () => {
  const { normalizeTag, normalizeTags, tagsOf, hasAllTags, TAG_MAX_COUNT, TAG_MAX_LENGTH } = await import('../dist/index.js');
  assert.equal(normalizeTag(' Smoke '), 'smoke');
  assert.equal(normalizeTag('nightly-v2_a'), 'nightly-v2_a');
  assert.equal(normalizeTag('bad tag'), null);
  assert.equal(normalizeTag(''), null);
  assert.equal(normalizeTag('a'.repeat(TAG_MAX_LENGTH + 1)), null);
  const r = normalizeTags(['Smoke', 'smoke', 'night ly', 42, 'nightly']);
  assert.deepEqual(r.tags, ['smoke', 'nightly']);
  assert.equal(r.issues.length, 2);
  assert.match(r.issues[0], /タグ「night ly」は形に合いません/);
  assert.match(r.issues[1], /タグ「42」は形に合いません/);
  const many = normalizeTags(Array.from({ length: TAG_MAX_COUNT + 1 }, (_, i) => `t${i}`));
  assert.equal(many.tags.length, TAG_MAX_COUNT);
  assert.match(many.issues[0], new RegExp(`タグが ${TAG_MAX_COUNT + 1} 個あります`));
  assert.deepEqual(tagsOf({ tags: ['A', 'b!'] }), ['a']);
  assert.deepEqual(normalizeTags(undefined), { tags: [], issues: [] });
  assert.ok(hasAllTags(['smoke', 'nightly'], ['smoke']));
  assert.ok(hasAllTags(['smoke', 'nightly'], ['nightly', 'smoke']));
  assert.ok(!hasAllTags(['smoke'], ['smoke', 'nightly']));
  assert.ok(hasAllTags([], []));
});

test('タグ: planTest は整えたタグを計画に載せ、形に合わないタグは落として注意にする（走らせられる）', () => {
  const t = makeProject();
  writeTestGraph(t.p, filterTest(t, (g) => ({ ...g, tags: ['Smoke', 'nightly', 'smoke'] })));
  const ok = planTest(t.p, 'filter-others-chat');
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.plan.tags, ['smoke', 'nightly']);
  // tags が無ければ空
  writeTestGraph(t.p, filterTest(t));
  assert.deepEqual(planTest(t.p, 'filter-others-chat').plan.tags, []);
  // 合わないものは落として注意に（タグの書き間違いで --all や時刻のきっかけから外れないよう、走らせられる）
  writeTestGraph(t.p, filterTest(t, (g) => ({ ...g, tags: ['smoke', 'bad tag'] })));
  const bad = planTest(t.p, 'filter-others-chat');
  assert.deepEqual(bad.problems, []);
  assert.ok(bad.warnings.some((p) => p.startsWith('filter-others-chat: タグ「bad tag」は形に合いません')), bad.warnings.join('\n'));
  assert.deepEqual(bad.plan.tags, ['smoke']);
});

test('expectAi の見ること（points）にも値を書け、置き換わる・使う値として数えられる（#961）', () => {
  const step = { action: 'expectAi', describe: '{{report}} の分析が出る', points: ['{{report}} の名前が出ている', '数字がある'] };
  assert.deepEqual(valuesUsed([{ ...step, describe: 'x' }]), ['report']);
  const bound = bindStep(step, { report: 'echo-test-ab12-report' });
  assert.equal(bound.describe, 'echo-test-ab12-report の分析が出る');
  assert.deepEqual(bound.points, ['echo-test-ab12-report の名前が出ている', '数字がある']);
});
