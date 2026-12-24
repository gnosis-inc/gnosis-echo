// テストの実行結果から、直す遷移図の手と、そこまでの再生の手を求めるところ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, writeScreen, writeTestGraph, type Step, type StepRecord } from '@gnosis-echo/core';
import { detemplate, fixSeedForTest } from './fix-seed.ts';

/** トップ → 一覧（移動）。一覧でチャットを作る（操作。{{chat}} を入れる）。テストは作る → 出ることを確かめる */
function makeProject() {
  const p = new Project(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-fix-seed-')));
  p.writeConfig({ name: 't', baseUrl: 'http://127.0.0.1:1', target: { kind: 'web', baseUrl: 'http://127.0.0.1:1' }, browser: 'chromium', headed: false, viewport: { width: 1280, height: 800 }, devices: ['pc'], stepTimeoutMs: 1000, trackers: { mode: 'block', hosts: [] }, accounts: [{ id: 'admin', label: '管理者' }], references: [] });
  writeScreen(p, {
    id: 's-top',
    title: 'トップ',
    path: '/',
    start: true,
    hands: [{ id: 'h-go', kind: 'move', title: '一覧へ', to: 's-list', steps: [{ action: 'click', role: 'link', name: '一覧', describe: '「一覧」を押す' }] }],
  });
  writeScreen(p, {
    id: 's-list',
    title: '一覧',
    path: '/list',
    hands: [
      {
        id: 'h-make',
        kind: 'op',
        title: 'チャットを作る',
        to: 's-list',
        accounts: ['admin'],
        steps: [
          { action: 'fill', role: 'textbox', name: '名前', value: '{{chat}}', describe: '「{{chat}}」と入れる' },
          { action: 'click', role: 'button', name: '作成', describe: '作成を押す' },
        ],
        makes: { chat: 'echo-test-{{token}}-chat' },
        cleanup: [{ action: 'click', role: 'button', name: '{{chat}} を削除', describe: '消す' }],
      },
    ],
  });
  writeTestGraph(p, {
    id: 't-1',
    title: 'チャットを作れる',
    purpose: '作ったチャットが一覧に出る',
    features: ['作成'],
    nodes: [
      { id: 'make', use: 'h-make', after: [] },
      { id: 'see', after: ['make'], check: { confirms: '作成', causedBy: 'make', steps: [{ action: 'expectVisible', text: '{{chat}}', describe: '{{chat}} が出る' }] } },
    ],
  });
  return p;
}

const rec = (index: number, describe: string, status: 'passed' | 'failed', extra: Partial<StepRecord> = {}): StepRecord =>
  ({ index, describe, status, tStartMs: index * 100, tEndMs: index * 100 + 50, action: 'click', sourceNode: 'make', account: 'admin', ...extra }) as StepRecord;

test('止まった手が属する手と、その画面までの再生の手（行き方）を求める。値は符号で埋める', () => {
  const p = makeProject();
  // 実行記録: 行き方 2 手（開く・一覧へ）+ 操作 2 手。3 手目（入れる）は通り、4 手目（作成）で止まった
  const records = [
    rec(0, '「トップ」を開く', 'passed'),
    rec(1, '「一覧」を押す', 'passed'),
    rec(2, '「echo-test-zz99-chat」と入れる', 'passed'),
    rec(3, '作成を押す', 'failed', { error: 'ボタンが見つからない' }),
  ];
  const seed = fixSeedForTest(p, 't-1', records, 'ab12');
  assert.equal(seed.handId, 'h-make');
  assert.equal(seed.screenId, 's-list');
  assert.equal(seed.accountId, 'admin');
  assert.equal(seed.failedIndex, 1);
  assert.deepEqual(
    seed.prefix.map((s) => s.describe),
    ['「トップ」を開く', '「一覧」を押す'],
  );
  const field = (st: Step, k: string) => (st as unknown as Record<string, unknown>)[k];
  assert.equal(field(seed.oldSteps[0], 'value'), 'echo-test-ab12-chat', '値は仕事の符号で埋める');
  assert.equal(field(seed.oldFinally[0], 'name'), 'echo-test-ab12-chat を削除');
  assert.equal(seed.values.chat, 'echo-test-ab12-chat');
  // 案は {{値}} に戻す
  const back = detemplate(
    [
      { action: 'fill', role: 'textbox', name: '名前', value: 'echo-test-ab12-chat', describe: '「echo-test-ab12-chat」と入れる' },
      { action: 'expectVisible', text: 'echo-test-ab12-other', describe: '別の名前' },
    ],
    seed.values,
  );
  assert.equal(field(back[0], 'value'), '{{chat}}');
  assert.equal(back[0].describe, '「{{chat}}」と入れる');
  assert.equal(field(back[1], 'text'), 'echo-test-{{token}}-other');
});

test('行き方の移動で止まったら、その移動の手を直す対象にする（prefix は開く手だけ）', () => {
  const p = makeProject();
  const records = [rec(0, '「トップ」を開く', 'passed'), rec(1, '「一覧」を押す', 'failed', { error: 'リンクが無い' })];
  const seed = fixSeedForTest(p, 't-1', records, 'ab12');
  assert.equal(seed.handId, 'h-go');
  assert.equal(seed.failedIndex, 0);
  assert.deepEqual(
    seed.prefix.map((s) => s.describe),
    ['「トップ」を開く'],
  );
});

test('確認の節に直に書いた手・後始末・記録のずれは断る', () => {
  const p = makeProject();
  assert.throws(() => fixSeedForTest(p, 't-1', [rec(0, 'echo-test-zz99-chat が出る', 'failed', { sourceNode: 'see' })], 'ab12'), /遷移図の手ではありません/);
  assert.throws(() => fixSeedForTest(p, 't-1', [rec(0, '消す', 'failed', { phase: 'finally' })], 'ab12'), /後始末の手で止まっています/);
  assert.throws(() => fixSeedForTest(p, 't-1', [rec(0, '違う手', 'failed')], 'ab12'), /対応する手を特定できません/);
  assert.throws(() => fixSeedForTest(p, 't-1', [rec(0, 'x', 'passed')], 'ab12'), /失敗したステップが見つかりません/);
});

test('操作 1 件だけの実行（id は手の id）でも、その手を直す対象にする', () => {
  const p = makeProject();
  const records = [rec(0, '「トップ」を開く', 'passed', { sourceNode: 'op' }), rec(1, '「一覧」を押す', 'passed', { sourceNode: 'op' }), rec(2, '「echo-test-zz99-chat」と入れる', 'failed', { sourceNode: 'op', error: 'x' })];
  const seed = fixSeedForTest(p, 'h-make', records, 'ab12');
  assert.equal(seed.handId, 'h-make');
  assert.equal(seed.failedIndex, 0);
  assert.equal(seed.prefix.length, 2);
});
