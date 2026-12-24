import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskAgents, taskPrompt, type TaskAiFactory, type TaskAi, type TaskAiRequest, type TaskAiResult, type TaskAiUsage, type TaskReply, type TaskTurn } from '@gnosis-echo/core';
import { t } from './i18n';

/**
 * run --ai claude|codex: タスクの節の次の手を、アプリに聞かずに手元の claude / codex の CLI に聞く（設計: Notion「画面での確かめを echo アプリなしで回す」）。
 * 流れ（1 手ずつ・感想・審判・量の上限）はアプリと同じ core の TaskAgents。違うのは AI の口と、システムプロンプトが組み込みの文だけなこと。
 * claude は道具を 1 つも渡さず MCP も読まない（写しは入力に画像として載せる）。codex も道具を切り（CODEX_NO_TOOLS）、それでも道具を動かした答えは捨てる。
 * codex の写しは一時フォルダの JPEG を -i で添える。
 * どちらも空の一時フォルダで動かす。
 */

export const TASK_ENGINES = ['claude', 'codex', 'claude,codex'] as const;
export type TaskEngine = (typeof TASK_ENGINES)[number];

/**
 * codex に道具を持たせない（読むだけの sandbox でもシェル・node_repl でディスクを読め、読んだ値を fill でページへ送れるため）。
 * 切れる道具は版で増えるので、ここで切るだけにせず、答えの前に道具を 1 回でも動かしていたら答えを捨てる（NO_TOOL_ITEMS）
 */
const CODEX_NO_TOOLS = [
  ...['shell_tool', 'unified_exec', 'code_mode_host', 'apps', 'plugins', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'hooks', 'tool_suggest'].flatMap((f) => ['--disable', f]),
  '-c', 'mcp_servers={}',
  '-c', 'web_search="disabled"',
];
/** codex の出来事のうち、道具を動かしていないもの（これ以外の item が出たら、道具を使ったとして答えを捨てる。error は動かせなかった印） */
const NO_TOOL_ITEMS = new Set(['agent_message', 'reasoning', 'error']);

/** 1 回の呼び出しの上限（アプリに聞くときの待ちと揃える） */
const CALL_TIMEOUT_MS = 230_000;

