import Ajv from 'ajv';
import timers from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

/** Sleeps until the monotonic clock reaches `at`. Timers can fire early (Windows timer resolution),
 * so re-check the clock instead of trusting a single sleep. */
async function waitUntil(at, signal) {
  for (let left = at - performance.now(); left > 0; left = at - performance.now()) {
    await timers.setTimeout(Math.ceil(left), undefined, { signal });
  }
}

const ajv = new Ajv({ strict: true, allErrors: false }); // No coercion, defaults, or removal of extra properties.
export const unknownUsage = () => ({ inputTokens: null, outputTokens: null, cachedInputTokens: null, cacheCreationTokens: null, costUsd: null });
export const number = (value) => Number.isFinite(value) && value >= 0 ? value : null;
export function sumUsage(items) {
  return Object.fromEntries(Object.keys(unknownUsage()).map((key) => [key,
    items.length && items.every((u) => u[key] !== null) ? items.reduce((n, u) => n + u[key], 0) : null,
  ]));
}
export function failure(reason, retryable = false) {
  return Object.assign(new Error(reason), { reason, retryable });
}

/** generate({system, prompt, schema, cwd, timeoutMs?}) -> {output, usage, turns, durationMs, stopReason, attempts}.
 * Failure throws with the same metadata in error.result (without output). Unknown usage stays null.
 * Settings come from the caller, never from the reviewed checkout. */
export function provider(id, options, generate) {
  const config = { parallel: 4, timeoutMs: 900_000, intervalMs: 0, retries: 0, retryDelayMs: 1000, trainsOnInput: null, ...options };
  for (const [key, min] of Object.entries({ parallel: 1, timeoutMs: 1, intervalMs: 0, retries: 0, retryDelayMs: 0 })) {
    if (!Number.isSafeInteger(config[key]) || config[key] < min) throw new Error(`Invalid provider setting: ${key}`);
  }
  if (![true, false, null].includes(config.trainsOnInput)) throw new Error('Invalid trainsOnInput');
  let active = 0;
  let nextStart = 0;
  let startQueue = Promise.resolve();
  const waiting = [];
  function waitForStart(signal) {
    // Reserve only after the previous waiter has actually woken up. Reserving future
    // deadlines lets overdue timers start together when the event loop is busy.
    const ready = startQueue.then(async () => {
      signal?.throwIfAborted();
      await waitUntil(nextStart, signal);
      signal?.throwIfAborted();
      nextStart = performance.now() + config.intervalMs;
    });
    startQueue = ready.catch(() => {}); // An aborted send must not block later starts.
    return ready;
  }
  async function acquire() {
    if (active >= config.parallel) await new Promise((resolve) => waiting.push(resolve));
    else active++;
  }
  function release() {
    if (waiting.length) waiting.shift()();
    else active--;
  }
  return {
    id, config, trainsOnInput: config.trainsOnInput,
    async generate(request) {
      const validate = ajv.compile(request.schema);
      const timeoutMs = request.timeoutMs ?? config.timeoutMs;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid timeoutMs');
      await acquire();
      const started = Date.now();
      const attempts = [];
      const state = {}; // Bounds shared across retries of the same logical call.
      const turns = () => (attempts.length && attempts.every((a) => a.turns !== null) ? attempts.reduce((n, a) => n + a.turns, 0) : null);
      const result = () => ({ usage: sumUsage(attempts.map((a) => a.usage)), turns: turns(), durationMs: Date.now() - started, stopReason: attempts.at(-1)?.stopReason, attempts });
      try {
        for (let i = 0; ; i++) {
          await waitForStart();
          const controller = new AbortController();
          const ctx = { signal: controller.signal, usages: [], turns: null, stopReason: 'error', state,
            async beforeSend() {
              await waitForStart(controller.signal);
            },
          };
          const began = Date.now();
          let timer;
          try {
            const output = await Promise.race([
              generate(request, ctx),
              new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(failure('timeout')); }, timeoutMs); }),
            ]);
            if (!validate(output)) throw failure('invalid-schema');
            attempts.push({ usage: sumUsage(ctx.usages), turns: ctx.turns, durationMs: Date.now() - began, stopReason: ctx.stopReason });
            return { output, ...result() };
          } catch (error) {
            attempts.push({ usage: sumUsage(ctx.usages), turns: ctx.turns, durationMs: Date.now() - began, stopReason: error.reason ?? 'error' });
            if (!error.retryable || i >= config.retries) throw Object.assign(error, { result: result() });
          } finally { clearTimeout(timer); }
          await timers.setTimeout(config.retryDelayMs);
        }
      } finally { release(); }
    },
  };
}

/**
 * 1 回の呼び出しの記録（packages/protocol の CodeReviewResult.calls の 1 件と同じ形）。
 * inputTokens はキャッシュの読み書きも含めた入力の総数。測れないものは null（推測で埋めない）
 */
export function callRecord(ai, result) {
  const u = result?.usage ?? unknownUsage();
  // Claude の input_tokens はキャッシュを含まない。Codex・OpenAI 互換の入力はキャッシュを含んだ数
  const cache = [u.inputTokens, u.cachedInputTokens, u.cacheCreationTokens];
  const inputTokens = ai !== 'claude' ? u.inputTokens : cache.every((n) => n !== null) ? cache.reduce((a, b) => a + b, 0) : null;
  return { ai, turns: result?.turns ?? null, inputTokens, outputTokens: u.outputTokens, durationMs: result?.durationMs ?? 0, costUsd: u.costUsd };
}

/**
 * 今の流れ（workflow.mjs）が使う (prompt, tree, schema) => output の形にする。呼ぶたびに calls へ記録を足す（失敗した呼び出しも）
 */
export function asEngine(p, calls = []) {
  return async (prompt, tree, schema) => {
    try {
      const r = await p.generate({ prompt, schema, cwd: tree });
      calls.push(callRecord(p.id, r));
      return r.output;
    } catch (e) {
      calls.push(callRecord(p.id, e.result));
      throw e;
    }
  };
}
