// テスト（tests/<id>.yaml、操作と確認の DAG）を CLI から書く・検査する・一覧する・結果を読む。ブラウザは使わない。
// `npm test`（tsc -b のあと node:test）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 子の CLI は日本語で出す（端末のロケールに左右されない）
process.env.GNOSIS_ECHO_LANG = 'ja';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const repo = path.resolve(here, '../../..');
const core = await import(pathToFileURL(path.join(repo, 'packages/core/dist/index.js')).href);

/** CLI を走らせて stdout・stderr・終了コードを返す。ログイン状態の保存先は空のフォルダ（アプリの保存を読まない） */
function cli(dir, args, input) {
  // run・model import は利用規約への同意が要る（アプリの初回起動か accept-terms で記録されるもの）
  core.acceptTerms(path.join(dir, '_userdata'), 'cli');
  const r = spawnSync(process.execPath, [bin, ...args, '--project', dir], {
    encoding: 'utf8',
    input,
    // 証拠（runs）と記録はアプリの userData に置かれる。この PC の本物を汚さないよう、プロジェクトの横に向ける
    env: { ...process.env, GNOSIS_ECHO_SESSIONS_DIR: path.join(dir, '_nosessions'), GNOSIS_ECHO_USER_DATA: path.join(dir, '_userdata') },
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-tests-'));
  const p = new core.Project(dir);
  p.writeConfig({
    name: 'demo',
    baseUrl: 'http://127.0.0.1:1',
    headed: false,
    accounts: [
      { id: 'member', label: '一般のメンバー' },
      { id: 'admin', label: '管理者' },
    ],
  });
  p.writeNode(core.FlowNode.parse({ id: 'new-chat', title: 'チャットを作る', steps: [{ action: 'click', describe: '「新しいチャット」を押す', role: 'button', name: '新しいチャット' }] }));
  return { dir, p };
}

const GRAPH = `
id: filter-others
title: フィルターで他の人のチャットを見られる
purpose: 管理者がフィルターで他のユーザーのチャットを見られること
features: [チャットの作成, チャットのフィルター]
nodes:
  - id: a1
    as: member
    use: new-chat
    makes: { chat: "echo-test-{{token}}-chat" }
    cleanup:
      - { action: click, describe: "{{chat}} を削除する", role: button, name: 削除 }
  - id: c0
    after: [a1]
    check:
      confirms: チャットの作成
      causedBy: a1
      steps:
        - { action: expectVisible, describe: "{{chat}} が一覧にある", text: "{{chat}}" }
  - id: c1
    after: [a1]
    as: admin
    check:
      confirms: チャットのフィルター
      pairOf: c2
      steps:
        - { action: expectHidden, describe: "自分のチャットに {{chat}} が無い", text: "{{chat}}" }
  - id: a2
    after: [c1]
    steps:
      - { action: click, describe: フィルターを「すべて」にする, role: button, name: すべて }
  - id: c2
    after: [a2]
    check:
      confirms: チャットのフィルター
      causedBy: a2
      steps:
        - { action: expectVisible, describe: "{{chat}} が出る", text: "{{chat}}" }
`;

test('test add: 検証して tests/<id>.yaml に書き、走らせられるなら 0 を返す', () => {
  const { dir } = project();
  const r = cli(dir, ['test', 'add', '--stdin', '--json'], GRAPH);
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  assert.equal(j.id, 'filter-others');
  assert.equal(j.units, 5);
  assert.deepEqual(j.problems, []);
  assert.ok(fs.existsSync(path.join(dir, 'tests', 'filter-others.yaml')));

  const check = cli(dir, ['test', 'check', 'filter-others']);
  assert.equal(check.code, 0);
  // a1 は古い形の操作（cases/new-chat）を use している。走らせられるが注意として言う
  assert.match(check.out, /走らせられます（5 節・注意 1）/);
  assert.match(check.out, /注意: filter-others\/a1: use の「new-chat」は古い形の操作/);
  assert.equal(JSON.parse(cli(dir, ['test', 'check', 'filter-others', '--json']).out).warnings.length, 1);

  const show = cli(dir, ['test', 'show', 'filter-others', '--json']);
  assert.equal(show.code, 0);
  const plan = JSON.parse(show.out);
  assert.deepEqual(
    plan.plan.units.map((u) => [u.key, u.kind, u.account]),
    [
      ['a1', 'op', 'member'],
      ['c0', 'check', 'member'],
      ['c1', 'check', 'admin'],
      ['a2', 'op', 'admin'],
      ['c2', 'check', 'admin'],
    ],
  );
  assert.equal(plan.last, null);
});

test('test add: 直すところがあれば書いたうえで列挙し 1 を返す。形が違えば書かずに 2', () => {
  const { dir } = project();
  const r = cli(dir, ['test', 'add', '--stdin'], GRAPH.replace('causedBy: a2', 'causedBy: zz'));
  assert.equal(r.code, 1);
  assert.match(r.out, /直すところ: c2: causedBy の「zz」がありません/);
  assert.ok(fs.existsSync(path.join(dir, 'tests', 'filter-others.yaml')), '書いてはある（直して check できる）');
  const check = cli(dir, ['test', 'check', 'filter-others', '--json']);
  assert.equal(check.code, 1);
  assert.equal(JSON.parse(check.out).ok, false);

  const bad = cli(dir, ['test', 'add', '--stdin'], 'id: x\ntitle: y\n');
  assert.equal(bad.code, 2);
  assert.match(bad.err, /テストの形が不正です/);
  assert.match(bad.err, /nodes:/);
  assert.ok(!fs.existsSync(path.join(dir, 'tests', 'x.yaml')));

  // {{chat}} を引用符なしで書くと YAML が落ちる。LLM がよくやるので理由と直し方を返す
  const unquoted = cli(dir, ['test', 'add', '--stdin'], GRAPH.replace('"自分のチャットに {{chat}} が無い"', '自分のチャットに {{chat}} が無い'));
  assert.equal(unquoted.code, 2);
  assert.match(unquoted.err, /引用符で囲んでください/);
  assert.match(unquoted.err, /\{\{…\}\} を含む文は/);
  assert.doesNotMatch(unquoted.err, /「: 」/);
  // 値の途中の「: 」もキーの区切りと読まれて落ちる。こちらは「: 」が原因だと言う
  const colon = cli(dir, ['test', 'add', '--stdin'], GRAPH.replace('title: フィルターで他の人のチャットを見られる', 'title: テナント: フィルター'));
  assert.equal(colon.code, 2);
  assert.match(colon.err, /途中に「: 」を含む文は引用符で囲んでください/);
  assert.match(colon.err, /3 行目: title: テナント: フィルター/);
  assert.doesNotMatch(colon.err, /\{\{…\}\}/);

  const rm = cli(dir, ['test', 'rm', 'filter-others']);
  assert.equal(rm.code, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'tests', 'filter-others.yaml')));
});

