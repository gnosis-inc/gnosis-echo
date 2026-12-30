import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { GitLab, loadMr, previousReview, repliesAfter, REVIEW_MARK } from './src/forge/gitlab.mjs';
import { connectGitlab, parseRepository, repositoryFor, savedGitlabEnv } from './src/forge/gitlab-connection.mjs';
import { parseConfig, parseTrusted, checkDocs, loadRepositoryConfig } from './src/config.mjs';

const head = 'a'.repeat(40), base = 'b'.repeat(40), at = '2026-01-01T00:00:00Z';
const review = { id: 5, author: { username: 'alice' }, updated_at: at,
  body: `<!-- mr-review -->\n<!-- head: ${head} since: ${at} -->\n<!-- state: ${Buffer.from(JSON.stringify({ level: 1, mustFix: ['fix it'], repliesUntil: at })).toString('base64url')} -->` };
const reply = { id: 6, author: { username: 'alice' }, body: '<!-- mr-review:reply -->\n直した', created_at: at };

function fixture(overrides = {}) {
  let tick = 0, polls = 0;
  const calls = [];
  const config = parseConfig('targetBranch: develop\nblockingJobPrefixes: ["test:"]\nmigrationDirs: ["db/migrations/"]\npipelinePollMs: 1\npipelineWaitMs: 2');
  const data = { sha: head, target_branch: 'develop', state: 'opened', source_project_id: 1, target_project_id: 1,
    author: { username: 'alice' }, title: 'Example change', description: '', labels: ['team'], head_pipeline: { id: 10, sha: head, status: 'success' } };
  const forge = new GitLab(async (method, route, body) => {
    calls.push({ method, route, body });
    if (method === 'GET' && /merge_requests\/7$/.test(route)) polls++;
    if (overrides.request) {
      const result = await overrides.request({ method, route, body, polls });
      if (result !== undefined) return result;
    }
    if (method === 'GET' && /merge_requests\/7$/.test(route)) return structuredClone({ ...data, ...overrides.mr });
    if (method === 'GET' && route.includes('/notes?')) return overrides.notes ?? [review];
    if (method === 'GET' && route.includes('/jobs?')) return overrides.jobs ?? [{ name: 'test:unit', status: 'success' }];
    if (method === 'GET' && route.includes('/repository/branches/')) return { commit: { id: overrides.target ?? base } };
    if (method === 'PUT' && route.endsWith('/merge')) return { state: 'merged' };
    if (method !== 'GET') return {};
    throw new Error(`Unexpected fixture route ${route}`);
  }, { project: 'example/widget', config, trusted: ['alice'], now: () => tick, pause: async (ms) => { tick += ms; } });
  return { forge, calls, data };
}
const mergeArgs = { number: 7, pr: { head, base, files: [] }, can: { ok: true }, repliesUntil: at };

test('recorded-shaped MR responses: load, update legacy note, labels, pipeline wait and SHA merge', async () => {
  const { forge, calls, data } = fixture({ request: ({ method, route, polls }) =>
    method === 'GET' && /merge_requests\/7$/.test(route) && polls === 5 ? { ...data, head_pipeline: { id: 10, sha: head, status: 'running' } } : undefined });
  const commands = [];
  const run = (_cmd, args) => {
    commands.push(args);
    if (args.includes('merge-base')) return base;
    if (args.includes('--numstat')) return '2\t1\tsrc/example.js\0';
    if (args.includes('diff')) return 'diff --git a/src/example.js b/src/example.js';
    return '';
  };
  const pr = await loadMr(forge, 7, { root: '/example', remote: 'gitlab', run });
  try {
    assert.equal(pr.external, false);
    assert.deepEqual(pr.files, [{ filename: 'src/example.js', additions: 2, deletions: 1 }]);
    const previous = await forge.previousReview(7);
    assert.deepEqual(previous.state.mustFix, ['fix it']);
    await forge.writeBack(7, `${REVIEW_MARK}\nnew review`, 1, previous, head);
    await forge.mergeIfAllowed({ ...mergeArgs, pr });
    assert.ok(calls.some((c) => c.method === 'PUT' && c.route.endsWith('/notes/5') && c.body.body.startsWith(REVIEW_MARK)));
    assert.ok(calls.some((c) => c.body?.add_labels === 'risk/1' && c.body.remove_labels === 'risk/0,risk/2,risk/3'));
    assert.deepEqual(calls.at(-1).body, { sha: head, should_remove_source_branch: true });
    assert.ok(commands.every((args) => args[0] === '-c' && args[1] === 'core.hooksPath=/dev/null'));
    assert.ok(commands.some((args) => args.includes('read-tree') && args.includes(head)), 'MR の中身は一時の索引から書き出す');
    assert.ok(!commands.some((args) => args.includes('worktree')), 'worktree を作らない');
  } finally { pr.cleanup(); rmSync(pr.tree, { recursive: true, force: true }); }
});

