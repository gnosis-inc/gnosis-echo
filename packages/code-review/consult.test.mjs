import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { consultMarkdown, readLog } from './consult.mjs';

const entry = (over = {}) => ({
  at: 't',
  branch: 'b1',
  head: 'h',
  reviewer: 'security',
  engine: 'codex',
  question: '秘密を消せるようにしたい',
  answer: '本人確認を挟む',
  concerns: [{ severity: 'high', summary: '確認なしで消える', why: '取り返せない' }],
  riskOpinion: { level: 3, why: '秘密を失いうる' },
  ...over,
});

test('相談の記録を、PR 本文の「相談したこと」の節にする（反映は作り手が書く）', () => {
  const md = consultMarkdown([entry()]);
  assert.ok(md.startsWith('## 相談したこと / Consultations'));
  assert.ok(md.includes('### 秘密を消せるようにしたい'));
  assert.ok(md.includes('- **security**（codex・リスク 3）: 本人確認を挟む'));
  assert.ok(md.includes('  - **必ず直す** 確認なしで消える — 取り返せない'));
  assert.ok(md.includes('  - リスクの見立て 3: 秘密を失いうる'));
  assert.ok(md.includes('反映: <!-- 作り手が書く'));
  assert.equal(consultMarkdown([]), '## 相談したこと / Consultations\n\nなし');
});

test('同じ質問への担当の答えはまとめ、質問と反映の欄は 1 回だけ出す', () => {
  const md = consultMarkdown([entry(), entry({ reviewer: 'ux' }), entry({ at: 't2', question: '次の質問' })]);
  assert.equal(md.split('秘密を消せるようにしたい').length - 1, 1);
  assert.equal(md.split('反映:').length - 1, 2);
  assert.ok(md.includes('- **ux**（codex・リスク 3）'));
  assert.ok(md.includes('### 次の質問'));
});

test('答えや指摘に段落があっても、担当の箇条書きの中に収める', () => {
  const md = consultMarkdown([entry({ answer: '結論です。\n\n条件です。', concerns: [{ severity: 'medium', summary: 's', why: '一行目\n二行目' }] })]);
  assert.ok(md.includes('リスク 3）: 結論です。\n  条件です。\n  - **考えるといい** s — 一行目\n    二行目'));
});

test('記録はこのブランチの分だけ読む', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'consult-'));
  try {
    const file = path.join(dir, 'log.jsonl');
    writeFileSync(file, [entry(), entry({ branch: 'b2', reviewer: 'ux' })].map((e) => JSON.stringify(e)).join('\n') + '\n');
    assert.deepEqual(readLog(file, 'b1').map((e) => e.reviewer), ['security']);
    assert.deepEqual(readLog(path.join(dir, 'none.jsonl'), 'b1'), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
