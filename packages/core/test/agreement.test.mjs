import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRIVACY_VERSION,
  pendingSteps,
  TRY_PAGE_ORIGIN,
  startPageUrl,
  tryPageUrl,
  TERMS_VERSION,
  acceptTerms,
  cleanSurvey,
  confirmOrigins,
  legalUrl,
  onboardingStep,
  originConfirmed,
  originOf,
  privacyUpdated,
  readOnboarding,
  recommendSetup,
  termsAccepted,
  writeOnboarding,
} from '../dist/index.js';

const legal = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'legal');
const versionOf = (file) => /^version:\s*(\S+)$/m.exec(fs.readFileSync(path.join(legal, file), 'utf8'))?.[1];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-onboarding-'));

test('画面から開くのは、決めた種類の固定の URL だけ', () => {
  assert.equal(legalUrl('company'), 'https://www.gnosis-tech.net/');
  assert.equal(legalUrl('privacy'), 'https://gnosis-echo.com/privacy/');
  assert.equal(legalUrl('terms'), 'https://gnosis-echo.com/terms/');
  assert.equal(legalUrl('https://example.com/'), 'https://gnosis-echo.com/terms/');
});

test('本文の版と定数が一致する', () => {
  assert.equal(versionOf('terms.ja.md'), TERMS_VERSION);
  assert.equal(versionOf('terms.en.md'), TERMS_VERSION);
  assert.equal(versionOf('privacy.ja.md'), PRIVACY_VERSION);
  assert.equal(versionOf('privacy.en.md'), PRIVACY_VERSION);
});

test('同意だけで完了し、アンケート回答は不要', () => {
  const dir = tmp();
  assert.equal(onboardingStep(readOnboarding(dir)), 'terms');
  acceptTerms(dir, 'app', new Date('2026-10-27T00:00:00Z'));
  const s = readOnboarding(dir);
  assert.equal(termsAccepted(s), true);
  assert.equal(s.terms.via, 'app');
  assert.equal(onboardingStep(s), null);
  assert.equal(onboardingStep(readOnboarding(dir)), null);
});

test('利用状況の送信が未回答なら、規約の次に聞く（既に使っている人にも）', () => {
  assert.deepEqual(pendingSteps({}, { askTelemetry: true }), ['terms', 'telemetry']);
  const done = { terms: { version: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, acceptedAt: 'x', pledge: true, via: 'app' }, aboutDoneAt: 'x' };
  assert.deepEqual(pendingSteps(done, { askTelemetry: true }), ['telemetry']);
  assert.deepEqual(pendingSteps(done), []);
});

test('利用規約の版が上がると同意し直し、プライバシーポリシーだけならお知らせ', () => {
  const old = { terms: { version: '2000-01-01', privacyVersion: PRIVACY_VERSION, acceptedAt: 'x', pledge: true, via: 'app' }, aboutDoneAt: 'x', setupDoneAt: 'x' };
  assert.equal(onboardingStep(old), 'terms');
  const privacyOld = { ...old, terms: { ...old.terms, version: TERMS_VERSION, privacyVersion: '2000-01-01' } };
  assert.equal(onboardingStep(privacyOld), null);
  assert.equal(privacyUpdated(privacyOld), true);
  assert.equal(privacyUpdated({ ...privacyOld, privacySeen: PRIVACY_VERSION }), false);
});

test('URL ごとの確認はオリジン単位で、パスの違いでは聞き直さない', () => {
  const dir = tmp();
  assert.equal(originOf('https://app.example.com/login?x=1'), 'https://app.example.com');
  assert.equal(originOf('http://localhost:3000/a'), 'http://localhost:3000');
  assert.equal(originOf('file:///etc/passwd'), null);
  assert.equal(originConfirmed(readOnboarding(dir), 'https://app.example.com/'), false);
  assert.equal(originConfirmed(readOnboarding(dir), ''), true);
  confirmOrigins(dir, ['https://app.example.com/']);
  const s = readOnboarding(dir);
  assert.equal(originConfirmed(s, 'https://app.example.com/other/page'), true);
  assert.equal(originConfirmed(s, 'https://app.example.com:8443/'), false);
  assert.equal(originConfirmed(s, 'http://app.example.com/'), false);
  for (const u of ['http://localhost:3000/', 'http://127.0.0.1:4321/x', 'http://app.localhost/', 'http://[::1]:8080/']) assert.equal(originConfirmed(readOnboarding(dir), u), true, u);
  for (const u of ['http://localhost.example.com/', 'http://127.0.0.1.nip.io/', 'http://192.168.0.2/']) assert.equal(originConfirmed(readOnboarding(dir), u), false, u);
});

test('推奨設定はこの PC の資源と使う場所から決まる', () => {
  const big = recommendSetup('personal', { cpus: 16, memGB: 32, freeMB: 500_000, gitName: ' 山田 ' });
  assert.deepEqual(big, {
    autoUpdateCheck: true,
    notifications: { waiting: true, finished: true, sound: true },
    runConcurrency: 2,
    runsQuotaMB: 1000,
    name: '山田',
    cli: true,
  });
  const small = recommendSetup('restricted', { cpus: 4, memGB: 8 });
  assert.equal(small.autoUpdateCheck, false);
  assert.equal(small.notifications.sound, false);
  assert.equal(small.runConcurrency, 2);
  assert.equal(small.runsQuotaMB, 200);
  assert.equal(recommendSetup('work', { cpus: 2, memGB: 4, freeMB: 30_000 }).runConcurrency, 1);
  assert.equal(recommendSetup('work', { cpus: 8, memGB: 16, freeMB: 30_000 }).runsQuotaMB, 300);
});

test('アンケート: 選択肢に無い値は落とし、何も答えていなければ null', () => {
  assert.deepEqual(cleanSurvey({ role: 'qa', orgSize: '11-100', source: 'sns' }), { role: 'qa', orgSize: '11-100', source: 'sns' });
  assert.deepEqual(cleanSurvey({ role: 'qa', orgSize: 'huge', source: '<script>', extra: 'x' }), { role: 'qa' });
  assert.equal(cleanSurvey({}), null);
  assert.equal(cleanSurvey(null), null);
});

test('tryPageUrl: 試すページは日本語なら /try/、英語なら /en/try/（apps/site と同じ置き場）', () => {
  assert.equal(tryPageUrl('ja'), 'https://gnosis-echo.com/try/');
  assert.equal(tryPageUrl('en'), 'https://gnosis-echo.com/en/try/');
  assert.equal(originOf(tryPageUrl('en')), TRY_PAGE_ORIGIN);
  assert.equal(startPageUrl('ja'), 'https://gnosis-echo.com/start/');
  assert.equal(startPageUrl('en'), 'https://gnosis-echo.com/en/start/');
});
