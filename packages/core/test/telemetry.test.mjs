// テレメトリの判定・検証・伏せ字のテスト。ビルド済み dist を読む（npm test が先にビルドする）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBatchTransport,
  createTelemetry,
  TELEMETRY_BATCH_MAX,
  TELEMETRY_CONSENT_VERSION,
  cliCommandEvent,
  cliCommandProps,
  looksSensitive,
  noopTransport,
  redactDiagnosticText,
  resolveConsent,
  toCountBucket,
  toDurationBucket,
  usageDay,
  validateEvent,
} from '../dist/index.js';

const common = {
  appVersion: '0.0.1',
  platform: 'darwin',
  arch: 'arm64',
  surface: 'desktop',
  installId: '2b1f3c9e-6a0d-4d4b-9a51-6c0f5b1f2e10',
};

const yes = { optedIn: true, consentVersion: TELEMETRY_CONSENT_VERSION };

test('同意: 判定順は DO_NOT_TRACK → 専用変数 → CI → 設定 → 未回答', () => {
  assert.deepEqual(resolveConsent(yes, { DO_NOT_TRACK: '1' }), {
    effective: 'disabled',
    reason: 'do_not_track',
  });
  assert.deepEqual(resolveConsent(yes, { GNOSIS_ECHO_TELEMETRY_DISABLED: 'true' }), {
    effective: 'disabled',
    reason: 'env_disabled',
  });
  assert.deepEqual(resolveConsent(yes, { CI: 'build-123' }), {
    effective: 'disabled',
    reason: 'ci',
  });
  assert.deepEqual(resolveConsent(yes, {}), { effective: 'enabled' });
  assert.deepEqual(resolveConsent({ optedIn: false }, {}), {
    effective: 'disabled',
    reason: 'user_opt_out',
  });
  assert.deepEqual(resolveConsent({}, {}), { effective: 'pending' });
  assert.deepEqual(resolveConsent(undefined, {}), { effective: 'pending' });
  // 1 / true 以外は未設定扱い
  assert.deepEqual(resolveConsent(yes, { DO_NOT_TRACK: '0' }), { effective: 'enabled' });
});

test('同意: 版の違う「協力する」は引き継がず聞き直す。「送らない」は聞き直さない', () => {
  assert.deepEqual(resolveConsent({ optedIn: true }, {}), { effective: 'pending' });
  assert.deepEqual(resolveConsent({ optedIn: true, consentVersion: TELEMETRY_CONSENT_VERSION - 1 }, {}), { effective: 'pending' });
  assert.deepEqual(resolveConsent({ optedIn: false }, {}), { effective: 'disabled', reason: 'user_opt_out' });
});

test('検証: 許可リスト外・余分なキー・列挙外の値は落ちる', () => {
  assert.equal(validateEvent('app_opened', {}, common).ok, true);
  assert.equal(validateEvent('run_started', { mode: 'all', tests: '2-5' }, common).ok, true);
  assert.equal(validateEvent('page_viewed', {}, common).ok, false);
  assert.equal(
    validateEvent('run_started', { mode: 'all', tests: '2-5', url: 'https://example.com' }, common).ok,
    false,
  );
  assert.equal(validateEvent('run_started', { mode: 'all', tests: 3 }, common).ok, false);
  assert.equal(validateEvent('project_opened', { how: 'https://staging.example.app/' }, common).ok, false);
  assert.equal(validateEvent('app_opened', {}, { ...common, hostname: 'my-mac' }).ok, false);
  assert.equal(validateEvent('app_opened', {}, { ...common, installId: 'taro@example.com' }).ok, false);
});

test('検証: 前の版のアプリが送る形（by なし）も受け取り、使った日は日本時間で区切る', () => {
  assert.equal(validateEvent('run_started', { mode: 'all', tests: '2-5', by: 'schedule' }, common).ok, true);
  assert.equal(validateEvent('run_started', { mode: 'all', tests: '2-5', by: '毎朝の確認' }, common).ok, false);
  assert.equal(validateEvent('browser_opened', {}, common).ok, true);
  assert.equal(validateEvent('browser_opened', { by: 'auto' }, common).ok, true);
  assert.equal(validateEvent('ai_generate', { outcome: 'ok' }, common).ok, true);
  assert.equal(validateEvent('ai_job_finished', { kind: 'build', outcome: 'held' }, common).ok, true);
  assert.equal(validateEvent('record_started', { from: 'root' }, common).ok, false);
  assert.equal(usageDay(new Date('2026-12-30T14:59:59Z')), '2026-12-30');
  assert.equal(usageDay(new Date('2026-12-30T15:00:00Z')), '2026-12-31');
});

