import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { RECORDER_JS } from '@gnosis-echo/core';
import { planInputChecks, validateInputProbe } from './input-checks.ts';
import { REVIEW_INPUT_VALUES } from './input-values.ts';
import { inspectReviewTarget } from './agent.ts';
import { AutomaticReview, type AutoDeps } from './automatic.ts';
import { readReview, saveReview, startReview } from './store.ts';
import { drivePage, type DriveStep } from '../browser/page-driver.ts';
import { reviewActionProblem } from './action-policy.ts';
import type { AiProvider, AgentToolCall } from '@gnosis-echo/ai';
import type { ReviewContext } from './context.ts';
import type { ReviewInputKind, ReviewPr } from './types.ts';

const pr: ReviewPr = { url: 'https://github.com/example/app/pull/12', repo: 'example/app', number: 12, title: 'Add contact field', merged: true, head: 'b'.repeat(40), base: 'c'.repeat(40), ancestor: 'a'.repeat(40), files: [{ path: 'contact.tsx', status: 'added', patch: '+<input aria-label="Contact" type="email" required />' }] };
const context: ReviewContext = { baseUrl: 'http://input.test/', account: 'default', screens: [{ id: 'form', name: 'Contact form', path: '/form' }], map: 'Open /form', history: '', notes: '', tests: [], detail: () => 'Open /form' };
const probe = (kind: ReviewInputKind = 'format') => ({ field: 'Contact', kind, file: 'contact.tsx', quote: pr.files[0].patch! });
const raw = () => ({ screens: [{ name: 'Contact format', screenId: 'form', steps: 'Open the contact form', expected: 'Invalid email is identified', reason: 'New email field', inputProbe: probe() }], skipped: [] });
const call = (name: string, input: Record<string, unknown> = {}): AgentToolCall => ({ id: randomUUID(), name, input });
function ai(value: unknown = raw(), script: AgentToolCall[][] = []): AiProvider {
  return { model: 'fixture', label: 'Fixture', structured: async () => ({ text: JSON.stringify(value), refused: false }), turn: async () => { const calls = script.shift(); assert.ok(calls, 'unexpected model turn'); return { text: '', calls, raw: {}, usage: { input: 1, output: 1 }, stop: 'tool' }; } };
}

test('input plan ties bounded cases to added diff evidence and known pages, with no test execution', async () => {
  const plan = await planInputChecks(ai(), pr, context, 'en');
  assert.equal(plan.screens[0].path, '/form'); assert.deepEqual(plan.screens[0].inputProbe, probe()); assert.deepEqual(plan.tests, []);
  for (const bad of [{ ...probe(), kind: 'arbitrary-script' }, { ...probe(), quote: '-removed input' }, { ...probe(), file: 'unrelated.tsx' }, { ...probe(), field: '' }]) assert.throws(() => validateInputProbe(bad, pr));
  await assert.rejects(planInputChecks(ai({ ...raw(), screens: Array(13).fill(raw().screens[0]) }), pr, context, 'en'));
  await assert.rejects(planInputChecks(ai({ ...raw(), screens: Array(2).fill(raw().screens[0]) }), pr, context, 'en'));
  await assert.rejects(planInputChecks(ai({ ...raw(), screens: [{ ...raw().screens[0], screenId: 'invented' }] }), pr, context, 'en'));
  const noInputs = await planInputChecks(ai({ screens: [], skipped: [{ file: 'contact.tsx', reason: 'No applicable editable field' }] }), pr, context, 'en');
  assert.equal(noInputs.screens.length, 0); assert.equal(noInputs.skipped.length, 1);
});

test('input review records a real attempt and native evidence; prompts cannot add payloads, repeat input or submit', async () => {
  const screen = (await planInputChecks(ai(), pr, context, 'en')).screens[0];
  const target = { ...screen, reasons: screen.sources, evidence: [], results: [] };
  let acts = 0;
  const fill = { action: 'fill', role: 'textbox', name: 'Contact', value: 'echo-invalid', describe: 'Try an invalid email' };
  const observation = await inspectReviewTarget({ ai: ai(null, [
    [call('read_screen')], [call('finish', { outcome: 'expected', actual: 'Invented pass', quote: 'Contact' })],
    [call('act', { ...fill, value: 'unplanned' })], [call('act', { action: 'click', name: 'Save', describe: 'Submit' })],
    [call('act', fill)], [call('act', fill)], [call('act', { action: 'goto', path: '/', describe: 'Hide the error' })],
    [call('finish', { outcome: 'expected', actual: 'The email input reports a format error', quote: 'typeMismatch' })],
  ]), pr, target, context, lang: 'en', read: async () => ({ url: context.baseUrl + 'form', title: 'Contact form', outline: 'textbox Contact' }), screenshot: async () => null, stopped: () => false, progress: () => {},
    act: async step => { acts++; assert.deepEqual(step.reviewInput, probe()); assert.equal(step.exact, true); return { ok: true, note: '{"inputValidation":{"valid":false,"failures":["typeMismatch"]}}' }; },
  });
  assert.equal(acts, 1); assert.equal(observation.inputAttempted, true); assert.equal(observation.outcome, 'expected'); assert.match(observation.inputEvidence!, /typeMismatch/);
});

