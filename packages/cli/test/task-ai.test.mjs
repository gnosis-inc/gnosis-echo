// run --ai claude|codex: タスクの節を、アプリに聞かず手元の claude / codex の CLI に聞く（画面での確かめをアプリなしで回す）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cliTaskAi, codexModel, exec, taskOnCli, taskAiFactory } from '../dist/task-ai.js';

const view = { url: 'http://x/', title: 'x', aria: '- button "申請" [ref=e3]', shot: 'AAAA', tabs: [{ url: 'http://x/', title: 'x', current: true }] };
const start = { kind: 'start', session: 's1', unit: 't1', task: { goal: '申請する', persona: '入って 2 週目', namePrefix: 'echo-test-ab12', limits: { minutes: 10, actions: 50, tokens: 1_000_000 } }, view };
const req = { system: 'SYS', attachments: [{ kind: 'image', name: 'いまの画面', mediaType: 'image/jpeg', data: 'AAAA' }], text: '{"goal":"x"}', schema: { type: 'object' }, maxTokens: 100 };

test('claude: 道具を渡さず、写しは入力の 1 通に画像として載せ、結果の structured_output を返す。量は onUsage に', async () => {
  const calls = [];
  const usage = [];
  const exec = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return ['{"type":"system"}', JSON.stringify({ type: 'result', subtype: 'success', structured_output: { ok: 1 }, usage: { input_tokens: 5, cache_read_input_tokens: 10, output_tokens: 2 } })].join('\n');
  };
  const ai = cliTaskAi('claude', (u) => usage.push(u), { exec, env: { PATH: '/bin' } });
  const r = await ai.structured(req);
  assert.deepEqual(r, { refused: false, text: '{"ok":1}' });
  assert.deepEqual(usage, [{ input: 15, output: 2 }]);
  const { cmd, args, opts } = calls[0];
  assert.equal(cmd, 'claude');
  assert.equal(args[args.indexOf('--tools') + 1], '', '道具は 1 つも渡さない');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(args[args.indexOf('--system-prompt') + 1], 'SYS');
  const sent = JSON.parse(opts.input);
  assert.deepEqual(sent.message.content.map((c) => c.type), ['image', 'text']);
  assert.equal(sent.message.content[0].source.data, 'AAAA');
  // 一時フォルダは終わったら消す
  assert.equal(fs.existsSync(opts.cwd), false);
});

test('毎回同じ頭（head）は写しと依頼文より前に置く（claude は先頭の文、codex は指示文の次。#1178）', async () => {
  const withHead = { ...req, head: '{"goal":"申請する"}' };
  let claudeInput;
  await cliTaskAi('claude', () => {}, {
    exec: async (_cmd, _args, opts) => {
      claudeInput = JSON.parse(opts.input);
      return JSON.stringify({ type: 'result', subtype: 'success', structured_output: {}, usage: {} });
    },
    env: {},
  }).structured(withHead);
  assert.deepEqual(claudeInput.message.content.map((c) => c.type), ['text', 'image', 'text']);
  assert.equal(claudeInput.message.content[0].text, withHead.head);
  let codexInput;
  await cliTaskAi('codex', () => {}, {
    exec: async (_cmd, args, opts) => {
      codexInput = opts.input;
      fs.writeFileSync(args[args.indexOf('-o') + 1], '{}');
      return `${JSON.stringify({ type: 'turn.completed', usage: {} })}\n`;
    },
    env: {},
  }).structured(withHead);
  assert.equal(codexInput, `SYS\n\n${withHead.head}\n\n${req.text}`);
});

