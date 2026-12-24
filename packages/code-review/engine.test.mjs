import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { createProviders } from './engine/index.mjs';
import { provider, failure, unknownUsage } from './engine/provider.mjs';
import { run } from './engine/process.mjs';

const schema = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
const request = { system: 'review', prompt: 'inspect', schema, cwd: os.tmpdir() };
const good = { ok: true };

test('mock validates without filling, coercing or deleting fields', async () => {
  for (const value of [{}, { ok: 'true' }, { ...good, extra: 1 }, null]) {
    const p = createProviders({ mock: { response: value, retries: 2 } }).mock;
    await assert.rejects(p.generate(request), (e) => e.reason === 'invalid-schema' && e.result.attempts.length === 1 && e.result.usage.inputTokens === 0);
  }
  const p = createProviders({ mock: { response: good } }).mock;
  assert.equal(p.trainsOnInput, false);
  const result = await p.generate(request);
  assert.deepEqual(result.output, good);
  assert.equal(result.stopReason, 'mock');
  assert.equal(result.usage.costUsd, 0);
});

test('Claude preserves safety flags, schema, system and native usage', async () => {
  const p = createProviders({}, { run: async (cmd, args, opts) => {
    assert.equal(cmd, 'claude');
    for (const flag of ['--restricted', '--safe-mode', '--strict-mcp-config']) assert.ok(args.includes(flag));
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,Grep,Glob');
    assert.equal(args[args.indexOf('--system-prompt') + 1], 'review');
    assert.equal(opts.cwd, request.cwd);
    return JSON.stringify({ subtype: 'success', structured_output: good, usage: { input_tokens: 11, output_tokens: 4, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 }, total_cost_usd: 0.01 });
  } }).claude;
  const result = await p.generate(request);
  assert.deepEqual(result.usage, { inputTokens: 11, outputTokens: 4, cachedInputTokens: 2, cacheCreationTokens: 3, costUsd: 0.01 });
  assert.equal(result.stopReason, 'success');
  assert.equal(p.trainsOnInput, null);
});

test('Codex collects JSONL turn usage and removes schema/output files', async () => {
  let tmp;
  const p = createProviders({}, { run: async (cmd, args, opts) => {
    assert.equal(cmd, 'codex');
    for (const flag of ['--ignore-rules', '--skip-git-repo-check', '--json']) assert.ok(args.includes(flag));
    assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
    assert.deepEqual(JSON.parse(readFileSync(args[args.indexOf('--output-schema') + 1])), schema);
    const file = args[args.indexOf('-o') + 1];
    tmp = path.dirname(file);
    writeFileSync(file, JSON.stringify(good));
    opts.onLine(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 5, cached_input_tokens: 2 } }));
    return '';
  } }).codex;
  const result = await p.generate(request);
  assert.equal(result.usage.inputTokens, 12);
  assert.equal(result.usage.costUsd, null);
  assert.equal(result.stopReason, 'turn.completed');
  assert.equal(existsSync(tmp), false);
});

test('provider bounds concurrency, spaces starts, retries transient failures only, retains usage', async () => {
  let active = 0, max = 0, count = 0;
  const starts = [];
  const p = provider('test', { parallel: 2, intervalMs: 15, retries: 1, retryDelayMs: 1 }, async (_, ctx) => {
    starts.push(performance.now()); active++; max = Math.max(max, active);
    ctx.usages.push({ ...unknownUsage(), inputTokens: 2 });
    await sleep(25); active--;
    if (count++ === 0) throw failure('http-429', true);
    ctx.stopReason = 'stop'; return good;
  });
  const results = await Promise.all([p.generate(request), p.generate(request), p.generate(request)]);
  assert.equal(max, 2);
  assert.equal(starts.length, 4);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 10);
  assert.equal(results[0].usage.inputTokens, 4);
  assert.equal(results[0].attempts[0].stopReason, 'http-429');
});

// Advance the monotonic clock before delivering timers: this models a busy event loop,
// where several deadlines have passed by the time their callbacks can run.
function providerClock(t) {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return async (ms = 0) => {
    now += ms;
    t.mock.timers.tick(ms);
    await new Promise(setImmediate);
  };
}

test('provider spaces overdue starts from the actual previous start', async (t) => {
  const advance = providerClock(t);
  const starts = [];
  const p = provider('test', { parallel: 3, intervalMs: 15 }, async () => {
    starts.push(performance.now());
    return good;
  });
  const calls = Promise.all(Array.from({ length: 3 }, () => p.generate(request)));
  await advance();
  assert.deepEqual(starts, [1000]);
  await advance(80);
  assert.deepEqual(starts, [1000, 1080]);
  await advance(14);
  assert.equal(starts.length, 2);
  await advance(1);
  await calls;
  assert.deepEqual(starts, [1000, 1080, 1095]);
});

