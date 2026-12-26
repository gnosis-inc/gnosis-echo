// `npm test -w @gnosis-echo/desktop`。AI のブラウザの帳簿（左の欄「AI」）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AiBrowsers, actResults, stepLabel } from './ai-browsers.ts';

test('同じ鍵で開き直すと同じ行に続く。全部閉じたら終わり', () => {
  const book = new AiBrowsers();
  const a = book.open({ key: 'job:1', kind: 'job', title: '招待' });
  a.op('画面を読む');
  a.settle('ホーム', 'ok');
  const b = book.open({ key: 'job:1', kind: 'job', title: '招待' });
  a.end();
  assert.equal(book.list()[0].running, true);
  b.op('「送る」を押す');
  b.end();
  const v = book.list()[0];
  assert.equal(v.running, false);
  assert.deepEqual(
    v.ops.map((o) => [o.label, o.result]),
    [
      ['画面を読む', 'ホーム'],
      ['「送る」を押す', '…'],
    ],
  );
  book.clear('job:1');
  assert.equal(book.list().length, 0);
});

test('アカウントを替えて前のブラウザへ戻ると、行は今操作しているタブを指す', () => {
  const book = new AiBrowsers();
  const first = book.open({ key: 'job:1', kind: 'job', title: '招待', account: 'default', tabId: 't1' });
  book.open({ key: 'job:1', kind: 'job', title: '招待', account: 'admin', tabId: 't2' });
  assert.equal(book.list()[0].tabId, 't2');
  first.using({ tabId: 't1', account: 'default' });
  assert.equal(book.list()[0].tabId, 't1');
  assert.equal(book.list()[0].account, 'default');
});

test('見ている行だけ映す（開いているブラウザ全部に頼む）・コマは見ている行だけ流す', () => {
  const book = new AiBrowsers();
  const calls: string[] = [];
  const frames: string[] = [];
  book.onFrame = (id) => frames.push(id);
  const a = book.open({ key: 'x', kind: 'explore', title: '探検', watch: (on) => void calls.push(`a${on}`) });
  const b = book.open({ key: 'y', kind: 'look', title: '読む' });
  a.frame({ data: '', width: 1, height: 1 });
  book.watch('x', true);
  a.frame({ data: '', width: 1, height: 1 });
  b.frame({ data: '', width: 1, height: 1 });
  book.watch('x', false);
  assert.deepEqual(calls, ['atrue', 'afalse']);
  assert.deepEqual(frames, ['x']);
  assert.equal(book.list().find((v) => v.id === 'y')?.canWatch, false);
});

test('手の列の結果: 止まった手から先は走らせていない', () => {
  assert.deepEqual(
    actResults(3, { ok: false, index: 1, error: '見つからない' }).map((r) => r.kind),
    ['ok', 'fail', 'skip'],
  );
  assert.equal(stepLabel({ action: 'click', describe: '「送る」をクリックする' }), '「送る」をクリックする');
  assert.equal(stepLabel({ action: 'click', ref: 'e12' }), 'click 「e12」');
});

test('行が消えたら知らせる（人が閉じた・プロジェクトを替えた・古い終わった行を落とした）。走っている行は知らせない', () => {
  const book = new AiBrowsers();
  const dropped: string[] = [];
  book.onDrop = (id) => dropped.push(id);
  const a = book.open({ key: 'a', kind: 'job', title: 'a' });
  book.clear('a');
  assert.deepEqual(dropped, [], '走っている行は消さない');
  a.end();
  book.clear('a');
  assert.deepEqual(dropped, ['a']);
  book.open({ key: 'b', kind: 'job', title: 'b' }).end();
  book.open({ key: 'c', kind: 'job', title: 'c' });
  book.clearEnded();
  assert.deepEqual(dropped, ['a', 'b']);
  for (let i = 0; i < 9; i++) book.open({ key: `k${i}`, kind: 'job', title: `${i}` }).end();
  assert.deepEqual(dropped.slice(2), ['k0'], '終わった行は 8 件まで');
});

test('人の手は結果待ちの行の手前に挟み、待っている手の結果はその手に付く', () => {
  const book = new AiBrowsers();
  const h = book.open({ key: 'run:1', kind: 'run', title: 't' });
  h.op('出ていると確かめる');
  h.interject([{ label: '人: 「直す」を押す', kind: 'ok' }]);
  h.settle('通った', 'ok');
  h.interject([{ label: '人: 「閉じる」を押す', kind: 'ok' }]);
  h.interject([{ label: '人: 「開く」を押す', kind: 'ok' }]);
  assert.deepEqual(book.list()[0].ops.map((o) => [o.label, o.result]), [
    ['人: 「直す」を押す', undefined],
    ['出ていると確かめる', '通った'],
    ['人: 「閉じる」を押す', undefined],
    ['人: 「開く」を押す', undefined],
  ], '人の行が続いても順のまま');
});

test('行は始めた時のテスト先を持つ。途中でテスト先を替えて開き直しても移らない', () => {
  const book = new AiBrowsers();
  let now: string | null = '/targets/a';
  book.currentProject = () => now;
  const a = book.open({ key: 'job:1', kind: 'job', title: '招待' });
  book.open({ key: 'explore:default', kind: 'explore', title: '探検', project: '/targets/a' });
  now = '/targets/b';
  book.open({ key: 'job:1', kind: 'job', title: '招待' });
  const v = (id: string) => book.list().find((x) => x.id === id)?.project;
  assert.equal(v('job:1'), '/targets/a');
  assert.equal(v('explore:default'), '/targets/a');
  a.end();
  book.open({ key: 'job:2', kind: 'job', title: '別' });
  assert.equal(v('job:2'), '/targets/b');
});

test('終わった実行の行は、echo のタブが無くなったら消す。走っている行・自前のブラウザの行・ほかの種類は残す', () => {
  const book = new AiBrowsers();
  const dropped: string[] = [];
  book.onDrop = (id) => dropped.push(id);
  const onTab = book.open({ key: 'run:1:a', kind: 'run', title: 'A' });
  onTab.using({ tabId: 't1' });
  onTab.end();
  const own = book.open({ key: 'run:1:b', kind: 'run', title: 'B' });
  own.end();
  const running = book.open({ key: 'run:1:c', kind: 'run', title: 'C' });
  running.using({ tabId: 't3' });
  const job = book.open({ key: 'job:1', kind: 'job', title: '仕事' });
  job.using({ tabId: 't4' });
  job.end();
  // タブがまだある（グループに残っている）間は消さない
  book.clearRunsWithoutTabs([{ id: 't9', aiGroup: 'run:1:a' }]);
  assert.deepEqual(dropped, []);
  book.clearRunsWithoutTabs([]);
  assert.deepEqual(dropped, ['run:1:a']);
  assert.deepEqual(book.list().map((v) => v.id).sort(), ['job:1', 'run:1:b', 'run:1:c']);
});

test('上限のあるもの（探検）は始めた時刻と上限を持ち、終わったら終わった時刻が付く', () => {
  const book = new AiBrowsers();
  const limit = { startedAt: '2026-12-26T00:00:00.000Z', ms: 540_000 };
  const h = book.open({ key: 'explore:default', kind: 'explore', title: '探検', limit });
  assert.deepEqual(book.list()[0].limit, limit);
  assert.equal(book.list()[0].endedAt, undefined);
  h.end();
  assert.ok(book.list()[0].endedAt);
});
