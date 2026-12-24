// 遷移図 = 画面と、画面のあいだの手（移動・操作）。読み書き・検査・行き方・テストへの展開を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Project,
  checkModel,
  listScreens,
  loadModel,
  planTest,
  probeUnits,
  projectLocalDir,
  routeTo,
  writeScreen,
  writeTestGraph,
} from '../dist/index.js';

const goto = (path) => ({ action: 'goto', path, describe: `${path} を開く` });
const click = (name) => ({ action: 'click', role: 'link', name, describe: `「${name}」を押す` });

/**
 * トップ → チャット一覧（誰でも）、トップ → 全てのチャット（誰でも）、トップ → 管理画面（admin だけ）。
 * 一覧の操作: チャットを作る（一覧に戻る）・全てのチャットにする（全てのチャットへ）。全てのチャットの操作: ピン留め
 */
function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-model-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [{ id: 'admin', label: '管理者' }, { id: 'member', label: '一般' }] });
  writeScreen(p, {
    id: 's-top',
    title: 'トップ',
    path: '/',
    start: true,
    hands: [
      { id: 'h-to-list', kind: 'move', title: 'チャット一覧へ', to: 's-list', steps: [click('チャット')] },
      { id: 'h-to-all', kind: 'move', title: '全てのチャットへ', to: 's-all', steps: [click('全てのチャット')] },
      { id: 'h-to-admin', kind: 'move', title: '管理画面へ', to: 's-admin', accounts: ['admin'], steps: [click('管理画面')] },
    ],
  });
  writeScreen(p, {
    id: 's-list',
    title: 'チャット一覧',
    path: '/chats',
    hands: [
      {
        id: 'h-create',
        kind: 'op',
        title: 'チャットを作る',
        to: 's-list',
        steps: [{ action: 'fill', role: 'textbox', name: 'メッセージ', value: '{{chat}}', describe: '「{{chat}}」と入れる' }, { action: 'click', role: 'button', name: '送信', describe: '送信する' }],
        makes: { chat: 'echo-test-{{token}}-chat' },
        cleanup: [{ action: 'click', role: 'button', name: '{{chat}} を削除', describe: '消す' }],
      },
      { id: 'h-filter', kind: 'op', title: '全てのチャットにする', to: 's-all', steps: [{ action: 'click', role: 'button', name: '全て', describe: '全てにする' }] },
    ],
  });
  writeScreen(p, {
    id: 's-all',
    title: '全てのチャット',
    path: '/chats?all=1',
    hands: [{ id: 'h-pin', kind: 'op', title: 'ピン留めする', to: 's-all', steps: [{ action: 'click', role: 'button', name: 'ピン', describe: 'ピン留め' }] }],
  });
  writeScreen(p, { id: 's-admin', title: '管理画面', path: '/admin', accounts: ['admin'], hands: [] });
  return p;
}

const actions = (flat) => flat.map((f) => `${f.step.action}:${f.step.name ?? f.step.path ?? ''}`);

test('画面ごとのファイルを読み書きし、整った遷移図は問題が無い', () => {
  const p = makeProject();
  assert.equal(listScreens(p).length, 4);
  const { model, problems } = loadModel(p);
  assert.deepEqual(problems, []);
  assert.equal(model.screens.find((s) => s.id === 's-list').hands.length, 2);
});

test('開始画面が 1 つでない・行き先が無い・id の重なり・知らないアカウント・移動に後始末を問題にする', () => {
  const p = makeProject();
  const { model } = loadModel(p);
  const broken = {
    screens: [
      ...model.screens.map((s) => (s.id === 's-list' ? { ...s, start: true, hands: [...s.hands, { id: 'h-pin', kind: 'op', title: '重なり', to: 's-nowhere', steps: [goto('/')] }] } : s)),
      { id: 's-x', title: 'x', path: '/x', accounts: ['ghost'], hands: [] },
    ],
  };
  const problems = checkModel(broken, new Set(['default', 'admin', 'member']));
  const has = (t) => problems.some((x) => x.includes(t));
  assert.ok(has('開始画面'), problems.join('\n'));
  assert.ok(has('「s-nowhere」がありません'));
  assert.ok(has('h-pin: id が重なっています'));
  assert.ok(has('「ghost」'));
  assert.throws(() => writeScreen(p, { id: 's-y', title: 'y', path: '/y', hands: [{ id: 'h-y', kind: 'move', title: 'y', to: 's-top', steps: [goto('/')], cleanup: [goto('/')] }] }), /操作だけが持つ/);
});