test('list: テスト（機能・アカウント・直すところ・最後の結果）と操作を出す', () => {
  const { dir } = project();
  cli(dir, ['test', 'add', '--stdin'], GRAPH);
  cli(dir, ['test', 'add', '--stdin'], GRAPH.replace('id: filter-others', 'id: broken').replace('causedBy: a2', 'causedBy: zz'));
  const r = cli(dir, ['list', '--json']);
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  assert.deepEqual(
    j.tests.map((t) => [t.id, t.accounts, t.units, t.problems.length, t.last]),
    [
      ['broken', ['一般のメンバー', '管理者'], 5, 1, null],
      ['filter-others', ['一般のメンバー', '管理者'], 5, 0, null],
    ],
  );
  assert.deepEqual(j.nodes.map((n) => n.id), ['new-chat']);
  const human = cli(dir, ['list']);
  assert.match(human.out, /テスト（tests\/）: 2 本/);
  assert.match(human.out, /! broken/);
  assert.match(human.out, /直すところ: c2: causedBy の「zz」がありません/);
  assert.match(human.out, /run --all が走らせるもの: テスト 1 本/);
});

test('run: 名前付きのアカウントのログイン状態が無いテストは走らせない（明示なら 2、--all なら飛ばす）', () => {
  const { dir } = project();
  cli(dir, ['test', 'add', '--stdin'], GRAPH);
  const one = cli(dir, ['run', '--test', 'filter-others']);
  assert.equal(one.code, 2);
  assert.match(one.err, /「一般のメンバー」「管理者」としてログインしていません/);
  const all = cli(dir, ['run']);
  assert.equal(all.code, 2);
  assert.match(all.out, /⚠ filter-others: 走らせません/);
  assert.match(all.err, /走らせられるものがありません/);
  const missing = cli(dir, ['run', '--test', 'nope']);
  assert.equal(missing.code, 2);
  assert.match(missing.err, /テスト "nope" が見つかりません/);
});

