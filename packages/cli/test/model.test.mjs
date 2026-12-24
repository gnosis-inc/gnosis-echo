// 遷移図（対象の画面と手）を CLI から見る・移す入口。ブラウザは使わない（再生はランナーのテストで見る）。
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

function cli(dir, args, input) {
  // run・model import は利用規約への同意が要る（アプリの初回起動か accept-terms で記録されるもの）
  core.acceptTerms(path.join(dir, '_userdata'), 'cli');
  const r = spawnSync(process.execPath, [bin, ...args, '--project', dir], {
    encoding: 'utf8',
    input,
    env: { ...process.env, GNOSIS_ECHO_SESSIONS_DIR: path.join(dir, '_nosessions'), GNOSIS_ECHO_USER_DATA: path.join(dir, '_userdata') },
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-model-'));
  const p = new core.Project(dir);
  p.writeConfig({ name: 'demo', baseUrl: 'http://127.0.0.1:1', headed: false, accounts: [{ id: 'admin', label: '管理者' }] });
  core.writeScreen(p, {
    id: 's-top',
    title: 'トップ',
    path: '/',
    start: true,
    hands: [{ id: 'h-to-list', kind: 'move', title: '「一覧」を押す', to: 's-list', steps: [{ action: 'click', role: 'link', name: '一覧', describe: '一覧へ' }] }],
  });
  core.writeScreen(p, {
    id: 's-list',
    title: '一覧',
    path: '/list',
    accounts: ['admin'],
    hands: [
      { id: 'new-chat', kind: 'op', title: 'チャットを作る', to: 's-list', steps: [{ action: 'click', role: 'button', name: '作成', describe: '作成' }], makes: { chat: 'echo-test-{{token}}-chat' }, cleanup: [{ action: 'click', role: 'button', name: '削除', describe: '消す' }], accounts: ['admin'] },
      { id: 'h-old', kind: 'move', title: '「古い」を押す', to: 's-top', steps: [{ action: 'click', role: 'link', name: '古い', describe: 'x' }], stale: true },
    ],
  });
  return { dir, p };
}

test('model show: 画面を深さ順に、手を種類・行き先・作る値つきで出す。--json は画面の配列', () => {
  const { dir } = project();
  const r = cli(dir, ['model', 'show']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /遷移図: 画面 2・移動 1・操作 1・古い手 1/);
  assert.match(r.out, /開始 s-top {2}トップ {2}\/ {2}\[画面 \/ 深さ 0\]/);
  assert.match(r.out, /移動 h-to-list {2}「一覧」を押す {2}\[→ 一覧\]/);
  assert.match(r.out, /s-list {2}一覧 {2}\/list {2}\[画面 \/ 深さ 1 \/ admin\]/);
  assert.match(r.out, /操作 new-chat {2}チャットを作る {2}\[→ 一覧 \/ 作る: chat \/ 後始末 1 手 \/ admin\]/);
  assert.match(r.out, /移動 h-old .* 古い\]/);
  const j = JSON.parse(cli(dir, ['model', 'show', '--json']).out);
  assert.equal(j.screens.length, 2);
  assert.equal(j.screens[0].id, 's-top');
  assert.equal(j.screens[1].depth, 1);
  assert.equal(j.ops, 1);
});

test('model show: 直すところ（行き先の画面が無い）があれば終了コード 1', () => {
  const { dir, p } = project();
  core.writeScreen(p, { id: 's-x', title: 'x', path: '/x', hands: [{ id: 'h-x', kind: 'move', title: 'y', to: 's-none', steps: [{ action: 'click', role: 'link', name: 'y', describe: 'y' }] }] });
  const r = cli(dir, ['model', 'show']);
  assert.equal(r.code, 1);
  assert.match(r.out, /直すところ: 手 h-x（画面 s-x）: 行き先の画面「s-none」がありません/);
});

test('notes add --on: 名前のない要素を付け、未確認の許可は model show の本文・JSON に渡さない', () => {
  const { dir, p } = project();
  try {
    const added = cli(dir, ['notes', 'add', 'この歯車から設定を開く', '--on', 's-list', '--target', 'button', '--selector', '.gear', '--title', '歯車は設定を開く', '--json']);
    assert.equal(added.code, 0, added.err);
    assert.equal(core.readScreen(p, 's-list').insights[0].target.selector, '.gear');
    assert.match(cli(dir, ['model', 'show']).out, /\.gear/);
    const allow = cli(dir, ['notes', 'add', '削除を許可', '--on', 'h-to-list', '--effect', 'allow', '--json']);
    assert.equal(allow.code, 0, allow.err);
    assert.doesNotMatch(cli(dir, ['model', 'show']).out, /削除を許可/);
    assert.doesNotMatch(cli(dir, ['model', 'show', '--json']).out, /削除を許可/);
    assert.match(cli(dir, ['model', 'show', '--all']).out, /未確認.*削除を許可/);
    assert.equal(cli(dir, ['notes', 'confirm', JSON.parse(allow.out).id]).code, 0);
    assert.match(cli(dir, ['model', 'show']).out, /削除を許可/);
    const screen = core.readScreen(p, 's-top');
    screen.hands[0].changes = ['テナント選択'];
    core.writeScreen(p, screen);
    assert.match(cli(dir, ['model', 'show']).out, /変える状態: テナント選択/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('list: 遷移図の節（画面・移動・操作の数と操作の一覧）を出し、cases/ が残っていれば移す案内', () => {
  const { dir, p } = project();
  const r = cli(dir, ['list']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /遷移図（model\/）: 画面 2・移動 1・操作 1・古い手 1/);
  assert.match(r.out, /操作 new-chat {2}チャットを作る {2}\[画面: 一覧 \/ admin \/ 作る: chat\]/);
  assert.doesNotMatch(r.out, /まだ遷移図に移していない操作/);
  p.writeNode(core.FlowNode.parse({ id: 'old-op', title: '古い形', steps: [{ action: 'goto', path: '/', describe: '開く' }] }));
  const r2 = cli(dir, ['list']);
  assert.match(r2.out, /まだ遷移図に移していない操作（cases\/）: 1 件（gnosis-echo model import で移す）/);
  assert.match(r2.out, /old-op {2}古い形/);
  const j = JSON.parse(cli(dir, ['list', '--json']).out);
  assert.equal(j.model.ops, 1);
  assert.deepEqual(j.model.operations[0], { id: 'new-chat', title: 'チャットを作る', screen: 's-list', screenTitle: '一覧', accounts: ['admin'], makes: ['chat'], stale: false });
  assert.equal(j.nodes.length, 1);
});

test('model import: 移す操作が無ければそのまま終わる。テストは use で遷移図の操作を使い、アカウントは手のものになる', () => {
  const { dir, p } = project();
  const r = cli(dir, ['model', 'import']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /移す操作（cases\/）がありません/);
  assert.deepEqual(JSON.parse(cli(dir, ['model', 'import', '--json']).out), { placed: [], unplaced: [], screensAdded: [], retargeted: [], problems: [] });
  const yaml = `
id: t-1
title: チャットを作れる
purpose: 作ったチャットが一覧に出ること
features: [作成]
nodes:
  - id: make
    use: new-chat
  - id: see
    after: [make]
    check:
      confirms: 作成
      causedBy: make
      steps:
        - { action: expectVisible, describe: "{{chat}} が出る", text: "{{chat}}" }
`;
  const a = cli(dir, ['test', 'add', '--stdin', '--json'], yaml);
  assert.equal(a.code, 0, a.err + a.out);
  const j = JSON.parse(a.out);
  assert.deepEqual(j.problems, []);
  const s = cli(dir, ['test', 'show', 't-1']);
  assert.match(s.out, /管理者 として/, '節に as が無くても、手が admin だけに開いているので admin で走る');
  // 展開には行き方（開始画面を開く → 一覧へ）が前に入る
  const { plan } = core.planTest(p, 't-1');
  assert.equal(plan.units[0].route, 2);
  assert.equal(plan.units[0].account, 'admin');
});

test('security の気づきは notes list・model show の既定では出ず、--all で出る。model show --all --json は画面ごとの受動の確認の状態つき', () => {
  const { dir, p } = project();
  core.addInsight(p, { on: 's-top', kind: 'security', effect: 'info', title: 'Cookie の属性が足りない', source: { by: 'echo' } });
  core.markSecurityChecked(p, ['s-top', 's-list'], '2026-11-08T00:00:00.000Z');
  for (const args of [['notes', 'list'], ['model', 'show']]) {
    const plain = cli(dir, args);
    assert.equal(plain.code, 0, plain.err);
    assert.doesNotMatch(plain.out, /Cookie の属性が足りない/, args.join(' '));
    const all = cli(dir, [...args, '--all']);
    assert.equal(all.code, 0, all.err);
    assert.match(all.out, /Cookie の属性が足りない/, `${args.join(' ')} --all`);
  }
  const listed = JSON.parse(cli(dir, ['notes', 'list', '--json']).out);
  assert.ok(!listed.insights.some((i) => i.kind === 'security'));
  assert.ok(JSON.parse(cli(dir, ['notes', 'list', '--all', '--json']).out).insights.some((i) => i.kind === 'security'));
  assert.ok(JSON.parse(cli(dir, ['model', 'show', '--json']).out).screens.every((s) => s.security === undefined));
  const shown = JSON.parse(cli(dir, ['model', 'show', '--all', '--json']).out);
  const byId = Object.fromEntries(shown.screens.map((s) => [s.id, s.security]));
  assert.deepEqual(byId['s-top'], { count: 1, checkedAt: '2026-11-08T00:00:00.000Z', unread: false });
  assert.deepEqual(byId['s-list'], { count: 0, checkedAt: '2026-11-08T00:00:00.000Z', unread: false });
  fs.writeFileSync(path.join(dir, '_local', 'security', 's-top.json'), '{broken');
  const broken = JSON.parse(cli(dir, ['model', 'show', '--all', '--json']).out);
  assert.equal(broken.screens.find((s) => s.id === 's-top').security.unread, true);
});

test('model screen / connect / move / hand: 画面の遷移図の編集と同じことを CLI で', () => {
  const { dir, p } = project();
  const add = cli(dir, ['model', 'screen', 'add', '--title', '設定', '--path', '/settings', '--json']);
  assert.equal(add.code, 0, add.err);
  const settings = JSON.parse(add.out).id;
  assert.equal(cli(dir, ['model', 'screen', 'edit', settings, '--title', '設定画面', '--start']).code, 0);
  let model = core.loadModel(p).model;
  assert.equal(model.screens.find((s) => s.id === settings).title, '設定画面');
  assert.deepEqual(model.screens.filter((s) => s.start).map((s) => s.id), [settings], '開始画面は 1 つ');

  const con = cli(dir, ['model', 'connect', 's-list', settings, '--json']);
  assert.equal(con.code, 0, con.err);
  const hand = JSON.parse(con.out);
  assert.equal(hand.to, settings);
  assert.equal(cli(dir, ['model', 'move', hand.id, '--control', 'link:設定']).code, 0);
  const moved = core.loadModel(p).model.screens.find((s) => s.id === 's-list').hands.find((h) => h.id === hand.id);
  assert.equal(moved.steps[0].name, '設定');
  assert.equal(cli(dir, ['model', 'move', hand.id, '--control', 'nocolon']).code, 2);

  assert.equal(cli(dir, ['model', 'hand', 'edit', 'new-chat', '--stdin'], 'steps:\n  - { action: click, role: button, name: 新規, describe: 新規 }\n').code, 0);
  model = core.loadModel(p).model;
  assert.equal(model.screens.find((s) => s.id === 's-list').hands.find((h) => h.id === 'new-chat').steps[0].name, '新規');
  assert.equal(cli(dir, ['model', 'hand', 'rm', 'h-old']).code, 0);
  assert.equal(cli(dir, ['model', 'hand', 'rm', 'h-old']).code, 1, '無い手は 1');

  assert.equal(cli(dir, ['model', 'screen', 'rm', settings]).code, 1, '開始画面は消せない');
  assert.equal(cli(dir, ['model', 'screen', 'edit', 's-top', '--start']).code, 0);
  const rm = cli(dir, ['model', 'screen', 'rm', settings, '--json']);
  assert.equal(rm.code, 0, rm.err);
  assert.equal(core.loadModel(p).model.screens.some((s) => s.id === settings), false);
  assert.equal(cli(dir, ['model', 'screen', 'rm', 'nope']).code, 1);
});
