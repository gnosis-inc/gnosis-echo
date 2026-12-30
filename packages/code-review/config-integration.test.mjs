import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from './workflow.mjs';
import { writeBack, mergeIfAllowed } from './github.mjs';
import { parseConfig } from './src/config.mjs';
import { withReviewContext } from './src/context.mjs';
import { runSizeCommand } from './src/size-command.mjs';
import { readResult } from './src/results.mjs';

const head = 'a'.repeat(40);
// 結果の置き場はテストごとの一時フォルダ（このリポジトリの git フォルダに書かない）
const resultsTmp = mkdtempSync(path.join(os.tmpdir(), 'echo-review-results-'));
test.after(() => rmSync(resultsTmp, { recursive: true, force: true }));
function context(config = '') {
  return { root: process.cwd(), resultsDir: resultsTmp, repository: { host: 'github.com', project: 'example/widget', remote: 'origin', provider: 'github' },
    policy: { config: parseConfig(config), trusted: ['alice'], policyHead: head, ids: ['security', 'ux'],
      read: (file) => file.includes('CODEOWNERS') ? '* @alice' : file.includes('reviewers/') ? '# Example reviewer' : 'Example policy' } };
}

function mockCommands(t, respond) {
  const actual = cp.execFileSync;
  t.mock.method(cp, 'execFileSync', (cmd, args, opts) => ['gh', 'gitleaks'].includes(cmd) ? respond(cmd, args, opts) : actual(cmd, args, opts));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
}

test('GitHub settings select repository, target, labels, status and trusted identities', async (t) => {
  t.mock.method(console, 'error', () => {});
  const calls = [];
  mockCommands(t, (_, args, opts) => {
    calls.push({ args, opts });
    if (args.includes('--input')) t.after(() => rmSync(path.dirname(args[args.indexOf('--input') + 1]), { recursive: true, force: true }));
    if (args[0] === 'pr' && args[1] === 'view' && args.includes('statusCheckRollup')) return '[]';
    if (args[0] === 'pr' && args[1] === 'view') return args.includes('headRefOid,baseRefName') ? `${head} develop` : 'develop';
    if (args[0] === 'api' && args.some((v) => v.endsWith('/comments'))) return '[]';
    return '';
  });
  await withReviewContext(context('targetBranch: develop\nlabelPrefix: review/\nstatusName: team/review'), async () => {
    writeBack(7, 'review', 1, null, head, true);
    mergeIfAllowed({ number: 7, pr: { head }, trusted: ['alice'], repliesUntil: '2026-01-01T00:00:00Z', can: { ok: true } });
  });
  assert.ok(calls.every((call) => call.opts.env.GH_REPO === 'github.com/example/widget'));
  assert.ok(calls.some((call) => call.args.includes('review/1')));
  assert.ok(calls.some((call) => call.args.includes('context=team/review')));
  assert.deepEqual(calls.at(-1).args, ['pr', 'merge', '7', '--merge', '--match-head-commit', head]);
});

test('GitHub は requiredChecks のチェックが見た版で成功するまでマージしない', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const [rollup, merged] of [['[]', false], ['[{"name":"ci","conclusion":"FAILURE"}]', false], ['[{"name":"ci","conclusion":"SUCCESS"}]', true]]) {
    const calls = [];
    mockCommands(t, (_, args) => {
      calls.push(args);
      if (args.includes('statusCheckRollup')) return rollup;
      if (args[0] === 'pr' && args[1] === 'view') return 'main';
      if (args[0] === 'api') return '[]';
      return '';
    });
    await withReviewContext(context('requiredChecks: [ci]'), async () => {
      mergeIfAllowed({ number: 7, pr: { head }, trusted: ['alice'], repliesUntil: '2026-01-01T00:00:00Z', can: { ok: true } });
    });
    assert.equal(calls.some((a) => a[1] === 'merge'), merged, rollup);
    t.mock.restoreAll(); syncBuiltinESMExports();
  }
  process.exitCode = 0;
});

