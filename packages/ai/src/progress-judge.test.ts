// 時間切れの延長の判断（#528）。AI の答えをそのまま延長の可否にし、使えない・壊れているときは延長しない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeProgress, type ProgressQuestion } from './progress-judge.ts';
import type { AiProvider, StructuredRequest } from './ai-provider.ts';

const q: ProgressQuestion = { type: 'judge:progress', id: 'j', index: 3, describe: '分析が終わる', waitedMs: 1_800_000, url: 'https://x/', aria: '- text: 分析を続行中...', shot: 'AAAA' };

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

test('画面の写し・手の説明・待った時間だけを渡し、旧ランナーの読み取りやURLもAIには渡さない', async () => {
  const seen: StructuredRequest[] = [];
  const v = await judgeProgress(fakeAi(async () => ({ refused: false, text: JSON.stringify({ progressing: true, reason: '「分析を続行中」と出ている' }) }), seen), q, null);
  assert.deepEqual(v, { progressing: true, reason: 'AI の判断: 「分析を続行中」と出ている' });
  assert.equal(seen[0].attachments?.[0].kind, 'image');
  assert.deepEqual(JSON.parse(seen[0].text), { step: q.describe, waitedSeconds: 1800 });
  assert.doesNotMatch(seen[0].text, /分析を続行中|https:\/\/x|aria/);
  assert.match(seen[0].text, /"waitedSeconds":1800/);
});

test('AI が無い・拒否・壊れた答え・呼び出しの失敗は、どれも延長しない', async () => {
  assert.equal((await judgeProgress(null, q, null, '未接続')).progressing, false);
  assert.equal((await judgeProgress(null, q, null, '未接続')).reason, '未接続');
  assert.equal((await judgeProgress(fakeAi(async () => ({ refused: true })), q, null)).progressing, false);
  assert.equal((await judgeProgress(fakeAi(async () => ({ refused: false, text: '{"progressing":"yes"}' })), q, null)).progressing, false);
  assert.equal((await judgeProgress(fakeAi(async () => ({ refused: false, text: 'not json' })), q, null)).progressing, false);
  // 理由が無い・型が違う答えでは延長しない
  assert.equal((await judgeProgress(fakeAi(async () => ({ refused: false, text: '{"progressing":true}' })), q, null)).progressing, false);
  assert.equal((await judgeProgress(fakeAi(async () => ({ refused: false, text: '{"progressing":true,"reason":123}' })), q, null)).progressing, false);
  assert.equal((await judgeProgress(fakeAi(async () => ({ refused: false, text: '{"progressing":true,"reason":"  "}' })), q, null)).progressing, false);
  assert.equal((await judgeProgress(fakeAi(async () => { throw new Error('混雑'); }), q, null)).progressing, false);
});
