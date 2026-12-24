import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Project, writeTestGraph, inboxPreview, redactMailText } from '@gnosis-echo/core';

test('email previews conceal standalone codes and authentication links', () => {
  const shown = inboxPreview({ from: 'qa@test.invalid', to: 'user@test.invalid', subject: '314159', at: new Date(), text: 'Verify 271828 at https://app.test/login/private-token?code=secret' });
  assert.doesNotMatch(JSON.stringify(shown), /314159|271828|private-token|code=secret/);
  assert.equal(redactMailText('123 456'), '●●●●●●');
});

// ランナーを 1 回起こして chromium を開く。社内の Windows の CI では普段 17 秒かかるので、上限はその数倍にしておく
test('email extraction works, while result/steps/events redact its value', { timeout: 90000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mail-record-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let used = false;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/v1/messages')) return res.end(JSON.stringify({ messages: [{ ID: 'one', Created: new Date().toISOString(), Subject: 'verification code 314159' }] }));
    if (req.url.startsWith('/api/v1/message/')) return res.end(JSON.stringify({ Text: 'code 314159. https://app.test/secret-link' }));
    if (req.url === '/verify/314159') used = true;
    res.setHeader('Content-Type', 'text/html'); res.end('<h1>Done</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const project = new Project(root);
  project.writeConfig({ name: 'mail', baseUrl: url, accounts: [], headed: false, stepTimeoutMs: 3000, inboxes: [{ id: 'mail', kind: 'mailpit', url }] });
  writeTestGraph(project, { id: 'mail-check', title: 'Mail check', purpose: 'Use an email code', features: ['verification'], nodes: [{ id: 'read', steps: [
    { action: 'expectMessage', describe: 'Wait for mail', inbox: 'mail', take: { name: 'code', pattern: 'code (\\d{6})' } },
    { action: 'goto', describe: 'Verify {{code}}', path: '/verify/{{code}}' },
  ] }, { id: 'check', after: ['read'], check: { confirms: 'verification', causedBy: 'read', steps: [{ action: 'expectVisible', describe: 'Done', text: 'Done' }] } }] });
  const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const result = await promisify(execFile)(process.execPath, [entry, '--workspace', root, '--test', 'mail-check', '--run', 'r1'], { timeout: 80000 });
  assert.equal(used, true);
  const directory = path.join(root, 'runs/r1/mail-check');
  for (const output of [result.stdout, result.stderr, fs.readFileSync(path.join(directory, 'result.json'), 'utf8'), fs.readFileSync(path.join(directory, 'steps.jsonl'), 'utf8')]) assert.doesNotMatch(output, /314159|secret-link/);
});

test('AI explore keeps mail values internal and conceals take failures', { timeout: 30000 }, async (t) => {
  const { explore } = await import('../dist/explore.js');
  const { WorkspaceConfig } = await import('@gnosis-echo/core');
  let used = false;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/v1/messages')) return res.end(JSON.stringify({ messages: [{ ID: 'one', Created: new Date().toISOString(), Subject: 'code 314159' }] }));
    if (req.url.startsWith('/api/v1/message/')) return res.end(JSON.stringify({ Text: 'code 314159 https://app.test/secret-link' }));
    if (req.url === '/verify/314159') used = true;
    // 探検は画面の中身（aria）が 200 字に満たないと、出そろうのを上限（10 秒）まで待つ（snapshot.ts の settlePage）。
    // 一行だけの画面だと毎回その上限を待ち、遅い PC ではテストの上限に届いていたので、ふつうの画面くらいの中身にする
    res.setHeader('Content-Type', 'text/html'); res.end(`<h1>Done</h1><ul>${Array.from({ length: 12 }, (_, i) => `<li>Item ${i + 1} of the verification page</li>`).join('')}</ul>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const events = []; const waiters = [];
  let command;
  const next = (match) => new Promise((resolve) => { const found = events.find(match); if (found) resolve(found); else waiters.push({ match, resolve }); });
  const done = explore({ flat: null, config: WorkspaceConfig.parse({ baseUrl: url, headed: false, stepTimeoutMs: 3000 }), inboxes: [{ id: 'mail', kind: 'mailpit', url }], onCommand: (handler) => { command = handler; }, emit: (event) => {
    events.push(event); for (const waiter of [...waiters]) if (waiter.match(event)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(event); }
  } });
  try {
    await next((e) => e.type === 'snapshot');
    // Registration is performed immediately after the initial snapshot.
    while (!command) await new Promise((r) => setTimeout(r, 1));
    const act = async (id, steps) => { command({ type: 'explore:op', id, op: { op: 'act', steps } }); return (await next((e) => e.type === 'explore:reply' && e.id === id)).reply; };
    const missing = await act('missing', [{ action: 'expectMessage', describe: 'Missing pattern', inbox: 'mail', take: { name: 'x', pattern: 'never-match' } }]);
    assert.equal(missing.act.ok, false);
    assert.doesNotMatch(JSON.stringify(missing), /314159|secret-link/);
    const result = await act('success', [{ action: 'expectMessage', describe: 'Read', inbox: 'mail', take: { name: 'code', pattern: 'code (\\d{6})' } }, { action: 'goto', describe: 'Verify {{code}}', path: '/verify/{{code}}' }]);
    assert.equal(result.act.ok, true, JSON.stringify(result));
    assert.equal(result.act.took.code, '[redacted]');
    assert.equal(used, true);
    assert.doesNotMatch(JSON.stringify(events), /314159|secret-link/);
  } finally { command?.({ type: 'explore:end' }); await done; }
});

test('mail redaction preserves protocol identity, status and evidence references', async () => {
  const { createMailRedactor } = await import('@gnosis-echo/core');
  const privacy = createMailRedactor();
  for (const value of ['reply', 'passed', 'one']) privacy.capture(value);
  const result = privacy.redact({ type: 'explore:reply', id: 'one', caseId: 'one', status: 'passed', screenshot: 'one.png', video: 'passed.webm', values: { state: 'passed' }, reply: { ok: true, act: { ok: true, took: { code: 'reply' } } }, error: 'reply passed one', url: 'https://app.test/one', steps: [{ status: 'passed', describe: 'use one' }] });
  assert.equal(result.type, 'explore:reply'); assert.equal(result.id, 'one'); assert.equal(result.caseId, 'one'); assert.equal(result.status, 'passed');
  assert.equal(result.screenshot, 'one.png'); assert.equal(result.video, 'passed.webm');
  assert.equal(result.values.state, '[redacted]'); assert.equal(result.reply.act.took.code, '[redacted]');
  assert.equal(result.steps[0].status, 'passed'); assert.equal(result.steps[0].describe, 'use [redacted]');
  assert.equal(result.url, 'https://app.test/[redacted]'); assert.equal(result.error, '[redacted] [redacted] [redacted]');
});

test('recorded steps preserve variables and replace recovered mail values with references', async () => {
  const { createMailRedactor } = await import('@gnosis-echo/core');
  const privacy = createMailRedactor(); privacy.capture('code', 'code'); privacy.capture('314159', 'pin');
  const step = { action: 'click', describe: 'Use {{code}}', role: 'button', name: '314159', selector: '[data-code="code"]' };
  assert.deepEqual(privacy.references(step), { ...step, name: '{{pin}}', selector: '[data-{{code}}="{{code}}"]' });
  assert.equal(privacy.redact({ path: '/verify/{{code}}' }).path, '/verify/{{code}}');
  assert.equal(privacy.redact({ action: 'click', name: '314159', selector: '[data-pin="314159"]' }).name, '[redacted]');
  assert.equal(privacy.redact({ took: { code: '314159' } }).took.code, '[redacted]');
});