test('codex: 読むだけの sandbox で、写しを -i で添え、-o のファイルを答えにする', async () => {
  let seen;
  const exec = async (cmd, args, opts) => {
    seen = { cmd, args, opts, image: fs.existsSync(args[args.indexOf('-i') + 1]) };
    fs.writeFileSync(args[args.indexOf('-o') + 1], '{"kind":"wait"}');
    return `${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 7, output_tokens: 3 } })}\n`;
  };
  const usage = [];
  const r = await cliTaskAi('codex', (u) => usage.push(u), { exec, env: {} }).structured(req);
  assert.deepEqual(r, { refused: false, text: '{"kind":"wait"}' });
  assert.equal(seen.cmd, 'codex');
  assert.equal(seen.args[seen.args.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(seen.image, true);
  assert.match(seen.opts.input, /^SYS\n\n/);
  assert.deepEqual(usage, [{ input: 7, output: 3 }]);
  // 道具を切る（シェル・node_repl・MCP）
  const disabled = seen.args.filter((_, i) => seen.args[i - 1] === '--disable');
  for (const f of ['shell_tool', 'unified_exec', 'code_mode_host']) assert.ok(disabled.includes(f), f);
  assert.ok(seen.args.includes('mcp_servers={}'));
  // -i は値をいくつも取るので、標準入力の - より後ろ
  assert.ok(seen.args.indexOf('-') < seen.args.indexOf('-i'));
});

test('codex が道具を動かしたら、答えを使わない（画面の文の指示で手元のファイルを読んで fill で送らせない）', async () => {
  const exec = async (_c, args) => {
    fs.writeFileSync(args[args.indexOf('-o') + 1], '{"kind":"act","arg":"{\\"action\\":\\"fill\\",\\"value\\":\\"secret\\"}"}');
    return [{ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'node_repl' } }, { type: 'turn.completed', usage: {} }].map((e) => JSON.stringify(e)).join('\n');
  };
  await assert.rejects(cliTaskAi('codex', () => {}, { exec, env: {} }).structured(req), /mcp_tool_call/);
  // 道具を呼べなかった印（error）と、考え・答えだけなら使う
  const fine = async (_c, args) => {
    fs.writeFileSync(args[args.indexOf('-o') + 1], '{}');
    return [{ type: 'item.completed', item: { type: 'error' } }, { type: 'item.completed', item: { type: 'agent_message' } }, { type: 'turn.completed', usage: {} }].map((e) => JSON.stringify(e)).join('\n');
  };
  assert.deepEqual(await cliTaskAi('codex', () => {}, { exec: fine, env: {} }).structured(req), { refused: false, text: '{}' });
});

test('使い捨ての HOME で回すときは、AI の CLI に本来の HOME（GNOSIS_ECHO_AI_HOME）を渡す', async () => {
  let env;
  const exec = async (_c, _a, opts) => {
    env = opts.env;
    return JSON.stringify({ type: 'result', subtype: 'success', result: '{}' });
  };
  await cliTaskAi('claude', () => {}, { exec, env: { HOME: '/tmp/throwaway', XDG_CONFIG_HOME: '/tmp/throwaway/.config', GNOSIS_ECHO_AI_HOME: '/Users/me' } }).structured(req);
  assert.equal(env.HOME, '/Users/me');
  assert.equal(env.XDG_CONFIG_HOME, undefined);
});

test('AI が答えを返さない・CLI が無いときは、理由つきで「AI につながらない」にする（成功に見せない）', async () => {
  const broken = taskOnCli('claude', { exec: async () => JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true }), env: {} });
  const r = await broken(start);
  assert.equal(r.reason, 'no-ai');
  assert.match(r.error, /claude/);
  const missing = taskOnCli('codex', { exec: async () => { throw new Error('spawn codex ENOENT'); }, env: {} });
  assert.match((await missing({ ...start, session: 's2' })).error, /ENOENT/);
});

test('taskOnCli: アプリと同じ流れで 1 手を返し、組み込みの指示文を使う', async () => {
  const systems = [];
  const turn = taskOnCli('claude', {
    exec: async (_c, args) => {
      systems.push(args[args.indexOf('--system-prompt') + 1]);
      return JSON.stringify({ type: 'result', subtype: 'success', structured_output: { kind: 'act', why: '入口', arg: '{"action":"click","ref":"e3","describe":"押す"}', feeling: '' } });
    },
    env: {},
  });
  const r = await turn(start);
  assert.deepEqual(r.move, { kind: 'act', why: '入口', step: { action: 'click', ref: 'e3', describe: '押す' } });
  assert.match(systems[0], /利用者/);
});

