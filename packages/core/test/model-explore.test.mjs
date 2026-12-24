// 探検の結果を遷移図（画面と手）と手元の情報に書き込むところ、仕事が見つけた画面の追加、AI に見せる文を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  addJobScreen,
  applyExploration,
  emptyModelLocal,
  ensureLocalIgnored,
  fingerprintSource,
  findScreens,
  matchScreen,
  modelIndex,
  modelLocalDir,
  modelToText,
  readModelLocal,
  readShot,
  routeTo,
  screenDetail,
  screenFingerprint,
  writeModelLocal,
  writeShot,
} from '../dist/index.js';

const ctrl = (over) => ({ role: 'link', name: '', selector: 'a:nth-of-type(1)', ...over });
const aria = (lines) => lines.map((l) => `- ${l}`).join('\n');
const state = (id, path, lines, over = {}) => {
  const a = aria(lines);
  const signature = fingerprintSource(path, a);
  return {
    id,
    url: `https://example.test${path}`,
    path,
    title: over.title ?? path,
    depth: over.depth ?? 0,
    fingerprint: screenFingerprint(signature),
    signature,
    ariaExcerpt: a,
    shot: over.shot,
    controls: over.controls ?? [],
    via: over.via ?? [],
    storage: { cookies: [{ name: 'sid', value: 'x', domain: 'example.test', path: '/', expires: -1, httpOnly: true, secure: true }], localStorage: {}, sessionStorage: {} },
  };
};

/** トップ → 一覧（リンク）、トップ → 歯車のメニュー（名前なしボタン）、メニュー → 設定 */
function exploration(over = {}) {
  const toList = ctrl({ name: '一覧', href: '/list', box: { x: 1, y: 2, w: 3, h: 4 } });
  const gear = ctrl({ role: 'button', name: '', selector: 'header > button:nth-of-type(2)', opens: true });
  const toSettings = ctrl({ role: 'menuitem', name: '設定' });
  const top = state('top', '/', ['heading "ようこそ"', 'link "一覧"', 'button "歯車"'], { title: 'トップ', controls: [toList, gear], shot: Buffer.from('jpg').toString('base64') });
  const list = state('list', '/list', ['heading "一覧"', 'link "トップ"', 'button "作成"'], { title: '一覧', depth: 1, via: [{ fromId: 'top', control: toList }] });
  const menu = state('menu', '/', ['heading "ようこそ"', 'link "一覧"', 'button "歯車"', 'menu', 'menuitem "設定"'], {
    title: '「歯車」を押したメニュー',
    depth: 1,
    via: [{ fromId: 'top', control: gear }],
    controls: [toSettings],
  });
  const settings = state('settings', '/settings', ['heading "設定"'], { title: '設定', depth: 2, via: [...menu.via, { fromId: 'menu', control: toSettings }] });
  return {
    states: [top, list, menu, settings],
    edges: [
      { from: 'top', to: 'list', control: toList },
      { from: 'top', to: 'menu', control: gear },
      { from: 'menu', to: 'settings', control: toSettings },
    ],
    skipped: [{ stateId: 'list', control: ctrl({ role: 'button', name: '作成' }), reason: '変更を起こしうる操作' }],
    expanded: [
      { stateId: 'top', complete: true },
      { stateId: 'list', complete: true },
      { stateId: 'menu', complete: true },
    ],
    exploredAt: '2026-10-20T00:00:00.000Z',
    durationMs: 1000,
    partial: false,
    full: true,
    ...over,
  };
}

const ids = () => {
  let n = 0;
  return (kind) => `${kind === 'screen' ? 's' : 'h'}-${String(++n).padStart(4, '0')}`;
};