test('保険: URL・パス・メール・ドメインらしい文字列を検知する', () => {
  for (const s of ['https://a.b', '/Users/x', 'C:\\x', 'a@b.jp', 'staging.dev.example.app', 'example.com']) {
    assert.equal(looksSensitive(s), true, s);
  }
  for (const s of ['0.0.1', '2-5', '<10s', '30m+', 'passed', common.installId]) {
    assert.equal(looksSensitive(s), false, s);
  }
});

test('クライアント: 同意が無ければ何も送らない。送信層は no-op', async () => {
  const sent = [];
  const transport = { kind: 'remote', send: async (e) => void sent.push(e) };
  const t = createTelemetry({ consent: { effective: 'pending' }, common, transport });
  t.track('app_opened', {});
  assert.equal(sent.length, 0);
  assert.equal(t.recent().length, 0);

  t.setConsent({ effective: 'enabled' });
  t.track('app_opened', {});
  t.track('run_started', { mode: 'one', tests: '1', caseId: 'login' });
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0].props), []);

  const noop = createTelemetry({ consent: { effective: 'enabled' }, common, transport: noopTransport });
  noop.track('app_opened', {});
  assert.equal(noop.transportKind(), 'noop');
  assert.equal(noop.recent().length, 1);
});

test('クライアント: 共通プロパティが不正なら初期化しない', () => {
  const sent = [];
  const t = createTelemetry({
    consent: { effective: 'enabled' },
    common: { ...common, appVersion: 'dev build' },
    transport: { kind: 'remote', send: async (e) => void sent.push(e) },
  });
  t.track('app_opened', {});
  assert.equal(sent.length, 0);
});

const ev = (n) => ({ id: String(n), name: 'app_opened', props: {}, common, at: String(n) });

test('送信層: 上限までためて送り、届かなければ次に回す', async () => {
  const posts = [];
  let fail = true;
  const tr = createBatchTransport(async (events) => {
    if (fail) throw new Error('offline');
    posts.push(events.map((e) => e.at));
  });
  await tr.send(ev(1));
  await tr.flush();
  assert.equal(posts.length, 0);
  fail = false;
  await tr.flush();
  assert.deepEqual(posts, [['1']]);
  await tr.flush();
  assert.equal(posts.length, 1);
  for (let i = 0; i < TELEMETRY_BATCH_MAX; i++) await tr.send(ev(i));
  assert.equal(posts.length, 2);
  assert.equal(posts[1].length, TELEMETRY_BATCH_MAX);
});

test('送信層: 同意を取り消すと、まだ送っていないものを捨てる', async () => {
  const posts = [];
  const tr = createBatchTransport(async (events) => void posts.push(events));
  const t = createTelemetry({ consent: { effective: 'enabled' }, common, transport: tr });
  t.track('app_opened', {});
  t.setConsent({ effective: 'disabled', reason: 'user_opt_out' });
  await tr.flush();
  assert.equal(posts.length, 0);
});

test('段階化', () => {
  assert.deepEqual([0, 1, 3, 20, 50, 500].map(toCountBucket), ['0', '1', '2-5', '6-20', '21-100', '101+']);
  assert.deepEqual([500, 30_000, 120_000, 600_000, 4_000_000].map(toDurationBucket), [
    '<10s',
    '10-60s',
    '1-5m',
    '5-30m',
    '30m+',
  ]);
});

test('伏せ字: URL・メール・ホームのパス', () => {
  const text =
    'Error at https://app.dev.example.test/login?returnTo=/ for admin@example.co.jp in /Users/me/Documents/gnosis-echo/x.yaml';
  const out = redactDiagnosticText(text, { home: '/Users/me' });
  assert.equal(out, 'Error at <url> for <email> in ~/Documents/gnosis-echo/x.yaml');
});