test('GitHub で承認なしに入れるのは、承認する人が自分の PR を自分のアカウントで回し、必須のチェックがあるときだけ', async (t) => {
  t.mock.method(console, 'error', () => {});
  const own = { head, author: 'alice', cross: false };
  const api = ['api', '-X', 'PUT', 'repos/{owner}/{repo}/pulls/7/merge', '-f', `sha=${head}`, '-f', 'merge_method=merge'];
  const plain = ['pr', 'merge', '7', '--merge', '--match-head-commit', head];
  for (const [name, { pr = own, me = 'alice', config = 'requiredChecks: [ci]', ci = 'SUCCESS', ok = true }, expected] of [
    ['自分の PR', {}, api],
    ['ほかの人の PR', { pr: { ...own, author: 'bob' } }, plain],
    ['フォークからの PR', { pr: { ...own, cross: true } }, plain],
    ['作った人が分からない PR', { pr: { head } }, plain],
    ['ほかの人のアカウントで回した', { me: 'bob' }, plain],
    ['承認する人が二人いて、もう一人の PR を回した', { me: 'carol' }, plain],
    ['設定に書いた App の PR を、承認する人が回した', { pr: { ...own, author: 'app/helper' }, config: 'requiredChecks: [ci]\nagentApps: [helper]' }, api],
    ['設定に書いた App の PR を、承認する人でない人が回した', { pr: { ...own, author: 'app/helper' }, me: 'bob', config: 'requiredChecks: [ci]\nagentApps: [helper]' }, plain],
    ['設定に書いた App の、フォークからの PR', { pr: { ...own, author: 'app/helper', cross: true }, config: 'requiredChecks: [ci]\nagentApps: [helper]' }, plain],
    ['設定に無い App の PR', { pr: { ...own, author: 'app/dependabot' }, config: 'requiredChecks: [ci]\nagentApps: [helper]' }, plain],
    ['設定に書いた App の PR で、CI が落ちている', { pr: { ...own, author: 'app/helper' }, ci: 'FAILURE', config: 'requiredChecks: [ci]\nagentApps: [helper]' }, null],
    ['必須のチェックが設定に無い', { config: '' }, plain],
    ['CI が落ちている', { ci: 'FAILURE' }, null],
    ['リスク 3 など、入れてはいけない判断', { ok: false }, null],
  ]) {
    const calls = [];
    mockCommands(t, (_, args) => {
      calls.push(args);
      if (args.includes('statusCheckRollup')) return JSON.stringify([{ name: 'ci', conclusion: ci }]);
      if (args[0] === 'pr' && args[1] === 'view') return 'main';
      if (args[0] === 'api' && args[1] === 'user') return me;
      return args[0] === 'api' && !args.includes('PUT') ? '[]' : '';
    });
    await withReviewContext(context(config), async () => {
      mergeIfAllowed({ number: 7, pr, trusted: ['alice', 'carol'], repliesUntil: '2026-01-01T00:00:00Z', can: { ok, why: 'x' } });
    });
    const merges = calls.filter((a) => a[1] === 'merge' || a.includes('PUT'));
    assert.deepEqual(merges, expected ? [expected] : [], name);
    t.mock.restoreAll(); syncBuiltinESMExports();
    t.mock.method(console, 'error', () => {});
  }
  process.exitCode = 0;
});

