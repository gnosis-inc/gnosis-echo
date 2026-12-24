import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeHighlights, validateHighlights } from './highlights.ts';
import { validateImpactPages } from './impact.ts';
import type { HighlightPage } from '../browser/change-highlights.ts';
import type { AiProvider } from '@gnosis-echo/ai';
import type { ReviewEnvironment, ReviewPr } from './types.ts';

const pr: ReviewPr = { url: 'https://github.com/example/app/pull/1', repo: 'example/app', number: 1, title: 'Keep preferences', merged: true, head: 'b'.repeat(40), base: 'a'.repeat(40), ancestor: 'a'.repeat(40), files: [{ path: 'settings.ts', status: 'modified', patch: '-reset()\n+persist()' }] };
const answer = () => ({ highlights: [{ element: 0, title: 'Saved preferences remain', detail: 'Reloading retains the preference.', file: 'settings.ts', quote: '+persist()' }] });
const impact = () => ({ pages: [{ id: 'settings', reason: 'Saved preferences now remain.', file: 'settings.ts', quote: '+persist()' }] });
const context = { pages: [{ id: 'dashboard', name: 'Dashboard', path: '/' }, { id: 'settings', name: 'Settings', path: '/settings?section=notifications', route: 'Open Preferences from the navigation' }], map: 'settings: notification checkbox, Save preferences', history: [{ page: 'settings', title: 'Notification preferences' }] };
const defer = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
function fixture(merged = true) {
  let scope = 'project-1', binding = 'tab-1', interaction = 0, calls = 0, plans = 0, painted = 0, opened: string[] = [], openError = false;
  let respond = async () => ({ refused: false as const, text: JSON.stringify(answer()) });
  let route = async () => ({ refused: false as const, text: JSON.stringify(impact()) });
  const page: HighlightPage = { url: 'https://app.test/', elements: [{ id: 0, role: 'button', name: 'Save' }], paint: async ids => { painted++; return ids; }, state: async () => ({ located: [0], changed: false, settled: true }), clear: async () => {} };
  const preview = new ChangeHighlights({ scope: () => scope, binding: () => binding, interaction: () => interaction, lang: () => 'en',
    ai: () => ({ model: 'test', structured: async request => {
      assert.ok(!('tools' in request)); const payload = JSON.parse(request.text);
      if (payload.pages) { plans++; assert.equal(payload.map, context.map); assert.deepEqual(payload.history, context.history); assert.equal(payload.pages[1].path, '/settings'); return route(); }
      calls++; assert.equal(payload.effect.file, 'settings.ts'); return respond();
    } }) as AiProvider,
    fetch: async (_url, allowOpen) => { assert.ok(merged || allowOpen); return { ...structuredClone(pr), merged }; }, open: async (path, environment) => { if (openError) throw new Error('Offline'); opened.push(path!); page.url = new URL(path!, environment?.url ?? 'https://app.test').href; }, context: () => context, page: async () => page });
  return { preview, page, respond: (next: typeof respond) => { respond = next; }, route: (next: typeof route) => { route = next; }, failOpen: (v: boolean) => { openError = v; }, type: () => { interaction++; }, switchProject: () => { scope = 'project-2'; }, switchTab: () => { binding = 'tab-2'; }, counts: () => ({ calls, plans, painted, opened }) };
}
test('real elements and known destinations require changed patch evidence; model URLs and duplicate IDs are rejected', () => {
  const { page } = fixture();
  assert.equal(validateHighlights(answer(), pr, page).highlights.length, 1);
  for (const patch of [{ element: 99 }, { quote: 'not in the diff' }, { quote: 'persist()' }, { title: 'x'.repeat(101) }, { file: 'other.ts' }]) {
    assert.throws(() => validateHighlights({ ...answer(), highlights: [{ ...answer().highlights[0], ...patch }] }, pr, page));
  }
  assert.throws(() => validateHighlights({ highlights: [answer().highlights[0], answer().highlights[0]] }, pr, page));
  for (const patch of [{ id: 'invented' }, { id: 'https://other.test' }, { quote: 'persist()' }, { file: 'other.ts' }]) assert.throws(() => validateImpactPages({ pages: [{ ...impact().pages[0], ...patch }] }, pr, context));
  assert.throws(() => validateImpactPages({ pages: [...impact().pages, ...impact().pages] }, pr, context));
  assert.equal(validateImpactPages({ pages: [{ ...impact().pages[0], path: 'https://other.test' }] }, pr, context)[0].path, context.pages[1].path);
});
test('a merged PR discovers its affected page from existing knowledge, opens it, then highlights it with cached results', async () => {
  const f = fixture(), first = await f.preview.begin(pr.url);
  assert.equal(f.counts().calls, 0); assert.deepEqual(f.counts().opened, []);
  const plan = await f.preview.discover(first.id);
  assert.equal(plan.opened, true); assert.equal(plan.pages[0].name, 'Settings');
  assert.deepEqual(f.counts().opened, ['/settings?section=notifications'], 'navigate away from the unrelated dashboard before analysing DOM');
  assert.equal((await f.preview.inspect(first.id)).highlights[0].located, true);
  await f.preview.inspect(first.id); assert.equal(f.counts().calls, 1);
  f.page.elements = [{ id: 0, role: 'button', name: 'Save changes' }];
  await f.preview.inspect(first.id); assert.equal(f.counts().calls, 2);
  const next = await f.preview.begin(pr.url); await f.preview.discover(next.id); await f.preview.inspect(next.id);
  assert.equal(f.counts().calls, 3, 'reselecting rechecks the source');
  f.page.url = 'https://app.test/unrelated';
  await assert.rejects(f.preview.inspect(next.id)); assert.equal(f.counts().calls, 3, 'do not analyse an unrelated page');
});
test('unmerged direct URLs need an explicit environment before discovery or navigation', async () => {
  const f = fixture(false); await assert.rejects(f.preview.begin(pr.url));
  assert.equal(f.counts().plans, 0); assert.deepEqual(f.counts().opened, []);
});
test('an unmerged PR highlights known paths in each selected environment, without reusing a previous page or cache', async () => {
  const f = fixture(false);
  const local: ReviewEnvironment = { kind: 'local', url: 'http://localhost:3000', claimedSha: pr.head };
  const first = await f.preview.begin(pr.url, local);
  assert.equal(first.environment?.url, 'http://localhost:3000/');
  assert.deepEqual(f.counts().opened, []);
  await f.preview.discover(first.id); await f.preview.inspect(first.id);
  assert.equal(f.page.url, 'http://localhost:3000/settings?section=notifications');
  const second = await f.preview.begin(pr.url, { kind: 'server', url: 'https://preview.test', claimedSha: '' });
  await assert.rejects(f.preview.inspect(first.id));
  await f.preview.discover(second.id); await f.preview.inspect(second.id);
  assert.equal(f.page.url, 'https://preview.test/settings?section=notifications');
  assert.equal(f.counts().calls, 2);
  f.page.url = 'https://app.test/settings?section=notifications';
  await assert.rejects(f.preview.inspect(second.id));
  assert.equal(f.counts().calls, 2, 'a same-path page on the project origin is not the selected environment');
  await assert.rejects(f.preview.begin(pr.url, { ...local, url: 'https://user:secret@preview.test' }));
});
test('late discovery cannot steal the browser after input or tab changes, or survive a project/PR change', async () => {
  for (const cancel of ['input', 'tab', 'project', 'clear', 'select'] as const) {
    const f = fixture(), first = await f.preview.begin(pr.url), reply = defer<{ refused: false; text: string }>(), started = defer<void>();
    f.route(async () => { started.resolve(); return reply.promise; });
    const pending = f.preview.discover(first.id);
    const stale = cancel !== 'input' && cancel !== 'tab';
    const rejected = stale ? assert.rejects(pending) : null;
    await started.promise;
    if (cancel === 'input') f.type(); if (cancel === 'tab') f.switchTab(); if (cancel === 'project') f.switchProject(); if (cancel === 'clear') f.preview.clear(); if (cancel === 'select') await f.preview.begin(pr.url);
    reply.resolve({ refused: false, text: JSON.stringify(impact()) });
    if (rejected) await rejected; else { const result = await pending; assert.equal(result.opened, false); assert.equal(result.pages.length, 1); }
    assert.deepEqual(f.counts().opened, [], cancel);
  }
});
test('no matching page does not open the home page; failed navigation preserves destinations for retry', async () => {
  const f = fixture(), first = await f.preview.begin(pr.url);
  f.route(async () => ({ refused: false, text: '{"pages":[]}' }));
  assert.deepEqual(await f.preview.discover(first.id), { pages: [], opened: false }); assert.deepEqual(f.counts().opened, []);
  f.route(async () => ({ refused: false, text: JSON.stringify(impact()) })); f.failOpen(true);
  const result = await f.preview.discover(first.id); assert.equal(result.pages.length, 1); assert.equal(result.navigationError, 'Offline');
  f.failOpen(false); await f.preview.navigate(first.id, 'settings'); assert.equal(f.counts().opened.length, 1);
});
test('late highlights cannot paint after hiding, leaving the page, changing projects or selecting another PR', async () => {
  for (const cancel of ['hide', 'tab', 'project', 'clear', 'select', 'environment'] as const) {
    const f = fixture(), first = await f.preview.begin(pr.url); await f.preview.discover(first.id);
    const reply = defer<{ refused: false; text: string }>(), started = defer<void>();
    f.respond(async () => { started.resolve(); return reply.promise; });
    const pending = assert.rejects(f.preview.inspect(first.id)); await started.promise;
    if (cancel === 'hide') f.preview.hide(first.id); if (cancel === 'tab') f.switchTab(); if (cancel === 'project') f.switchProject(); if (cancel === 'clear') f.preview.clear(); if (cancel === 'select') await f.preview.begin(pr.url);
    if (cancel === 'environment') await f.preview.begin(pr.url, { kind: 'local', url: 'http://localhost:3000', claimedSha: '' });
    reply.resolve({ refused: false, text: JSON.stringify(answer()) });
    await pending; assert.equal(f.counts().painted, 0, cancel);
  }
});
test('highlight failure is retryable without rediscovering pages, and never navigates to a model URL', async () => {
  const f = fixture(), first = await f.preview.begin(pr.url); await f.preview.discover(first.id);
  f.respond(async () => ({ refused: false, text: '{}' })); await assert.rejects(f.preview.inspect(first.id));
  assert.equal(f.counts().painted, 0); await assert.rejects(f.preview.navigate(first.id, 'https://other.test'));
  f.respond(async () => ({ refused: false, text: JSON.stringify(answer()) }));
  assert.equal((await f.preview.inspect(first.id)).highlights.length, 1); assert.equal(f.counts().plans, 1);
});

test('same-URL changes during analysis discard the old answer without painting, then inspect the new controls', async () => {
  const f = fixture(), first = await f.preview.begin(pr.url); await f.preview.discover(first.id);
  const reply = defer<{ refused: false; text: string }>(), started = defer<void>();
  f.respond(async () => { started.resolve(); return reply.promise; });
  const pending = f.preview.inspect(first.id); await started.promise;
  f.page.state = async () => ({ located: [], changed: true, settled: true });
  reply.resolve({ refused: false, text: JSON.stringify(answer()) });
  assert.deepEqual(await pending, { highlights: [], stale: true });
  assert.equal(f.counts().painted, 0);
  assert.equal((await f.preview.state(first.id)).changed, true);
  f.page.state = async () => ({ located: [0], changed: false, settled: true });
  f.page.elements = [{ id: 0, role: 'button', name: 'New dialog control' }];
  f.respond(async () => ({ refused: false, text: JSON.stringify(answer()) }));
  assert.equal((await f.preview.inspect(first.id)).highlights[0].located, true);
  assert.equal(f.counts().calls, 2);
  assert.equal(f.counts().plans, 1, 'state refresh must not rediscover or navigate');
});
