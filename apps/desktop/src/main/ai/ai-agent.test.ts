import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NUDGE, PRUNED_SCREEN, pruneScreens, runAgentLoop, type AgentTool, type TraceEntry } from './ai-agent.ts';
import { AiError, type AgentMessage, type AgentTurnRequest, type AgentTurnResult, type AiProvider } from '@gnosis-echo/ai';
import { toClaudeMessages } from '@gnosis-echo/ai';
import { toOpenAiInput } from '@gnosis-echo/ai';

/** 決めた順に返事をする偽の AI。受け取った履歴を全部残す */
function fakeAi(script: Array<Partial<AgentTurnResult> | Error>): AiProvider & { seen: AgentTurnRequest[] } {
  const seen: AgentTurnRequest[] = [];
  let i = 0;
  return {
    label: '偽物',
    model: 'fake',
    seen,
    structured: async () => ({ refused: true }),
    turn: async (req) => {
      seen.push(JSON.parse(JSON.stringify(req)) as AgentTurnRequest);
      const r = script[i++];
      if (!r) throw new Error('台本が尽きました');
      if (r instanceof Error) throw r;
      const calls = r.calls ?? [];
      return { text: r.text ?? '', calls, raw: { calls }, usage: { input: 1, output: 1 }, stop: r.stop ?? (calls.length ? 'tool' : 'end') };
    },
  };
}

const first: AgentMessage = { role: 'user', parts: [{ type: 'text', text: '依頼' }] };

function baseOpts(ai: AiProvider, tools: Array<AgentTool<null>>, done: { v: boolean }, extra: Partial<Parameters<typeof runAgentLoop<null>>[0]> = {}) {
  return {
    ai,
    system: 'sys',
    tools,
    first,
    ctx: null,
    maxTokens: 100,
    maxTurns: 20,
    maxMs: 60_000,
    pausedMs: () => 0,
    finished: () => done.v,
    stopped: () => false,
    ...extra,
  };
}

test('道具の結果を同じ履歴に積んで呼び直し、finish の道具が終わりにしたら止まる', async () => {
  const done = { v: false };
  const calls: string[] = [];
  const tools: Array<AgentTool<null>> = [
    { name: 'look', description: '', parameters: {}, run: async () => (calls.push('look'), '画面') },
    { name: 'finish', description: '', parameters: {}, run: async () => ((done.v = true), '✅ 保存') },
  ];
  const ai = fakeAi([{ calls: [{ id: 'a', name: 'look', input: {} }] }, { text: '終える', calls: [{ id: 'b', name: 'finish', input: {} }] }]);
  const trace: TraceEntry[] = [];
  const r = await runAgentLoop(baseOpts(ai, tools, done, { trace: (e) => trace.push(e) }));
  assert.equal(r.end.kind, 'done');
  assert.equal(r.turns, 2);
  assert.deepEqual(calls, ['look']);
  // 2 回目の呼び出しには、1 回目の返事と道具の結果が載っている
  const second = ai.seen[1].messages;
  assert.equal(second.length, 3);
  assert.equal(second[2].role, 'tool');
  assert.deepEqual(trace.map((t) => t.kind), ['start', 'turn', 'turn', 'end']);
});

test('道具を呼ばずに終えようとしたら 1 回だけ促し、それでも呼ばなければ silent で終わる', async () => {
  const done = { v: false };
  const ai = fakeAi([{ text: 'できました' }, { text: 'できました' }]);
  const r = await runAgentLoop(baseOpts(ai, [], done));
  assert.equal(r.end.kind, 'silent');
  const nudge = ai.seen[1].messages[2];
  assert.equal(nudge.role, 'user');
  assert.equal(nudge.role === 'user' && nudge.parts[0].type === 'text' ? nudge.parts[0].text : '', NUDGE);
});

test('道具の例外・知らない道具は ❌ の文にして続ける', async () => {
  const done = { v: false };
  const tools: Array<AgentTool<null>> = [
    { name: 'boom', description: '', parameters: {}, run: async () => { throw new Error('壊れた'); } },
    { name: 'finish', description: '', parameters: {}, run: async () => ((done.v = true), 'ok') },
  ];
  const ai = fakeAi([
    { calls: [{ id: 'a', name: 'boom', input: {} }, { id: 'b', name: 'nope', input: {} }] },
    { calls: [{ id: 'c', name: 'finish', input: {} }] },
  ]);
  await runAgentLoop(baseOpts(ai, tools, done));
  const results = ai.seen[1].messages[2];
  assert.ok(results.role === 'tool');
  if (results.role !== 'tool') return;
  const texts = results.results.map((r) => (r.parts[0].type === 'text' ? r.parts[0].text : ''));
  assert.match(texts[0], /^❌ 壊れた/);
  assert.match(texts[1], /「nope」という道具はありません/);
});

