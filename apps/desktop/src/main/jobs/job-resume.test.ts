// `npm test -w @gnosis-echo/desktop`。組み立ての途中の控え（resume.json）の読み書き
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearResume, loadResume, saveResume } from './job-resume.ts';
import type { AgentMessage } from '@gnosis-echo/ai';

test('書いた控えを読み戻せる。添付（資料の中身）は書かない。消せば null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-resume-'));
  const first: AgentMessage = { role: 'user', parts: [{ type: 'text', text: '依頼' }], attachments: [{ name: '検証.xlsx', kind: 'text', text: '#\t項目' }] };
  const history: AgentMessage[] = [
    { role: 'assistant', text: '見ます', calls: [{ id: 'a', name: 'look', input: {} }], raw: [{ type: 'tool_use' }] },
    { role: 'tool', results: [{ callId: 'a', name: 'look', parts: [{ type: 'text', text: '画面' }] }] },
  ];
  assert.equal(loadResume(dir, 'j1'), null);
  saveResume(dir, 'j1', { turn: 1, first, history, state: { curAccount: 'admin' } });
  const r = loadResume<{ curAccount: string }>(dir, 'j1');
  assert.ok(r);
  assert.equal(r.turn, 1);
  assert.equal(r.state.curAccount, 'admin');
  assert.deepEqual(r.history, history, 'raw（各 AI の応答そのもの）も残す');
  assert.equal((r.first as { attachments?: unknown }).attachments, undefined);
  assert.ok(Date.parse(r.at) > 0);
  clearResume(dir, 'j1');
  assert.equal(loadResume(dir, 'j1'), null);
  clearResume(dir, 'j1');
});

test('壊れた・形の違う控えは無いのと同じ', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-resume-'));
  saveResume(dir, 'j2', { turn: 1, first: { role: 'user', parts: [] }, history: [], state: {} });
  const f = path.join(dir, 'jobs', 'j2.trace', 'resume.json');
  fs.writeFileSync(f, '{');
  assert.equal(loadResume(dir, 'j2'), null);
  fs.writeFileSync(f, JSON.stringify({ v: 2 }));
  assert.equal(loadResume(dir, 'j2'), null);
});
