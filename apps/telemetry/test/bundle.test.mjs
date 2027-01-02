// HTTP 204 だけでは成功としない。公開するバンドルから BigQuery へ渡る実際の行を検査する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const samples = [
  ['browser_opened', {}], ['browser_tab_opened', { how: 'new' }],
  ['browser_navigated', {}], ['chat_created', {}],
  ['chat_message_sent', { duration: '<10s', attachments: false }],
  ['cli_command', { command: 'help', sub: 'none' }],
  // #1743 で足した分。上の browser_opened（by なし）は、前の版のアプリから届く形
  ['app_used', {}], ['run_started', { mode: 'all', tests: '2-5', by: 'background' }],
  ['run_finished', { result: 'cancelled', tests: '2-5', failed: '0', duration: '<10s', by: 'resume' }],
  ['ai_job_started', { kind: 'build' }], ['ai_job_finished', { kind: 'fix', outcome: 'cancelled' }],
  ['browser_opened', { by: 'auto' }],
  ['run_started', { mode: 'one', tests: '1' }], ['ai_generate', { outcome: 'ok' }],
];

test('公開バンドルは前の版と今の版のイベントを保存し、本文・URL・任意の引数を捨てる', { timeout: 30_000 }, async (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), 'echo-intake-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const bundle = path.join(temp, 'index.cjs');
  const normal = new URL('../dist/index.js', import.meta.url);
  const before = existsSync(normal) ? readFileSync(normal) : null;
  execFileSync(process.execPath, ['scripts/bundle-usage-only.mjs', bundle], { cwd: new URL('../', import.meta.url) });
  assert.deepEqual(existsSync(normal) ? readFileSync(normal) : null, before, '検査で通常版の公開物を書き換えない');
  const preload = path.join(temp, 'mock.cjs');
  // 外向き通信はすべて置換。実際の HTTP 入口と insertAll の組み立ては本番バンドルを通す。
  writeFileSync(preload, `
    const http = require('node:http');
    const listen = http.Server.prototype.listen;
    http.Server.prototype.listen = function() {
      this.once('listening', () => process.send({ port: this.address().port }));
      return listen.call(this, 0, '127.0.0.1');
    };
    global.fetch = async (url, init) => {
      if (url.startsWith('http://metadata.google.internal/')) return Response.json({ access_token: 'mock', expires_in: 3600 });
      if (url === 'https://bigquery.googleapis.com/bigquery/v2/projects/test/datasets/telemetry/tables/events/insertAll') {
        process.send({ rows: JSON.parse(init.body).rows });
        return Response.json({});
      }
      throw new Error('unexpected network');
    };
  `);
  const child = fork(bundle, [], {
    execArgv: ['--require', preload], env: { ...process.env, TELEMETRY_TABLE: 'test.telemetry.events' }, silent: true,
  });
  try {
    const [{ port }] = await once(child, 'message', { signal: AbortSignal.timeout(5_000) });
    const common = { appVersion: '0.2.1', platform: 'darwin', arch: 'arm64', surface: 'desktop', installId: randomUUID() };
    const events = samples.map(([name, props]) => ({ name, props, common: { ...common, surface: name === 'cli_command' ? 'cli' : 'desktop' }, id: randomUUID(), at: new Date().toISOString() }));
    const saved = once(child, 'message', { signal: AbortSignal.timeout(5_000) });
    // HTTP失敗で先に抜けても、待機の期限による未処理rejectionを残さない。
    void saved.catch(() => {});
    const res = await fetch(`http://127.0.0.1:${port}`, { method: 'POST', body: JSON.stringify({ events: [
      ...events,
      ...events.map((e) => ({ ...e, id: randomUUID(), props: { ...e.props, private: 'secret URL or text' } })),
    ] }) });
    assert.equal(res.status, 204);
    const [{ rows }] = await saved;
    const columns = JSON.parse(readFileSync(new URL('../bigquery/events.schema.json', import.meta.url))).map((c) => c.name).sort();
    for (const { json } of rows) assert.deepEqual(Object.keys(json).sort(), columns);
    assert.deepEqual(rows.map((r) => r.json.name), samples.map(([name]) => name));
    assert.deepEqual(rows.map((r) => r.json.props), samples.map(([, props]) => JSON.stringify(props)));
    assert.deepEqual(rows.map((r) => r.insertId), events.map((e) => e.id));
    assert.ok(!JSON.stringify(rows).includes('secret'));
    assert.ok(rows.every((r) => !('ip' in r.json)));
  } finally {
    child.kill();
    await once(child, 'exit');
  }
});
