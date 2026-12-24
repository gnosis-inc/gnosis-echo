// `npm test -w @gnosis-echo/desktop`。履歴 → 遷移図の自動反映（溜め方と書く回数）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HistoryReflector } from './map-reflect.ts';

const base = { t: '2026-10-26T00:00:00.000Z', account: 'admin', device: 'pc' };
const click = (name: string) => ({ action: 'click' as const, describe: `「${name}」をクリックする`, role: 'link' as const, name });
const fill = (name: string, value: string) => ({ action: 'fill' as const, describe: `「${name}」に入力する`, role: 'textbox' as const, name, value });

function setup() {
  const model = { screens: [{ id: 's-top', title: 'トップ', path: '/', start: true, hands: [] }] };
  const writes: string[][] = [];
  const logs: string[] = [];
  const r = new HistoryReflector({ baseUrl: () => 'http://127.0.0.1:8765', model: () => model as never, write: (ss) => writes.push(ss.map((s) => s.id)), log: (m) => logs.push(m) });
  return { model, writes, logs, r };
}

test('開いた・URL を打った画面を足す。同じ画面は足さない。戻るは足さない', () => {
  const { model, writes, r } = setup();
  r.onEntry({ ...base, id: '1', kind: 'nav', how: 'open', url: 'http://127.0.0.1:8765/', title: 'ホーム' });
  assert.equal(writes.length, 0);
  r.onEntry({ ...base, id: '2', kind: 'nav', how: 'typed', url: 'http://127.0.0.1:8765/settings', title: '設定' });
  assert.equal(writes.length, 1);
  assert.equal(model.screens.length, 2);
  assert.equal(model.screens[1].title, '設定');
  r.onEntry({ ...base, id: '3', kind: 'nav', how: 'back', url: 'http://127.0.0.1:8765/', title: 'ホーム' });
  r.onEntry({ ...base, id: '4', kind: 'nav', how: 'typed', url: 'http://127.0.0.1:8765/settings/', title: '設定' });
  assert.equal(writes.length, 1);
});

test('画面でした手を溜め、移ったら出る手として足す（値は伏せる）', () => {
  const { model, writes, logs, r } = setup();
  r.onEntry({ ...base, id: '1', kind: 'nav', how: 'open', url: 'http://127.0.0.1:8765/', title: 'ホーム' });
  r.onEntry({ ...base, id: '2', kind: 'step', url: 'http://127.0.0.1:8765/', step: fill('名前', '田中') });
  r.onEntry({ ...base, id: '3', kind: 'step', url: 'http://127.0.0.1:8765/', step: click('検索'), moved: { url: 'http://127.0.0.1:8765/list?q=1', title: '一覧' } });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].sort(), ['s-top', model.screens[1].id].sort());
  const hand = (model.screens[0].hands as Array<{ title: string; steps: Array<{ value?: string }> ; to: string }>)[0];
  assert.equal(hand.title, '入力して「検索」をクリックする');
  assert.equal(hand.to, model.screens[1].id);
  assert.equal(hand.steps[0].value, '{{名前}}');
  assert.ok(logs.some((m) => m.includes('遷移図に足しました')));
  // 移ったあとは溜めが空: 一覧でもう 1 手してトップへ戻る移動 → 一覧から出る手だけ
  r.onEntry({ ...base, id: '4', kind: 'step', url: 'http://127.0.0.1:8765/list?q=1', step: click('ホーム'), moved: { url: 'http://127.0.0.1:8765/', title: 'ホーム' } });
  assert.equal(model.screens[1].hands.length, 1);
  assert.equal((model.screens[1].hands[0] as { steps: unknown[] }).steps.length, 1);
});

test('対象の外へ出た・パスワードを含む手は遷移図に上げない', () => {
  const { model, writes, r } = setup();
  r.onEntry({ ...base, id: '1', kind: 'nav', how: 'typed', url: 'http://127.0.0.1:8765/login', title: 'ログイン' });
  r.onEntry({ ...base, id: '2', kind: 'step', url: 'http://127.0.0.1:8765/login', step: fill('パスワード', '') });
  r.onEntry({ ...base, id: '3', kind: 'step', url: 'http://127.0.0.1:8765/login', step: click('ログイン'), moved: { url: 'http://127.0.0.1:8765/', title: 'ホーム' } });
  assert.equal(model.screens[0].hands.length, 0);
  assert.equal(model.screens[1].hands.length, 0);
  assert.equal(writes.length, 1); // ログイン画面を足した分だけ
  r.onEntry({ ...base, id: '4', kind: 'step', url: 'http://127.0.0.1:8765/', step: click('外部'), moved: { url: 'https://example.com/' } });
  assert.equal(writes.length, 1);
});
