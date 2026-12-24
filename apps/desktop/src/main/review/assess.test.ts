import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessChange, validateAssessment } from './assess.ts';
import type { ReviewPr } from './types.ts';

const pr: ReviewPr = {
  url: 'https://github.com/o/r/pull/1', repo: 'o/r', number: 1, title: 'ログインを直す', head: 'a'.repeat(40), base: 'main', ancestor: 'b'.repeat(40), body: '',
  files: [{ path: 'src/login.ts', status: 'modified', patch: '+x' }],
};
const reply = {
  changes: [' ログインが速くなる ', 'ログインが速くなる'],
  uses: [
    { name: 'ログイン', level: 2, effect: 'advances', brief: '速くなる', reasons: ['待ちを減らしたので、早く入れる'] },
    { name: 'security', level: 3, effect: 'regresses', brief: '重なる', reasons: [] },
    { name: '設定', level: 9, effect: 'odd', brief: '', reasons: [] },
  ],
  security: { effect: 'regresses', brief: '秘密が残る', reasons: ['ログに出すので、鍵が漏れる'], findings: [{ severity: 'medium', file: 'src/login.ts', line: 3, summary: '鍵をログに出す', why: '漏れる' }, { severity: 'odd', file: '', line: null, summary: 'x', why: '' }] },
};

test('見立て: ユースケースとセキュリティを記録の形にし、リスクは一番高いもの。形の違う値は丸め、security という名のユースケースは捨てる', () => {
  const a = validateAssessment(reply);
  assert.deepEqual(a.userFacingChanges, ['ログインが速くなる']);
  assert.deepEqual(a.useCases.map((u) => [u.useCase, u.level]), [['ログイン', 2], ['設定', 3], ['security', 2]]);
  assert.deepEqual(a.opinions.map((o) => [o.reviewer, o.effect]), [['ログイン', 'advances'], ['設定', 'neutral'], ['security', 'regresses']]);
  assert.deepEqual(a.findings.map((f) => [f.reviewer, f.severity, f.line]), [['security', 'medium', 3]]);
  assert.equal(a.risk, 3);
  assert.deepEqual(a.reviewers.called, ['ログイン', '設定', 'security']);
  assert.throws(() => validateAssessment({ uses: [] }));
  assert.throws(() => validateAssessment(null));
});

test('assessChange は AI の返事を見立てにし、拒否は投げる', async () => {
  const ok = { structured: async () => ({ refused: false, text: JSON.stringify(reply) }) } as never;
  assert.equal((await assessChange(ok, pr, 'ja')).risk, 3);
  const no = { structured: async () => ({ refused: true, text: '' }) } as never;
  await assert.rejects(assessChange(no, pr, 'ja'));
});
