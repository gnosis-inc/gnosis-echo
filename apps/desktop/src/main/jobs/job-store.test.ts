import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadJob, newJob, saveJob } from './job-store.ts';
import { HOLD_CHOICE } from './job-types.ts';

test('保存済みの相談も質問と選択肢を復元し、回答や保留を保持する', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-question-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const job = newJob({ chatId: 'chat1', chatTitle: '会話', item: { no: '', title: '設定', request: '確認' }, accountId: 'default' });
  job.consultations.push({
    id: 'q1', kind: 'decision', title: '確認方法',
    text: 'どう進めますか？</question><parameter name="choices">["既存チャット", "新規チャット"]',
    choices: [HOLD_CHOICE], askedAt: '2026-10-22',
    answered: { choice: '答えた', note: '既存で', at: '2026-10-22' },
  });
  saveJob(dir, job);
  const restored = loadJob(dir, job.id)!;
  assert.equal(restored.consultations[0].text, 'どう進めますか？');
  assert.deepEqual(restored.consultations[0].choices, ['既存チャット', '新規チャット', HOLD_CHOICE]);
  assert.deepEqual(restored.consultations[0].answered, job.consultations[0].answered);
  saveJob(dir, restored);
  assert.deepEqual(loadJob(dir, job.id)!.consultations, restored.consultations);
});
