import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { provider, failure, number, unknownUsage } from './provider.mjs';
import { run } from './process.mjs';
import { openaiTransport } from './openai.mjs';

const AUTH = /\b40[13]\b|unauthori[sz]ed|forbidden|not logged in|log ?in|invalid api key|credential|authenticat/i;
const LIMIT = /\b429\b|rate.?limit|usage.?limit|quota|too many requests/i;

/** claude の失敗の分類（認証切れ・利用上限・その他）。結果の文は分類にだけ使い、外へ出さない */
export function claudeReason(res) {
  if (res?.api_error_status === 429) return 'rate-limit';
  if ([401, 403].includes(res?.api_error_status)) return 'auth';
  const text = typeof res?.result === 'string' ? res.result : '';
  if (AUTH.test(text)) return 'auth';
  if (LIMIT.test(text)) return 'rate-limit';
  return 'claude-error';
}

/** codex の失敗のイベントの分類。分からなければ null */
export function codexReason(event) {
  const text = [event?.message, event?.error?.message, event?.error?.code].filter((x) => typeof x === 'string').join(' ');
  if (LIMIT.test(text)) return 'rate-limit';
  if (AUTH.test(text)) return 'auth';
  return null;
}

export function createProviders(config = {}, dependencies = {}) {
  const execute = dependencies.run ?? run;
  return {
    claude: provider('claude', config.claude, async ({ system = '', prompt, schema, cwd }, ctx) => {
      let res;
      const capture = (value) => {
        res = value;
        ctx.usages = [{ inputTokens: number(res.usage?.input_tokens), outputTokens: number(res.usage?.output_tokens), cachedInputTokens: number(res.usage?.cache_read_input_tokens), cacheCreationTokens: number(res.usage?.cache_creation_input_tokens), costUsd: number(res.total_cost_usd) }];
        ctx.stopReason = res.stop_reason ?? res.subtype ?? 'unknown';
        ctx.turns = number(res.num_turns);
      };
      try {
        const out = await execute('claude', ['-p', '--restricted', '--safe-mode', '--strict-mcp-config', '--tools', 'Read,Grep,Glob', '--output-format', 'json', '--json-schema', JSON.stringify(schema), ...(system ? ['--system-prompt', system] : [])], {
          cwd, input: prompt, signal: ctx.signal,
          onLine(line) { try { const value = JSON.parse(line); if (value.type === 'result') capture(value); } catch {} },
        });
        capture(JSON.parse(out));
      } catch (error) {
        if (res?.is_error) throw failure(claudeReason(res), res.api_error_status === 429 || res.api_error_status >= 500);
        throw error;
      }
      if (res.is_error || (res.subtype && res.subtype !== 'success')) throw failure(claudeReason(res));
      return res.structured_output ?? JSON.parse(res.result);
    }),
    codex: provider('codex', config.codex, async ({ system = '', prompt, schema, cwd }, ctx) => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-review-'));
      try {
        const schemaFile = path.join(tmp, 'schema.json'), last = path.join(tmp, 'last.json');
        writeFileSync(schemaFile, JSON.stringify(schema));
        let completed = false, failed = false, reason = 'codex-incomplete';
        await execute('codex', ['exec', '--sandbox', 'read-only', '--ignore-rules', '--skip-git-repo-check', '-C', cwd, '--output-schema', schemaFile, '-o', last, '--json', '-'], {
          cwd, input: [system, prompt].filter(Boolean).join('\n\n'), signal: ctx.signal,
          onLine(line) {
            if (!line.trim()) return;
            const event = JSON.parse(line);
            if (event.type === 'turn.failed' || event.type === 'error') {
              failed = true;
              // 中身（メッセージ）は外へ出さず、切り替えの理由の分類だけを取る
              reason = codexReason(event) ?? reason;
            }
            if (event.type === 'turn.completed') {
              completed = true;
              ctx.turns = (ctx.turns ?? 0) + 1;
              ctx.usages.push({ ...unknownUsage(), inputTokens: number(event.usage?.input_tokens), outputTokens: number(event.usage?.output_tokens), cachedInputTokens: number(event.usage?.cached_input_tokens) });
            }
          },
        }).catch((error) => {
          // 上限・認証で codex は 0 以外で終わる。読んだイベントで分類できていれば、その分類で落とす
          // （CLI の失敗のままだと「その他」になり、別の AI への切り替えが止まる）
          if (failed && (reason === 'rate-limit' || reason === 'auth')) throw failure(reason, reason === 'rate-limit');
          throw error;
        });
        if (!completed || failed) throw failure(reason, reason === 'codex-incomplete' || reason === 'rate-limit');
        ctx.stopReason = 'turn.completed';
        return JSON.parse(readFileSync(last, 'utf8'));
      } finally { rmSync(tmp, { recursive: true, force: true }); }
    }),
    openai: provider('openai', config.openai, openaiTransport(config.openai ?? {}, dependencies)),
    mock: provider('mock', { ...config.mock, trainsOnInput: false }, async (request, ctx) => {
      ctx.usages.push({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, costUsd: 0 });
      ctx.stopReason = 'mock';
      ctx.turns = 1;
      const response = config.mock?.response;
      return structuredClone(typeof response === 'function' ? await response(request) : response);
    }),
  };
}