test('applyExploration: 空の遷移図に画面と移動を足す。開始画面・種類・写し・深さ・アカウント', () => {
  const model = { screens: [] };
  const local = emptyModelLocal('admin');
  const r = applyExploration(model, local, exploration(), 'admin', { newId: ids(), now: '2026-10-20T01:00:00.000Z' });
  assert.equal(model.screens.length, 4);
  const top = model.screens.find((s) => s.start);
  assert.equal(top.title, 'トップ');
  assert.deepEqual(top.accounts, ['admin']);
  assert.equal(top.origin.by, 'explore');
  assert.equal(top.hands.length, 2);
  const toList = top.hands.find((h) => h.title === '「一覧」を押す');
  assert.equal(toList.kind, 'move');
  assert.deepEqual(toList.steps, [{ action: 'click', describe: '「一覧」を押す', role: 'link', name: '一覧', exact: true }]);
  const gear = top.hands.find((h) => h.title === '名前の無いボタンを押す');
  assert.deepEqual(gear.steps, [{ action: 'click', describe: '名前の無いボタンを押す', selector: 'header > button:nth-of-type(2)' }]);
  const menu = model.screens.find((s) => s.id === gear.to);
  assert.equal(menu.kind, 'menu');
  assert.equal(menu.hands[0].to, model.screens.find((s) => s.title === '設定').id);
  assert.equal(local.screens[top.id].depth, 0);
  assert.equal(local.screens[menu.id].depth, 1);
  assert.equal(local.screens[top.id].storage.cookies[0].name, 'sid');
  assert.equal(local.hands[toList.id].box.w, 3);
  assert.equal(local.explored.at, '2026-10-20T00:00:00.000Z');
  assert.equal(local.skipped.length, 1);
  assert.equal(Object.keys(r.shots).length, 1, '写しは写しを持つ画面だけ');
  assert.equal(r.added.length, 4);
  assert.equal(r.staled.length, 0);
  // 既定アカウントで探検すると「全員」のまま
  const m2 = { screens: [] };
  applyExploration(m2, emptyModelLocal('default'), exploration(), 'default', { newId: ids() });
  assert.equal(m2.screens[0].accounts, undefined);
});

test('applyExploration: 2 回目は同じ画面に畳み、手の id は変わらない。通らなかった移動に古い印、また通れば消える', () => {
  const model = { screens: [] };
  const local = emptyModelLocal('admin');
  const gen = ids();
  applyExploration(model, local, exploration(), 'admin', { newId: gen });
  const before = JSON.parse(JSON.stringify(model));
  // 「一覧」へのリンクが無くなった探検
  const x = exploration();
  x.edges = x.edges.filter((e) => e.to !== 'list');
  x.states = x.states.filter((s) => s.id !== 'list');
  const r = applyExploration(model, local, x, 'admin', { newId: gen });
  assert.equal(model.screens.length, 4, '画面は増えない（一覧は残る）');
  const top = model.screens.find((s) => s.start);
  assert.equal(top.id, before.screens.find((s) => s.start).id);
  const toList = top.hands.find((h) => h.title === '「一覧」を押す');
  assert.equal(toList.stale, true);
  assert.equal(r.staled.length, 1);
  assert.equal(top.hands.find((h) => h.title === '名前の無いボタンを押す').stale, undefined);
  assert.equal(r.added.length, 0);
  // 別のアカウントで探検しても、admin の手には触らない
  const r2 = applyExploration(model, emptyModelLocal('member'), x, 'member', { newId: gen });
  assert.equal(r2.staled.length, 0);
  assert.deepEqual(top.accounts, ['admin', 'member']);
  // 押し尽くせなかった（上限）画面では印を付けない
  const x3 = exploration();
  x3.edges = x3.edges.filter((e) => e.to !== 'list');
  x3.states = x3.states.filter((s) => s.id !== 'list');
  x3.expanded = [{ stateId: 'top', complete: false }];
  delete toList.stale;
  applyExploration(model, local, x3, 'admin', { newId: gen });
  assert.equal(toList.stale, undefined);
  // また通れば印は消える
  toList.stale = true;
  applyExploration(model, local, exploration(), 'admin', { newId: gen });
  assert.equal(toList.stale, undefined);
  assert.equal(top.hands.length, 2, '手も増えない');
});