test('show: テストの実行結果は機能ごと・節ごとの結果と値も出す', () => {
  const { dir } = project();
  cli(dir, ['test', 'add', '--stdin'], GRAPH);
  // CLI と同じ置き場（userData/evidence/<鍵>）に結果を書く
  const p = core.openProjectWithEvidence(dir, path.join(dir, '_userdata')).project;
  const runId = '2026-10-20T01-02-03-000Z';
  const caseDir = p.caseResultDir(runId, 'filter-others');
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(
    path.join(caseDir, 'result.json'),
    JSON.stringify({
      caseId: 'filter-others',
      title: 'フィルターで他の人のチャットを見られる',
      status: 'failed',
      startedAt: '2026-10-20T01:02:03.000Z',
      finishedAt: '2026-10-20T01:02:09.000Z',
      steps: [{ index: 0, action: 'click', describe: '「新しいチャット」を押す', status: 'passed', tStartMs: 0, tEndMs: 1, sourceNode: 'a1', sourceTitle: 'チャットを作る', account: 'member' }],
      units: [
        { key: 'a1', title: 'チャットを作る', kind: 'op', account: 'member', status: 'passed' },
        { key: 'c0', title: '確認: チャットの作成', kind: 'check', account: 'member', status: 'passed', confirms: 'チャットの作成' },
        { key: 'c1', title: '確認: チャットのフィルター', kind: 'check', account: 'admin', status: 'failed', confirms: 'チャットのフィルター', error: 'expectHidden: 見えています' },
        { key: 'a2', title: 'a2', kind: 'op', account: 'admin', status: 'notRun' },
        { key: 'c2', title: '確認: チャットのフィルター', kind: 'check', account: 'admin', status: 'notRun', confirms: 'チャットのフィルター' },
      ],
      features: [
        { feature: 'チャットの作成', status: 'confirmed', checks: ['c0'] },
        { feature: 'チャットのフィルター', status: 'failed', checks: ['c1', 'c2'] },
      ],
      values: { chat: 'echo-test-ab12-chat', token: 'ab12' },
      videos: { member: 'videos/member.webm', admin: 'videos/admin.webm' },
    }),
  );
  p.writeManifest({ runId, startedAt: '2026-10-20T01:02:03.000Z', finishedAt: '2026-10-20T01:02:09.000Z', baseUrl: 'http://127.0.0.1:1', trigger: 'cli', cases: [{ caseId: 'filter-others', status: 'failed' }] });

  const r = cli(dir, ['show', '--json']);
  assert.equal(r.code, 0, r.err);
  const d = JSON.parse(r.out).cases[0];
  assert.equal(d.status, 'failed');
  assert.deepEqual(d.features.map((f) => f.status), ['confirmed', 'failed']);
  assert.deepEqual(d.units.map((u) => u.status), ['passed', 'passed', 'failed', 'notRun', 'notRun']);
  assert.equal(d.values.chat, 'echo-test-ab12-chat');
  assert.equal(d.steps[0].account, 'member');
  assert.ok(d.videos.admin.endsWith(path.join('videos', 'admin.webm')));

  const human = cli(dir, ['show']);
  assert.match(human.out, /機能: ✓ チャットの作成（確かめた）  ✗ チャットのフィルター（落ちた）/);
  assert.match(human.out, /✗ 確認 確認: チャットのフィルター（管理者 として）: 落ちた/);
  assert.match(human.out, /− 操作 a2（管理者 として）: やっていない/);
  assert.match(human.out, /値: chat = echo-test-ab12-chat/);
  assert.match(human.out, /録画（管理者）/);

  // 一覧と test show にも最後の結果が載る
  const list = JSON.parse(cli(dir, ['list', '--json']).out);
  assert.equal(list.tests[0].last.status, 'failed');
  assert.equal(list.tests[0].last.features[1].status, 'failed');
  const show = JSON.parse(cli(dir, ['test', 'show', 'filter-others', '--json']).out);
  assert.equal(show.last.runId, runId);
  const showHuman = cli(dir, ['test', 'show', 'filter-others']);
  assert.match(showHuman.out, /機能: ✓ チャットの作成  ✗ チャットのフィルター（最後の実行: /);
  assert.match(showHuman.out, /✗  3\. \[確認・無い\]/);
});

