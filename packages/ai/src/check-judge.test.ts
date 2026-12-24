// expectAi の判断（#961）。見ることごとの答えをそのまま返し、使えない・壊れた答えは「判断できなかった」（ランナーは失敗にする）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeCheck, type CheckQuestion } from './check-judge.ts';
import type { AiProvider, StructuredRequest } from './ai-provider.ts';

const q: CheckQuestion = { index: 2, describe: '分析の結果が出ている', points: ['文面が出ている', '数字が入っている'], text: '売上は 12% 増えました。', past: ['売上は 3% 減りました。'], shot: 'AAAA' };

function fakeAi(answer: () => Promise<{ refused: true } | { refused: false; text: string }>, seen: StructuredRequest[] = []): AiProvider {
  return {
    label: 'fake',
    model: 'm',
    structured: async (req) => (seen.push(req), answer()),
    turn: async () => {
      throw new Error('unused');
    },
  };
}

const answer = (v: unknown) => async () => ({ refused: false as const, text: JSON.stringify(v) });

test('文字・見ること・過去を資料として JSON で渡し、見ることごとの答えと違いを返す', async () => {
  const seen: StructuredRequest[] = [];
  const v = await judgeCheck(fakeAi(answer({ points: [{ ok: true, reason: '出ている' }, { ok: false, reason: '数字が無い' }], unusual: '急に短い' }), seen), q, null);
  assert.deepEqual(v, {
    points: [
      { point: '文面が出ている', ok: true, reason: '出ている' },
      { point: '数字が入っている', ok: false, reason: '数字が無い' },
    ],
    unusual: '急に短い',
    by: 'm',
  });
  // 手の説明と見ることは毎回同じ頭に、読んだ文字と過去は毎回変わる方に（#1178）
  assert.deepEqual(JSON.parse(seen[0].head ?? ''), { step: q.describe, points: q.points });
  assert.deepEqual(JSON.parse(seen[0].text), { text: q.text, past: q.past });
  assert.equal(seen[0].attachments?.[0].kind, 'image');
});

test('過去が無ければ「いつもと違う」は付けない', async () => {
  const v = await judgeCheck(fakeAi(answer({ points: [{ ok: true, reason: 'a' }, { ok: true, reason: 'b' }], unusual: '違う' })), { ...q, past: [] }, null);
  assert.equal(v.unusual, undefined);
  assert.equal(v.error, undefined);
});

test('AI が無い・拒否・数の合わない答え・壊れた答え・呼び出しの失敗は、どれも判断できなかったとして返す', async () => {
  assert.equal((await judgeCheck(null, q, null, '未接続')).error, '未接続');
  assert.ok((await judgeCheck(fakeAi(async () => ({ refused: true })), q, null)).error);
  assert.ok((await judgeCheck(fakeAi(answer({ points: [{ ok: true, reason: 'a' }], unusual: '' })), q, null)).error, '見ることの 1 つに答えていない');
  assert.ok((await judgeCheck(fakeAi(answer({ points: [{ ok: 'yes', reason: 'a' }, { ok: true, reason: 'b' }], unusual: '' })), q, null)).error);
  assert.ok((await judgeCheck(fakeAi(async () => ({ refused: false, text: 'not json' })), q, null)).error);
  // 余分な判断・比べの答え（unusual）の欠け・文字でない unusual も通さない
  assert.ok((await judgeCheck(fakeAi(answer({ points: [{ ok: true, reason: 'a' }, { ok: true, reason: 'b' }, { ok: false, reason: 'c' }], unusual: '' })), q, null)).error);
  assert.ok((await judgeCheck(fakeAi(answer({ points: [{ ok: true, reason: 'a' }, { ok: true, reason: 'b' }] })), q, null)).error);
  assert.ok((await judgeCheck(fakeAi(answer({ points: [{ ok: true, reason: 'a' }, { ok: true, reason: 'b' }], unusual: 1 })), q, null)).error);
  assert.ok((await judgeCheck(fakeAi(async () => { throw new Error('混雑'); }), q, null)).error);
});