test('applyExploration: ほぼ同じ画面（件数や選択中の名前が違うだけ）は 1 つに畳む。開始画面の見た目が変わっても開始画面は 1 つ', () => {
  const model = { screens: [] };
  const local = emptyModelLocal('admin');
  const gen = ids();
  applyExploration(model, local, exploration(), 'admin', { newId: gen });
  const x = exploration();
  // 一覧の見出しの数字が変わり、行が 1 つ増えた（85% 以上重なる）
  const lines = ['heading "一覧"', 'link "トップ"', 'button "作成"', 'link "項目 12"', 'link "項目 13"', 'link "項目 14"', 'link "項目 15"', 'link "項目 16"', 'link "項目 17"', 'link "項目 18"'];
  const base = state('list', '/list', lines, { title: '一覧', depth: 1, via: x.states[1].via });
  const listNow = state('list2', '/list', [...lines, 'link "項目 19"'], { title: '一覧', depth: 1, via: x.states[1].via });
  // まず base を入れておく
  x.states[1] = base;
  applyExploration(model, local, x, 'admin', { newId: gen });
  const n = model.screens.length;
  x.states[1] = listNow;
  x.edges[0] = { ...x.edges[0], to: 'list2' };
  applyExploration(model, local, x, 'admin', { newId: gen });
  assert.equal(model.screens.length, n, '似た画面は増えない');
  // 開始画面の見た目が変わった探検
  const y = exploration();
  y.states[0] = state('top', '/', ['heading "ようこそ v2"', 'link "一覧"', 'button "歯車"', 'link "お知らせ"'], { title: 'トップ', controls: y.states[0].controls });
  applyExploration(model, local, y, 'admin', { newId: gen });
  assert.equal(model.screens.filter((s) => s.start).length, 1);
  assert.match(model.screens.find((s) => s.start).signature, /ようこそ v#/);
});

test('addJobScreen / matchScreen: 仕事が見つけた画面を、来た画面からの手（入力を含めば操作）付きで足す', () => {
  const model = { screens: [] };
  const local = emptyModelLocal('admin');
  const gen = ids();
  applyExploration(model, local, exploration(), 'admin', { newId: gen });
  const list = model.screens.find((s) => s.title === '一覧');
  const a = aria(['heading "新しい項目"', 'textbox "名前"', 'button "保存"']);
  assert.equal(matchScreen(model, '/list/new', a), null);
  const steps = [
    { action: 'click', role: 'button', name: '作成', describe: '「作成」を押す' },
    { action: 'fill', role: 'textbox', name: '名前', value: 'echo-test-abc-x', describe: '名前を入れる' },
  ];
  const r = addJobScreen(model, local, 'admin', { url: 'https://example.test/list/new', pathname: '/list/new', title: '新しい項目', aria: a, controls: [], from: { screenId: list.id, steps }, jobId: 'j1' }, { newId: gen });
  assert.equal(r.screen.origin.by, 'job');
  assert.equal(r.hand.kind, 'op', '入力を含むので操作');
  assert.equal(list.hands.at(-1).id, r.hand.id);
  assert.equal(local.screens[r.screen.id].depth, 2);
  assert.equal(matchScreen(model, '/list/new', a).id, r.screen.id);
  // 移動だけなら move。開始画面からの手は先頭の goto を落とす
  const b = aria(['heading "ヘルプ"']);
  const r2 = addJobScreen(
    model,
    local,
    'admin',
    { url: 'https://example.test/help', pathname: '/help', title: 'ヘルプ', aria: b, controls: [], from: { screenId: null, steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }, { action: 'click', role: 'link', name: 'ヘルプ', describe: 'ヘルプへ' }] }, jobId: 'j1' },
    { newId: gen },
  );
  assert.equal(r2.hand.kind, 'move');
  assert.equal(r2.hand.steps.length, 1);
  assert.equal(model.screens.find((s) => s.start).hands.at(-1).id, r2.hand.id);
  // 行き方: 移動だけでは届かない画面も、操作を通ればたどり着ける
  assert.equal(routeTo(model, undefined, r.screen.id, 'admin'), null);
  const viaOps = routeTo(model, undefined, r.screen.id, 'admin', { ops: true });
  assert.equal(viaOps.at(-1).step.action, 'fill');
});