test('混雑・通信の切れは同じ呼び出しを 1 回だけやり直す。直らない失敗はそのまま投げる', async () => {
  const done = { v: false };
  const tools: Array<AgentTool<null>> = [{ name: 'finish', description: '', parameters: {}, run: async () => ((done.v = true), 'ok') }];
  const trace: TraceEntry[] = [];
  const ai = fakeAi([new AiError('混雑', true), { calls: [{ id: 'a', name: 'finish', input: {} }] }]);
  const origSetTimeout = globalThis.setTimeout;
  // 待ちを飛ばす
  (globalThis as { setTimeout: unknown }).setTimeout = ((fn: () => void) => origSetTimeout(fn, 0)) as typeof setTimeout;
  try {
    const r = await runAgentLoop(baseOpts(ai, tools, done, { trace: (e) => trace.push(e) }));
    assert.equal(r.end.kind, 'done');
    assert.ok(trace.some((t) => t.kind === 'retry'));
    const bad = fakeAi([new AiError('キーが違う', false)]);
    await assert.rejects(runAgentLoop(baseOpts(bad, tools, { v: false })), /キーが違う/);
  } finally {
    (globalThis as { setTimeout: unknown }).setTimeout = origSetTimeout;
  }
});

test('作っている途中の補足はターンの境目で履歴に足す', async () => {
  const done = { v: false };
  const queue = [[], ['フォルダ名は日本語で']];
  const tools: Array<AgentTool<null>> = [
    { name: 'look', description: '', parameters: {}, run: async () => '画面' },
    { name: 'finish', description: '', parameters: {}, run: async () => ((done.v = true), 'ok') },
  ];
  const ai = fakeAi([{ calls: [{ id: 'a', name: 'look', input: {} }] }, { calls: [{ id: 'b', name: 'finish', input: {} }] }]);
  await runAgentLoop(baseOpts(ai, tools, done, { steering: () => queue.shift() ?? [] }));
  const msgs = ai.seen[1].messages;
  const last = msgs[msgs.length - 1];
  assert.ok(last.role === 'user' && last.parts[0].type === 'text' && last.parts[0].text.includes('フォルダ名は日本語で'));
});

test('文だけで返事を終えた直後に書き足しが来ていたら、終えずにそれを読んで続ける（会話のエージェント）', async () => {
  const queue: string[][] = [[], ['やっぱり管理画面も']];
  const ai = fakeAi([{ text: 'ログイン画面を見ました' }, { text: '管理画面も見ます' }]);
  const r = await runAgentLoop(baseOpts(ai, [], { v: false }, { textEnds: true, steering: () => queue.shift() ?? [], steeringHeader: '書き足し:' }));
  assert.equal(r.end.kind, 'done');
  assert.equal(ai.seen.length, 2);
  const last = ai.seen[1].messages[ai.seen[1].messages.length - 1];
  assert.ok(last.role === 'user' && last.parts[0].type === 'text' && last.parts[0].text.startsWith('書き足し:') && last.parts[0].text.includes('やっぱり管理画面も'));
  // 止める依頼が来ていたら、書き足しがあっても続けない
  const q2: string[][] = [[], ['まだある']];
  const ai2 = fakeAi([{ text: '返事' }]);
  let stop = false;
  const r2 = await runAgentLoop(
    baseOpts(ai2, [], { v: false }, { textEnds: true, steering: () => q2.shift() ?? [], stopped: () => stop, onTurn: () => (stop = true) }),
  );
  assert.equal(r2.end.kind, 'done');
  assert.equal(ai2.seen.length, 1);
});

