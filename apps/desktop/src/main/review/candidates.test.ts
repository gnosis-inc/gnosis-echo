import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRecentChanges, fetchReviewBranch, fetchReviewCandidates, reviewRepository, reviewBranch } from './candidates.ts';

test('origin discovery supports GitHub and nested self-hosted GitLab without exposing credentials', () => {
  const github = reviewRepository('git@github.com:example/app.git');
  assert.deepEqual(github, { provider: 'github', host: 'github.com', repo: 'example/app', url: 'https://github.com/example/app' });
  assert.deepEqual(reviewRepository('https://github.com/example/app.git'), github);
  assert.deepEqual(reviewRepository('https://username@github.com/example/app'), github);
  assert.equal(reviewRepository('ssh://git@git.example.test:2222/group/nested/app.git').url, 'https://git.example.test/group/nested/app');
  for (const remote of ['file:///tmp/app', '/tmp/app', 'http://git.example.test/group/app', 'https://user:secret@git.example.test/group/app', 'https://git.example.test:444/group/app', 'https://github.com/a/b/c', 'https://git.example.test/a/b?next=evil', 'https://git.example.test/a/%2e%2e/b']) assert.throws(() => reviewRepository(remote));
});

const githubRow = (number: number) => ({ number, title: 'Review preferences', state: 'open', draft: false, head: { ref: 'feature' }, base: { ref: 'main' }, updated_at: '2026-11-05T01:00:00Z', merged_at: null, html_url: 'https://untrusted.example/pull/2' });
test('open discovery separates unmerged GitHub PRs and GitLab MRs from merged and closed changes', async () => {
  const github = await fetchReviewCandidates(reviewRepository('https://github.com/example/app'), 2, async (route) => {
    assert.match(route, /state=open&.*page=2$/);
    return [githubRow(1), { ...githubRow(2), state: 'closed' }, { ...githubRow(3), state: 'closed', merged_at: '2026-11-05T00:00:00Z' }];
  }, 'main', 'open');
  assert.deepEqual(github.items.map((i) => i.number), [1]);
  const gitlab = await fetchReviewCandidates(reviewRepository('https://git.example.test/team/app'), 1, async (route) => {
    assert.match(route, /state=opened&/);
    return ['opened', 'merged', 'closed'].map((state, i) => ({ iid: i + 1, title: 'Change', state, source_branch: 'feature', target_branch: 'main', updated_at: '2026-11-05T00:00:00Z' }));
  }, 'main', 'open');
  assert.deepEqual(gitlab.items.map((i) => i.number), [1]);
});
test('GitHub discovery lists only merged PRs, excluding open and closed-unmerged changes, bounded pagination and canonical links', async () => {
  const repo = reviewRepository('https://github.com/example/app.git');
  const first = await fetchReviewCandidates(repo, 1, async (route) => {
    assert.equal(route, 'repos/example/app/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=30&page=1');
    return [githubRow(3), { ...githubRow(2), state: 'closed', merged_at: '2026-11-05T00:00:00Z' }, { ...githubRow(1), state: 'closed' }];
  }, 'main');
  assert.deepEqual(first.items.map((i) => i.state), ['merged']);
  assert.equal(first.items[0].url, 'https://github.com/example/app/pull/2');
  assert.equal(first.hasMore, false);
  const second = await fetchReviewCandidates(repo, 2, async (route) => { assert.match(route, /page=2$/); return Array.from({ length: 30 }, (_, n) => githubRow(n + 1)); }, 'main');
  assert.equal(second.hasMore, true); assert.equal(second.items.length, 0, 'empty filtered page still allows pagination');
  assert.equal((await fetchReviewCandidates(repo, 3, async () => [], 'main')).items.length, 0);
  for (const page of [0, -1, 1.5, 1001]) await assert.rejects(fetchReviewCandidates(repo, page, async () => { throw new Error('must not request'); }, 'main'), /Input|入力/);
  await assert.rejects(fetchReviewCandidates(repo, 1, async () => { throw new Error('authentication failed'); }, 'main'), /authentication/);
  for (const response of [{ message: 'not authorized' }, [{ ...githubRow(1), number: '1' }], [{ ...githubRow(1), updated_at: 'invalid' }]]) await assert.rejects(fetchReviewCandidates(repo, 1, async () => response, 'main'));
});

