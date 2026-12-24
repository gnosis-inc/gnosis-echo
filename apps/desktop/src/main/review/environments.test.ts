import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AutomaticReview, type AutoDeps } from './automatic.ts';
import { listReviews, readReview, recordReviewResult, saveReview, validateReviewEnvironment } from './store.ts';
import type { ReviewPr } from './types.ts';

const head = 'b'.repeat(40), base = 'a'.repeat(40);
const pr: ReviewPr = { url: 'https://github.com/example/app/pull/12', repo: 'example/app', number: 12, title: 'Preferences', head, base, ancestor: base, merged: false, state: 'open', files: [{ path: 'settings.ts', status: 'modified', patch: '+persist()' }] };

test('environment URLs reject credentials, codes and invalid revisions before any navigation', () => {
  for (const url of ['file:///etc/passwd', 'https://user:secret@example.test', 'https://example.test/?code=secret', 'https://example.test/#token']) assert.throws(() => validateReviewEnvironment({ kind: 'server', url, claimedSha: '' }));
  assert.throws(() => validateReviewEnvironment({ kind: 'local', url: 'http://localhost', claimedSha: 'short' }));
});

test('the same pinned plan runs in separate environments without inheriting evidence, results or declared revisions', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-review-env-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let plans = 0, latest = structuredClone(pr), activeUrl = '', openError = '', activeAccount = 'member';
  const contexts: Array<[string | undefined, string | undefined]> = [];
  const deps: AutoDeps = {
    root: () => root, epoch: () => 1, lang: () => 'en', busy: () => false,
    fetch: async (_url, _root, allowOpen) => { assert.equal(allowOpen, true); return latest; },
    ai: () => ({ model: 'fixture', label: 'Fixture', structured: async () => { plans++; return { refused: false, text: JSON.stringify({ screens: [{ name: 'Settings', screenId: 'settings', sources: ['settings.ts'], steps: 'Reload', expected: 'Preference persists', reason: 'Persistence changed' }], tests: [], skipped: [] }) }; }, turn: async (input) => {
      const read = JSON.stringify(input.messages).includes('Preference enabled');
      return { text: '', calls: [{ id: randomUUID(), name: read ? 'finish' : 'read_screen', input: read ? { outcome: 'expected', actual: 'Preference persists', quote: 'Preference enabled' } : {} }], raw: {}, usage: { input: 1, output: 1 }, stop: 'tool' };
    } }),
    context: (url, account) => { contexts.push([url, account]); return { baseUrl: url!, account: account ?? activeAccount, screens: [{ id: 'settings', name: 'Settings', path: '/settings' }], map: '', history: '', notes: '', tests: [], detail: () => '' }; },
    open: async (run) => { if (openError) throw new Error(openError); activeUrl = run.settings.after; },
    read: async () => ({ url: activeUrl, title: 'Settings', outline: 'Preference enabled' }),
    act: async () => ({ ok: true }), screenshot: async () => null, endPage: () => {}, cancelTests: () => {},
    tests: async () => assert.fail('no tests selected'), testResults: () => assert.fail('no execution'),
    capture: async (id, target) => { const run = readReview(root, id); run.targets.find((x) => x.id === target)!.evidence.push({ id: randomUUID(), side: 'after', at: new Date().toISOString(), url: activeUrl, sha: run.environment!.claimedSha, versionSource: 'user', image: 'data:image/jpeg;base64,YQ==', width: 1, height: 1, conditions: '{}', history: [] }); return saveReview(root, run); },
  };
  const automatic = new AutomaticReview(deps);
  const settle = async () => { const deadline = Date.now() + 3000; while (automatic.busy) { assert.ok(Date.now() < deadline); await new Promise((resolve) => setTimeout(resolve, 5)); } };
  const local = await automatic.start(pr.url, { environment: { kind: 'local', url: 'http://localhost:3000', claimedSha: head } });
  await settle();
  const localSaved = readReview(root, local.id);
  assert.equal(localSaved.targets[0].results[0].state, 'judgement', 'a self-reported matching revision is not proof of deployment');
  assert.throws(() => recordReviewResult(localSaved, localSaved.targets[0].id, { state: 'expected', actual: 'Looks right' }));
  const localBytes = fs.readFileSync(path.join(root, '_local', 'reviews', `${local.id}.json`), 'utf8');
  activeAccount = 'someone-else';
  const server = await automatic.start(pr.url, { environment: { kind: 'server', url: 'https://preview.example.test', claimedSha: base }, planId: local.id });
  await settle();
  const serverSaved = readReview(root, server.id);
  assert.equal(fs.existsSync(path.join(root, '_local', 'reviews', 'settings.json')), false, 'environment runs do not overwrite the regular review environment');
  assert.equal(plans, 1, 'switching environment reuses the exact plan');
  assert.equal(serverSaved.planId, local.id);
  assert.equal(serverSaved.automation!.account, 'member', 'reuse pins the account instead of taking the active tab account');
  assert.deepEqual(serverSaved.settings.screens, localSaved.settings.screens);
  assert.equal(serverSaved.settings.afterSha, '');
  assert.equal(serverSaved.targets[0].results[0].state, 'judgement');
  assert.notEqual(serverSaved.targets[0].evidence[0].id, localSaved.targets[0].evidence[0].id);
  assert.equal(serverSaved.targets[0].evidence[0].url, 'https://preview.example.test/');
  assert.equal(fs.readFileSync(path.join(root, '_local', 'reviews', `${local.id}.json`), 'utf8'), localBytes);
  assert.deepEqual(new Set(listReviews(root).map((r) => r.environment?.kind)), new Set(['local', 'server']));
  assert.deepEqual(contexts[1], ['https://preview.example.test/', 'member']);
  openError = 'net::ERR_CONNECTION_REFUSED';
  const offline = await automatic.start(pr.url, { environment: { kind: 'local', url: 'http://localhost:3999', claimedSha: '' }, planId: local.id });
  await settle();
  assert.equal(readReview(root, offline.id).targets[0].results[0].state, 'blocked');
  assert.match(readReview(root, offline.id).targets[0].results[0].actual, /CONNECTION_REFUSED/);
  latest = { ...pr, head: 'c'.repeat(40) };
  await assert.rejects(automatic.resume(server.id), /更新|changed/);
  await assert.rejects(automatic.start(pr.url, { environment: { kind: 'server', url: 'https://preview.example.test', claimedSha: '' }, planId: local.id }), /更新|changed/);
  assert.equal(readReview(root, local.id).superseded?.head, latest.head);
  assert.equal(listReviews(root).length, 3, 'an updated PR cannot silently execute the old plan');
});