test('schema --test と agent-context にテストの書き方と JSON Schema がある', () => {
  const { dir } = project();
  const ref = cli(dir, ['schema', '--test']);
  assert.match(ref.out, /テストの書き方/);
  assert.match(ref.out, /causedBy/);
  const schema = JSON.parse(cli(dir, ['schema', '--test', '--json']).out);
  assert.ok(schema.properties.nodes);
  assert.deepEqual(schema.required, ['id', 'title', 'purpose', 'features', 'nodes']);
  const ctx = JSON.parse(cli(dir, ['agent-context']).out);
  assert.ok(ctx.commands.some((c) => c.name === 'test'));
  assert.ok(ctx.testSchema.properties.nodes);
  assert.ok(ctx.workflow.some((w) => w.includes('test add')));
  assert.ok(ctx.commands.some((c) => c.name === 'notes'), 'workflow で読ませる notes もコマンド一覧にある');
  assert.ok(ctx.cautions.some((c) => c.includes('セッション') && c.includes('exclusive')));
  assert.match(ref.out, /ログインの共有/);
});

test('古い形のテスト（cases/ の test: true）: list は直すところとして出し、test check は tests/ に書き直すよう言う', () => {
  const { dir, p } = project();
  p.writeNode(core.FlowNode.parse({ id: 'logged-in', title: 'ログイン済み', steps: [{ action: 'goto', describe: 'トップを開く', path: '/' }] }));
  p.writeNode(core.FlowNode.parse({ id: 'old-leaf', title: '古い葉', from: 'logged-in', test: true, steps: [{ action: 'expectVisible', describe: '見出しが出る', role: 'heading', name: 'ホーム' }] }));
  const list = cli(dir, ['list']);
  assert.match(list.out, /old-leaf[\s\S]*直すところ: 古い形のテスト/);
  const rows = JSON.parse(cli(dir, ['list', '--json']).out).nodes;
  assert.match(rows.find((r) => r.id === 'old-leaf').problem, /tests\/<id>\.yaml/);
  assert.equal(rows.find((r) => r.id === 'logged-in').problem, null, '印の無い操作は直すところにしない');
  const check = cli(dir, ['test', 'check', 'old-leaf']);
  assert.equal(check.code, 2);
  assert.match(check.err, /cases\/old-leaf\.yaml は古い形のテスト/);
  assert.match(cli(dir, ['test', 'check', 'nothing']).err, /見つかりません/);
});