test('行き方: 開始画面から最短。同じ画面なら空。通れないアカウントは届かない', () => {
  const { model } = loadModel(makeProject());
  assert.deepEqual(actions(routeTo(model, undefined, 's-list', 'member')), ['goto:/', 'click:チャット']);
  assert.deepEqual(routeTo(model, 's-list', 's-list', 'member'), []);
  assert.deepEqual(actions(routeTo(model, undefined, 's-admin', 'admin')), ['goto:/', 'click:管理画面']);
  assert.equal(routeTo(model, undefined, 's-admin', 'member'), null);
  // いまの画面から届かなければ（一覧からトップへの移動は無い）開始画面から
  assert.deepEqual(actions(routeTo(model, 's-list', 's-admin', 'admin')), ['goto:/', 'click:管理画面']);
});

test('古い印の移動は通らない', () => {
  const p = makeProject();
  const { model } = loadModel(p);
  const top = model.screens.find((s) => s.id === 's-top');
  const stale = { screens: model.screens.map((s) => (s === top ? { ...s, hands: s.hands.map((h) => (h.id === 'h-to-admin' ? { ...h, stale: true } : h)) } : s)) };
  assert.equal(routeTo(stale, undefined, 's-admin', 'admin'), null);
});

function chatTest(p) {
  writeTestGraph(p, {
    id: 'pin',
    title: '全てのチャットでピン留めできる',
    purpose: '一般が作ったチャットを、管理者が全てのチャットでピン留めできる',
    features: ['チャットの作成', 'ピン留め'],
    nodes: [
      { id: 'b1', use: 'h-create', as: 'member' },
      { id: 'c1', after: ['b1'], check: { confirms: 'チャットの作成', causedBy: 'b1', steps: [{ action: 'expectVisible', text: '{{chat}}', describe: '出る' }] } },
      { id: 'a1', after: ['c1'], use: 'h-filter', as: 'admin' },
      { id: 'a2', after: ['a1'], use: 'h-pin' },
      { id: 'c2', after: ['a2'], check: { confirms: 'ピン留め', causedBy: 'a2', steps: [{ action: 'expectVisible', text: '{{chat}}（ピン）', describe: 'ピンが付く' }] } },
    ],
  });
}

test('テストの use が遷移図の手なら、その画面までの行き方を前に入れる。同じ画面の続きには入れない', () => {
  const p = makeProject();
  chatTest(p);
  const { plan, problems } = planTest(p, 'pin');
  assert.deepEqual(problems, []);
  const u = Object.fromEntries(plan.units.map((x) => [x.key, x]));
  // member は開いていないので開始画面から一覧へ
  assert.deepEqual(actions(u.b1.steps), ['goto:/', 'click:チャット', 'fill:メッセージ', 'click:送信']);
  assert.equal(u.b1.route, 2);
  assert.equal(u.b1.makes.chat, 'echo-test-{{token}}-chat');
  assert.equal(u.b1.cleanup.length, 1);
  // admin も開始画面から一覧へ。全てのチャットにした後は、その画面のままピン留め（行き方なし）
  assert.deepEqual(actions(u.a1.steps), ['goto:/', 'click:チャット', 'click:全て']);
  assert.deepEqual(actions(u.a2.steps), ['click:ピン']);
  assert.equal(u.a2.account, 'admin');
});

test('画面を動かす確認の後は、開始画面から辿り直す', () => {
  const p = makeProject();
  chatTest(p);
  writeTestGraph(p, {
    id: 'move',
    title: '動かす確認',
    purpose: '確認が画面を動かしたら、次の操作は開始画面から',
    features: ['チャットの作成'],
    nodes: [
      { id: 'b1', use: 'h-create', as: 'member' },
      { id: 'c1', after: ['b1'], check: { confirms: 'チャットの作成', causedBy: 'b1', steps: [click('{{chat}}'), { action: 'expectVisible', text: '{{chat}}', describe: '開ける' }] } },
      { id: 'b2', after: ['c1'], use: 'h-create', makes: {} },
    ],
  });
  const { plan } = planTest(p, 'move');
  assert.deepEqual(actions(plan.units[2].steps).slice(0, 2), ['goto:/', 'click:チャット']);
});

