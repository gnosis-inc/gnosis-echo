// 初回起動の後: 試すページを最初のタブに 1 回、チュートリアルは新しく入れた人だけ（終える・飛ばす・ヘルプで出し直す）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acceptTerms, readOnboarding, writeOnboarding } from '@gnosis-echo/core';
import { Onboarding } from './onboarding.ts';

const make = (existingUser = false) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-onb-'));
  const onb = new Onboarding({ userData, existingUser: () => existingUser, knownUrls: () => [], askTelemetry: () => false, sendSurvey: async () => undefined, applySetup: async () => undefined });
  return { userData, onb };
};

test('新しく入れた人: 同意の後に試すページを 1 回開き、チュートリアルを出す', async () => {
  const { onb } = make();
  onb.migrate();
  assert.equal(onb.view().tutorial, false);
  assert.equal(onb.takeTryTarget(), false);
  await onb.accept(true, true);
  assert.equal(onb.view().step, null);
  assert.equal(onb.view().tutorial, true);
  assert.equal(onb.takeTryTarget(), true);
  assert.equal(onb.takeTryTarget(), false);
  onb.migrate();
  assert.equal(onb.view().tutorial, true);
});

test('終える・飛ばすと出さず、ヘルプの「echo を試す」でまた出す', async () => {
  const { onb } = make();
  await onb.accept(true, true);
  assert.equal(onb.endTutorial().tutorial, false);
  onb.restartTutorial();
  assert.equal(onb.view().tutorial, true);
});

test('この機能より前からの利用者には試すページもチュートリアルも出さない', () => {
  const { userData, onb } = make(true);
  onb.migrate();
  acceptTerms(userData, 'app');
  assert.equal(onb.view().tutorial, false);
  assert.equal(onb.takeTryTarget(), false);
});

test('試すページより前に同意していた既存ユーザー（印が無い）にも出さない', () => {
  const { userData, onb } = make(true);
  acceptTerms(userData, 'app');
  writeOnboarding(userData, { setupDoneAt: new Date().toISOString() });
  onb.migrate();
  assert.equal(onb.view().tutorial, false);
  assert.equal(onb.takeTryTarget(), false);
  assert.ok(readOnboarding(userData).tutorialEndedAt);
});

test('アンケート未回答の旧状態でも、同意済みなら起動を妨げない', () => {
  const { userData, onb } = make();
  acceptTerms(userData, 'app');
  assert.equal(onb.view().step, null);
  assert.deepEqual(onb.view().pending, []);
  assert.equal(readOnboarding(userData).surveySent, undefined);
});

test('同意後に終了した新規ユーザーは、お試しから再開できる', () => {
  const { userData, onb } = make();
  acceptTerms(userData, 'app');
  onb.migrate();
  assert.equal(onb.view().step, null);
  assert.equal(onb.view().tutorial, true);
  assert.equal(onb.takeTryTarget(), true);
  assert.equal(onb.takeTryTarget(), false);
});

test('既存ユーザーの規約再同意では、お試しへ切り替えない', async () => {
  const { userData, onb } = make(true);
  acceptTerms(userData, 'app');
  const terms = readOnboarding(userData).terms!;
  writeOnboarding(userData, { terms: { ...terms, version: '2000-01-01' } });
  onb.migrate();
  assert.equal(onb.view().step, 'terms');
  await onb.accept(true, true);
  assert.equal(onb.takeTryTarget(), false);
  assert.equal(onb.view().tutorial, false);
});