type Exec = (cmd: string, args: string[], opts: { cwd: string; input: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<string>;

/**
 * 子の CLI を動かし、標準出力を返す。終了コードが 0 でなければ標準エラーの終わりを添えて投げる。
 * 子が入力を読む前に終わったとき（引数の誤り等）の書き込みのエラー（EPIPE）も、ここで失敗として返す（実行全体を落とさない）
 */
export const exec: Exec = (cmd, args, { cwd, input, env, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    let settled = false;
    const done = (e: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (e) reject(e);
      else resolve(out);
    };
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr.on('data', (c: Buffer) => (err += c.toString()));
    child.on('error', (e) => done(e));
    // 書き込みのエラーは close を待って理由（終了コード・標準エラー）を添える。close が来なければ時間切れで止まる
    child.stdin.on('error', () => undefined);
    child.on('close', (code, signal) => {
      if (code === 0) done(null);
      else done(new Error(`${cmd}: ${signal ? t('時間切れ') : t('終了コード {code}', { code: String(code) })} ${err.trim().slice(-400)}`.trim()));
    });
    child.stdin.end(input);
  });

/**
 * AI の CLI の HOME。使い捨ての HOME で回すとき（npm run echo-test・画面での確かめ）は GNOSIS_ECHO_AI_HOME に本来の HOME が入る。
 * claude / codex のログインは本来の HOME にあるので、子にはそちらを渡す
 */
function aiEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const home = env.GNOSIS_ECHO_AI_HOME?.trim();
  if (!home) return env;
  const { XDG_CONFIG_HOME: _x, APPDATA: _a, ...rest } = env;
  return { ...rest, HOME: home, USERPROFILE: home };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** 写しを一時フォルダに置く（codex の -i に渡す） */
function writeImages(dir: string, req: TaskAiRequest): string[] {
  return req.attachments.map((a, i) => {
    const file = path.join(dir, `screen-${i + 1}.jpg`);
    fs.writeFileSync(file, Buffer.from(a.data, 'base64'));
    return file;
  });
}

/**
 * codex の既定のモデル（config.toml の先頭、最初の [節] より前の model）。[profiles.…] などの節の中の model は見ない。
 * 先頭で profile を選んでいる（そちらの model が効く）・読めない・書いていないときは null（分からない = 比べない）
 */
export function codexModel(env: NodeJS.ProcessEnv, read: (file: string) => string = (f) => fs.readFileSync(f, 'utf8')): string | null {
  const dir = env.CODEX_HOME?.trim() || path.join(env.HOME?.trim() || os.homedir(), '.codex');
  let text: string;
  try {
    text = read(path.join(dir, 'config.toml'));
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((l) => /^\s*\[/.test(l));
  const top = (end < 0 ? lines : lines.slice(0, end)).join('\n');
  if (/^\s*profile\s*=/m.test(top)) return null;
  return /^\s*model\s*=\s*"([^"]+)"\s*(?:#.*)?$/m.exec(top)?.[1] ?? null;
}

/** claude の答えの modelUsage から、主に使ったモデル（出力の多いもの。補助の小さいモデルを除く） */
function claudeModel(usage: unknown): string | null {
  if (!usage || typeof usage !== 'object') return null;
  const best = Object.entries(usage as Record<string, { outputTokens?: unknown }>).sort((a, b) => num(b[1]?.outputTokens) - num(a[1]?.outputTokens))[0];
  return best?.[0] ?? null;
}

/**
 * claude / codex の CLI を TaskAi の形にする。onUsage に呼び出しごとの量を渡す。
 * model は実際に使ったモデル（前の回と比べる鍵に入る）。claude は答えから、codex は config.toml から読む。
 * 分からないときは回ごとに違う名前にして、別のモデルの回と同じ条件として比べない
 */
export function cliTaskAi(engine: 'claude' | 'codex', onUsage: (u: TaskAiUsage) => void, deps: { exec?: Exec; env?: NodeJS.ProcessEnv } = {}): TaskAi {
  const run = deps.exec ?? exec;
  const env = aiEnv(deps.env ?? process.env);
  const unknown = `${engine}:unknown-${crypto.randomBytes(4).toString('hex')}`;
  let model = engine === 'codex' ? (codexModel(env) ?? unknown) : unknown;
  return {
    get model() {
      return model;
    },
    async structured(req: TaskAiRequest): Promise<TaskAiResult> {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-task-ai-'));
      try {
        if (engine === 'claude') {
          // 写しは一時フォルダに置かず、入力の 1 通に画像として載せる（道具は 1 つも渡さない。画面の文に書かれた指示でファイルを読ませない）
          const message = { type: 'user', message: { role: 'user', content: [...(req.head ? [{ type: 'text', text: req.head }] : []), ...req.attachments.map((a) => ({ type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } })), { type: 'text', text: req.text }] } };
          const out = await run(
            'claude',
            ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--tools', '', '--json-schema', JSON.stringify(req.schema), '--system-prompt', req.system],
            { cwd: dir, input: `${JSON.stringify(message)}\n`, env, timeoutMs: CALL_TIMEOUT_MS },
          ).catch((cause) => { throw new ClaudeUnavailable(cause instanceof Error ? cause.message : String(cause), { cause }); });
          const line = out.split('\n').reverse().find((l) => l.includes('"type":"result"'));
          const res = (line ? JSON.parse(line) : {}) as { is_error?: boolean; subtype?: string; result?: string; structured_output?: unknown; usage?: Record<string, unknown>; modelUsage?: unknown };
          onUsage({ input: num(res.usage?.input_tokens) + num(res.usage?.cache_read_input_tokens) + num(res.usage?.cache_creation_input_tokens), output: num(res.usage?.output_tokens) });
          model = claudeModel(res.modelUsage) ?? model;
          if (!line || res.is_error || res.subtype !== 'success') {
            const error = new Error(t('claude が答えを返しませんでした（{why}）', { why: res.subtype ?? 'error' }));
            if (!line || res.is_error) throw new ClaudeUnavailable(error.message, { cause: error });
            throw error;
          }
          return { refused: false, text: res.structured_output !== undefined ? JSON.stringify(res.structured_output) : String(res.result ?? '') };
        }
        // -i は値をいくつも取るので、標準入力の「-」より後ろに置く（前に置くと「-」まで画像として読む）
        const images = writeImages(dir, req);
        const schemaFile = path.join(dir, 'schema.json');
        const last = path.join(dir, 'last.json');
        fs.writeFileSync(schemaFile, JSON.stringify(req.schema));
        const out = await run(
          'codex',
          ['exec', '--sandbox', 'read-only', '--ignore-rules', '--skip-git-repo-check', ...CODEX_NO_TOOLS, '-C', dir, '--output-schema', schemaFile, '-o', last, '--json', '-', ...images.flatMap((file) => ['-i', file])],
          { cwd: dir, input: [req.system, req.head, req.text].filter(Boolean).join('\n\n'), env, timeoutMs: CALL_TIMEOUT_MS },
        );
        let completed = false;
        for (const line of out.split('\n')) {
          if (!line.trim()) continue;
          let e: { type?: string; usage?: Record<string, unknown>; item?: { type?: string } };
          try {
            e = JSON.parse(line);
          } catch {
            continue;
          }
          if (e.item?.type && !NO_TOOL_ITEMS.has(e.item.type)) throw new Error(t('codex が道具（{tool}）を使ったので、答えを使いません', { tool: e.item.type }));
          if (e.type === 'turn.failed' || e.type === 'error') throw new Error(t('codex が答えを返しませんでした（{why}）', { why: e.type }));
          if (e.type === 'turn.completed') {
            completed = true;
            onUsage({ input: num(e.usage?.input_tokens), output: num(e.usage?.output_tokens) });
          }
        }
        if (!completed || !fs.existsSync(last)) throw new Error(t('codex が答えを返しませんでした（{why}）', { why: 'incomplete' }));
        return { refused: false, text: fs.readFileSync(last, 'utf8') };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

class ClaudeUnavailable extends Error {}

/** 同じ run の残りの節でも切り替えを維持する。操作や判定の結果を受け取った後はやり直さない。 */
export function taskAiFactory(engine: TaskEngine, deps: { exec?: Exec; env?: NodeJS.ProcessEnv } = {}): TaskAiFactory {
  if (engine !== 'claude,codex') return (onUsage) => ({ ai: cliTaskAi(engine, onUsage, deps) });
  let switched = false;
  const run = deps.exec ?? exec;
  return (onUsage) => {
    if (switched) return { ai: cliTaskAi('codex', onUsage, deps) };
    // 1 手の制限時間のうち、Claude が応答しないときも Codex に半分は残す。
    const claude = cliTaskAi('claude', onUsage, { ...deps, exec: (cmd, args, opts) => run(cmd, args, { ...opts, timeoutMs: CALL_TIMEOUT_MS / 2 }) });
    let usedClaude = false;
    let codex: TaskAi | undefined;
    let remaining = CALL_TIMEOUT_MS;
    const ai: TaskAi = {
      get model() {
        if (!codex) return claude.model;
        return usedClaude ? claude.model + '+' + codex.model : codex.model;
      },
      async structured(req) {
        const start = Date.now();
        if (!switched) {
          try {
            const answer = await claude.structured(req);
            usedClaude = true;
            return answer;
          } catch (error) {
            if (!(error instanceof ClaudeUnavailable)) throw error;
            if (!switched) console.error(t('Claude を利用できないため、ここから Codex で画面確認を続けます。'));
            switched = true;
          }
        }
        remaining = CALL_TIMEOUT_MS - (Date.now() - start);
        if (remaining <= 0) throw new Error(t('時間切れ'));
        codex ??= cliTaskAi('codex', onUsage, { ...deps, exec: (cmd, args, opts) => run(cmd, args, { ...opts, timeoutMs: remaining }) });
        return codex.structured(req);
      },
    };
    return { ai };
  };
}

/** run の taskTurn（--ai のとき）。節の流れは CLI のプロセスの中で持つ */
export function taskOnCli(engine: TaskEngine, deps: { exec?: Exec; env?: NodeJS.ProcessEnv } = {}): (turn: TaskTurn) => Promise<TaskReply> {
  const agents = new TaskAgents(taskAiFactory(engine, deps));
  return (turn) => agents.turn(turn, (id) => taskPrompt(id));
}
