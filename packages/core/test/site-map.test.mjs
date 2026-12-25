// 地図（探検の結果）を AI に見せる文と、指紋・安全判定のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprintSource, isUnsafeControl, similarScreens, siteMapSummary, siteMapToText } from '../dist/index.js';

const control = (over) => ({ role: 'button', name: '', selector: 'button:nth-of-type(1)', ...over });
const state = (over) => ({
  id: 'x',
  url: 'https://example.test/',
  path: '/',
  title: 'トップ',
  depth: 0,
  fingerprint: 'x',
  ariaExcerpt: '',
  controls: [],
  via: [],
  storage: { cookies: [], localStorage: {}, sessionStorage: {} },
  ...over,
});

test('isUnsafeControl: 変更を起こしうる語を持つ要素は押さない', () => {
  assert.equal(isUnsafeControl(control({ name: '削除' })), true);
  assert.equal(isUnsafeControl(control({ name: 'Sign out' })), true);
  assert.equal(isUnsafeControl(control({ name: 'データ一覧' })), false);
  assert.equal(isUnsafeControl(control({ name: '' })), false, '名前の無いアイコンボタンは押してみる');
  assert.equal(isUnsafeControl(control({ name: 'ルートに追加', opens: true })), false, 'メニューを開くだけなら押して中を見る');
});

test('fingerprintSource: 役割と名前の行だけ・数字を潰す・順序に依らない', () => {
  const a = fingerprintSource('/a', '- heading "件数 12"\n- button "歯車"\n- text: いまは 10:32');
  const b = fingerprintSource('/a', '- button "歯車"\n- heading "件数 7"\n- text: いまは 11:00');
  assert.equal(a, b);
  assert.notEqual(a, fingerprintSource('/b', '- button "歯車"\n- heading "件数 7"'));
  assert.notEqual(a, fingerprintSource('/a', '- button "歯車"\n- heading "件数 7"\n- menuitem "管理画面"'));
});

test('siteMapToText: 開始画面・行き方・要素（名前なしは selector）・遷移が入る。空なら空', () => {
  const s0 = state({ id: 's0', controls: [control({ name: '', selector: 'header > button:nth-of-type(2)', opens: true }), control({ role: 'link', name: 'データ一覧', href: '/data' })] });
  const s1 = state({ id: 's1', depth: 1, title: 'トップ', path: '/', via: [{ fromId: 's0', control: s0.controls[0] }], controls: [control({ role: 'menuitem', name: '管理画面' })] });
  const s2 = state({ id: 's2', depth: 1, title: 'データ', path: '/data', url: 'https://example.test/data' });
  const map = {
    version: 1,
    baseUrl: 'https://example.test/',
    accountId: 'default',
    exploredAt: '2026-10-08T00:00:00Z',
    durationMs: 1000,
    partial: false,
    maxDepth: 2,
    states: [s0, s1, s2],
    edges: [
      { from: 's0', to: 's1', control: s0.controls[0] },
      { from: 's0', to: 's2', control: s0.controls[1] },
    ],
    skipped: [],
  };
  const text = siteMapToText(map);
  assert.match(text, /S1「トップ」 \/\n行き方: 開始画面/);
  assert.match(text, /button（名前なし）selector=header > button:nth-of-type\(2\)（開く） → S2/);
  assert.match(text, /## S2「トップ」 \/\n行き方: S1 の button（名前なし）selector=header > button:nth-of-type\(2\)（開く） を押す/);
  assert.match(text, /link「データ一覧」 → S3/);
  assert.match(text, /要素: menuitem「管理画面」/);
  assert.match(text, /## S3「データ」 \/data\n行き方: URL を直接開く/);
  assert.equal(siteMapToText({ ...map, states: [], edges: [] }), '');
  const short = siteMapToText(map, 300);
  assert.match(short, /省略/);
  assert.deepEqual(siteMapSummary(map), { exploredAt: '2026-10-08T00:00:00Z', durationMs: 1000, partial: false, states: 3, edges: 2, skipped: 0, accountId: 'default' });
});

test('similarScreens: 選んだ名前が少し違うだけの同じ画面は同じとみなす。パスや中身が違えば別', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `- button "共通${String.fromCharCode(0x3042 + i)}"`).join('\n');
  const a = fingerprintSource('/', `${lines}\n- button "sample-user menu-on tenant-a admin"`);
  const b = fingerprintSource('/', `${lines}\n- button "sample-user menu-off"`);
  assert.equal(similarScreens({ path: '/', source: a }, { path: '/', source: b }), true);
  assert.equal(similarScreens({ path: '/', source: a }, { path: '/admin', source: b }), false);
  const c = fingerprintSource('/', '- button "全然違う"\n- tab "別"');
  assert.equal(similarScreens({ path: '/', source: a }, { path: '/', source: c }), false);
  const withMenu = fingerprintSource('/', `${lines}\n- button "sample-user menu-off"\n- menu\n- menuitem "管理者画面を開く"`);
  assert.equal(similarScreens({ path: '/', source: b }, { path: '/', source: withMenu }), false, 'メニューが開いた状態は別');
});