test('ターン数・時間・止める依頼の上限で止まる（人を待った時間は数えない）', async () => {
  const tools: Array<AgentTool<null>> = [{ name: 'look', description: '', parameters: {}, run: async () => '画面' }];
  const forever = () => fakeAi(Array.from({ length: 10 }, (_, i) => ({ calls: [{ id: `c${i}`, name: 'look', input: {} }] })));
  assert.equal((await runAgentLoop(baseOpts(forever(), tools, { v: false }, { maxTurns: 3 }))).end.kind, 'turns');
  assert.equal((await runAgentLoop(baseOpts(forever(), tools, { v: false }, { maxMs: -1 }))).end.kind, 'time');
  // 人を待っていた時間を引けば、時間の上限の内側
  assert.equal((await runAgentLoop(baseOpts(forever(), tools, { v: false }, { maxMs: 1_000, maxTurns: 2, pausedMs: () => 0 }))).end.kind, 'turns');
  assert.equal((await runAgentLoop(baseOpts(forever(), tools, { v: false }, { stopped: () => true }))).end.kind, 'stopped');
});

test('古い画面は短い文に置き換えて送る（操作の結果の文は残す。batch 1 なら直近 2 つより古いものを毎回）', () => {
  const screenResult = (n: number): AgentMessage => ({
    role: 'tool',
    results: [
      {
        callId: `c${n}`,
        name: 'act',
        parts: [
          { type: 'text', text: `✅ ${n} 手目` },
          { type: 'text', text: `画面${n}`, screen: true },
          { type: 'image', mediaType: 'image/jpeg', data: 'x', screen: true },
        ],
      },
    ],
  });
  const msgs = [first, screenResult(1), screenResult(2), screenResult(3)];
  const pruned = pruneScreens(msgs, 2, 1);
  const parts = (m: AgentMessage) => (m.role === 'tool' ? m.results[0].parts : []);
  assert.deepEqual(parts(pruned[1]).map((p) => (p.type === 'text' ? p.text : 'img')), ['✅ 1 手目', PRUNED_SCREEN]);
  assert.equal(parts(pruned[2]).length, 3);
  assert.equal(parts(pruned[3]).length, 3);
  // 元の履歴は変えない
  assert.equal(parts(msgs[1]).length, 3);
});

const history: AgentMessage[] = [
  { role: 'user', parts: [{ type: 'text', text: '依頼' }], attachments: [{ name: '仕様.md', kind: 'text', text: '中身' }] },
  { role: 'assistant', text: '見ます', calls: [{ id: 'call_1', name: 'look', input: {} }], raw: 'RAW' },
  {
    role: 'tool',
    results: [{ callId: 'call_1', name: 'look', parts: [{ type: 'text', text: '画面' }, { type: 'image', mediaType: 'image/jpeg', data: 'AAAA' }] }],
  },
  { role: 'user', parts: [{ type: 'text', text: '補足' }] },
];

test('Claude: 道具の結果と続く補足を 1 つの user にまとめ、最後にキャッシュの区切りを付ける', () => {
  const out = toClaudeMessages(history.map((m) => (m.role === 'assistant' ? { ...m, raw: [{ type: 'text', text: '見ます' }] } : m)));
  assert.deepEqual(out.map((m) => m.role), ['user', 'assistant', 'user']);
  const last = out[2].content as Array<{ type: string; cache_control?: unknown; content?: Array<{ type: string }> }>;
  assert.equal(last[0].type, 'tool_result');
  assert.deepEqual(last[0].content!.map((c) => c.type), ['text', 'image']);
  assert.equal(last[1].type, 'text');
  assert.deepEqual(last[1].cache_control, { type: 'ephemeral' });
});

test('OpenAI: 画像を道具の結果に入れる形と、別のメッセージにする形', () => {
  const withRaw = history.map((m) => (m.role === 'assistant' ? { ...m, raw: [{ type: 'function_call', call_id: 'call_1', name: 'look', arguments: '{}' }] } : m));
  const a = toOpenAiInput(withRaw, true) as unknown as Array<Record<string, unknown>>;
  const out = a.find((x) => x.type === 'function_call_output')!;
  assert.ok(Array.isArray(out.output));
  assert.deepEqual((out.output as Array<{ type: string }>).map((p) => p.type), ['input_text', 'input_image']);
  const b = toOpenAiInput(withRaw, false) as unknown as Array<Record<string, unknown>>;
  const out2 = b.find((x) => x.type === 'function_call_output')!;
  assert.equal(out2.output, '画面');
  const imageMsg = b[b.indexOf(out2) + 1] as { role: string; content: Array<{ type: string }> };
  assert.equal(imageMsg.role, 'user');
  assert.ok(imageMsg.content.some((c) => c.type === 'input_image'));
});

