import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { Project } from '@gnosis-echo/core';
const exec = promisify(execFile);
const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));

test('AI CLI flow: configure → probe → wait; failures and output do not expose codes', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mail-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = new Project(root);
  project.writeConfig({ name: 'mail test', baseUrl: 'http://localhost:3000', accounts: [] });
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url.startsWith('/api/v1/messages?') ? { messages: [{ ID: 'a', Created: new Date().toISOString(), Subject: 'test code 314159', To: [{ Address: 'qa@example.test' }] }] } : { Text: 'private body code 271828' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cli = (...args) => exec(process.execPath, [bin, '--project', root, 'inbox', ...args], { env: { ...process.env, GNOSIS_ECHO_LANG: 'ja' } });
  await cli('add', '--value', JSON.stringify({ id: 'dev', kind: 'mailpit', url: `http://127.0.0.1:${server.address().port}` }), '--json');
  assert.equal(JSON.parse((await cli('probe', 'dev', '--json')).stdout).ok, true);
  const got = (await cli('wait', 'dev', '--to', 'qa@example.test', '--subject', 'test code', '--timeout-ms', '1000', '--json')).stdout;
  assert.equal(JSON.parse(got).ok, true);
  assert.doesNotMatch(got, /314159|271828|private body/);
  await assert.rejects(cli('wait', 'dev', '--subject', 'absent', '--timeout-ms', '20', '--json'), (e) => {
    assert.equal(e.code, 1);
    const result = JSON.parse(e.stdout);
    assert.equal(result.ok, false); assert.equal(result.code, 'wait_failed'); assert.ok(result.error);
    assert.doesNotMatch(e.stdout + e.stderr, /314159|271828|private body/); return true;
  });
});