test('LLM に渡す説明に古い形（cases/ の木）の書き方が残っていない', () => {
  const { dir } = project();
  const ctx = JSON.parse(cli(dir, ['agent-context']).out);
  assert.equal(ctx.nodeSchema, undefined, '古い形の JSON Schema は渡さない');
  assert.match(ctx.legacy, /test: true/);
  const steps = cli(dir, ['schema']).out;
  assert.doesNotMatch(steps, /--from|gnosis-echo add /);
  assert.match(steps, /schema --test/);
  const init = spawnSync(process.execPath, [bin, 'init', path.join(dir, 'fresh'), '--url', 'http://127.0.0.1:1'], { encoding: 'utf8' });
  assert.doesNotMatch(init.stdout, /gnosis-echo add /);
  assert.ok(fs.existsSync(path.join(dir, 'fresh', 'tests')));
  assert.ok(!fs.existsSync(path.join(dir, 'fresh', 'cases')), '空の cases/ を作らない');
  assert.match(fs.readFileSync(path.join(dir, 'fresh', 'AGENTS.md'), 'utf8'), /gnosis-echo agent-context/);
  // テストの use: に古い形の操作を勧めない
  assert.doesNotMatch(cli(dir, ['schema', '--test']).out, /^\s+use:.*cases\//m);
  assert.doesNotMatch(JSON.stringify(ctx.testSchema), /・操作）/);
});

test('タグ: test add --tag で足し、小文字にそろえて書く。list / show --json に出て、check は形を検査する', () => {
  const { dir } = project();
  const r = cli(dir, ['test', 'add', '--stdin', '--tag', 'Smoke', '--tag', 'nightly', '--json'], GRAPH.replace('features:', 'tags: [smoke]\nfeatures:'));
  assert.equal(r.code, 0, r.err);
  const yaml = fs.readFileSync(path.join(dir, 'tests', 'filter-others.yaml'), 'utf8');
  assert.match(yaml, /tags:\n\s+- smoke\n\s+- nightly\n/);
  const list = JSON.parse(cli(dir, ['list', '--json']).out);
  assert.deepEqual(list.tests[0].tags, ['smoke', 'nightly']);
  assert.match(cli(dir, ['list']).out, /filter-others .*#smoke #nightly/);
  const show = JSON.parse(cli(dir, ['test', 'show', 'filter-others', '--json']).out);
  assert.deepEqual(show.plan.tags, ['smoke', 'nightly']);
  assert.match(cli(dir, ['test', 'show', 'filter-others']).out, /タグ: #smoke #nightly/);

  // 形に合わない --tag は書かずに使い方の誤り
  const bad = cli(dir, ['test', 'add', '--stdin', '--tag', 'bad tag'], GRAPH.replace('id: filter-others', 'id: other'));
  assert.equal(bad.code, 2);
  assert.match(bad.err, /タグ "bad tag" は形に合いません/);
  assert.ok(!fs.existsSync(path.join(dir, 'tests', 'other.yaml')));

  // YAML に書いてある合わないタグは落として注意（走らせられる。書き間違いで --all から外れない）。ファイルには書いたまま残す（人が直せる）
  const broken = cli(dir, ['test', 'add', '--stdin'], GRAPH.replace('id: filter-others', 'id: broken').replace('features:', 'tags: [smoke, "no good"]\nfeatures:'));
  assert.equal(broken.code, 0, broken.err);
  assert.match(broken.out, /注意: broken: タグ「no good」は形に合いません/);
  assert.match(fs.readFileSync(path.join(dir, 'tests', 'broken.yaml'), 'utf8'), /no good/);
  const check = JSON.parse(cli(dir, ['test', 'check', 'broken', '--json']).out);
  assert.equal(check.ok, true);
  assert.ok(check.warnings.some((w) => w.includes('タグ「no good」')));
  assert.deepEqual(JSON.parse(cli(dir, ['list', '--json']).out).tests.find((t) => t.id === 'broken').tags, ['smoke']);
});

test('run --tag: タグで選ぶ（AND）。合うテストが 0 件なら終了コード 1 でタグ名を出す。--test とは一緒に使えない', () => {
  const { dir } = project();
  cli(dir, ['test', 'add', '--stdin', '--tag', 'smoke'], GRAPH);
  // 合うテストはあるが、ログインの保存が無いので走らせない（--all と同じく飛ばして 2）
  const some = cli(dir, ['run', '--tag', 'smoke']);
  assert.equal(some.code, 2);
  assert.match(some.out, /⚠ filter-others: 走らせません/);
  // 0 件は失敗（「ぜんぶ」に化けさせない）
  const none = cli(dir, ['run', '--tag', 'smoke', '--tag', 'nightly']);
  assert.equal(none.code, 1);
  assert.match(none.err, /タグ #smoke #nightly に合うテストがありません/);
  const noneJson = cli(dir, ['run', '--tag', 'Nightly', '--json']);
  assert.equal(noneJson.code, 1);
  const j = JSON.parse(noneJson.out);
  assert.deepEqual(j.tags, ['nightly']);
  assert.equal(j.matched, 0);
  assert.match(j.error, /タグ #nightly に合うテストがありません/);
  const both = cli(dir, ['run', '--tag', 'smoke', '--test', 'filter-others']);
  assert.equal(both.code, 2);
  assert.match(both.err, /--tag は --test \/ --op と一緒には使えません/);
  const badTag = cli(dir, ['run', '--tag', 'no good']);
  assert.equal(badTag.code, 2);
  assert.match(badTag.err, /タグ "no good" は形に合いません/);
});

test('タグ名が無い --tag は全件実行やテストの保存に進まず、終了コード 2 で止まる', () => {
  const { dir } = project();
  cli(dir, ['test', 'add', '--stdin', '--tag', 'smoke'], GRAPH);
  for (const flags of [['--tag'], ['--tag', '--json'], ['--tag', 'smoke', '--tag']]) {
    const run = cli(dir, ['run', ...flags]);
    assert.equal(run.code, 2);
    assert.match(run.err, /--tag にはタグ名が必要です/);
    assert.doesNotMatch(run.out, /走らせません|▶/);
    const add = cli(dir, ['test', 'add', '--stdin', ...flags], GRAPH.replace('id: filter-others', 'id: missing-tag'));
    assert.equal(add.code, 2);
    assert.match(add.err, /--tag にはタグ名が必要です/);
    assert.ok(!fs.existsSync(path.join(dir, 'tests', 'missing-tag.yaml')));
  }
});

test('test tags / test devices: 並べたものに置き換える（画面のテストの詳細と同じ）。空で外す', () => {
  const { dir } = project();
  assert.equal(cli(dir, ['test', 'add', '--stdin'], GRAPH).code, 0);
  const tags = cli(dir, ['test', 'tags', 'filter-others', 'Smoke', 'nightly', '--json']);
  assert.equal(tags.code, 0, tags.err);
  assert.deepEqual(JSON.parse(tags.out).tags, ['smoke', 'nightly']);
  assert.deepEqual(JSON.parse(cli(dir, ['list', '--json']).out).tests[0].tags, ['smoke', 'nightly']);
  assert.equal(cli(dir, ['test', 'tags', 'filter-others', 'bad tag']).code, 1);
  assert.equal(cli(dir, ['test', 'tags', 'filter-others']).code, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'tests', 'filter-others.yaml'), 'utf8'), /tags:/);

  const dev = cli(dir, ['test', 'devices', 'filter-others', 'pc', 'Pixel 7', '--json']);
  assert.equal(dev.code, 0, dev.err);
  assert.deepEqual(JSON.parse(dev.out).devices, ['pc', 'Pixel 7']);
  assert.match(fs.readFileSync(path.join(dir, 'tests', 'filter-others.yaml'), 'utf8'), /devices:.*Pixel 7/);
  assert.equal(cli(dir, ['test', 'devices', 'filter-others', 'toaster']).code, 1);
  assert.equal(cli(dir, ['test', 'tags', 'nope', 'x']).code !== 0, true);
});