test('進み具合の印は「考える → 一言 → 道具の前 → 道具の後」の順に届く', async () => {
  const done = { v: false };
  const tools: Array<AgentTool<null>> = [
    { name: 'look', description: '', parameters: {}, run: async () => '画面' },
    { name: 'finish', description: '', parameters: {}, run: async () => ((done.v = true), '✅ 保存') },
  ];
  const ai = fakeAi([{ text: '画面を見ます', calls: [{ id: 'a', name: 'look', input: {} }] }, { calls: [{ id: 'b', name: 'finish', input: {} }] }]);
  const seen: string[] = [];
  await runAgentLoop(
    baseOpts(ai, tools, done, {
      onThink: (n) => seen.push(`think ${n}`),
      onTurn: (n, said) => seen.push(`turn ${n} ${said}`),
      onCall: (c) => seen.push(`call ${c.name}`),
      onResult: (c, parts) => seen.push(`result ${c.name} ${parts[0].type === 'text' ? parts[0].text : ''}`),
    }),
  );
  assert.deepEqual(seen, ['think 1', 'turn 1 画面を見ます', 'call look', 'result look 画面', 'think 2', 'turn 2 ', 'call finish', 'result finish ✅ 保存']);
});

test('ターンの区切りごとに履歴を渡し、そこから history / startTurn で続けると同じ続きになる', async () => {
  const done = { v: false };
  const tools: Array<AgentTool<null>> = [
    { name: 'look', description: '', parameters: {}, run: async () => '画面' },
    { name: 'finish', description: '', parameters: {}, run: async () => ((done.v = true), '✅ 保存') },
  ];
  // 1 ターン目の後で止まった（2 ターン目の AI の呼び出しが落ちた = プロセスが終わった）
  const points: Array<{ n: number; messages: AgentMessage[] }> = [];
  const ai = fakeAi([{ calls: [{ id: 'a', name: 'look', input: {} }] }, new Error('止まった')]);
  await assert.rejects(runAgentLoop(baseOpts(ai, tools, done, { onCheckpoint: (n, m) => points.push({ n, messages: JSON.parse(JSON.stringify(m)) as AgentMessage[] }) })));
  assert.equal(points.length, 1);
  const saved = points[0];
  assert.equal(saved.n, 1);
  assert.deepEqual(saved.messages.map((m) => m.role), ['user', 'assistant', 'tool']);

  // 書いておいた履歴から続ける。区切りの後ろに再開の知らせを足して送る
  const again = fakeAi([{ calls: [{ id: 'b', name: 'finish', input: {} }] }]);
  const resumed = [...saved.messages.slice(1), { role: 'user' as const, parts: [{ type: 'text' as const, text: '開き直しました' }] }];
  const trace: TraceEntry[] = [];
  const r = await runAgentLoop(baseOpts(again, tools, done, { history: resumed, startTurn: saved.n, trace: (e) => trace.push(e) }));
  assert.equal(r.end.kind, 'done');
  assert.equal(r.turns, 2);
  assert.deepEqual(again.seen[0].messages.map((m) => m.role), ['user', 'assistant', 'tool', 'user']);
  assert.ok(!trace.some((e) => e.kind === 'start'), '続きからは start を書かない');
});

test('古い画面はまとめて置き換える（たまるまで履歴の途中を変えない＝キャッシュを壊さない）', () => {
  const screen = (n: number): AgentMessage => ({
    role: 'tool',
    results: [{ callId: `c${n}`, name: 'act', parts: [{ type: 'text', text: `✅ ${n}` }, { type: 'text', text: `画面${n}`, screen: true }] }],
  });
  const first: AgentMessage = { role: 'user', parts: [{ type: 'text', text: '依頼' }] };
  const prunedCount = (n: number) => {
    const msgs = [first, ...Array.from({ length: n }, (_, i) => screen(i + 1))];
    return pruneScreens(msgs).filter((m) => m.role === 'tool' && m.results[0].parts.some((p) => p.type === 'text' && p.text === PRUNED_SCREEN)).length;
  };
  // 直近 2 つ＋古いものが 4 つたまるまでは置き換えない。たまったら 4 つを一度に
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 9, 10].map(prunedCount), [0, 0, 0, 0, 0, 4, 4, 4, 8]);
  // 置き換えない間は、前のターンに送った履歴がそのまま次の頭になる
  const five = [first, ...Array.from({ length: 5 }, (_, i) => screen(i + 1))];
  assert.deepEqual(pruneScreens(five.slice(0, 5)), five.slice(0, 5));
});