test('行けない画面の手を使うと問題にする', () => {
  const p = makeProject();
  writeScreen(p, { id: 's-admin', title: '管理画面', path: '/admin', accounts: ['admin'], hands: [{ id: 'h-invite', kind: 'op', title: '招待する', steps: [{ action: 'click', role: 'button', name: '招待', describe: '招待' }] }] });
  writeTestGraph(p, {
    id: 'invite',
    title: '招待',
    purpose: '一般は管理画面に入れない',
    features: ['招待'],
    nodes: [
      { id: 'm1', use: 'h-invite', as: 'member' },
      { id: 'c1', after: ['m1'], check: { confirms: '招待', causedBy: 'm1', steps: [{ action: 'expectVisible', text: '招待した', describe: '出る' }] } },
    ],
  });
  const { problems } = planTest(p, 'invite');
  assert.ok(problems.some((x) => x.includes('m1') && x.includes('管理画面') && x.includes('移動が遷移図にありません')), problems.join('\n'));
});

test('効き目の流し直しで原因の操作を抜くと、後ろの行き方を求め直す', () => {
  const p = makeProject();
  chatTest(p);
  writeTestGraph(p, {
    id: 'pin',
    title: '全てのチャットでピン留めできる',
    purpose: 'x',
    features: ['ピン留め'],
    nodes: [
      { id: 'a1', use: 'h-filter', as: 'admin' },
      { id: 'a2', after: ['a1'], use: 'h-pin' },
      { id: 'c2', after: ['a2'], check: { confirms: 'ピン留め', causedBy: 'a1', steps: [{ action: 'expectVisible', text: 'ピン', describe: 'ピンが付く' }] } },
    ],
  });
  const { plan, problems } = planTest(p, 'pin');
  assert.deepEqual(problems, []);
  assert.deepEqual(actions(plan.units[1].steps), ['click:ピン']);
  // フィルターの操作を抜くと、ピン留めは開始画面から全てのチャットへ移動してから
  const probe = probeUnits(plan, 'c2');
  assert.deepEqual(probe.map((u) => u.key), ['a2', 'c2']);
  assert.deepEqual(actions(probe[0].steps), ['goto:/', 'click:全てのチャット', 'click:ピン']);
});

test('手の読み書き: 足す（id の重なりは断る）・書き換える・消す。種類は変えない移動か操作か', async () => {
  const { addHand, updateHand, removeHand, handKindOf, findHand } = await import('../dist/index.js');
  const p = makeProject();
  const hand = { id: 'h-new', kind: 'op', title: '項目を消す', steps: [{ action: 'click', role: 'button', name: '削除', describe: '消す' }] };
  addHand(p, 's-all', hand);
  assert.equal(findHand(loadModel(p).model, 'h-new').screen.id, 's-all');
  assert.throws(() => addHand(p, 's-all', hand), /既に遷移図にあります/);
  assert.throws(() => addHand(p, 's-none', { ...hand, id: 'h-x' }), /画面「s-none」が遷移図にありません/);
  const r = updateHand(p, 'h-new', { title: '項目を消す（確認つき）', steps: [...hand.steps, { action: 'click', role: 'button', name: 'OK', describe: '確認' }] });
  assert.equal(r.hand.steps.length, 2);
  assert.equal(findHand(loadModel(p).model, 'h-new').hand.title, '項目を消す（確認つき）');
  assert.throws(() => updateHand(p, 'h-none', { title: 'x' }), /手「h-none」が遷移図にありません/);
  assert.equal(removeHand(p, 'h-new').hand.id, 'h-new');
  assert.equal(removeHand(p, 'h-new'), undefined);
  assert.equal(findHand(loadModel(p).model, 'h-new'), undefined);
  // 種類
  const go = [click('一覧')];
  assert.equal(handKindOf({ steps: go, from: 's-top', to: 's-list' }), 'move');
  assert.equal(handKindOf({ steps: go, from: 's-top', to: 's-top' }), 'op', '同じ画面に戻る');
  assert.equal(handKindOf({ steps: go, from: 's-top' }), 'op', '行き先が分からない');
  assert.equal(handKindOf({ steps: [{ action: 'fill', role: 'textbox', name: '名前', value: 'x', describe: '入れる' }], from: 's-top', to: 's-list' }), 'op', '入力がある');
  assert.equal(handKindOf({ steps: go, from: 's-top', to: 's-list', cleanup: [go[0]] }), 'op', '後始末がある');
  assert.equal(handKindOf({ steps: go, from: 's-top', to: 's-list', makes: { a: 'b' } }), 'op', '作る値がある');
});

