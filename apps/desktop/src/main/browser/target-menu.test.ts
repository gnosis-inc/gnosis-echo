// `npm test -w @gnosis-echo/desktop`。＋ タブ・テスト先のメニューでテスト先を選ぶ行（#1265）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserRows, newTabRows, switchTargetRows, targetContextRows } from './target-menu.ts';

const a = { path: '/t/a', name: 'A のサービス', current: true };
const b = { path: '/t/b', name: 'B のサービス', current: false };
const c = { path: '/t/c', name: 'C のサービス', current: false };
const labels = (rows: ReturnType<typeof newTabRows>) => rows.map((r) => ('separator' in r ? '---' : r.label));

test('テスト先を切り替える: いま開いているテスト先のメニューにだけ、ほかのテスト先へタブを増やさず移る行', () => {
  assert.deepEqual(switchTargetRows([a, b, c], true), [
    { label: 'B のサービス', action: { type: 'open-recent', dir: '/t/b' } },
    { label: 'C のサービス', action: { type: 'open-recent', dir: '/t/c' } },
  ]);
  assert.deepEqual(switchTargetRows([a, b], false), []);
  assert.deepEqual(switchTargetRows([a], true), []);
});

test('テスト先の右クリック: 新しいタブ・設定・リポジトリ・既定のブラウザで開く・テスト先を切り替える・一覧から外す だけで、ブランチを選ぶ行は無い', () => {
  const ctx = (rows: ReturnType<typeof targetContextRows>) => rows.map((r) => ('separator' in r ? '---' : r.label));
  const current = targetContextRows('/t/a', { isCurrent: true, baseUrl: 'https://example.test', tree: [a, b] });
  assert.deepEqual(ctx(current), ['新しいタブ', '---', '設定…', 'リポジトリを付け替える…', '---', '既定のブラウザで開く', '---', 'テスト先を切り替える', '---', '一覧から外す']);
  const other = targetContextRows('/t/b', { isCurrent: false, baseUrl: '', tree: [a, b], noRepo: true });
  assert.deepEqual(ctx(other), ['新しいタブ', '---', '開いて設定…', 'リポジトリを紐付ける…', '---', '一覧から外す']);
  for (const r of [...current, ...other]) assert.ok('separator' in r || !/ブランチ/.test(r.label), 'echo はブランチを切り替えない（追うブランチ 1 本）');
});

test('テスト先の ⋯: 新しいタブは、いま開いているテスト先ならその場で 1 枚、ほかのテスト先は切り替えて 1 枚（#1412）', () => {
  assert.deepEqual(targetContextRows('/t/a', { isCurrent: true, baseUrl: '', tree: [a, b] })[0], { label: '新しいタブ', newTab: true });
  assert.deepEqual(targetContextRows('/t/b', { isCurrent: false, baseUrl: '', tree: [a, b] })[0], { label: '新しいタブ', action: { type: 'open-target-tab', dir: '/t/b' } });
});

test('テスト先の ⋯: リポジトリの行は、まだ無ければ紐付け・あれば付け替えで、どちらもそのテスト先の紐付けの画面へ', () => {
  const repoRow = (noRepo: boolean) => targetContextRows('/t/b', { isCurrent: false, baseUrl: '', tree: [a, b], noRepo }).find((r) => 'action' in r && r.action.type === 'attach-repo');
  assert.deepEqual(repoRow(true), { label: 'リポジトリを紐付ける…', action: { type: 'attach-repo', dir: '/t/b' } });
  assert.deepEqual(repoRow(false), { label: 'リポジトリを付け替える…', action: { type: 'attach-repo', dir: '/t/b' } });
});

test('テスト先の ⋯: アプリのテスト先（タブを持たない）には新しいタブを出さない', () => {
  const rows = targetContextRows('/t/a', { isCurrent: true, baseUrl: '', tree: [a], app: true });
  assert.ok(rows.every((r) => 'separator' in r || r.label !== '新しいタブ'));
});

const accounts = [
  { id: 'admin', label: '管理者', saved: true },
  { id: 'member', label: 'メンバー', saved: false },
  { id: 'default', label: '既定（アカウント未指定）', saved: false, implicit: true },
];
const deviceLabel = (d: string) => (d === 'pc' ? 'PC' : 'スマホ');
const names = (groups: ReturnType<typeof browserRows>) => groups.map((g) => g.map((r) => r.label));

