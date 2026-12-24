import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProviders } from './engine/index.mjs';
import { readSource, MAX_BYTES } from './engine/openai.mjs';
import { extractTree } from './src/temp-tree.mjs';
import { DIFF_FILE } from './constants.mjs';

const schema = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
const request = { system: 'review', prompt: 'inspect', schema, cwd: os.tmpdir() };
const good = { ok: true };
const response = (reply, usage = { prompt_tokens: 10, completion_tokens: 3 }, finish_reason = 'stop') => new Response(JSON.stringify({ choices: [{ finish_reason, message: { content: JSON.stringify(reply) } }], usage }));
function tree(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-provider-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  writeFileSync(path.join(dir, 'source.txt'), 'tracked text');
  execFileSync('git', ['add', '.'], { cwd: dir });
  return dir;
}
const http = (dependencies, config = {}) => createProviders({ openai: { baseUrl: 'http://127.0.0.1/v1', model: 'test', trainsOnInput: false, ...config } }, { scan: () => false, ...dependencies }).openai;

test('HTTP reads only checked sources, rescans every request, sums usage', async (t) => {
  const cwd = tree(t), bodies = [], scans = [];
  const p = http({ scan: (text) => { scans.push(text); return false; }, fetch: async (_, init) => {
    assert.equal(init.redirect, 'error');
    bodies.push(JSON.parse(init.body));
    return response(bodies.length === 1 ? { read: ['source.txt'] } : { result: good });
  } });
  const result = await p.generate({ ...request, cwd });
  assert.equal(bodies.length, 2);
  assert.equal(scans.length, 4);
  assert.match(bodies[1].messages[1].content, /tracked text/);
  assert.equal(result.usage.inputTokens, 20);
  assert.equal(result.usage.outputTokens, 6);
  assert.deepEqual(result.output, good);
});

test('HTTP は git のリポジトリでない作業フォルダー（レビューの書き出し先）でも読める', async (t) => {
  const repo = tree(t);
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repo });
  const { tree: cwd, cleanup } = extractTree({ root: repo, rev: 'HEAD', prefix: 'echo-provider-extract-' });
  t.after(cleanup);
  writeFileSync(path.join(cwd, DIFF_FILE), 'diff text');
  const bodies = [];
  const p = http({ fetch: async (_, init) => {
    bodies.push(JSON.parse(init.body));
    return response(bodies.length === 1 ? { read: ['source.txt'] } : { result: good });
  } });
  const result = await p.generate({ ...request, cwd });
  assert.deepEqual(JSON.parse(bodies[0].messages[1].content).files, ['source.txt'], '差分の全文は一覧に入れない（前の worktree と同じ）');
  assert.match(bodies[1].messages[1].content, /tracked text/);
  assert.deepEqual(result.output, good);
});

test('paths, symlinks (including parents), untracked and binary sources are refused', (t) => {
  const cwd = tree(t);
  mkdirSync(path.join(cwd, 'dir'));
  writeFileSync(path.join(cwd, 'dir', 'file'), 'data');
  symlinkSync('dir', path.join(cwd, 'link'), 'dir');
  symlinkSync('source.txt', path.join(cwd, 'symlink'));
  writeFileSync(path.join(cwd, 'binary'), Buffer.from([0]));
  for (const name of ['../source.txt', '/etc/passwd', 'C:\\secret', 'link/file', 'symlink', 'binary', 'dir/../source.txt']) {
    assert.throws(() => readSource(cwd, name, new Set([name])));
  }
  assert.throws(() => readSource(cwd, 'source.txt', new Set()));
  assert.throws(() => readSource(cwd, 'source.txt', new Set(['source.txt']), 2));
});

test('HTTP fails closed for secrets, scan errors, budget, malformed envelopes and non-stop answers', async (t) => {
  const cwd = tree(t);
  for (const scan of [() => true, () => { throw new Error('scanner unavailable'); }]) {
    await assert.rejects(http({ scan, fetch: () => assert.fail('must not send') }).generate({ ...request, cwd }));
  }
  await assert.rejects(http({ fetch: () => assert.fail('too large') }).generate({ ...request, cwd, prompt: 'a'.repeat(MAX_BYTES) }), { reason: 'input-limit' });
  for (const reply of [{ result: {} }, { result: good, read: [] }, { read: [] }, { read: Array(21).fill('source.txt') }, { read: ['untracked'] }]) {
    await assert.rejects(http({ fetch: async () => response(reply) }).generate({ ...request, cwd }));
  }
  await assert.rejects(http({ fetch: async () => response({ result: good }, undefined, 'length') }).generate({ ...request, cwd }), (e) => e.result.usage.inputTokens === 10 && e.reason === 'incomplete');
  let sent = 0;
  await assert.rejects(http({ scan: () => sent > 0, fetch: async () => { sent++; return response({ read: ['source.txt'] }); } }).generate({ ...request, cwd }), { reason: 'secret-detected' });
  assert.equal(sent, 1);
});

test('HTTP limits round trips and refuses repeated reads', async (t) => {
  const cwd = tree(t);
  for (let i = 0; i < 16; i++) writeFileSync(path.join(cwd, `${i}.txt`), 'x');
  execFileSync('git', ['add', '.'], { cwd });
  let count = 0;
  await assert.rejects(http({ fetch: async () => response({ read: [`${count++}.txt`] }) }).generate({ ...request, cwd }), { reason: 'round-limit' });
  assert.equal(count, 16);
  await assert.rejects(http({ fetch: async () => response({ read: ['source.txt'] }) }).generate({ ...request, cwd }), { reason: 'repeated-read' });
});

