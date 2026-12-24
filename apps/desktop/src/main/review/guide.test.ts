import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReviewGuides, reviewInstructions, validateGuide } from './guide.ts';
import type { AiProvider } from '@gnosis-echo/ai';
import type { ReviewCheck, ReviewPr } from './types.ts';

const pr: ReviewPr = { url: 'https://github.com/example/app/pull/1', repo: 'example/app', number: 1, title: 'Keep preferences', body: 'Save then reload. The preference remains.', merged: true, head: 'b'.repeat(40), base: 'a'.repeat(40), ancestor: 'a'.repeat(40), files: [{ path: 'api.ts', status: 'modified', patch: '-reset()\n+persist()' }] };
const manual: ReviewCheck = { id: '1'.repeat(36), kind: 'preserve', title: 'Existing preferences', steps: 'Read an existing preference', expected: 'Its value is unchanged', prerequisites: 'A seeded account', pageId: '', source: 'manual' };
const answer = () => ({ checks: [{ ...manual, kind: 'change', source: 'ai', title: 'Retain saved preferences', steps: 'Save then reload', expected: 'The preference remains', file: 'PR', quote: 'Save then reload. The preference remains.' }], unknowns: 'The API error contract needs clarification.' });
const deferred = <T>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { resolve, promise }; };
function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-guide-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let epoch = 0, account = 'default', lang = 'en', scope = 'project', calls = 0, currentPr = structuredClone(pr), openError = false, contextError = false;
  let pages = [{ id: 'visited:0', name: 'Settings', path: '/settings', route: 'Open Preferences' }];
  const opened: unknown[] = [], changes: unknown[] = [];
  let respond = async () => ({ text: JSON.stringify(answer()), refused: false as const });
  const deps = { root: () => root, scope: () => scope + account + lang, account: () => account, lang: () => lang,
    context: () => { if (contextError) throw new Error('Environment unavailable'); return { pages, map: '', history: [] }; },
    fetch: async (_url: string, allowOpen: boolean) => { assert.ok(currentPr.merged || allowOpen); return structuredClone(currentPr); },
    open: async (...args: unknown[]) => { if (openError) throw new Error('Offline'); opened.push(args); },
    changed: (preview: unknown) => { changes.push(preview); }, epoch: () => epoch,
    ai: () => ({ model: 'fixture', structured: async (input: { text: string }) => { calls++; assert.ok(!input.text.includes('cookies')); return respond(); } }) as unknown as AiProvider,
  };
  return { root, bumpEpoch: () => { epoch++; }, create: () => new ReviewGuides(deps), opened, changes, calls: () => calls, respond: (f: typeof respond) => { respond = f; }, setPr: (p: ReviewPr) => { currentPr = p; }, setAccount: (v: string) => { account = v; }, setLang: (v: string) => { lang = v; }, switchScope: () => { scope = 'elsewhere'; }, failOpen: () => { openError = true; }, failContext: () => { contextError = true; }, pages: (v: typeof pages) => { pages = v; } };
}
test('opening and navigating need no AI; manually recorded instructions survive restart and another environment', async t => {
  const f = fixture(t), guides = f.create(), first = await guides.start(pr.url);
  assert.equal(first.pr.body, pr.body); assert.equal(f.calls(), 0);
  await guides.open(first.id); assert.deepEqual(f.opened, [[undefined, undefined, true]]);
  await guides.open(first.id, 'visited:0'); assert.equal(f.calls(), 0);
  guides.saveCheck(first.id, { ...manual, pageId: 'visited:0' });
  f.pages([{ id: 'visited:5', name: 'Settings', path: '/settings', route: 'Open Preferences' }]);
  const again = await f.create().start(pr.url, { kind: 'server', url: 'https://preview.test', claimedSha: '' });
  assert.equal(again.guide.checks[0].source, 'manual'); assert.equal(again.guide.checks[0].pageId, 'visited:5');
  assert.equal(f.calls(), 0); assert.ok(!('results' in again.guide));
  await assert.rejects(guides.open(first.id, 'https://invented.test'));
});
test('checks written before merging survive a merge, title edit and unrelated target-branch commits', async t => {
  for (const url of [pr.url, 'https://gitlab.com/example/app/-/merge_requests/1']) {
    const f = fixture(t), guides = f.create();
    const open = { ...pr, url, merged: false, state: 'open' as const };
    f.setPr(open);
    const first = await guides.start(url, { kind: 'server', url: 'https://preview.test', claimedSha: '' });
    guides.saveCheck(first.id, manual);
    const saved = structuredClone(first.guide);
    for (const updated of [
      { ...open, merged: true, state: 'merged' as const },
      { ...open, merged: true, state: 'merged' as const, title: 'Updated title', base: 'c'.repeat(40) },
    ]) {
      f.setPr(updated);
      assert.deepEqual((await f.create().start(url)).guide, saved);
    }
    assert.equal(f.calls(), 0);
  }
});
test('author test sections are available without AI and do not turn Markdown examples into instructions', () => {
  assert.equal(reviewInstructions('## Summary\nChange\n## Test plan\nSave and reload\n### Expected\nValue remains\n## Screenshots\nimage'), '## Test plan\nSave and reload\n### Expected\nValue remains');
  assert.equal(reviewInstructions('```md\n## Test plan\nIgnore this example\n```\n## Summary\nChange'), '');
  assert.equal(reviewInstructions('## 確かめたこと\n- [x] 保存して再読み込み\n## AI の使用\nmodel'), '## 確かめたこと\n- [x] 保存して再読み込み');
});
test('editing an AI proposal makes it manual and removing it persists without being regenerated on open', async t => {
  const f = fixture(t), guides = f.create(), first = await guides.start(pr.url); await guides.prepare(first.id);
  const edited = guides.saveCheck(first.id, { ...manual, title: 'Corrected expectation' }, first.guide.checks[0].id);
  assert.equal(edited.guide.checks[0].source, 'manual'); assert.ok(!edited.guide.checks[0].quote);
  guides.saveCheck(first.id, null, first.guide.checks[0].id);
  assert.equal((await f.create().start(pr.url)).guide.checks.length, 0); assert.equal(f.calls(), 1);
  assert.throws(() => guides.saveCheck(first.id, null, 'missing'));
});
test('editing by stable identity cannot overwrite the next check after another check is removed', async t => {
  const f = fixture(t), guides = f.create(), first = await guides.start(pr.url);
  guides.saveCheck(first.id, manual); guides.saveCheck(first.id, { ...manual, title: 'Second' });
  const [a, b] = first.guide.checks;
  guides.saveCheck(first.id, null, a.id);
  guides.saveCheck(first.id, { ...manual, title: 'Edited second' }, b.id);
  assert.deepEqual(first.guide.checks.map(c => c.title), ['Edited second']);
  assert.throws(() => guides.saveCheck(first.id, manual, a.id));
});
test('a failed save survives leaving/reopening and can be retried after storage is repaired', async t => {
  const f = fixture(t), guides = f.create(), first = await guides.start(pr.url);
  fs.mkdirSync(path.join(f.root, '.gitignore'));
  assert.equal(guides.saveCheck(first.id, manual).unsaved, true);
  guides.clear(); const again = await guides.start(pr.url);
  assert.equal(again.guide.checks.length, 1); assert.equal(again.unsaved, true);
  fs.rmdirSync(path.join(f.root, '.gitignore'));
  assert.equal(guides.retrySave(again.id).unsaved, false);
  assert.equal((await f.create().start(pr.url)).guide.checks.length, 1);
});
test('unmapped backend checks and unknowns remain, AI failure preserves them, and successful preparation never navigates', async t => {
  const f = fixture(t), guides = f.create(), first = await guides.start(pr.url);
  const result = await guides.prepare(first.id);
  assert.equal(result.guide.checks[0].pageId, ''); assert.match(result.guide.unknowns, /API/); assert.deepEqual(f.opened, []);
  f.respond(async () => { throw new Error('AI unavailable'); });
  await assert.rejects(guides.prepare(first.id));
  const again = await f.create().start(pr.url);
  assert.deepEqual(again.guide, result.guide); assert.equal(f.calls(), 2, 'reopening did not call AI');
  f.failOpen(); await assert.rejects(guides.open(first.id)); assert.equal(result.guide.checks.length, 1);
});
test('a changed revision, description, account or language never reuses the earlier instructions', async t => {
  const f = fixture(t), guides = f.create(); const first = await guides.start(pr.url); guides.saveCheck(first.id, manual);
  for (const changed of [{ ...pr, url: pr.url + '0' }, { ...pr, head: 'c'.repeat(40) }, { ...pr, ancestor: 'c'.repeat(40) }, { ...pr, body: 'Different expectations' }, { ...pr, files: [{ ...pr.files[0], patch: '-reset()\n+other()' }] }]) {
    f.setPr(changed); assert.equal((await guides.start(pr.url)).guide.checks.length, 0);
  }
  f.setPr(pr); f.setAccount('another'); assert.equal((await guides.start(pr.url)).guide.checks.length, 0);
  f.setAccount('default'); f.setLang('ja'); assert.equal((await guides.start(pr.url)).guide.checks.length, 0);
  f.setLang('en'); assert.equal((await guides.start(pr.url)).guide.checks.length, 1);
});
test('late preparation cannot replace manual input, another PR or project, or a closed view', async t => {
  for (const change of ['manual', 'selection', 'project', 'clear']) {
    const f = fixture(t), guides = f.create(), first = await guides.start(pr.url), reply = deferred<{ text: string; refused: false }>();
    f.respond(() => reply.promise); const rejected = assert.rejects(guides.prepare(first.id));
    if (change === 'manual') guides.saveCheck(first.id, manual);
    if (change === 'selection') await guides.start(pr.url);
    if (change === 'project') f.switchScope();
    if (change === 'clear') guides.clear();
    reply.resolve({ text: JSON.stringify(answer()), refused: false }); await rejected;
    assert.deepEqual(f.opened, []);
  }
});
test('missing environment knowledge still returns the description and supports checks without a page', async t => {
  const f = fixture(t); f.failContext(); const guides = f.create(), first = await guides.start(pr.url);
  assert.equal(first.pr.body, pr.body); assert.equal(first.notice, 'Environment unavailable');
  assert.equal(guides.saveCheck(first.id, manual).guide.checks.length, 1);
});
test('unsupported AI references, invented destinations and empty unsupported answers are rejected', async t => {
  for (const patch of [{ file: 'other.ts' }, { quote: 'made up' }, { pageId: 'invented' }, { expected: '' }]) assert.throws(() => validateGuide({ ...answer(), checks: [{ ...answer().checks[0], ...patch }] }, pr, [], true));
  const f = fixture(t), guides = f.create(), first = await guides.start(pr.url);
  f.respond(async () => ({ text: '{"checks":[],"unknowns":""}', refused: false })); await assert.rejects(guides.prepare(first.id));
  f.respond(async () => ({ text: '{"checks":[],"unknowns":"Insufficient specification"}', refused: false }));
  assert.equal((await guides.prepare(first.id)).guide.unknowns, 'Insufficient specification');
});
test('the CLI reads without AI and writes through the same validation; the screen sees it with the same IDs', async t => {
  const f = fixture(t), guides = f.create(), screen = await guides.start(pr.url);
  guides.saveCheck(screen.id, manual);
  const read = await guides.external(pr.url, 'default', 'en', { kind: 'read' });
  assert.equal(f.calls(), 0); assert.equal(read.description, pr.body); assert.equal(read.saved, true);
  assert.deepEqual(read.checks.map(c => [c.id, c.result]), [[screen.guide.checks[0].id, 'unverified']]);
  const added = await guides.external(pr.url, 'default', 'en', { kind: 'add', check: { kind: 'change', title: 'From the CLI', steps: 'Save', expected: 'Saved', source: 'ai', id: 'x' } as never });
  const cli = added.checks[1];
  assert.equal(cli.source, 'manual'); assert.match(cli.id, /^[a-f0-9-]{36}$/); assert.equal(cli.prerequisites, '');
  // The open screen follows at once, and its next save keeps the CLI's check.
  assert.equal(f.changes.length, 1); assert.equal(screen.guide.checks[1].id, cli.id);
  guides.saveCheck(screen.id, { ...manual, title: 'Screen' });
  const edited = await guides.external(pr.url, 'default', 'en', { kind: 'edit', id: cli.id, check: { expected: 'Saved after reload' } });
  assert.deepEqual(edited.checks.map(c => c.title), ['Existing preferences', 'From the CLI', 'Screen']);
  assert.equal(edited.checks[1].expected, 'Saved after reload'); assert.equal(edited.checks[1].steps, 'Save');
  assert.deepEqual((await f.create().start(pr.url)).guide.checks.map(c => c.id), edited.checks.map(c => c.id));
  await assert.rejects(guides.external(pr.url, 'default', 'en', { kind: 'add', check: { kind: 'change', title: '', steps: 'Save', expected: 'Saved' } }));
  await assert.rejects(guides.external(pr.url, 'default', 'en', { kind: 'add', check: { kind: 'change', title: 'T', steps: 'S', expected: 'E', pageId: 'invented' } }));
  await assert.rejects(guides.external(pr.url, 'default', 'en', { kind: 'rm', id: 'missing' }));
  await guides.external(pr.url, 'default', 'en', { kind: 'rm', id: cli.id });
  assert.deepEqual(screen.guide.checks.map(c => c.title), ['Existing preferences', 'Screen']);
  assert.equal(f.calls(), 0);
  // --page takes the visible account's known pages; another account only sees its own saved pages.
  assert.deepEqual(read.pages.map(p => p.id), ['visited:0']);
  const placed = await guides.external(pr.url, 'default', 'en', { kind: 'add', check: { kind: 'change', title: 'On a page', steps: 'S', expected: 'E', pageId: 'visited:0' } });
  assert.equal(placed.checks.at(-1)?.page?.path, '/settings');
  assert.deepEqual((await guides.external(pr.url, 'admin', 'en', { kind: 'read' })).pages, []);
});
test('the CLI never mixes another account, language, revision or project', async t => {
  const f = fixture(t), guides = f.create();
  await guides.external(pr.url, 'default', 'en', { kind: 'add', check: { kind: 'change', title: 'Mine', steps: 'S', expected: 'E' } });
  assert.equal((await guides.external(pr.url, 'admin', 'en', { kind: 'read' })).checks.length, 0);
  assert.equal((await guides.external(pr.url, 'default', 'ja', { kind: 'read' })).checks.length, 0);
  f.setPr({ ...pr, head: 'c'.repeat(40) });
  assert.equal((await guides.external(pr.url, 'default', 'en', { kind: 'read' })).saved, false);
  f.setPr(pr); f.setAccount('admin');
  const screen = await guides.start(pr.url);
  await guides.external(pr.url, 'default', 'en', { kind: 'add', check: { kind: 'change', title: 'Other', steps: 'S', expected: 'E' } });
  assert.equal(screen.guide.checks.length, 0); assert.equal(f.changes.length, 0);
  // Switching projects while the AI answers discards the answer instead of writing it elsewhere.
  f.respond(async () => { f.bumpEpoch(); return { text: JSON.stringify(answer()), refused: false as const }; });
  await assert.rejects(guides.external(pr.url, 'default', 'en', { kind: 'prepare' }));
  assert.deepEqual((await guides.external(pr.url, 'default', 'en', { kind: 'read' })).checks.map(c => c.source), ['manual', 'manual']);
});
test('AI candidates requested from the CLI keep checks a person writes meanwhile and never run on read', async t => {
  const f = fixture(t), guides = f.create(), screen = await guides.start(pr.url), gate = deferred<void>();
  f.respond(async () => { await gate.promise; return { text: JSON.stringify(answer()), refused: false as const }; });
  const preparing = guides.external(pr.url, 'default', 'en', { kind: 'prepare' });
  guides.saveCheck(screen.id, manual);
  gate.resolve();
  const done = await preparing;
  assert.deepEqual(done.checks.map(c => c.source), ['manual', 'ai']); assert.ok(done.checks.every(c => c.result === 'unverified'));
  assert.deepEqual(screen.guide.checks.map(c => c.source), ['manual', 'ai']);
  assert.equal(f.calls(), 1);
  await guides.external(pr.url, 'default', 'en', { kind: 'read' }); assert.equal(f.calls(), 1);
});
test('an unreadable stored guide is reported, never overwritten from the CLI', async t => {
  const f = fixture(t), guides = f.create();
  await guides.external(pr.url, 'default', 'en', { kind: 'add', check: { kind: 'change', title: 'Mine', steps: 'S', expected: 'E' } });
  const dir = path.join(f.root, '_local', 'reviews'), file = fs.readdirSync(dir).find(n => n.startsWith('guide-'))!;
  fs.writeFileSync(path.join(dir, file), JSON.stringify({ guide: { checks: [{ kind: 'bad' }], unknowns: '' }, pages: [] }));
  await assert.rejects(guides.external(pr.url, 'default', 'en', { kind: 'read' }));
  await assert.rejects(guides.external(pr.url, 'default', 'en', { kind: 'add', check: { kind: 'change', title: 'X', steps: 'S', expected: 'E' } }));
  assert.match(fs.readFileSync(path.join(dir, file), 'utf8'), /bad/);
});