test('ブラウザを選ぶ: 新しいブラウザ・開いているもの・まだ開いていないアカウントと残したブラウザ（#1540）', () => {
  const groups = browserRows({
    accounts, devices: ['pc'], device: 'pc', deviceLabel,
    open: [{ account: 'admin', device: 'pc' }, { account: '', device: 'pc', fresh: 2 }],
    kept: [{ fresh: 2, device: 'pc' }, { fresh: 3, device: 'pc' }],
  });
  assert.deepEqual(names(groups), [
    ['新しいブラウザ'],
    ['管理者のブラウザ', 'ブラウザ 2'],
    ['メンバーのブラウザ（未ログイン）', '既定（アカウント未指定）のブラウザ', 'ブラウザ 3'],
  ]);
  assert.deepEqual(groups[0]![0]!.browser, { account: '', device: 'pc', isNew: true });
  assert.deepEqual(groups[2]!.at(-1)!.browser, { account: '', device: 'pc', fresh: 3 });
});

test('ブラウザを選ぶ: 端末が複数なら新しいブラウザは端末ごと。別の端末で開いているだけのアカウントは残す', () => {
  const groups = browserRows({ accounts: accounts.slice(0, 1), devices: ['pc', 'iphone'], device: 'pc', deviceLabel, open: [{ account: 'admin', device: 'iphone' }], kept: [] });
  assert.deepEqual(names(groups), [['新しいブラウザ（PC）', '新しいブラウザ（スマホ）'], ['管理者のブラウザ・スマホ'], ['管理者のブラウザ']]);
});

test('ブラウザを選ぶ: 共通のブラウザは同じ id・端末のアカウントを隠さない', () => {
  const groups = browserRows({ accounts: [{ id: 'common', label: '共用', saved: true }], devices: ['pc'], device: 'pc', deviceLabel, open: [{ account: 'common', device: 'pc', common: true }], kept: [] });
  assert.deepEqual(names(groups), [['新しいブラウザ'], ['共通のブラウザ'], ['共用のブラウザ']]);
});

test('まとまりの ＋ タブ: そのテスト先のブラウザを 1 回で選べる。開いていない共通のブラウザと新しいテスト先もここから（#1540）', () => {
  const groups = browserRows({ accounts: accounts.slice(0, 1), devices: ['pc'], device: 'pc', deviceLabel, open: [], kept: [] });
  const common = { account: 'common', device: 'pc', common: true };
  const rows = newTabRows('/t/b', groups, common);
  assert.deepEqual(labels(rows), ['新しいブラウザ', '---', '管理者のブラウザ', '---', '共通のブラウザ', '新しいテスト先…']);
  assert.deepEqual(rows[0], { label: '新しいブラウザ', action: { type: 'open-target-tab', dir: '/t/b', browser: { account: '', device: 'pc', isNew: true } } });
  assert.deepEqual(rows[2], { label: '管理者のブラウザ', action: { type: 'open-target-tab', dir: '/t/b', browser: { account: 'admin', device: 'pc' } } });
  assert.deepEqual(rows[4], { label: '共通のブラウザ', action: { type: 'open-target-tab', dir: '/t/b', browser: common } });
  assert.deepEqual(labels(newTabRows('/t/b', groups, null)), ['新しいブラウザ', '---', '管理者のブラウザ', '---', '新しいテスト先…']);
  assert.deepEqual(newTabRows('/t/b', [], common), [], '選べるブラウザが無ければ一覧を出さずに開く');
});

test('テスト先の ⋯: ほかのテスト先もブラウザを選んで開ける', () => {
  const groups = browserRows({ accounts: accounts.slice(0, 1), devices: ['pc'], device: 'pc', deviceLabel, open: [], kept: [] });
  for (const isCurrent of [true, false]) {
    const menu = targetContextRows('/t/b', { isCurrent, baseUrl: '', tree: [b], browsers: groups });
    assert.deepEqual(menu.slice(1, 3).map((r) => ('separator' in r ? '---' : r.label)), ['ブラウザを選んで新しいタブ', '---']);
  }
  assert.ok(!targetContextRows('/t/b', { isCurrent: true, baseUrl: '', tree: [b], app: true, browsers: groups }).some((r) => 'submenu' in r && r.label === 'ブラウザを選んで新しいタブ'));
});