test('GitLab discovery uses encoded nested project paths and project-scoped MR numbers', async () => {
  const repo = reviewRepository('git@git.example.test:group/nested/app.git');
  const list = await fetchReviewCandidates(repo, 1, async (route) => {
    assert.equal(route, 'projects/group%2Fnested%2Fapp/merge_requests?scope=all&state=merged&target_branch=develop&order_by=updated_at&sort=desc&per_page=30&page=1');
    return ['opened', 'merged', 'closed'].map((state, i) => ({ id: 100 + i, iid: i + 1, title: 'A change', state, work_in_progress: i === 0, source_branch: 'feature', target_branch: 'develop', updated_at: '2026-11-05T01:00:00Z', web_url: 'https://other.example/private' }));
  }, 'develop');
  assert.deepEqual(list.items.map((i) => i.state), ['merged']);
  assert.equal(list.items[0].url, 'https://git.example.test/group/nested/app/-/merge_requests/2');
  assert.equal(list.items[0].draft, false);
});

test('target branch defaults remotely, encodes slash/special characters and fails closed', async () => {
  for (const remote of ['https://github.com/example/app', 'https://git.test/group/app']) {
    const repo = reviewRepository(remote), routes: string[] = [];
    const get = async (route: string) => { routes.push(route); return route.includes('/branches/') ? { name: 'release/2026&ready' } : { default_branch: 'release/2026&ready' }; };
    assert.equal(await fetchReviewBranch(repo, undefined, get), 'release/2026&ready');
    assert.match(routes[1], /branches\/release%2F2026%26ready$/);
    routes.length = 0;
    await fetchReviewBranch(repo, 'release/2026&ready', get);
    assert.equal(routes.length, 1, 'explicit branch does not request the default');
    await assert.rejects(fetchReviewBranch(repo, 'deleted', async () => { throw new Error('HTTP 404'); }), /404/);
    await assert.rejects(fetchReviewBranch(repo, 'release', async () => ({ name: 'main' })));
    const list = await fetchReviewCandidates(repo, 1, async route => {
      assert.match(route, /(?:base|target_branch)=release%2F2026%26ready&/);
      return repo.provider === 'github' ? [
        { ...githubRow(1), state: 'closed', merged_at: '2026-11-05', base: { ref: 'main' } },
        { ...githubRow(2), state: 'closed', merged_at: '2026-11-05', base: { ref: 'release/2026&ready' } },
      ] : [];
    }, 'release/2026&ready');
    assert.ok(list.items.every(item => item.target === list.targetBranch));
    if (repo.provider === 'github') assert.deepEqual(list.items.map(item => item.number), [2]);
  }
  for (const bad of ['', '@', '..', '../main', '/main', 'main/', 'a//b', 'a b', 'a\nb', 'a.lock', 'a?b', 'a\\b', 'a@{b', 'x'.repeat(256), {}, null]) assert.throws(() => reviewBranch(bad));
});