for (const [name, overrides, pattern] of [
  ['allow_failure job failure', { jobs: [{ name: 'test:unit', status: 'failed', allow_failure: true }] }, /検査/],
  ['no blocking jobs', { jobs: [] }, /検査/],
  ['only unrelated jobs', { jobs: [{ name: 'review', status: 'success' }] }, /検査/],
  ['late reply before waiting', { notes: [review, reply] }, /返事/],
  ['changed head', { mr: { sha: 'c'.repeat(40) } }, /変わりました/],
  ['changed target', { mr: { target_branch: 'other' } }, /変わりました/],
  ['closed MR', { mr: { state: 'closed' } }, /変わりました/],
  ['failed pipeline', { mr: { head_pipeline: { id: 10, sha: head, status: 'failed' } } }, /failed/],
  ['pipeline timeout', { mr: { head_pipeline: null } }, /待ち時間/],
  ['another commit pipeline', { mr: { head_pipeline: { id: 10, sha: base, status: 'success' } } }, /待ち時間/],
]) test(`refuse merge: ${name}`, async () => {
  const { forge, calls } = fixture(overrides);
  await assert.rejects(forge.mergeIfAllowed(mergeArgs), pattern);
  assert.ok(!calls.some((c) => c.route.endsWith('/merge')));
});

test('late reply after pipeline wait and stale migrations prevent merge', async () => {
  let notes = 0;
  const { forge, calls } = fixture({ request: ({ route }) => route.includes('/notes?') ? (++notes > 1 ? [review, reply] : [review]) : undefined });
  await assert.rejects(forge.mergeIfAllowed(mergeArgs), /返事/);
  assert.ok(!calls.some((c) => c.route.endsWith('/merge')));
  const stale = fixture({ target: 'c'.repeat(40) });
  await assert.rejects(stale.forge.mergeIfAllowed({ ...mergeArgs, pr: { ...mergeArgs.pr, files: [{ filename: 'db/migrations/001.sql' }] } }), /先に進んで/);
});

test('review status attaches to CI; a missing pipeline cannot become review-only CI', async () => {
  const { forge, calls } = fixture();
  await forge.markReviewed(head, 1, 7);
  assert.equal(calls.at(-1).body.pipeline_id, 10);
  const missing = fixture({ mr: { head_pipeline: null } });
  await assert.rejects(missing.forge.markReviewed(head, 1, 7), /パイプラインがまだありません/);
  assert.ok(missing.calls.every((c) => c.method === 'GET'));
});

test('list pagination includes late replies on subsequent pages, excludes system notes', async () => {
  const { forge } = fixture({ request: ({ route }) => route.includes('/notes?') ? route.endsWith('page=1') ? Array.from({ length: 100 }, () => ({ ...review, system: true })) : [reply] : undefined });
  assert.deepEqual(await forge.notes(7), [reply]);
  await assert.rejects(forge.mergeIfAllowed(mergeArgs), /返事/);
});

test('only trusted non-system comments carry state, both markers and edited replies work', () => {
  assert.equal(previousReview([{ ...review, system: true }, { ...review, author: { username: 'mallory' } }], ['alice']), null);
  assert.deepEqual(previousReview([{ ...review, body: review.body.replace('mr-review', 'echo:review') }, reply], ['alice']).replies, ['直した']);
  assert.deepEqual(repliesAfter([{ ...reply, created_at: '2025-01-01T00:00:00Z', updated_at: at }], ['alice'], at), ['直した']);
  assert.throws(() => previousReview([{ ...review, body: '<!-- mr-review -->\n<!-- state: broken -->' }], ['alice']), /読めません/);
  const current = { ...review, id: 9, updated_at: '2026-01-02T00:00:00Z', body: review.body.replace('mr-review', 'echo:review') };
  assert.equal(previousReview([review, current], ['alice']).id, 9, 'migration never selects the older Python judgement');
});

