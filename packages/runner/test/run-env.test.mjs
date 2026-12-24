// 環境ごとの値 {{env.X}}（#1072）: 環境変数だけで対象と値が替わり、valueFrom の秘密は録画以外の証拠（steps・trace・result.json・出力）に平文で残らない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Project, writeTestGraph } from '@gnosis-echo/core';
import { readZipEntries, scrubTrace, secretForms } from '../dist/trace-scrub.js';

const PASSWORD = 'password-secret-2b8e1d';
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));

async function serve(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.setHeader('Content-Type', 'text/html');
    res.end(`<h1>Case ${req.url.split('/')[2]?.split('?')[0]}</h1><input aria-label="PW"><p>${req.url}</p>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

function setup(t, url) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-run-env-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = new Project(root);
  project.writeConfig({ name: 'env', baseUrl: 'http://127.0.0.1:9', accounts: [], headed: false, stepTimeoutMs: 3000, env: { CASE_ID: '1' } });
  writeTestGraph(project, { id: 'env-check', title: 'Env', purpose: 'p', features: ['f'], nodes: [{ id: 'open', steps: [
    { action: 'goto', describe: '案件を開く', path: '/cases/{{env.CASE_ID}}' },
    { action: 'fill', describe: 'パスワード', role: 'textbox', name: 'PW', valueFrom: 'PW' },
  ] }, { id: 'check', after: ['open'], check: { confirms: 'f', causedBy: 'open', steps: [{ action: 'expectText', describe: '案件 {{env.CASE_ID}}', selector: 'h1', contains: 'Case {{env.CASE_ID}}' }] } }] });
  const env = { ...process.env, GNOSIS_ECHO_BASE_URL: url, GNOSIS_ECHO_ENV_CASE_ID: '777', GNOSIS_ECHO_SECRET_PW: PASSWORD, GNOSIS_ECHO_ORIGINS_PW: url };
  return { root, env };
}


/** 中身が trace.trace 1 つの zip（最小の形） */
function zipOf(text) {
  const zlib = process.getBuiltinModule('node:zlib');
  const body = Buffer.from(text);
  const comp = zlib.deflateRawSync(body);
  const name = Buffer.from('trace.trace');
  const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt32LE(zlib.crc32(body), 14); head.writeUInt32LE(comp.length, 18); head.writeUInt32LE(body.length, 22); head.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(zlib.crc32(body), 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(body.length, 24); cd.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + comp.length, 16);
  return Buffer.concat([head, name, comp, cd, name, end]);
}

const run = (root, env) => promisify(execFile)(process.execPath, [entry, '--workspace', root, '--test', 'env-check', '--run', 'r1'], { timeout: 40000, env }).catch((e) => e);

test('環境変数だけで対象と値が替わり、valueFrom の秘密は証拠に平文で残らない', { timeout: 60000 }, async (t) => {
  const { url, seen } = await serve(t);
  const { root, env } = setup(t, url);
  const r = await run(root, env);
  assert.ok(seen.includes('/cases/777'), JSON.stringify(seen));
  const dir = path.join(root, 'runs/r1/env-check');
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'passed', JSON.stringify(result.units));
  assert.equal(result.values['env.CASE_ID'], '777');
  const traces = fs.readdirSync(dir).filter((f) => f.startsWith('trace-'));
  assert.equal(traces.length, 1);
  const traceText = readZipEntries(fs.readFileSync(path.join(dir, traces[0]))).map((e) => e.data.toString('latin1')).join('\n');
  assert.match(traceText, /\/cases\/777/);
  const steps = fs.readFileSync(path.join(dir, 'steps.jsonl'), 'utf8');
  assert.match(steps, /案件 777/);
  for (const text of [r.stdout, r.stderr, JSON.stringify(result), steps, traceText]) {
    assert.doesNotMatch(text, new RegExp(PASSWORD));
  }
});

test('値が足りなければブラウザを開く前に入れ先を出して止める', { timeout: 30000 }, async (t) => {
  const { url, seen } = await serve(t);
  const { root, env } = setup(t, url);
  delete env.GNOSIS_ECHO_ENV_CASE_ID;
  const project = new Project(root);
  project.writeConfig({ ...project.readProjectConfig(), env: undefined });
  const r = await run(root, env);
  assert.equal(r.code, 2);
  assert.match(r.stdout + r.stderr, /GNOSIS_ECHO_ENV_CASE_ID/);
  assert.equal(seen.length, 0);
});

test('trace の書き直し: 値の書き方を全部消し、短い値・読めない trace は消す', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-scrub-'));
  try {
    const zlib = process.getBuiltinModule('node:zlib');
    const body = `{"value":"${PASSWORD}","t":131415926,"url":"/x?k=${encodeURIComponent('a b&' + PASSWORD)}"}`;
    const file = path.join(dir, 'trace.zip');
    fs.writeFileSync(file, zipOf(body));
    assert.equal(scrubTrace(file, ['a b&' + PASSWORD, PASSWORD, '31415926']), 'scrubbed');
    const text = readZipEntries(fs.readFileSync(file))[0].data.toString();
    // 文字列の中だけを消す。数字だけの値が数と偶然一致しても、数は書き換えない（JSON のまま読める）
    assert.deepEqual(JSON.parse(text), { value: '[redacted]', t: 131415926, url: '/x?k=[redacted]' });
    assert.equal(scrubTrace(file, []), 'kept');
    // 値が trace の形を決める欄（出来事の種類など）と同じなら、意味を壊さずに書き直せないので消す
    fs.writeFileSync(file, zipOf('{"type":"before","params":{"value":"before"}}'));
    assert.equal(scrubTrace(file, ['before']), 'unreadable');
    fs.writeFileSync(file, zipOf('{"type":"before","params":{"value":"secret-before"}}'));
    assert.equal(scrubTrace(file, ['secret-before']), 'scrubbed');
    assert.deepEqual(JSON.parse(readZipEntries(fs.readFileSync(file))[0].data.toString()), { type: 'before', params: { value: '[redacted]' } });
    assert.equal(scrubTrace(file, ['abc']), 'short');
    assert.equal(fs.existsSync(file), false);
    fs.writeFileSync(file, 'not a zip');
    assert.equal(scrubTrace(file, [PASSWORD]), 'unreadable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('フォームの送信の書き方（空白が +）も消す対象', () => {
  assert.ok(secretForms(['hello world!']).includes('hello+world%21'));
});

test('古い形のテスト（cases/）でも valueFrom の値は trace に残らない', { timeout: 60000 }, async (t) => {
  const { url } = await serve(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-run-env-case-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = new Project(root);
  project.writeConfig({ name: 'case', baseUrl: url, accounts: [], headed: false, stepTimeoutMs: 3000 });
  const node = project.createNode({ title: 'PW', test: true, steps: [
    { action: 'goto', describe: '開く', path: '/cases/1' },
    { action: 'fill', describe: 'パスワード', role: 'textbox', name: 'PW', valueFrom: 'PW' },
  ] });
  const r = await promisify(execFile)(process.execPath, [entry, '--workspace', root, '--case', node.id, '--run', 'r1'], { timeout: 40000, env: { ...process.env, GNOSIS_ECHO_SECRET_PW: PASSWORD, GNOSIS_ECHO_ORIGINS_PW: url } }).catch((e) => e);
  const trace = path.join(root, 'runs/r1', node.id, 'trace.zip');
  assert.ok(fs.existsSync(trace), r.stdout?.slice(0, 2000));
  const text = readZipEntries(fs.readFileSync(trace)).map((e) => e.data.toString('latin1')).join('\n');
  assert.match(text, /\[redacted\]/);
  assert.doesNotMatch(text, new RegExp(PASSWORD));
});

test('数字だけの秘密を入れた本物の trace も、書き直した後に 1 行ずつ JSON として読める', { timeout: 60000 }, async (t) => {
  const { url } = await serve(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-run-env-num-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = new Project(root);
  project.writeConfig({ name: 'num', baseUrl: url, accounts: [], headed: false, stepTimeoutMs: 3000, env: { SLUG: 'acme' } });
  writeTestGraph(project, { id: 'num', title: 'Num', purpose: 'p', features: ['f'], nodes: [{ id: 'open', makes: { org: 'org-{{env.SLUG}}' }, steps: [
    { action: 'goto', describe: '開く', path: '/cases/{{org}}' },
    { action: 'fill', describe: 'コード', role: 'textbox', name: 'PW', valueFrom: 'CODE' },
  ] }, { id: 'check', after: ['open'], check: { confirms: 'f', causedBy: 'open', steps: [{ action: 'expectText', describe: '型紙の値', selector: 'h1', contains: 'Case org-acme' }] } }] });
  const code = '123456';
  const r = await promisify(execFile)(process.execPath, [entry, '--workspace', root, '--test', 'num', '--run', 'r1'], { timeout: 40000, env: { ...process.env, GNOSIS_ECHO_SECRET_CODE: code, GNOSIS_ECHO_ORIGINS_CODE: url } }).catch((e) => e);
  const dir = path.join(root, 'runs/r1/num');
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  // makes の型紙の {{env.X}} も置き換わる
  assert.equal(result.status, 'passed', JSON.stringify(result.units) + r.stderr);
  assert.equal(result.values.org, 'org-acme');
  const trace = fs.readdirSync(dir).find((f) => f.startsWith('trace-'));
  for (const e of readZipEntries(fs.readFileSync(path.join(dir, trace)))) {
    const name = e.name.toString();
    if (!/\.(trace|network|stacks)$/.test(name)) continue;
    for (const line of e.data.toString('utf8').split('\n')) {
      if (!line) continue;
      const parsed = JSON.parse(line);
      assert.doesNotMatch(JSON.stringify(parsed).replace(/:\d+/g, ':#'), new RegExp(code), name);
    }
  }
});

test('秘密が「pass」のような短い語でも、合否・手の種類・証拠のファイル名は壊さない', { timeout: 60000 }, async (t) => {
  const { url } = await serve(t);
  const { root, env } = setup(t, url);
  const r = await run(root, { ...env, GNOSIS_ECHO_SECRET_PW: 'pass' });
  assert.equal(r.code ?? 0, 0, r.stderr);
  const dir = path.join(root, 'runs/r1/env-check');
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'passed');
  assert.ok(result.units.every((u) => u.status === 'passed'));
  assert.ok(result.trace && fs.existsSync(path.join(dir, result.trace)));
  assert.match(r.stdout, /"type":"step:start"/);
});
