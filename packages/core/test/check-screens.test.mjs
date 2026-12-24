// テスト ↔ 遷移図の画面。テストの route から通る画面を求める・人の確定（tests/<id>.yaml の screens）・AI の候補の置き場（_local）を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Project,
  checkLinkItems,
  itemsForScreen,
  loadModel,
  planTest,
  readTestGraph,
  screensOfItem,
  testRouteOnModel,
  testRouteScreens,
  writeScreen,
  writeTestGraph,
} from '../dist/index.js';

const click = (name) => ({ action: 'click', role: 'link', name, describe: `「${name}」を押す` });

/** トップ → 一覧（誰でも）→ 全て。一覧の操作「作る」、全ての操作「ピン留め」 */
function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-check-screens-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [{ id: 'admin', label: '管理者' }, { id: 'member', label: '一般' }] });
  writeScreen(p, {
    id: 's-top',
    title: 'トップ',
    path: '/',
    start: true,
    hands: [
      { id: 'h-to-list', kind: 'move', title: '一覧へ', to: 's-list', steps: [click('一覧')] },
      { id: 'h-to-admin', kind: 'move', title: '管理画面へ', to: 's-admin', accounts: ['admin'], steps: [click('管理画面')] },
    ],
  });
  writeScreen(p, {
    id: 's-list',
    title: 'チャット一覧',
    path: '/chats',
    hands: [
      { id: 'h-create', kind: 'op', title: 'チャットを作る', to: 's-list', steps: [{ action: 'click', role: 'button', name: '送信', describe: '送信する' }] },
      { id: 'h-filter', kind: 'op', title: '全てにする', to: 's-all', steps: [{ action: 'click', role: 'button', name: '全て', describe: '全てにする' }] },
    ],
  });
  writeScreen(p, { id: 's-all', title: '全てのチャット', path: '/chats?all=1', hands: [] });
  writeScreen(p, { id: 's-admin', title: '管理画面', path: '/admin', accounts: ['admin'], hands: [] });
  // 節のあるテスト（通る画面は route から）
  writeTestGraph(p, {
    id: 'create',
    title: 'チャットを作る',
    purpose: 'x',
    features: ['チャットの作成'],
    number: 1,
    nodes: [
      { id: 'b1', use: 'h-create', as: 'member' },
      { id: 'c1', after: ['b1'], check: { confirms: 'チャットの作成', causedBy: 'b1', steps: [{ action: 'expectVisible', text: 'x', describe: '出る' }] } },
    ],
  });
  writeTestGraph(p, {
    id: 'filter',
    title: '全てにする',
    purpose: 'x',
    features: ['フィルター'],
    nodes: [
      { id: 'a1', use: 'h-filter', as: 'admin' },
      { id: 'c1', after: ['a1'], check: { confirms: 'フィルター', causedBy: 'a1', steps: [{ action: 'expectVisible', text: 'x', describe: '出る' }] } },
    ],
  });
  return p;
}

test('テストの route: 行き方の画面と、使った手の出る画面・行き先が通る順に並ぶ', () => {
  const p = makeProject();
  const { model } = loadModel(p);
  const { plan } = planTest(p, 'filter');
  const route = testRouteOnModel(model, plan);
  assert.deepEqual(route.screens, ['s-top', 's-list', 's-all']);
  assert.deepEqual(route.hands, ['h-to-list', 'h-filter']);
  assert.deepEqual(route.failedScreens, []);
  // 落ちた節の画面
  const failed = testRouteOnModel(model, plan, { units: [{ key: plan.units[0].key, status: 'failed' }] });
  assert.deepEqual(failed.failedHands, ['h-filter']);
  assert.deepEqual(failed.failedScreens, ['s-all']);
  assert.equal(testRouteOnModel(model, null), undefined);
  const routes = testRouteScreens(p, model);
  assert.deepEqual([...routes.keys()], ['create', 'filter']);
  assert.deepEqual(routes.get('create'), ['s-top', 's-list']);
});

test('行の通る画面: テストの route から、手で書いた screens は human。画面から行も引ける', () => {
  const p = makeProject();
  const { model } = loadModel(p);
  const routes = testRouteScreens(p, model);
  const items = checkLinkItems(p);
  assert.deepEqual(
    items.map((i) => [i.id, i.number ?? null, i.tests, i.screens]),
    [
      ['create', '1', ['create'], []],
      ['filter', null, ['filter'], []],
    ],
  );
  assert.deepEqual(screensOfItem(items[0], routes), [
    { id: 's-top', by: 'route', tests: ['create'] },
    { id: 's-list', by: 'route', tests: ['create'] },
  ]);
  assert.deepEqual(screensOfItem({ id: 'y', content: '', screens: ['s-admin'] }, routes), [{ id: 's-admin', by: 'human', tests: [] }]);
  // 同じ画面を人も確定していれば human のまま、テストも並ぶ
  assert.deepEqual(screensOfItem({ id: 'x', content: '', tests: ['create', 'filter'], screens: ['s-list'] }, routes), [
    { id: 's-list', by: 'human', tests: ['create', 'filter'] },
    { id: 's-top', by: 'route', tests: ['create', 'filter'] },
    { id: 's-all', by: 'route', tests: ['filter'] },
  ]);
  assert.deepEqual(
    itemsForScreen(items, routes, 's-list').map((x) => [x.item.id, x.by, x.tests]),
    [['create', 'route', ['create']], ['filter', 'route', ['filter']]],
  );
});
