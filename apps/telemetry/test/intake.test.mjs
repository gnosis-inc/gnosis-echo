// 利用状況の受け口: 許可リストに合うものだけを残し、連続送信で費用が膨らまない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createIntake } from '../src/intake.mjs';

const common = { appVersion: '0.1.0', platform: 'darwin', arch: 'arm64', surface: 'desktop', installId: '2b1f3c9e-6a0d-4d4b-9a51-6c0f5b1f2e10' };
const event = (name, props, extra = {}) => ({ id: randomUUID(), name, props, common, at: '2026-10-31T00:00:00.000Z', ...extra });

function make(opts = {}) {
  const saved = [];
  let t = 0;
  const intake = createIntake({ save: opts.save ?? (async (rows) => void saved.push(...rows)), now: () => t });
  const post = (events, ip = '198.51.100.1') => intake({ method: 'POST', ip, body: JSON.stringify({ events }) });
  return { saved, intake, post, advance: (ms) => (t += ms) };
}

test('許可リストに合うイベントだけを残す', async () => {
  const { saved, post } = make();
  const status = await post([
    event('run_started', { mode: 'all', tests: '2-5' }),
    event('run_started', { mode: 'all', tests: '2-5', url: 'https://example.com' }),
    event('run_started', { mode: 'all', tests: 'https://example.com' }),
    event('page_viewed', {}),
    event('app_opened', {}, { common: { ...common, hostname: 'my-mac' } }),
    event('app_opened', {}, { common: { ...common, installId: 'x@example.com' } }),
    event('app_opened', {}, { at: 'yesterday' }),
    event('app_opened', {}, { id: 'not-a-uuid' }),
    { ...event('app_opened', {}), name: { toString: null } },
    event('telemetry_consent_changed', { optedIn: true, via: 'onboarding' }),
  ]);
  assert.equal(status, 204);
  assert.deepEqual(saved.map((r) => r.name), ['run_started', 'telemetry_consent_changed']);
  assert.equal(saved[0].props, '{"mode":"all","tests":"2-5"}');
  assert.ok(!JSON.stringify(saved).includes('example.com'));
});

test('行に IP アドレスを残さない', async () => {
  const { saved, post } = make();
  await post([event('app_opened', {})], '203.0.113.9');
  assert.ok(!JSON.stringify(saved).includes('203.0.113.9'));
});

test('壊れた・大きすぎる・多すぎる・POST 以外は断る', async () => {
  const { saved, intake, post } = make();
  const ip = '198.51.100.2';
  assert.equal(await intake({ method: 'POST', ip, body: '{' }), 400);
  assert.equal(await intake({ method: 'POST', ip, body: '{}' }), 400);
  assert.equal(await intake({ method: 'POST', ip, body: null }), 413);
  assert.equal(await post(Array(51).fill(event('app_opened', {}))), 400);
  assert.equal(await intake({ method: 'GET', ip, body: '' }), 405);
  assert.equal(saved.length, 0);
});

test('同じ IP は 1 分に 60 回まで。次の分には戻る。他の IP は巻き込まない', async () => {
  const { post, advance } = make();
  for (let i = 0; i < 60; i++) assert.equal(await post([]), 204);
  assert.equal(await post([event('app_opened', {})]), 429);
  assert.equal(await post([event('app_opened', {})], '198.51.100.3'), 204);
  advance(60_000);
  assert.equal(await post([event('app_opened', {})]), 204);
});

test('多くの IP から送られても、1 分に保存する行数で止まる', async () => {
  const { saved, post, advance } = make();
  const batch = () => Array.from({ length: 50 }, () => event('app_opened', {}));
  for (let i = 0; i < 60; i++) assert.equal(await post(batch(), `198.51.100.${i}`), 204);
  assert.equal(saved.length, 3000);
  assert.equal(await post(batch(), '203.0.113.1'), 429);
  assert.equal(saved.length, 3000);
  advance(60_000);
  assert.equal(await post(batch(), '203.0.113.1'), 204);
});

test('保存できなければ 503（アプリが送り直す）', async () => {
  const { post } = make({
    save: async () => {
      throw new Error('down');
    },
  });
  assert.equal(await post([event('app_opened', {})]), 503);
});

test('どのイベントも未回答・不同意・停止後には送信しない', async () => {
  const { createTelemetry, createBatchTransport, resolveConsent, TELEMETRY_CONSENT_VERSION } = await import('@gnosis-echo/core/dist/telemetry.js');
  const samples = [
    ['browser_opened', {}], ['browser_tab_opened', { how: 'new' }], ['browser_navigated', {}],
    ['chat_created', {}], ['chat_message_sent', { duration: '<10s', attachments: false }],
    ['cli_command', { command: 'help', sub: 'none' }],
    ['app_used', {}], ['run_started', { mode: 'all', tests: '2-5', by: 'background' }],
    ['run_finished', { result: 'cancelled', tests: '2-5', failed: '0', duration: '<10s', by: 'resume' }],
    ['ai_job_started', { kind: 'build' }], ['ai_job_finished', { kind: 'fix', outcome: 'cancelled' }],
    ['browser_opened', { by: 'auto' }],
  ];
  for (const settings of [undefined, { optedIn: false, consentVersion: TELEMETRY_CONSENT_VERSION }]) {
    const { post, saved } = make();
    let requests = 0;
    const transport = createBatchTransport(async (events) => { requests++; await post(events); });
    const client = createTelemetry({ common, consent: resolveConsent(settings, {}), transport });
    for (const [name, props] of samples) client.track(name, props);
    await transport.flush();
    assert.equal(requests, 0);
    client.setConsent({ effective: 'enabled' });
    for (const [name, props] of samples) client.track(name, props);
    client.setConsent({ effective: 'disabled', reason: 'user_opt_out' });
    for (const [name, props] of samples) client.track(name, props);
    await transport.flush();
    assert.equal(requests, 0);
    assert.equal(saved.length, 0);
  }
});