test('HTTP transient retry, no redirect and missing usage', async (t) => {
  const cwd = tree(t);
  let calls = 0;
  const p = http({ fetch: async () => ++calls === 1 ? new Response('', { status: 429 }) : response({ result: good }, null) }, { retries: 1, retryDelayMs: 0 });
  const result = await p.generate({ ...request, cwd });
  assert.equal(result.attempts.length, 2);
  assert.equal(result.usage.inputTokens, null);
  await assert.rejects(http({ fetch: () => assert.fail('unsafe endpoint') }, { baseUrl: 'http://example.com/v1' }).generate({ ...request, cwd }), { reason: 'unsafe-endpoint' });
});

test('real HTTP sends JSON and authorization, refuses redirects, and aborts a stalled body', async (t) => {
  const { createServer } = await import('node:http');
  const cwd = tree(t);
  let mode = 'ok', seen = 0;
  const server = createServer(async (req, res) => {
    seen++;
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer test-only');
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.equal(JSON.parse(body).model, 'test');
    if (mode === 'redirect') { res.writeHead(302, { Location: '/elsewhere' }); res.end(); }
    else if (mode === 'stall') { res.writeHead(200); res.write('{'); }
    else res.end(await response({ result: good }).text());
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const p = http({}, { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test-only' });
  assert.deepEqual((await p.generate({ ...request, cwd })).output, good);
  mode = 'redirect';
  await assert.rejects(p.generate({ ...request, cwd }));
  assert.equal(seen, 2);
  mode = 'stall';
  await assert.rejects(p.generate({ ...request, cwd, timeoutMs: 40 }), (e) => e.result.stopReason === 'timeout');
});

test('HTTP retry cannot multiply the 16-request limit', async (t) => {
  const cwd = tree(t);
  let count = 0;
  await assert.rejects(http({ fetch: async () => { count++; return new Response('', { status: 503 }); } }, { retries: 20, retryDelayMs: 0 }).generate({ ...request, cwd }), { reason: 'round-limit' });
  assert.equal(count, 16);
});

test('raw source secrets cannot hide behind JSON escaping (real gitleaks)', { skip: spawnSync('gitleaks', ['version']).status !== 0 && 'gitleaks is not installed' }, async (t) => {
  const { createHash } = await import('node:crypto');
  const { leaks } = await import('./safety.mjs');
  const cwd = tree(t);
  const secret = 'api_key = "' + createHash('sha256').update('public synthetic regression fixture').digest('hex') + '"';
  assert.equal(leaks(secret), true);
  const encoded = JSON.stringify({ messages: [{ content: JSON.stringify({ sources: { 'source.txt': secret } }) }] });
  assert.equal(leaks(encoded), false); // Regression: scanning only the wire format misses it.
  writeFileSync(path.join(cwd, 'source.txt'), secret);
  let sent = 0;
  await assert.rejects(http({ scan: leaks, fetch: async () => { sent++; return response({ read: ['source.txt'] }); } }).generate({ ...request, cwd }), { reason: 'secret-detected' });
  assert.equal(sent, 1);
});

test('the scanner receives raw file text before the next HTTP send', async (t) => {
  const cwd = tree(t), raw = 'const demo = "needs-raw-scan"';
  writeFileSync(path.join(cwd, 'source.txt'), raw);
  let sent = 0;
  await assert.rejects(http({ scan: (text) => text.includes(raw), fetch: async () => { sent++; return response({ read: ['source.txt'] }); } }).generate({ ...request, cwd }), { reason: 'secret-detected' });
  assert.equal(sent, 1);
});


test('学習に使うかが不明・同意が片方だけ・読めないなら送らない。両方の同意があれば送る（送るたびに読み直す）', async (t) => {
  const cwd = tree(t);
  const yes = async () => ({ engines: { openai: { allowTraining: true } } });
  const no = async () => ({ engines: { openai: { allowTraining: false } } });
  const broken = async () => { throw new Error('unreadable'); };
  for (const [config, deps, reason] of [
    [{ trainsOnInput: null }, {}, 'unknown-training-policy'],
    [{ trainsOnInput: true }, {}, 'training-consent-required'],
    [{ trainsOnInput: true }, { loadRepository: yes, loadOwner: no }, 'training-consent-required'],
    [{ trainsOnInput: true }, { loadRepository: no, loadOwner: yes }, 'training-consent-required'],
    [{ trainsOnInput: true }, { loadRepository: yes, loadOwner: broken }, 'training-consent-required'],
  ]) {
    await assert.rejects(http({ fetch: () => assert.fail('must not send'), ...deps }, config).generate({ ...request, cwd }), { reason });
  }
  let reads = 0;
  const owner = async () => (++reads > 1 ? { engines: {} } : { engines: { openai: { allowTraining: true } } });
  let sent = 0;
  await assert.rejects(http({ loadRepository: yes, loadOwner: owner, fetch: async () => { sent++; return response({ read: ['source.txt'] }); } }, { trainsOnInput: true }).generate({ ...request, cwd }), { reason: 'training-consent-required' });
  assert.equal(sent, 0, '最初の確認の直後に取り消されたら、1 回目も送らない');
  const ok = await http({ loadRepository: yes, loadOwner: yes, fetch: async () => response({ result: good }) }, { trainsOnInput: true }).generate({ ...request, cwd });
  assert.deepEqual(ok.output, good);
});