test('planHand: 遷移図の操作 1 件を、行き方・後始末つきの節 1 つのテストとして展開する（id は手の id）', async () => {
  const { planHand } = await import('../dist/index.js');
  const p = makeProject();
  const { plan, problems } = planHand(p, 'h-create');
  assert.deepEqual(problems, []);
  assert.equal(plan.id, 'h-create');
  assert.equal(plan.title, 'チャットを作る');
  assert.equal(plan.units.length, 1);
  const u = plan.units[0];
  assert.equal(u.kind, 'op');
  assert.equal(u.route, 2, '開始画面を開く + チャット一覧へ');
  assert.equal(u.steps.length, 2 + 2);
  assert.equal(u.cleanup.length, 1);
  assert.deepEqual(u.makes, { chat: 'echo-test-{{token}}-chat' });
  assert.equal(planHand(p, 'h-none').plan, null);
  assert.match(planHand(p, 'h-none').problems[0], /遷移図にありません/);
});

test('遷移図の読み直し: 書いて 2 秒たった画面は覚えから返し、渡した画面の書き換え・外からの編集・手元の気づきの増減・壊れたファイルを取り違えない', (t) => {
  const p = makeProject();
  const file = path.join(p.root, 'model', 'screens', 's-top.yaml');
  const reads = () => readFileSync.mock.calls.filter((c) => String(c.arguments[0]).endsWith('.yaml') && String(c.arguments[0]).includes(`${path.sep}screens${path.sep}`)).length;
  const readFileSync = t.mock.method(fs, 'readFileSync');
  const top = () => loadModel(p).model.screens.find((s) => s.id === 's-top');
  // 書いた直後は覚えを使わない（時刻の刻みが粗い置き場で同じ大きさの書き換えを見逃さない）
  top();
  const fresh = reads();
  top();
  assert.equal(reads(), fresh * 2, '2 秒以内は毎回読む');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10_000 });
  top(); // ここで覚える
  const before = reads();
  const first = top();
  assert.equal(reads(), before, '2 秒たてば読み直さない');
  first.title = '書き換えた';
  first.hands.pop();
  const again = top();
  assert.equal(again.title, 'トップ');
  assert.equal(again.hands.length, 3);
  // 手元の気づき（共有のファイルは変わらない）は覚えていても毎回重ねる
  const local = path.join(projectLocalDir(p.root, 'security'), 's-top.json');
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, JSON.stringify({ 's-top': [{ id: 'i-1', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' }, at: '2026-11-04' }] }));
  assert.deepEqual(top().insights?.map((i) => i.id), ['i-1']);
  assert.equal(reads(), before, '共有のファイルは読み直さない');
  fs.rmSync(local);
  assert.equal(top().insights, undefined);
  // 外のエディタ・git が同じ大きさで書き換えた
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('トップ', 'ホーム'));
  t.mock.timers.setTime(Date.now() + 10_000);
  assert.equal(top().title, 'ホーム');
  // echo が書いた
  writeScreen(p, { ...again, title: '入口' });
  assert.equal(top().title, '入口');
  fs.writeFileSync(file, 'id: [壊れた');
  t.mock.timers.setTime(Date.now() + 10_000);
  assert.ok(listScreens(p).some((e) => !e.ok && e.file === 's-top.yaml'));
});