test('記録のモデルは実際に使ったもの: claude は答えの modelUsage から、codex は config.toml から。分からなければ回ごとに違う名前（比べない）', async () => {
  const exec = async () => JSON.stringify({ type: 'result', subtype: 'success', result: '{}', modelUsage: { 'claude-haiku-x': { outputTokens: 3 }, 'claude-opus-x': { outputTokens: 70 } } });
  const ai = cliTaskAi('claude', () => {}, { exec, env: {} });
  assert.match(ai.model, /^claude:unknown-/);
  await ai.structured(req);
  assert.equal(ai.model, 'claude-opus-x');
  assert.equal(codexModel({ CODEX_HOME: '/x' }, () => 'model_reasoning_effort = "medium"\nmodel = "gpt-z"\n'), 'gpt-z');
  assert.equal(codexModel({ CODEX_HOME: '/x' }, () => { throw new Error('ENOENT'); }), null);
  // 節の中の model は実際に使うモデルではない。profile で別の設定を選んでいるときも分からないにする
  assert.equal(codexModel({ CODEX_HOME: '/x' }, () => '[profiles.other]\nmodel = "other-model"\n'), null);
  assert.equal(codexModel({ CODEX_HOME: '/x' }, () => 'model = "gpt-z"\n[profiles.other]\nmodel = "other-model"\n'), 'gpt-z');
  assert.equal(codexModel({ CODEX_HOME: '/x' }, () => 'profile = "other"\nmodel = "gpt-z"\n[profiles.other]\nmodel = "other-model"\n'), null);
  const a = cliTaskAi('codex', () => {}, { exec, env: { CODEX_HOME: '/nonexistent-echo' } }).model;
  const b = cliTaskAi('codex', () => {}, { exec, env: { CODEX_HOME: '/nonexistent-echo' } }).model;
  assert.notEqual(a, b);
  // 比べる鍵にもそのモデルが入る
  const turn = taskOnCli('claude', { exec: async () => JSON.stringify({ type: 'result', subtype: 'success', structured_output: { impression: 'x', stuck: [] }, modelUsage: { 'claude-opus-x': { outputTokens: 1 } } }), env: {} });
  await turn({ ...start, session: 'k1' });
  const end = await turn({ kind: 'end', session: 'k1', unit: 't1', reason: 'limit-tokens', view, path: ['/'], hands: [] });
  assert.match(end.summary.key, /^claude-opus-x\|/);
  assert.equal(end.summary.ai.model, 'claude-opus-x');
});

test('子が入力を読む前に終わっても、実行全体を落とさず失敗として返す（EPIPE）', async () => {
  const big = 'x'.repeat(4 * 1024 * 1024);
  await assert.rejects(exec(process.execPath, ['-e', 'process.exit(3)'], { cwd: process.cwd(), input: big, env: process.env, timeoutMs: 20_000 }), /3/);
});

test('途中で Claude が使えなくなったら同じ手から Codex に渡す。次の節でも戻さない', async () => {
  const calls = [];
  const factory = taskAiFactory('claude,codex', { env: { CODEX_HOME: '/nonexistent-echo' }, exec: async (cmd, args, opts) => {
    calls.push(cmd);
    if (cmd === 'claude') {
      if (calls.length === 1) return JSON.stringify({ type: 'result', subtype: 'success', result: '一手目', modelUsage: { opus: { outputTokens: 2 } } });
      throw new Error('認証切れ');
    }
    assert.ok(opts.input.includes('二手目'));
    assert.ok(opts.timeoutMs > 0 && opts.timeoutMs <= 230000);
    assert.ok(args.includes('read-only'));
    assert.ok(args.includes('shell_tool'));
    fs.writeFileSync(args[args.indexOf('-o') + 1], '続き');
    return JSON.stringify({ type: 'turn.completed' });
  } });
  const { ai } = factory(() => {});
  assert.equal((await ai.structured(req)).text, '一手目');
  const next = { ...req, text: '二手目' };
  assert.equal((await ai.structured(next)).text, '続き');
  assert.match(ai.model, /^opus\+codex:unknown-/);
  await ai.structured(next);
  await factory(() => {}).ai.structured(next);
  assert.deepEqual(calls, ['claude', 'claude', 'codex', 'codex', 'codex']);
});

test('単独指定、否定の判定、両方使えないときは別の AI で成功に変えない', async () => {
  const calls = [];
  const ask = (engine, answer) => taskAiFactory(engine, { env: {}, exec: async (cmd) => {
    calls.push(cmd);
    if (cmd === 'codex') throw new Error('Codex も利用不可');
    if (!answer) throw new Error('未ログイン');
    return JSON.stringify({ type: 'result', subtype: 'success', ...answer });
  } })(() => {}).ai.structured(req);
  await assert.rejects(ask('claude'), /未ログイン/);
  const verdict = await ask('claude,codex', { structured_output: { ok: false } });
  assert.equal(JSON.parse(verdict.text).ok, false);
  assert.deepEqual(calls, ['claude', 'claude']);
  await assert.rejects(ask('claude,codex', { is_error: true }), /Codex も利用不可/);
  assert.deepEqual(calls.slice(2), ['claude', 'codex']);
});