test('author and title filters go to the GitLab query and the GitHub search API, without letting search qualifiers in', async () => {
  const gitlab = await fetchReviewCandidates(reviewRepository('https://git.example.test/team/app'), 1, async (route) => {
    assert.match(route, /author_username=alice&in=title&search=fix%20login&/);
    return [{ iid: 4, title: 'fix login', state: 'opened', source_branch: 'f', target_branch: 'main', updated_at: '2026-11-05T00:00:00Z', author: { username: 'alice' } }];
  }, 'main', 'open', { author: '@alice', text: 'fix login' });
  assert.equal(gitlab.items[0].author, 'alice');
  const github = await fetchReviewCandidates(reviewRepository('https://github.com/example/app'), 1, async (route) => {
    assert.match(route, /^search\/issues\?q=/);
    const q = decodeURIComponent(route.split('q=')[1].split('&')[0]);
    assert.equal(q, 'repo:example/app is:pr is:merged base:main author:bob login repo other in:title');
    return { items: [{ number: 7, title: 'login', draft: false, updated_at: '2026-11-05T00:00:00Z', user: { login: 'bob' } }] };
  }, 'main', 'merged', { author: 'bob', text: 'login repo:other' });
  assert.deepEqual(github.items.map((i) => [i.number, i.author, i.state, i.target]), [[7, 'bob', 'merged', 'main']]);
  await assert.rejects(fetchReviewCandidates(reviewRepository('https://github.com/example/app'), 1, async () => [], 'main', 'open', { author: 'bob repo:x' }));
});

test('「変更」の一覧の最近の PR / MR: マージ先を問わず開いているものとマージされたもの。閉じただけのものは出さない', async () => {
  const github = await fetchRecentChanges(reviewRepository('https://github.com/example/app'), async (route) => {
    assert.equal(route, 'repos/example/app/pulls?state=all&sort=updated&direction=desc&per_page=30');
    return [githubRow(1), { ...githubRow(2), state: 'closed' }, { ...githubRow(3), state: 'closed', merged_at: '2026-11-05T00:00:00Z', base: { ref: 'staging' } }];
  });
  assert.deepEqual(github.map((i) => [i.number, i.state, i.target, i.mergedAt ?? null, i.url]), [[1, 'open', 'main', null, 'https://github.com/example/app/pull/1'], [3, 'merged', 'staging', '2026-11-05T00:00:00Z', 'https://github.com/example/app/pull/3']]);
  const gitlab = await fetchRecentChanges(reviewRepository('https://git.example.test/team/app'), async (route) => {
    assert.match(route, /^projects\/team%2Fapp\/merge_requests\?scope=all&state=all&/);
    return [{ iid: 4, title: 'MR', state: 'merged', source_branch: 'a', target_branch: 'develop', updated_at: '2026-11-05T01:00:00Z', merged_at: '2026-11-05T00:30:00Z' }, { iid: 5, title: 'closed', state: 'closed', source_branch: 'b', target_branch: 'develop', updated_at: '2026-11-05T01:00:00Z' }];
  });
  assert.deepEqual(gitlab.map((i) => [i.number, i.state, i.url]), [[4, 'merged', 'https://git.example.test/team/app/-/merge_requests/4']]);
  await assert.rejects(fetchRecentChanges(reviewRepository('https://github.com/example/app'), async () => ({ message: 'nope' })));
});

test('GitLab scans past closed pages, deduplicates overlapping MRs and stops on a short page', async () => {
  const repo = reviewRepository('https://git.example.test/team/app');
  const mr = (iid: number, state = 'merged') => ({ iid, state, title: 'MR', source_branch: 'a', target_branch: 'b', updated_at: '2026-11-05T01:00:00Z' });
  const pages = [Array.from({ length: 100 }, (_, i) => mr(i + 101, 'closed')), Array.from({ length: 100 }, (_, i) => mr(i + 1)), [mr(1), mr(201, 'opened')]];
  let page = 0;
  const counts: number[] = [];
  const items = await fetchRecentChanges(repo, async route => {
    assert.ok(route.endsWith(`&per_page=100&page=${++page}`));
    return pages[page - 1];
  }, partial => { counts.push(partial.length); return true; });
  assert.deepEqual(counts, [0, 100]);
  assert.equal(items.length, 101);
  assert.equal(items.at(-1)?.number, 201);
  await assert.rejects(fetchRecentChanges(repo, async () => pages[1]));
  assert.deepEqual(await fetchRecentChanges(repo, async () => pages[1], () => false), []);
});