test('async forge operations finish before worktree cleanup; repo policy controls reviewers and diff', async (t) => {
  mockCommands(t, () => '');
  t.mock.method(console, 'log', () => {}); t.mock.method(console, 'error', () => {});
  const tree = mkdtempSync(path.join(os.tmpdir(), 'echo-async-forge-'));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  const events = [], prompts = [];
  const policy = context('maxDiff: 4\nalwaysReviewers: [security, ux]');
  const forge = {
    loadPr: async () => ({ head, tree, title: 'Example', body: '## AI の使用\nCodex', diff: 'abcdefghijkl', files: [], external: false, cleanup: () => events.push('cleanup') }),
    previousReview: async () => null,
    writeBack: async () => { await Promise.resolve(); assert.ok(readFileSync(path.join(tree, '.gnosis-echo-review.diff'), 'utf8')); events.push('write'); },
    mergeIfAllowed: async () => { await Promise.resolve(); events.push('merge'); },
  };
  const engine = async (prompt, _, schema) => {
    prompts.push(prompt);
    const gate = { changesExisting: true, changedWhat: 'example', harms: [], why: 'example' };
    if (schema.properties.useCases) return { gate, level: 1, why: 'example', useCases: [{ useCase: 'security', level: 1 }] };
    if (schema.properties.answers) return { gate, level: 1, why: 'example', answers: [], previous: [], mustFix: [] };
    const one = { effect: 'neutral', brief: 'example', summary: 'example', changesUseCase: false, touches: true, reasons: [], unstatedChanges: [], findings: [], riskOpinion: { level: 1, why: 'example' } };
    return Object.fromEntries(schema.required.map((id) => [id, one])); // 担当は AI ごとに 1 回、全員分をまとめて答える
  };
  const outcome = await withReviewContext(policy, () => main({ argv: ['7', '--merge'], forge, engines: { claude: engine }, beforeWrite: async () => events.push('renew'), expectHead: head }));
  assert.deepEqual(events, ['renew', 'write', 'renew', 'merge', 'cleanup'], '受け手は forge へ書く直前に貸し出しを延ばす');
  // 変更ごとの結果を手元に残す（echo の「変更を開く」画面が読む）
  const saved = readResult(process.cwd(), 'https://github.com/example/widget/pull/7', head, { dir: resultsTmp });
  assert.equal(saved.risk, 1);
  assert.deepEqual(saved.reviewers.called, ['security', 'ux']);
  assert.equal(saved.merged, false);
  assert.equal(outcome.level, 1);
  assert.deepEqual(outcome.called, ['security', 'ux']);
  assert.equal(outcome.merged, false, 'forge がマージしたと返したときだけ merged');
  events.length = 0;
  await assert.rejects(withReviewContext(policy, () => main({ argv: ['7', '--merge'], forge, engines: { claude: engine }, expectHead: 'b'.repeat(40) })), /札の版/);
  assert.deepEqual(events, ['cleanup'], '札の版から進んでいたら AI を呼ばずに止める');
  events.length = 0;
  await withReviewContext(policy, () => main({ argv: ['7', '--merge'], forge, engines: { claude: engine } }));
  assert.deepEqual(events, ['write', 'merge', 'cleanup']);
  // 受け手は札の要る AI だけを呼ぶ（作った AI が codex でなくても、codex を呼ばない）
  const used = [];
  const codexAuthored = { ...forge, loadPr: async () => ({ ...(await forge.loadPr()), body: '## AI の使用\nClaude' }) };
  await withReviewContext(policy, () => main({ argv: ['7'], forge: codexAuthored, engines: { claude: async (...a) => { used.push('claude'); return engine(...a); }, codex: async () => { used.push('codex'); throw new Error('呼ばない'); } }, useAI: ['claude'] }));
  assert.ok(used.length && used.every((e) => e === 'claude'), used.join(','));
  assert.equal(prompts.length, 9); // リスク・担当（まとめて 1 回）・決める役 × 3 回
  assert.ok(prompts.every((p) => p.includes('4 文字で切りました') && !p.includes('abcdefghijkl')));
  await assert.rejects(withReviewContext(context('allowedAI: [codex]'), () => main({ argv: ['7', '--dry-run'], forge, engines: { claude: engine } })), /使える AI/);
});

test('size command uses policy worktree and literal argv with commit pair, then removes it', () => {
  const calls = [];
  const policy = context('sizeCommand: [node, scripts/size.mjs]').policy;
  const value = runSizeCommand({ root: '/example/repo', policy, base: 'b'.repeat(40), head, run: (cmd, args, opts) => {
    calls.push({ cmd, args, opts }); return args.includes('echoReview.sizeCommandCommit') ? policy.policyHead : cmd === 'node' ? 'size table\n' : '';
  } });
  assert.equal(value, 'size table');
  assert.deepEqual(calls[2].args, ['scripts/size.mjs', 'b'.repeat(40), head]);
  assert.ok(calls[2].opts.cwd.includes('echo-review-size-'));
  assert.ok(calls[2].opts.env.HOME.includes('echo-review-size-home-'));
  assert.ok(Object.keys(calls[2].opts.env).every((key) => /^(PATH|SystemRoot|WINDIR|PATHEXT|COMSPEC|LANG|LC_ALL|TZ|HOME|USERPROFILE|APPDATA|XDG_CONFIG_HOME|TMPDIR|TMP|TEMP)$/i.test(key)));
  assert.equal(calls[1].args.at(-1), policy.policyHead);
  assert.ok(calls.at(-2).args.includes('remove') && calls.at(-2).args.includes('--force'));
  assert.ok(calls.at(-1).args.includes('prune'));
  const refused = [];
  assert.throws(() => runSizeCommand({ root: '/example/repo', policy, base: head, head, run: (...args) => { refused.push(args); return 'old commit'; } }), /未許可/);
  assert.equal(refused.length, 1, 'no worktree or command before local approval');
});