test('ブラウザ・会話のイベントは回数と段階だけで、URL や文は通らない', () => {
  const common = { appVersion: '1.2.3', platform: 'darwin', arch: 'arm64', surface: 'desktop', installId: '00000000-0000-4000-8000-000000000000' };
  assert.equal(validateEvent('browser_navigated', {}, common).ok, true);
  assert.equal(validateEvent('browser_navigated', { url: 'https://example.com' }, common).ok, false);
  assert.equal(validateEvent('chat_message_sent', { duration: '<10s', attachments: true }, common).ok, true);
  assert.equal(validateEvent('chat_message_sent', { duration: '<10s', attachments: true, text: 'こんにちは' }, common).ok, false);
  assert.equal(validateEvent('browser_tab_opened', { how: 'typed-by-someone' }, common).ok, false);
});

test('CLI: 種類だけを送り、一覧に無いコマンドや引数は送らない', () => {
  assert.deepEqual(cliCommandProps('browser', 'read'), { command: 'browser', sub: 'read' });
  assert.deepEqual(cliCommandProps('browser', undefined), { command: 'browser', sub: 'read' });
  assert.deepEqual(cliCommandProps('app', undefined), { command: 'app', sub: 'status' });
  // 同意を答える操作は数えない
  assert.equal(cliCommandProps('app', 'telemetry'), null);
  assert.deepEqual(cliCommandProps(undefined, undefined), { command: 'help', sub: 'none' });
  // browser 以外の第 1 引数は利用者の文字列でありうる
  assert.deepEqual(cliCommandProps('run', 'my-secret-test'), { command: 'run', sub: 'none' });
  assert.equal(cliCommandProps('browser', 'https://example.com'), null);
  assert.equal(cliCommandProps('typo', undefined), null);
});

test('CLI: 同意・アプリの版・ID がそろい、人が打ったときだけイベントを作る', () => {
  const id = '00000000-0000-4000-8000-000000000000';
  const ok = { optedIn: true, consentVersion: TELEMETRY_CONSENT_VERSION, installId: id, appVersion: '1.2.3' };
  const e = cliCommandEvent(ok, 'list', undefined, {});
  assert.equal(e.name, 'cli_command');
  assert.equal(e.common.surface, 'cli');
  assert.equal(e.common.appVersion, '1.2.3');
  assert.equal(cliCommandEvent({ ...ok, optedIn: false }, 'list', undefined, {}), null);
  assert.equal(cliCommandEvent({ ...ok, optedIn: undefined }, 'list', undefined, {}), null);
  assert.equal(cliCommandEvent({ ...ok, consentVersion: TELEMETRY_CONSENT_VERSION - 1 }, 'list', undefined, {}), null);
  assert.equal(cliCommandEvent({ ...ok, appVersion: undefined }, 'list', undefined, {}), null);
  assert.equal(cliCommandEvent(undefined, 'list', undefined, {}), null);
  assert.equal(cliCommandEvent(ok, 'list', undefined, { DO_NOT_TRACK: '1' }), null);
  assert.equal(cliCommandEvent(ok, 'list', undefined, { CI: 'true' }), null);
  assert.equal(cliCommandEvent(ok, 'list', undefined, { GNOSIS_ECHO_VERSION: '1.2.3' }), null);
});

test('クラッシュの送信は利用状況と別。答えていなければ送らず、環境変数は同じに効く', async () => {
  const { resolveCrashConsent } = await import('../dist/index.js');
  assert.deepEqual(resolveCrashConsent(undefined, {}), { effective: 'disabled', reason: 'user_opt_out' });
  assert.deepEqual(resolveCrashConsent({ optedIn: true, consentVersion: TELEMETRY_CONSENT_VERSION }, {}), { effective: 'disabled', reason: 'user_opt_out' });
  assert.deepEqual(resolveCrashConsent({ crashReports: true }, {}), { effective: 'enabled' });
  assert.deepEqual(resolveCrashConsent({ crashReports: true }, { CI: 'true' }), { effective: 'disabled', reason: 'ci' });
  assert.deepEqual(resolveCrashConsent({ crashReports: true }, { DO_NOT_TRACK: '1' }), { effective: 'disabled', reason: 'do_not_track' });
});
