// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AiUsageLog } from './ai-usage.ts';

test('AiUsageLog: 接続ごとに今日・7 日・今月を数える。7 日は先月にまたがる', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-usage-'));
  let now = new Date(2026, 9, 2, 12, 0); // 10/2 12:00（手元の時刻）
  const log = new AiUsageLog(dir, () => now);
  now = new Date(2026, 8, 28, 9, 0); // 9/28: 7 日に入る・今月には入らない
  log.record('a', 'm', { input: 100, output: 10 });
  now = new Date(2026, 8, 20, 9, 0); // 9/20: どれにも入らない
  log.record('a', 'm', { input: 999, output: 999 });
  now = new Date(2026, 9, 1, 23, 0); // 10/1: 今月・7 日
  log.record('a', 'm', { input: 200, output: 20, cacheRead: 150 });
  now = new Date(2026, 9, 2, 8, 0); // 10/2: 今日も
  log.record('a', 'm', { input: 300, output: 30 });
  log.record('b', 'x', { input: 1, output: 2 });
  now = new Date(2026, 9, 2, 12, 0);
  const s = log.summary();
  assert.deepEqual(s.a!.today, { calls: 1, input: 300, output: 30, cacheRead: 0 });
  assert.deepEqual(s.a!.week, { calls: 3, input: 600, output: 60, cacheRead: 150 });
  assert.deepEqual(s.a!.month, { calls: 2, input: 500, output: 50, cacheRead: 150 });
  assert.equal(s.b!.today.calls, 1);
  // 月ごとのファイルに分かれる
  assert.deepEqual(fs.readdirSync(dir).sort(), ['2026-09.jsonl', '2026-10.jsonl']);
  // 壊れた行は飛ばす
  fs.appendFileSync(path.join(dir, '2026-10.jsonl'), 'not json\n');
  assert.equal(log.summary().a!.today.calls, 1);
});