test('input mode persists per-case evidence and blocks resuming in another account or environment', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-inputs-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plan = await planInputChecks(ai(), pr, context, 'en');
  const run = startReview(root, pr, { after: context.baseUrl, afterSha: '', role: context.account, data: '', screens: plan.screens });
  run.automation = { mode: 'inputs', status: 'waiting', model: 'fixture', account: context.account, message: '', log: [], tests: [], skipped: [] }; saveReview(root, run);
  let currentContext = context;
  const deps: AutoDeps = { root: () => root, epoch: () => 1, ai: () => ai(null, [[call('read_screen')], [call('act', { action: 'fill', name: 'Contact', role: 'textbox', value: 'echo-invalid', describe: 'Try format' })], [call('finish', { outcome: 'expected', actual: 'Format rejected', quote: 'typeMismatch' })]]), lang: () => 'en', context: () => currentContext, busy: () => false,
    open: async () => {}, read: async () => ({ url: context.baseUrl + 'form', title: 'Contact form', outline: 'textbox Contact' }), act: async () => ({ ok: true, note: 'typeMismatch' }), screenshot: async () => null, capture: async id => readReview(root, id), endPage: () => {}, tests: async () => assert.fail('input mode must not execute existing tests'), testResults: () => [], cancelTests: () => {},
  };
  const automatic = new AutomaticReview(deps);
  await assert.rejects(automatic.start(pr.url, { inputCheck: { origin: 'https://other.test', account: context.account, confirmed: true } }));
  await assert.rejects(automatic.start(pr.url, { environment: { kind: 'server', url: 'http://other.test/', claimedSha: '' }, planId: run.id }), /異常値|input/i, 'environment reuse must not bypass input confirmation');
  await automatic.resume(run.id);
  const deadline = Date.now() + 3000;
  while (automatic.busy) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 5)); }
  const saved = readReview(root, run.id);
  assert.ok(saved.targets[0].inputStartedAt);
  assert.deepEqual(saved.targets[0].inputProbe, probe()); assert.equal(saved.targets[0].results[0].inputAttempted, true); assert.equal(saved.targets[0].results[0].inputEvidence, 'typeMismatch');
  assert.equal(saved.targets[0].results[0].state, 'judgement', 'unknown deployed revision cannot pass');
  currentContext = { ...context, account: 'other' }; await assert.rejects(automatic.resume(run.id));
  currentContext = { ...context, baseUrl: 'http://other.test/' }; await assert.rejects(automatic.resume(run.id));
  saved.targets[0].inputProbe = { ...probe(), kind: 'negative' }; saveReview(root, saved); assert.throws(() => readReview(root, run.id));
});

test('persisted dispatch survives interruption and blocked outcomes without repeating input on resume', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-input-once-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plan = await planInputChecks(ai(), pr, context, 'en');
  const run = startReview(root, pr, { after: context.baseUrl, afterSha: '', role: context.account, data: '', screens: plan.screens });
  run.automation = { mode: 'inputs', status: 'waiting', model: 'fixture', account: context.account, message: '', log: [], tests: [], skipped: [] }; saveReview(root, run);
  let inputs = 0;
  const deps: AutoDeps = { root: () => root, epoch: () => 1, ai: () => ai(null, [[call('read_screen')], [call('act', { action: 'fill', name: 'Contact', role: 'textbox', value: 'echo-invalid', describe: 'Try format' })]]), lang: () => 'en', context: () => context, busy: () => false,
    open: async () => {}, read: async () => ({ url: context.baseUrl + 'form', title: 'Contact', outline: 'textbox Contact' }), act: async () => { inputs++; assert.ok(readReview(root, run.id).targets[0].inputStartedAt, 'persisted BEFORE dispatch'); automatic.stop(); return { ok: false, reason: 'Interrupted after sending input' }; }, screenshot: async () => null, capture: async () => assert.fail('no capture after stop'), endPage: () => {}, tests: async () => assert.fail('no existing tests'), testResults: () => [], cancelTests: () => {},
  };
  let automatic = new AutomaticReview(deps);
  const finish = async () => { const deadline = Date.now() + 3000; while (automatic.busy) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 5)); } };
  await automatic.resume(run.id); await finish();
  let saved = readReview(root, run.id); assert.equal(saved.targets[0].results[0].observed, 'blocked');
  automatic = new AutomaticReview(deps); await automatic.resume(run.id); await finish(); assert.equal(inputs, 1);
  // A process crash may leave just the pre-dispatch record, without any result.
  saved = readReview(root, run.id); saved.targets[0].results = []; saveReview(root, saved);
  automatic = new AutomaticReview(deps); await automatic.resume(run.id); await finish(); assert.equal(inputs, 1);
  assert.equal(readReview(root, run.id).automation!.status, 'waiting');
});

