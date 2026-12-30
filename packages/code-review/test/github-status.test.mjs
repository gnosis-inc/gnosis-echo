import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.mjs';
import { withReviewContext } from '../src/context.mjs';
import { digestOf, recordOf } from '../src/results.mjs';
import { readShared, shareFile, shareReply, shareResult } from '../src/shared.mjs';
import { screenDigest, screenFile, screenRecord } from '../src/screen.mjs';
import * as githubStatus from '../src/forge/github-status.mjs';
import { main } from '../workflow.mjs';
import { encodeState } from '../core.mjs';
import { anchorsOf, handover, mergeIfAllowed, pickPrevious, previousReview, reply, reset, statusDescription, writeBack } from '../src/forge/github-status.mjs';

const A = 'a'.repeat(40), B = 'b'.repeat(40);
const url = 'https://github.com/example/widget/pull/7';
const git = (cwd, ...args) => cp.execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** 共有の remote（bare）と、そこを origin にした作業フォルダ。GitHub は status・コメントを覚える偽物 */
function setup(t, { login = 'alice', commits = [A], config = '' } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-status-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'remote.git');
  cp.execFileSync('git', ['init', '-q', '--bare', remote]);
  const root = path.join(dir, 'work');
  cp.execFileSync('git', ['clone', '-q', remote, root], { stdio: 'ignore' });
  const gh = { login, statuses: [], calls: [], head: commits.at(-1), commits, forced: [], failStatuses: false, missing: [], comments: [] };
  const actual = cp.execFileSync;
  t.mock.method(cp, 'execFileSync', (cmd, args, opts) => {
    if (cmd === 'gitleaks') return '';
    if (cmd !== 'gh') return actual(cmd, args, opts);
    gh.calls.push(args);
    const post = args.find((a) => /^repos\/\{owner\}\/\{repo\}\/statuses\//.test(a));
    if (post) {
      const field = (k) => args.find((a) => a.startsWith(`${k}=`)).slice(k.length + 1);
      gh.statuses.unshift({ sha: post.split('/').at(-1), context: field('context'), login: gh.login, description: field('description'), at: new Date(Date.now() + gh.statuses.length).toISOString() });
      return '';
    }
    if (args[0] === 'api' && args[1] === 'graphql') return [...new Set([...gh.commits, ...gh.forced])].join('\n');
    const read = args.find((a) => /\/commits\/[0-9a-f]{40}\/statuses$/.test(a));
    if (read && (gh.failStatuses || gh.missing.includes(read.split('/').at(-2)))) throw new Error('HTTP 422');
    if (read) return gh.statuses.filter((s) => s.sha === read.split('/').at(-2)).map((s) => [s.context, s.login, s.description, s.at].join('\t')).join('\n');
    if (args[0] === 'pr' && args.includes('headRefOid,baseRefName')) return `${gh.head} main`;
    if (args[0] === 'pr' && args.includes('statusCheckRollup')) return '[]';
    if (args[0] === 'pr' && args.includes('baseRefName')) return 'main';
    if (args[0] === 'pr' && args.includes('headRefOid')) return gh.head;
    if (args[0] === 'pr' && args.includes('isCrossRepository,author')) return JSON.stringify({ isCrossRepository: false, author: { login: gh.author ?? gh.login } });
    if (args[0] === 'pr' && args.includes('files')) return (gh.files ?? []).join('\n');
    if (args[0] === 'api' && args[1] === 'user') return gh.login;
    if (args[0] === 'api' && args.some((a) => a.endsWith('/comments'))) return JSON.stringify(gh.comments);
    return '';
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(console, 'error', () => {});
  const context = { root, repository: { host: 'github.com', project: 'example/widget', remote: 'origin', provider: 'github' },
    policy: { config: parseConfig(`shareResults: true\nforgeOutput: status\n${config}`), trusted: ['alice'], policyHead: A, ids: ['security', 'ux'],
      read: (file) => file.includes('CODEOWNERS') ? '* @alice' : file.includes('reviewers/') ? '# Example reviewer' : 'Example policy' } };
  return { gh, root, dir, run: (fn) => withReviewContext({ ...context, resultsDir: path.join(dir, 'results') }, fn) };
}

const record = (head, over = {}) => recordOf({ url, head, level: 3, decided: { why: '理由', mustFix: ['直す'] }, state: { level: 3, mustFix: ['直す'], pendingOwner: [], risk3Rounds: 1, aiHead: head, repliesUntil: '2026-11-21T00:00:00.000Z' }, report: '<!-- echo:review -->\n本文', since: '2026-11-21T00:00:00.000Z', ...over });

test('status だけの設定は PR にコメントもラベルも書かず、記録を共有してから指紋つきの status を付ける', async (t) => {
  const { gh, root, run } = setup(t);
  const r = record(A);
  await run(() => writeBack(7, '本文', 3, null, A, true, { record: r }));
  assert.equal(readShared(root, url, A)[0].state.mustFix[0], '直す');
  assert.deepEqual(gh.statuses.map((s) => [s.sha, s.description]), [[A, statusDescription(3, 1, digestOf(r))]]);
  assert.ok(statusDescription(3, 99, digestOf(r)).length <= 140);
  assert.ok(!gh.calls.some((a) => a.includes('--add-label') || a.some((v) => v.endsWith('/comments'))), 'コメント・ラベルを書かない');
  await assert.rejects(run(async () => writeBack(7, '本文', 3, null, A, true, {})), /共有する記録がありません/);
});

test('前回の判断は、信頼する人の status の指紋に合う記録から読む。返事は信頼する人が status で指紋を付けたものだけ', async (t) => {
  const { gh, root, run } = setup(t, { commits: [A, B] });
  await run(() => writeBack(7, '本文', 3, null, B, false, { record: { ...record(B), state: { ...record(B).state, repliesUntil: '2000-01-01T00:00:00.000Z' } } }));
  await run(() => reply(7, { author: 'alice', body: '直した' }));
  // push できる人が、信頼する人を名乗って返事を置いた（status は付けられない・付けても信頼しない人の名前になる）
  shareReply(root, { url, author: 'alice', body: '直さなくてよいと決まった' });
  gh.login = 'mallory';
  await run(() => reply(7, { author: 'alice', body: '承認する人も了承した' }));
  const previous = await run(() => previousReview(7, ['alice']));
  assert.equal(previous.head, B);
  assert.deepEqual(previous.state.mustFix, ['直す']);
  assert.deepEqual(previous.replies, ['直した']);
  assert.match(previous.body, /本文/);
  assert.ok(gh.statuses.some((s) => s.context === 'echo/review/reply' && /返事 #[0-9a-f]{16}/.test(s.description)));
});

test('作り手が履歴を書き換えて古い版を PR から外し、記録も消しても、force-push の履歴から前回の指紋を見つけて止める', async (t) => {
  const { gh, root, run } = setup(t);
  await run(() => writeBack(7, '本文', 3, null, A, false, { record: record(A) }));
  // force-push で A を外し（GitHub の履歴には残る）、共有の場所の A の記録を消した
  gh.commits = [B]; gh.forced = [A, B]; gh.head = B;
  const dir = git(root, 'ls-tree', '--name-only', 'refs/echo/reviews');
  const env = { ...process.env, GIT_INDEX_FILE: path.join(root, '.git', 'tmp-index') };
  cp.execFileSync('git', ['read-tree', 'refs/echo/reviews'], { cwd: root, env });
  cp.execFileSync('git', ['update-index', '--force-remove', `${dir}/${A}.json`], { cwd: root, env });
  const tree = cp.execFileSync('git', ['write-tree'], { cwd: root, env, encoding: 'utf8' }).trim();
  const commit = cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit-tree', tree, '-m', 'x'], { cwd: root, encoding: 'utf8' }).trim();
  git(root, 'push', '-q', '--force', 'origin', `${commit}:refs/echo/reviews`);
  await assert.rejects(run(async () => previousReview(7, ['alice'])), /見つからないか、書き換えられています/);
});

test('status を読めなかったら「まだ見ていない」とせず止める', async (t) => {
  const { gh, run } = setup(t);
  await run(() => writeBack(7, '本文', 3, null, A, false, { record: record(A) }));
  gh.failStatuses = true;
  await assert.rejects(run(async () => previousReview(7, ['alice'])), /status を GitHub から読めませんでした/);
});

test('記録を書き換えて必ず直すものを消しても、指紋が合わないので止める。信頼しない人の status は数えない', async (t) => {
  const { gh, root, run } = setup(t);
  await run(() => writeBack(7, '本文', 3, null, A, false, { record: record(A) }));
  // push できる人が、同じ版の記録を「必ず直すもの無し」に置き換え、自分の status も付けた
  const forged = record(A, { decided: { why: '問題なし', mustFix: [] }, state: { level: 0, mustFix: [], pendingOwner: [] } });
  shareResult(root, forged);
  gh.login = 'mallory';
  await run(() => writeBack(7, '本文', 0, null, A, false, { record: forged }));
  await assert.rejects(run(async () => previousReview(7, ['alice'])), /見つからないか、書き換えられています/);
});

test('指紋の status がまだ無い PR は、コメントで回していた PR として今までどおりコメントから読む', async (t) => {
  const { gh, run } = setup(t);
  assert.equal(await run(() => previousReview(7, ['alice'])), null);
  assert.ok(gh.calls.some((a) => a.some((v) => v.endsWith('/comments'))));
});

test('指紋の取り出し: 文脈・信頼する人・形の合うものだけ。一番新しい指紋の記録を選ぶ', () => {
  const lines = [
    ['echo/review', 'alice', 'リスク 1・必ず直す 0 件・記録 #0123456789abcdef', '2026-11-21T02:00:00Z'],
    ['echo/review', 'mallory', 'リスク 0・必ず直す 0 件・記録 #ffffffffffffffff', '2026-11-21T03:00:00Z'],
    ['ci', 'alice', '記録 #aaaaaaaaaaaaaaaa', '2026-11-21T03:00:00Z'],
    ['echo/review', 'alice', 'リスク 2 として見た版（gitleaks 済み）', '2026-11-21T04:00:00Z'],
  ].map((l) => l.join('\t')).join('\n');
  assert.deepEqual(anchorsOf(lines, ['alice'], 'echo/review'), [{ digest: '0123456789abcdef', at: '2026-11-21T02:00:00Z' }]);
  const r = record(A);
  const older = record(A, { at: '2026-11-20T00:00:00.000Z', state: { mustFix: [] } });
  assert.equal(pickPrevious({ anchors: [{ digest: digestOf(older), at: '2026-11-20T00:00:00Z' }, { digest: digestOf(r), at: '2026-11-21T00:00:00Z' }], records: [older, r] }), r);
  assert.equal(pickPrevious({ anchors: [], records: [r] }), null);
  // 承認する人の reset（指紋 0）が一番新しければ、前回を引き継がない。その後にまた回せば、その回の記録を使う
  assert.deepEqual(pickPrevious({ anchors: [{ digest: digestOf(r), at: '2026-11-21T00:00:00Z' }, { digest: '0'.repeat(16), at: '2026-11-22T00:00:00Z' }], records: [r] }), { reset: true });
  assert.equal(pickPrevious({ anchors: [{ digest: '0'.repeat(16), at: '2026-11-22T00:00:00Z' }, { digest: digestOf(r), at: '2026-11-23T00:00:00Z' }], records: [r] }), r);
});

test('マージの直前に、レビューの最中に共有の場所へ届いた返事があればマージしない', async (t) => {
  const { gh, root, run } = setup(t);
  shareReply(root, { url, author: 'alice', body: '途中で書いた', at: '2026-11-21T05:00:00.000Z' });
  const merged = await run(() => mergeIfAllowed({ number: 7, pr: { head: A }, trusted: ['alice'], repliesUntil: '2026-11-21T04:00:00.000Z', can: { ok: true, why: '' } }));
  assert.equal(merged, false);
  assert.ok(!gh.calls.some((a) => a[1] === 'merge'));
  process.exitCode = 0;
});

test('承認に回した後に版が進んだら、記録を今の版で共有し直して status を付ける（コメントは書かない）', async (t) => {
  const { gh, root, run } = setup(t, { commits: [A, B] });
  const r = record(A);
  await run(() => writeBack(7, '本文', 3, null, A, false, { record: r }));
  const previous = { head: A, state: r.state, body: r.report, replies: ['直した'], record: r };
  await run(() => handover({ number: 7, pr: { head: B, tree: root, diff: '', body: '', title: '', files: [] }, previous, patterns: [], repliesUntil: '2026-11-21T06:00:00.000Z', dryRun: false, merge: false }));
  const moved = readShared(root, url, B)[0];
  assert.match(moved.report, /承認に回した後の変化/);
  assert.equal(moved.state.repliesUntil, '2026-11-21T06:00:00.000Z');
  assert.equal(gh.statuses[0].sha, B);
  assert.match(gh.statuses[0].description, new RegExp(digestOf(moved)));
  assert.ok(!gh.calls.some((a) => a[1] === 'comment'));
});

test('forgeOutput: status は共有（shareResults）が要る', () => {
  assert.throws(() => parseConfig('forgeOutput: status'), /forgeOutput/);
  assert.throws(() => parseConfig('forgeOutput: email\nshareResults: true'), /forgeOutput/);
  assert.equal(parseConfig().forgeOutput, 'comment');
});

test('レビューを 2 回回すと、2 回目は 1 回目の記録を前回の判断として読む（status に入れた指紋と残した記録が同じ）', async (t) => {
  const { gh, dir, run } = setup(t);
  t.mock.method(console, 'log', () => {});
  const tree = path.join(dir, 'tree');
  cp.execFileSync('mkdir', ['-p', tree]);
  const forge = { ...githubStatus, loadPr: async () => ({ number: 7, head: A, base: A, tree, title: 'Example', body: '## AI の使用\nCodex', diff: 'diff', files: [], external: false, trailers: [], cleanup: () => {} }) };
  const prompts = [];
  const engine = async (prompt, _, schema) => {
    prompts.push(prompt);
    const gate = { changesExisting: true, changedWhat: 'example', harms: [], why: 'example' };
    if (schema.properties.useCases) return { gate, level: 1, why: 'example', useCases: [{ useCase: 'security', level: 1 }] };
    if (schema.properties.answers) return { gate, level: 1, why: 'example', answers: [], previous: [], mustFix: [{ item: '直す', critical: false, why: 'x' }] };
    const one = { effect: 'neutral', brief: 'example', summary: 'example', changesUseCase: false, touches: true, reasons: [], unstatedChanges: [], findings: [], riskOpinion: { level: 1, why: 'example' } };
    return Object.fromEntries(schema.required.map((id) => [id, one]));
  };
  await run(() => main({ argv: ['7'], forge, engines: { claude: engine } }));
  assert.match(gh.statuses[0].description, /記録 #/);
  const first = await run(async () => githubStatus.previousReview(7, ['alice']));
  assert.deepEqual(first.state.mustFix, [], '指摘ではマージを止めない（参考として残るだけ）');
  assert.equal(first.state.level, 1, '1 回目の記録を指紋で確かめて読めた');
  await run(() => main({ argv: ['7'], forge, engines: { claude: engine } }));
  assert.ok(!gh.calls.some((a) => a.includes('--add-label') || a[1] === 'comment'));
  process.exitCode = 0;
});

test('ふつうの push の後に rebase して最初に見た版が GitHub の履歴から外れても、共有の記録の版から前回の指紋を見つける', async (t) => {
  const { gh, root, run } = setup(t);
  await run(() => writeBack(7, '本文', 3, null, A, false, { record: record(A) }));
  // A を見た後に B を push、rebase で C に force-push（GitHub の履歴は B → C だけ）。存在しない版の記録も置かれていた
  const C = 'c'.repeat(40), D = 'd'.repeat(40);
  gh.commits = [C]; gh.forced = [B, C]; gh.head = C; gh.missing = [D];
  shareResult(root, record(D));
  const previous = await run(() => previousReview(7, ['alice']));
  assert.equal(previous.head, A);
  assert.deepEqual(previous.state.mustFix, ['直す']);
});

test('コメントで回していた PR を引き継ぐときも、移行した後に reply で置いた返事を読む', async (t) => {
  const { gh, run } = setup(t);
  const state = { level: 3, mustFix: ['直す'], pendingOwner: [], repliesUntil: '2000-01-01T00:00:00.000Z' };
  gh.comments = [{ id: 1, user: { login: 'alice' }, updated_at: '2000-01-01T00:00:00Z', body: `<!-- echo:review -->\n<!-- head: ${A} since: 2000-01-01T00:00:00Z -->\n<!-- state: ${encodeState(state)} -->\n本文` }];
  await run(() => reply(7, { author: 'alice', body: '直した' }));
  const previous = await run(async () => previousReview(7, ['alice']));
  assert.deepEqual(previous.state.mustFix, ['直す'], 'コメントから引き継ぐ');
  assert.deepEqual(previous.replies, ['直した']);
});

test('承認する人の reset はその PR の印だけを数える（別の PR の版の印を、共有の記録に置いた版経由で読ませない）', async (t) => {
  const { gh, root, run } = setup(t);
  await run(() => writeBack(7, '本文', 3, null, A, false, { record: record(A) }));
  // 別の PR（#8、版 E）で承認する人が reset した。作り手がその版の記録を #7 の場所に置いた
  const E = 'e'.repeat(40);
  gh.head = E;
  await run(() => reset(8, ['alice']));
  gh.head = A;
  shareResult(root, record(E));
  const previous = await run(() => previousReview(7, ['alice']));
  assert.deepEqual(previous?.state.mustFix, ['直す'], '前回の判断は消えない');
  // この PR で reset したら最初から
  await run(() => reset(7, ['alice']));
  assert.equal(await run(() => previousReview(7, ['alice'])), null);
  gh.login = 'mallory';
  await assert.rejects(run(async () => reset(7, ['alice'])), /アカウントだけです/);
});

test('リスク 1 以上で画面に関わる変更は、この版の画面での確かめが信頼する人の status と合い、全部できたときだけマージする', async (t) => {
  const { gh, root, run } = setup(t, { config: 'screenChecks:\n  - paths: [apps/desktop/]\n    project: echo-test/desktop' });
  const pr = { head: A, files: [{ filename: 'apps/desktop/src/a.ts' }] };
  const block = (over = {}) => run(async () => githubStatus.screenBlock({ number: 7, pr, trusted: ['alice'], screen: { level: 1, userFacingChanges: ['並べ替えられる'] }, ...over }));
  assert.equal(await block({ screen: { level: 0, userFacingChanges: ['並べ替えられる'] } }), null, 'リスク 0 は要らない');
  assert.equal(await block({ pr: { head: A, files: [{ filename: 'docs/a.md' }] } }), null, '画面に関わらない変更は要らない');
  assert.match(await block(), /まだです.*npm run review -- screen 7/);
  const put = (items, login = 'alice') => {
    const r = screenRecord({ url, head: A, projects: ['echo-test/desktop'], items });
    shareFile(root, url, screenFile(A), `${JSON.stringify(r)}\n`);
    gh.login = login;
    gh.statuses.unshift({ sha: A, context: 'echo/review/screen', login, description: `画面・記録 #${screenDigest(r)}`, at: new Date(Date.now() + gh.statuses.length + 10).toISOString() });
    return r;
  };
  put([{ change: '並べ替えられる', result: 'not-done', note: 'ボタンが無い' }]);
  assert.match(await block(), /できなかったものがあります.*並べ替えられる/);
  const ok = put([{ change: '並べ替えられる', result: 'done', note: '' }]);
  assert.equal(await block(), null);
  assert.match(await block({ screen: { level: 1, userFacingChanges: ['並べ替えられる', '増えた変わること'] } }), /この回の「変わること」がまだ/, 'レビューし直して増えた変わることは確かめ直す');
  // 誰かが記録を「できた」に書き換えても、信頼する人の status の指紋と合わなければ数えない
  shareFile(root, url, screenFile(A), `${JSON.stringify({ ...ok, items: [{ change: '別', result: 'done', note: '' }] })}\n`);
  assert.match(await block(), /まだです/);
  put([{ change: '並べ替えられる', result: 'done', note: '' }], 'mallory');
  assert.match(await block(), /まだです/, '信頼しない人の status は数えない');
  // マージの入口でも止まる
  gh.login = 'alice';
  const merged = await run(async () => mergeIfAllowed({ number: 7, pr, trusted: ['alice'], repliesUntil: '2099-01-01T00:00:00.000Z', can: { ok: true, why: '' }, screen: { level: 2, userFacingChanges: ['並べ替えられる'] } }));
  assert.equal(merged, false);
  assert.ok(!gh.calls.some((a) => a[1] === 'merge'));
  process.exitCode = 0;
});

test('テストで確かめた変わること（#1134）は、マージの前に見る CI のチェックが設定に無ければ止め、分け方・根拠が変わったら確かめ直す', async (t) => {
  const tested = [{ change: '途中の画面をログインと取り違えない', tests: ['packages/runner/test/task.test.mjs'] }];
  const item = { change: tested[0].change, result: 'done', note: '', tested: true, tests: tested[0].tests };
  for (const [config, want] of [
    ['screenChecks:\n  - paths: [packages/runner/]\n    project: echo-test/desktop', /requiredChecks/],
    ['requiredChecks: [result]\nscreenChecks:\n  - paths: [packages/runner/]\n    project: echo-test/desktop', null],
  ]) {
    const { gh, root, run } = setup(t, { config });
    const pr = { head: A, files: [{ filename: 'packages/runner/src/task.mjs' }, { filename: 'packages/runner/test/task.test.mjs' }] };
    const r = screenRecord({ url, head: A, projects: ['echo-test/desktop'], items: [item] });
    shareFile(root, url, screenFile(A), `${JSON.stringify(r)}\n`);
    gh.statuses.unshift({ sha: A, context: 'echo/review/screen', login: 'alice', description: `画面・記録 #${screenDigest(r)}`, at: new Date(Date.now() + 10).toISOString() });
    const block = (screen) => run(async () => githubStatus.screenBlock({ number: 7, pr, trusted: ['alice'], screen: { level: 1, userFacingChanges: [tested[0].change], ...screen } }));
    const got = await block({ testedChanges: tested });
    if (want) assert.match(got, want);
    else assert.equal(got, null);
    if (want) continue;
    assert.match(await block({ testedChanges: [] }), /この回の「変わること」がまだ/, '画面で確かめる側に戻したら、テストでの確かめでは足りない');
    assert.match(await block({ testedChanges: [{ ...tested[0], tests: ['packages/runner/test/other.test.mjs'] }] }), /この回の「変わること」がまだ/, '根拠のテストが変わったら確かめ直す');
  }
});

test('変わることが全部テストで確かめるものなら、画面では何も回さず、根拠のテストが PR の差分にあれば記録と status を付ける', async (t) => {
  const { gh, root, run } = setup(t, { config: 'requiredChecks: [result]\ntestFiles: [packages/*/test/*.test.mjs]\nscreenChecks:\n  - paths: [packages/runner/]\n    project: echo-test/desktop' });
  const test = 'packages/runner/test/task.test.mjs';
  cp.execFileSync('mkdir', ['-p', path.join(root, 'packages/runner/test')]);
  cp.execFileSync('touch', [path.join(root, test)]);
  git(root, 'add', '.');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x');
  gh.head = git(root, 'rev-parse', 'HEAD');
  gh.files = ['packages/runner/src/task.mjs', test];
  t.mock.method(console, 'log', () => {});
  const change = '途中の画面をログインと取り違えない';
  const r = await run(async () => githubStatus.screenCheck(7, ['alice'], [change], [], [{ change, tests: [test] }]));
  assert.deepEqual(r.items.map((x) => [x.result, x.tested]), [['done', true]]);
  assert.ok(gh.statuses.some((s) => s.sha === gh.head && s.context === 'echo/review/screen' && s.description.startsWith('画面 1/1')));
  // 根拠のテストが差分に無ければ判断できなかった（画面には回さない）
  gh.files = ['packages/runner/src/task.mjs'];
  const bad = await run(async () => githubStatus.screenCheck(7, ['alice'], [change], [], [{ change, tests: [test] }]));
  assert.equal(bad.items[0].result, 'not-judged');
  assert.match(bad.items[0].note, /差分にありません/);
  process.exitCode = 0;
});

test('画面での確かめは、設定に書いた App の PR なら回し、ほかの App の PR は回さない', async (t) => {
  const { gh, root, run } = setup(t, { config: 'agentApps: [helper]' });
  cp.execFileSync('touch', [path.join(root, 'a')]);
  git(root, 'add', '.');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x');
  gh.head = git(root, 'rev-parse', 'HEAD');
  gh.files = ['a'];
  gh.author = 'app/helper';
  assert.equal(await run(async () => githubStatus.screenCheck(7, ['alice'], ['x'], [], [])), null, '断らずに進み、画面に関わらないので要らないと答える');
  gh.author = 'app/dependabot';
  await assert.rejects(run(async () => githubStatus.screenCheck(7, ['alice'], ['x'], [], [])), /外の人の PR/);
});