test('remote selection and URLs pin host and nested project', () => {
  assert.deepEqual(parseRepository('git@gitlab.example.com:group/sub/widget.git'), { host: 'gitlab.example.com', project: 'group/sub/widget', provider: 'gitlab' });
  const run = (_, args) => args.length === 1 ? 'origin\ngitlab' : 'git@gitlab.example.com:group/sub/widget.git';
  assert.equal(repositoryFor('/example', 'https://gitlab.example.com/group/sub/widget/-/merge_requests/7', run).remote, 'gitlab');
  for (const url of ['https://evil.example.com/group/sub/widget/-/merge_requests/7', 'https://gitlab.example.com/other/widget/-/merge_requests/7']) assert.throws(() => repositoryFor('/example', url, run), /一致/);
  for (const remote of ['https://user:password@gitlab.example.com/a/b', 'http://gitlab.example.com/a/b', 'ext::command']) assert.throws(() => parseRepository(remote));
});

test('saved host credentials, proxy and redirect denial; no secrets in errors', async () => {
  const calls = [], requests = [];
  let closed = false;
  const run = async (_, args, opts) => {
    calls.push({ args, opts });
    if (args.includes('--output')) return { stdout: JSON.stringify({ hosts: [{ host: 'gitlab.example.com', state: 'success', api_protocol: 'https', api_endpoint: 'https://gitlab.example.com/api/v4/' }] }) };
    if (args.includes('--show-token')) return { stdout: '', stderr: 'Token found in keyring: example-test-credential' };
    return { stdout: 'http://localhost:8888' };
  };
  const connection = await connectGitlab('gitlab.example.com', { run,
    env: { GITLAB_TOKEN: 'ignored', CI_JOB_TOKEN: 'ignored', GLAB_CONFIG_DIR: '/example/config' },
    makeProxy: () => ({ close: () => { closed = true; } }),
    request: async (url, options) => { requests.push({ url, options }); throw new Error('example-test-credential'); } });
  await assert.rejects(connection.request('GET', 'projects/example'), (error) => !error.message.includes('example-test-credential'));
  assert.equal(requests[0].options.redirect, 'error');
  assert.ok(calls.every((c) => !c.opts.env.GITLAB_TOKEN && !c.opts.env.CI_JOB_TOKEN));
  assert.equal(requests[0].options.headers['PRIVATE-TOKEN'], 'example-test-credential');
  await connection.close();
  assert.equal(closed, true);
  assert.deepEqual(savedGitlabEnv({ OAUTH_TOKEN: 'ignored', GLAB_HOST: 'ignored', PATH: '/bin' }), { PATH: '/bin', NO_COLOR: '1' });
});

test('config rejects unknown or unsafe values and malformed trusted users', () => {
  for (const text of ['maxDiff: -1', 'targetBranch: ../escape', 'allowedAI: []', 'migrationDirs: [../escape/]', 'typo: true', 'pipelinePollMs: 0', 'trustedSource: ../owners', 'shareResults: yes please', 'agentApps: helper', 'agentApps: [app/helper]']) assert.throws(() => parseConfig(text));
  assert.equal(parseConfig().shareResults, false, '既定は手元だけ');
  assert.equal(parseConfig('shareResults: true').shareResults, true);
  assert.deepEqual(parseTrusted('alice\nbob # comment\n', 'trusted.txt'), ['alice', 'bob']);
  assert.deepEqual(parseTrusted('* @alice\n/src @bob', '.github/CODEOWNERS'), ['alice']);
  assert.throws(() => parseTrusted('alice bob', 'trusted.txt'));
  assert.throws(() => parseTrusted('* @group/team', '.gitlab/CODEOWNERS'));
  assert.throws(() => checkDocs({ config: parseConfig(), read: () => '# missing headings', ids: ['security'] }), /誰が/);
});

test('policy is read from the fetched target commit, never the working branch', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'echo-policy-test-'));
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-b', 'main');
    git('config', 'user.name', 'Example'); git('config', 'user.email', 'example@example.com');
    mkdirSync(path.join(root, 'docs/review/reviewers'), { recursive: true });
    writeFileSync(path.join(root, 'docs/review/config.yaml'), 'trustedSource: trusted.txt');
    writeFileSync(path.join(root, 'docs/review/trusted.txt'), 'alice\n');
    writeFileSync(path.join(root, 'docs/review/reviewers/security.md'), '# Security\n## 誰が・どんな場面で\n## うまくいった状態\n## ウチの決まり\n');
    git('add', '.'); git('commit', '-qm', 'policy'); git('remote', 'add', 'origin', root);
    writeFileSync(path.join(root, 'docs/review/trusted.txt'), 'mallory\n');
    const policy = loadRepositoryConfig(root, 'origin');
    assert.deepEqual(policy.trusted, ['alice']);
    assert.equal(readFileSync(path.join(root, 'docs/review/trusted.txt'), 'utf8'), 'mallory\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