test('provider spaces follow-up sends after a delayed wakeup', async (t) => {
  const advance = providerClock(t);
  const starts = [];
  const p = provider('test', { intervalMs: 15 }, async (_, ctx) => {
    starts.push(performance.now());
    for (let i = 0; i < 2; i++) {
      await ctx.beforeSend();
      starts.push(performance.now());
    }
    return good;
  });
  const call = p.generate(request);
  await advance();
  await advance(80);
  assert.deepEqual(starts, [1000, 1080]);
  await advance(15);
  await call;
  assert.deepEqual(starts, [1000, 1080, 1095]);
});

test('provider shares start spacing across attempts, retries and follow-up sends', async (t) => {
  const advance = providerClock(t);
  const starts = [];
  const p = provider('test', { parallel: 2, intervalMs: 15, retries: 1, retryDelayMs: 0 }, async ({ prompt }, ctx) => {
    starts.push([prompt, performance.now()]);
    if (prompt === 'retry' && !ctx.state.retried) {
      ctx.state.retried = true;
      throw failure('http-429', true);
    }
    if (prompt === 'send') {
      await ctx.beforeSend();
      starts.push(['follow-up', performance.now()]);
    }
    return good;
  });
  const calls = Promise.all(['retry', 'send'].map((prompt) => p.generate({ ...request, prompt })));
  await advance();
  await advance(); // Deliver the retry delay, so the retry joins the same queue.
  await advance(80);
  assert.deepEqual(starts, [['retry', 1000], ['send', 1080]]);
  await advance(15);
  assert.deepEqual(starts, [['retry', 1000], ['send', 1080], ['retry', 1095]]);
  await advance(15);
  await calls;
  assert.deepEqual(starts.at(-1), ['follow-up', 1110]);
});

for (const queued of [false, true]) {
  test(`provider continues after an aborted follow-up send (${queued ? 'queued' : 'sleeping'})`, async (t) => {
    const advance = providerClock(t);
    const starts = [];
    const p = provider('test', { parallel: 2, intervalMs: 15 }, async ({ prompt }, ctx) => {
      starts.push([prompt, performance.now()]);
      if (prompt === 'abort') {
        await ctx.beforeSend();
        starts.push(['aborted follow-up', performance.now()]);
      }
      return good;
    });
    const aborted = assert.rejects(p.generate({ ...request, prompt: 'abort', timeoutMs: 5 }), { reason: 'timeout' });
    if (!queued) await advance();
    const healthy = p.generate({ ...request, prompt: 'healthy' });
    await advance();
    await advance(5);
    await aborted;
    await advance(10);
    await healthy;
    const next = p.generate({ ...request, prompt: 'next' });
    await advance();
    await advance(15);
    await next;
    assert.deepEqual(starts, [['abort', 1000], ['healthy', 1015], ['next', 1030]]);
  });
}

test('provider with zero interval still fills its parallel slots', async (t) => {
  const advance = providerClock(t);
  const starts = [];
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const p = provider('test', { parallel: 2, intervalMs: 0 }, async () => {
    starts.push(performance.now());
    await pending;
    return good;
  });
  const calls = Promise.all(Array.from({ length: 3 }, () => p.generate(request)));
  await advance();
  assert.deepEqual(starts, [1000, 1000]);
  finish();
  await calls;
  assert.deepEqual(starts, [1000, 1000, 1000]);
});

test('timeouts stop subprocesses and release provider slots; unknown usage is not zero', async () => {
  const p = provider('test', { parallel: 1, timeoutMs: 40 }, async (_, ctx) => {
    await run(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { cwd: os.tmpdir(), input: '', signal: ctx.signal });
    return good;
  });
  await assert.rejects(p.generate(request), (e) => e.reason === 'timeout' && e.result.usage.inputTokens === null);
  await assert.rejects(p.generate(request), { reason: 'timeout' });
});

test('Claude usage survives nonzero exit with a structured error result', async () => {
  const p = createProviders({}, { run: async (_, __, opts) => {
    opts.onLine(JSON.stringify({ type: 'result', is_error: true, api_error_status: 429, usage: { input_tokens: 7, output_tokens: 2 }, total_cost_usd: 0.01 }));
    throw failure('cli-error');
  } }).claude;
  await assert.rejects(p.generate(request), (e) => e.reason === 'rate-limit' && e.result.usage.inputTokens === 7 && e.result.usage.costUsd === 0.01);
});

test('Codex rejects failed/missing completion even when an output file exists', async () => {
  for (const events of [[], [{ type: 'turn.failed' }], [{ type: 'turn.completed', usage: { input_tokens: 9 } }, { type: 'error' }]]) {
    const p = createProviders({}, { run: async (_, args, opts) => {
      writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify(good));
      events.forEach((event) => opts.onLine(JSON.stringify(event)));
      return '';
    } }).codex;
    await assert.rejects(p.generate(request), { reason: 'codex-incomplete' });
  }
});