test('real browser input checks preserve native rejection, refuse ambiguous/populated controls and never submit', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('http://input.test/**', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
    await page.goto('http://input.test/form');
    const cdp = await page.context().newCDPSession(page);
    const wc = { isDestroyed: () => false, isLoading: () => false, executeJavaScriptInIsolatedWorld: async (_world: number, scripts: Array<{ code: string }>) => page.evaluate(scripts[0].code), debugger: { isAttached: () => true, sendCommand: (method: string, params: never) => cdp.send(method as never, params) } } as unknown as import('electron').WebContents;
    const setup = async (controls: string) => { await page.setContent(`<form onsubmit="window.submits++;return false">${controls}<button>Save</button></form>`); await page.evaluate('window.submits=0'); await page.evaluate(RECORDER_JS); };
    const fill = async (kind: ReviewInputKind, observedUrl = page.url()) => {
      const role = await page.locator('input').first().evaluate(el => (window as any).__echoTarget(el).role);
      const step = { action: 'fill', name: 'Contact', role, exact: true, value: REVIEW_INPUT_VALUES[kind], describe: 'Test input', reviewInput: probe(kind), reviewInputUrl: observedUrl };
      return drivePage(wc, step as DriveStep, { baseUrl: context.baseUrl, go: async () => assert.fail('unexpected navigation'), navigate: () => assert.fail('unexpected navigation') }, () => false, target => reviewActionProblem(step, target, context.baseUrl));
    };
    await setup('<input aria-label="Contact" type="email" required>');
    let result = await fill('format'); assert.equal(result.ok, true); if (result.ok) assert.match(result.note!, /typeMismatch/);
    assert.equal(await page.locator('input').inputValue(), 'echo-invalid'); assert.equal(await page.evaluate('window.submits'), 0);
    await setup('<input aria-label="Contact" maxlength="8">');
    result = await fill('long'); assert.equal(result.ok, true); assert.equal((await page.locator('input').inputValue()).length, 8, 'must not force text past maxlength');
    await setup('<input aria-label="Contact" required>'); result = await fill('empty'); if (result.ok) assert.match(result.note!, /valueMissing/); else assert.fail(result.reason);
    await setup('<input aria-label="Contact" type="number" min="0">'); result = await fill('negative'); if (result.ok) assert.match(result.note!, /rangeUnderflow/); else assert.fail(result.reason);
    await setup('<input aria-label="Contact" onblur="this.setCustomValidity(this.value.trim() ? \'\' : \'Whitespace is not allowed\')">'); result = await fill('whitespace'); if (result.ok) assert.match(result.note!, /customError/); else assert.fail(result.reason);
    await setup('<input aria-label="Contact" oninput="document.querySelector(\'output\').textContent=this.value"><output></output>');
    result = await fill('special'); assert.equal(result.ok, true); assert.equal(await page.locator('output').textContent(), REVIEW_INPUT_VALUES.special); assert.equal(await page.locator('echo-probe').count(), 0);
    for (const controls of ['<input aria-label="Contact" value="existing-data">', '<input aria-label="Contact"><input aria-label="Contact">', '<input aria-label="Contact" type="password">', '<input aria-label="Contact" onfocus="this.value=\'changed-on-focus\'">', '<input aria-label="Contact" onfocus="queueMicrotask(() => document.getElementById(\'other\').focus())"><input id="other" aria-label="Other">']) {
      await setup(controls); const before = await page.locator('input').first().inputValue();
      assert.equal((await fill('format')).ok, false); assert.notEqual(await page.locator('input').first().inputValue(), 'echo-invalid');
      if (before) assert.equal(await page.locator('input').first().inputValue(), before);
      if (await page.locator('#other').count()) assert.equal(await page.locator('#other').inputValue(), '');
    }
    assert.equal(await page.evaluate('window.submits'), 0);
    await setup('<input aria-label="Contact">');
    assert.equal((await fill('format', 'http://input.test/another-page')).ok, false);
    assert.equal(await page.locator('input').inputValue(), '', 'a same-origin page change must not receive the input');
  } finally { await browser.close(); }
});
