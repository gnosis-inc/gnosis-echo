// 操作の履歴（_local/history）の追記・読み出し・古い日の削除のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendHistory, historyShotPath, listHistoryDays, localDay, pruneHistory, readHistory } from '../dist/index.js';

const entry = (over) => ({
  id: `h-${Math.random().toString(36).slice(2, 8)}`,
  t: new Date().toISOString(),
  account: 'admin',
  device: 'pc',
  kind: 'step',
  url: 'https://app.example.test/',
  step: { action: 'click', describe: '「保存」をクリックする', role: 'button', name: '保存' },
  ...over,
});

test('追記した順に読める。壊れた行は飛ばす', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-hist-'));
  const a = entry({});
  const b = entry({ kind: 'mark', title: '招待の確認' });
  appendHistory(root, a);
  appendHistory(root, b);
  const today = localDay();
  fs.appendFileSync(path.join(root, '_local', 'history', `${today}.jsonl`), '{ broken\n');
  const list = readHistory(root);
  assert.deepEqual(list.map((e) => e.id), [a.id, b.id]);
  assert.equal(list[1].kind, 'mark');
  assert.deepEqual(listHistoryDays(root), [today]);
  assert.equal(readHistory(root, '2000-01-01').length, 0);
});

test('写しの置き場は日ごとのフォルダ', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-hist-'));
  const p = historyShotPath(root, '2026-10-25', 'h-1');
  assert.ok(p.endsWith(path.join('_local', 'history', 'shots', '2026-10-25', 'h-1.jpg')));
  assert.ok(fs.existsSync(path.dirname(p)));
});

test('古い日の履歴と写しを消す', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-hist-'));
  const old = new Date();
  old.setDate(old.getDate() - 20);
  const recent = new Date();
  recent.setDate(recent.getDate() - 3);
  appendHistory(root, entry({ t: old.toISOString() }));
  appendHistory(root, entry({ t: recent.toISOString() }));
  fs.writeFileSync(historyShotPath(root, localDay(old), 'h-old'), 'x');
  const r = pruneHistory(root, 14);
  assert.deepEqual(r.removed, [localDay(old)]);
  assert.deepEqual(listHistoryDays(root), [localDay(recent)]);
  assert.ok(!fs.existsSync(path.join(root, '_local', 'history', 'shots', localDay(old))));
});
