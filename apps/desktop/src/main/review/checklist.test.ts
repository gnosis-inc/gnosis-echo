import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readReviewChecklist, recordReviewCheck, reviewBodySteps, saveReviewChecklist, suggestReviewChecks, validateCheckCandidates } from './checklist.ts';
import type { AiProvider } from '@gnosis-echo/ai';
import type { ReviewCheckItem, ReviewPr } from './types.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const body = '## 概要\n通知を保存する\n\n## 確かめたこと\n- [x] 設定で通知を切り替えて保存し、再読み込みしても残る\n- 一覧の並びは変わらない\n<!-- 隠れた行 -->\n\n## 画面\nN/A\n\n- [ ] 英語でも同じ表示\n';
const pr = (patch: Partial<ReviewPr> = {}): ReviewPr => ({ url: 'https://github.com/example/app/pull/12', repo: 'example/app', number: 12, title: 'Save settings', head: B, base: C, ancestor: A, body, files: [{ path: 'src/settings.tsx', status: 'modified', patch: '+persistPreference(value)' }], ...patch });
const item = (id: string, action = 'Save and reload'): ReviewCheckItem => ({ id, kind: 'change', action, expected: 'Saved', screen: '', origin: 'manual', at: new Date().toISOString() });
function temp(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-checklist-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('PR descriptions yield the verification section and checkboxes, not other prose', () => {
  assert.deepEqual(reviewBodySteps(body), ['設定で通知を切り替えて保存し、再読み込みしても残る', '一覧の並びは変わらない', '英語でも同じ表示']);
  assert.deepEqual(reviewBodySteps('**Test plan**\n1. Open settings\n2. Save\n```\nnpm test\n```\n'), ['Open settings', 'Save']);
  assert.deepEqual(reviewBodySteps(undefined), []);
});

test('manual checks survive a language change and reload, while results stay with revision, environment and account', (t) => {
  const root = temp(t), env = 'http://localhost:3000/';
  const first = readReviewChecklist(root, pr(), 'default', 'ja', env);
  assert.deepEqual(first.items, []);
  assert.equal(first.previous, undefined);
  saveReviewChecklist(root, pr().url, first.key, { items: [item('one')], candidates: [] });
  recordReviewCheck(root, pr().url, first.key, env, 'one', 'different', 'Reverted after reload');
  const english = readReviewChecklist(root, pr(), 'default', 'en', env);
  assert.deepEqual(english.items.map((x) => x.id), ['one'], 'switching the language never hides typed checks');
  assert.equal(english.candidates, null, 'AI candidates are language specific');
  assert.equal(english.results.length, 1);
  assert.equal(readReviewChecklist(root, pr(), 'default', 'ja', 'https://preview.test/').results.length, 0, 'another environment never inherits results');
  const moved = readReviewChecklist(root, pr({ head: C }), 'default', 'ja', env);
  assert.deepEqual(moved.items, [], 'a new revision starts without silently reusing steps');
  assert.deepEqual(moved.previous?.differs, ['head']);
  assert.deepEqual(moved.previous?.items.map((x) => x.id), ['one']);
  assert.equal(moved.results.length, 0, 'results never carry to a new revision');
  // 新しい版で先に AI の候補だけを保存しても、前の手順は残る
  saveReviewChecklist(root, pr().url, moved.key, { candidates: [] });
  assert.deepEqual(readReviewChecklist(root, pr({ head: C }), 'default', 'ja', env).previous?.items.map((x) => x.id), ['one']);
  assert.deepEqual(readReviewChecklist(root, pr({ body: 'changed' }), 'other', 'ja', env).previous?.differs, ['body', 'account']);
  assert.throws(() => recordReviewCheck(root, pr().url, moved.key, env, 'one', 'expected', ''), /保存|Save/);
});

test('candidate saves keep items a person saved meanwhile', (t) => {
  const root = temp(t), key = readReviewChecklist(root, pr(), 'default', 'ja', 'http://x.test/').key;
  saveReviewChecklist(root, pr().url, key, { items: [item('one'), item('two', 'Keep order')] });
  saveReviewChecklist(root, pr().url, key, { candidates: [] });
  assert.deepEqual(readReviewChecklist(root, pr(), 'default', 'ja', 'http://x.test/').items.map((x) => x.id), ['one', 'two']);
  assert.throws(() => saveReviewChecklist(root, pr().url, key, { items: [{ ...item('three'), action: ' ' }] }));
});

test('AI candidates keep unknown pages and non-UI checks and mark quotes that are not in the diff or description', async () => {
  const sent: string[] = [];
  const ai = { model: 'test', structured: async (req: { text: string }) => { sent.push(req.text); return { refused: false, text: JSON.stringify({ candidates: [
    { kind: 'change', action: 'Save and reload', expected: 'Saved', screen: 'Settings', ui: true, basis: 'diff', file: 'src/settings.tsx', quote: 'persistPreference(value)' },
    { kind: 'keep', action: 'Nightly export still runs', expected: 'Export file', screen: '', ui: false, basis: 'description', file: '', quote: '一覧の並びは変わらない' },
    { kind: 'keep', action: 'Invented', expected: '', screen: '', ui: true, basis: '', file: 'src/settings.tsx', quote: 'deleteEverything()' },
  ] }) }; } } as unknown as AiProvider;
  const candidates = await suggestReviewChecks(ai, pr({ body: `${body}\ncontact: someone@example.com` }), [], ['Settings'], 'en');
  assert.deepEqual(candidates.map((c) => [c.screen, c.ui, c.grounded]), [['Settings', true, true], ['', false, true], ['', true, false]]);
  assert.ok(!sent[0].includes('someone@example.com'), 'the description is redacted before it reaches the AI');
  assert.deepEqual(validateCheckCandidates({ candidates: [{ kind: 'bogus', action: 'x' }] }, pr()), []);
});