test('modelToText / modelIndex / findScreens / screenDetail: 索引・行き方・操作・要素が読める', () => {
  const model = { screens: [] };
  const local = emptyModelLocal('admin');
  applyExploration(model, local, exploration(), 'admin', { newId: ids() });
  const list = model.screens.find((s) => s.title === '一覧');
  list.hands.push({ id: 'h-create', kind: 'op', title: '項目を作る', to: list.id, steps: [{ action: 'click', role: 'button', name: '作成', describe: '作成' }], makes: { item: 'echo-test-{{token}}-x' } });
  const text = modelToText(model, local, 'admin');
  assert.match(text, /## s-0001「トップ」 \//);
  assert.match(text, /行き方: 1\. 「トップ」を開く → 2\. 「一覧」を押す/);
  assert.match(text, /操作: h-create「項目を作る」/);
  assert.match(text, /要素: link「一覧」、button（名前なし）selector=header > button:nth-of-type\(2\)（開く）/);
  const index = modelIndex(model, local, 'admin');
  assert.match(index, /- s-0001 画面 深さ0 \/ 「トップ」/);
  assert.match(index, /メニュー 深さ1/);
  assert.match(index, /「一覧」 操作 1/);
  assert.match(findScreens(model, '設定', 'admin'), /「設定」 \/settings/);
  assert.match(findScreens(model, '項目', 'admin'), /操作 h-create「項目を作る」/);
  assert.match(findScreens(model, 'ないもの', 'admin'), /当たる画面は遷移図にありません/);
  const detail = screenDetail(model, local, list, 'admin');
  assert.match(detail, /## 行き方\n1\. 「トップ」を開く\n2\. 「一覧」を押す/);
  assert.match(detail, /## ここでできる操作（use に書ける id）\n- h-create「項目を作る」 → s-0002「一覧」/);
  assert.match(detail, /## ここへ来る\n- s-0001「トップ」の 「一覧」を押す/);
  assert.match(detail, /## 画面の読み取り（抜粋）\n- heading "一覧"/);
  // 別のアカウントには見えない画面は索引に出ない
  assert.equal(modelIndex(model, null, 'member').includes('トップ'), false);
});

test('model-local: 読み書き・写し・_local を .gitignore に足す', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-model-local-'));
  execFileSync('git', ['init', '-q', dir]);
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, '.gitignore'), 'runs/\n');
  const local = emptyModelLocal('admin');
  local.screens['s-1'] = { url: 'u', depth: 0, ariaExcerpt: '', storage: { cookies: [], localStorage: {}, sessionStorage: {} }, seenAt: 'now' };
  writeModelLocal(project, local);
  assert.equal(readModelLocal(project, 'admin').screens['s-1'].url, 'u');
  assert.equal(readModelLocal(project, 'member').screens['s-1'], undefined);
  assert.equal(modelLocalDir(project), path.join(project, '_local', 'model'));
  assert.equal(fs.readFileSync(path.join(project, '.gitignore'), 'utf8'), 'runs/\n# この PC だけの情報（画面の写し・クッキー・手元の note）。git に入れない\n_local/\n');
  ensureLocalIgnored(modelLocalDir(project));
  assert.equal(fs.readFileSync(path.join(project, '.gitignore'), 'utf8').split('_local/').length, 2, '2 回足さない');
  writeShot(project, 's-1', Buffer.from('jpg').toString('base64'));
  assert.equal(Buffer.from(readShot(project, 's-1'), 'base64').toString(), 'jpg');
  assert.equal(readShot(project, 's-2'), null);
  assert.throws(() => writeShot(project, '../x', ''), /id が不正/);
});