test('Codex keeps the usage-limit / auth reason when the CLI exits non-zero', async () => {
  for (const [message, reason] of [['You’ve hit your usage limit. Try again at Dec 27th.', 'rate-limit'], ['401 Unauthorized', 'auth']]) {
    const p = createProviders({ codex: { retries: 0 } }, { run: async (_, __, opts) => {
      opts.onLine(JSON.stringify({ type: 'error', message }));
      opts.onLine(JSON.stringify({ type: 'turn.failed', error: { message } }));
      throw failure('cli-error', true);
    } }).codex;
    await assert.rejects(p.generate(request), { reason });
  }
  const other = createProviders({ codex: { retries: 0 } }, { run: async () => { throw failure('cli-error', true); } }).codex;
  await assert.rejects(other.generate(request), { reason: 'cli-error' });
});

test('CLI retry settings retain usage from a structured rate limit', async () => {
  let count = 0;
  const p = createProviders({ claude: { retries: 1, retryDelayMs: 0 } }, { run: async (_, __, opts) => {
    if (!count++) {
      opts.onLine(JSON.stringify({ type: 'result', is_error: true, api_error_status: 429, usage: { input_tokens: 4, output_tokens: 0 } }));
      throw failure('cli-error');
    }
    return JSON.stringify({ subtype: 'success', structured_output: good, usage: { input_tokens: 5, output_tokens: 1 } });
  } }).claude;
  const result = await p.generate(request);
  assert.equal(result.usage.inputTokens, 9);
  assert.equal(result.attempts.length, 2);
});

test('呼び出しの記録は protocol の calls の形。Claude の入力はキャッシュを足し、測れないものは null', async () => {
  const { callRecord, asEngine } = await import('./engine/provider.mjs');
  assert.deepEqual(callRecord('claude', { usage: { inputTokens: 11, outputTokens: 4, cachedInputTokens: 2, cacheCreationTokens: 3, costUsd: 0.01 }, turns: 2, durationMs: 50 }), { ai: 'claude', turns: 2, inputTokens: 16, outputTokens: 4, durationMs: 50, costUsd: 0.01 });
  assert.deepEqual(callRecord('codex', { usage: { ...unknownUsage(), inputTokens: 12, outputTokens: 5, cachedInputTokens: 2 }, turns: 1, durationMs: 9 }), { ai: 'codex', turns: 1, inputTokens: 12, outputTokens: 5, durationMs: 9, costUsd: null });
  assert.equal(callRecord('claude', { usage: { ...unknownUsage(), inputTokens: 3 }, turns: null, durationMs: 1 }).inputTokens, null);
  assert.deepEqual(callRecord('claude', undefined), { ai: 'claude', turns: null, inputTokens: null, outputTokens: null, durationMs: 0, costUsd: null });
  const calls = [];
  const ok = asEngine(createProviders({ mock: { response: good } }).mock, calls);
  assert.deepEqual(await ok('p', os.tmpdir(), schema), good);
  const bad = asEngine(createProviders({ mock: { response: {} } }).mock, calls);
  await assert.rejects(bad('p', os.tmpdir(), schema), { reason: 'invalid-schema' });
  assert.deepEqual(calls.map((c) => [c.ai, c.turns, c.inputTokens]), [['mock', 1, 0], ['mock', 1, 0]]);
});

test('今の流れの claude は engine を通り、使用量を CALLS に残す。失敗は読める理由で返す（偽の CLI）', { skip: process.platform === 'win32' && '偽の CLI は sh で書く' }, async (t) => {
  const { mkdtempSync, rmSync, chmodSync } = await import('node:fs');
  const bin = mkdtempSync(path.join(os.tmpdir(), 'echo-fake-cli-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const answer = JSON.stringify({ subtype: 'success', structured_output: good, num_turns: 2, usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }, total_cost_usd: 0.02 });
  writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncat >/dev/null\nif [ -n "$FAKE_FAIL" ]; then exit 3; fi\nprintf '%s' '${answer}'\n`);
  chmodSync(path.join(bin, 'claude'), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  t.after(() => { process.env.PATH = before; delete process.env.FAKE_FAIL; });
  const { ENGINES, CALLS } = await import('./ai.mjs');
  assert.deepEqual(await ENGINES.claude('p', os.tmpdir(), schema), good);
  assert.deepEqual(CALLS.at(-1), { ai: 'claude', turns: 2, inputTokens: 8, outputTokens: 1, durationMs: CALLS.at(-1).durationMs, costUsd: 0.02 });
  process.env.FAKE_FAIL = '1';
  await assert.rejects(ENGINES.claude('p', os.tmpdir(), schema), { message: 'CLI がエラーで終わった' });
  assert.equal(CALLS.length, 2);
});
