// Issue に付ける担当者・ラベルなど（#1548）: 候補の読み方・名前の突き合わせ・付かなかったものの知らせ。通信は偽の fetch で受ける。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanIssueFields, createIssueViaApi, issueFieldsForUrl, issueOptionsViaApi, prHostOf, resolveIssueFields, withRecentUse } from '../dist/index.js';

const GH = prHostOf('git@github.com:o/r.git');
const GL = prHostOf('git@gitlab.example.com:g/r.git');

/** パス（問い合わせの page だけ見る）ごとの返事。無いものは 404 */
function fake(routes) {
  const calls = [];
  const f = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, query: u.searchParams, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined });
    const r = routes[u.pathname];
    const data = typeof r === 'function' ? r(Number(u.searchParams.get('page'))) : r;
    return data === undefined ? { status: 404, ok: false, json: async () => ({ message: 'Not Found' }) } : { status: 200, ok: true, json: async () => data };
  };
  return { f, calls };
}

const options = {
  assignees: [{ login: 'alice', id: 11 }, { login: 'Bob', id: 12 }],
  labels: [{ name: 'bug', color: '#ff0000' }, { name: 'good first issue' }],
  milestones: [{ title: 'v1', id: 3 }],
  types: ['Bug'],
};

test('issueOptionsViaApi: GitHub は次のページまで読み、種類が読めない（個人のリポジトリ）なら空にする', async () => {
  const { f, calls } = fake({
    '/repos/o/r/assignees': [{ login: 'alice', id: 11 }],
    '/repos/o/r/labels': (page) => (page === 1 ? Array.from({ length: 100 }, (_, i) => ({ name: `l${i}`, color: 'ff0000' })) : [{ name: 'last', color: '00ff00' }]),
    '/repos/o/r/milestones': [{ title: 'v1', number: 3, id: 999 }],
  });
  const o = await issueOptionsViaApi(GH, 'tok', f);
  assert.equal(o.labels.length, 101);
  assert.deepEqual(o.labels.at(-1), { name: 'last', color: '#00ff00' });
  assert.deepEqual(o.milestones, [{ title: 'v1', id: 3 }], '作るときに要るのは番号');
  assert.deepEqual(o.types, []);
  assert.equal(calls.find((c) => c.path.endsWith('/milestones')).query.get('state'), 'open');
});

test('issueOptionsViaApi: GitLab は使えない利用者を外す', async () => {
  const p = '/api/v4/projects/g%2Fr';
  const { f } = fake({
    [`${p}/members/all`]: [{ id: 5, username: 'carol', name: 'Carol', state: 'active' }, { id: 6, username: 'gone', name: 'x', state: 'blocked' }],
    [`${p}/labels`]: [{ name: 'doing', color: '#123456' }],
    [`${p}/milestones`]: [{ id: 77, iid: 1, title: 'v1' }],
  });
  assert.deepEqual(await issueOptionsViaApi(GL, 'tok', f), {
    assignees: [{ login: 'carol', id: 5, name: 'Carol' }],
    labels: [{ name: 'doing', color: '#123456' }],
    milestones: [{ title: 'v1', id: 77 }],
    types: [],
  });
});

test('issueOptionsViaApi: 読めなければ理由つきで投げる', async () => {
  await assert.rejects(issueOptionsViaApi(GH, 'tok', fake({}).f), /候補を読めませんでした \(404\): Not Found/);
});

test('cleanIssueFields: 空・重複・@ を落とし、何も無ければ null', () => {
  assert.equal(cleanIssueFields({ assignees: [' '], labels: [], milestone: '' }), null);
  assert.deepEqual(cleanIssueFields({ assignees: ['@alice', 'alice'], labels: [' bug '] }), { assignees: ['alice'], labels: ['bug'] });
});

test('resolveIssueFields: 大文字小文字を問わず合わせ、GitLab は id と , 区切りで渡す', () => {
  const want = { assignees: ['bob'], labels: ['BUG', 'good first issue'], milestone: 'V1' };
  assert.deepEqual(resolveIssueFields('github', { ...want, type: 'bug' }, options).payload, { assignees: ['Bob'], labels: ['bug', 'good first issue'], milestone: 3, type: 'Bug' });
  assert.deepEqual(resolveIssueFields('gitlab', want, options).payload, { assignee_ids: [12], labels: 'bug,good first issue', milestone_id: 3 });
});

test('resolveIssueFields: リポジトリに無い名前は候補を添えて断る', () => {
  assert.throws(() => resolveIssueFields('github', { labels: ['bgu'], assignees: ['zed'] }, options), /担当者「zed」.*候補: alice, Bob.*ラベル「bgu」.*候補: bug, good first issue/);
});

test('createIssueViaApi: 選んだものを送り、付かなかったものを返す', async () => {
  const fields = resolveIssueFields('github', { assignees: ['alice'], labels: ['bug'], milestone: 'v1', type: 'Bug' }, options);
  const made = { html_url: 'https://github.com/o/r/issues/9', number: 9, assignees: [{ login: 'alice' }], labels: [{ name: 'bug' }], milestone: { title: 'v1' }, type: { name: 'Bug' } };
  const ok = fake({ '/repos/o/r/issues': made });
  assert.deepEqual(await createIssueViaApi(GH, 'tok', { title: '題', body: '本文', fields }, ok.f), { url: made.html_url, number: 9 });
  assert.deepEqual(ok.calls[0].body, { title: '題', body: '本文', assignees: ['alice'], labels: ['bug'], milestone: 3, type: 'Bug' });
  const no = fake({ '/repos/o/r/issues': { ...made, assignees: [], labels: [], milestone: null } });
  assert.deepEqual((await createIssueViaApi(GH, 'tok', { title: '題', body: '', fields }, no.f)).dropped, ['alice', 'bug', 'v1']);
});

test('issueFieldsForUrl: 作成画面にも選んだものを引き継ぐ', () => {
  const f = { assignees: ['alice', 'bob'], labels: ['good first issue'], milestone: 'v1' };
  assert.equal(issueFieldsForUrl('github', f).query, '&assignees=alice%2Cbob&labels=good+first+issue&milestone=v1');
  assert.equal(issueFieldsForUrl('gitlab', f).body, '\n\n/assign @alice @bob\n/label ~"good first issue"\n/milestone %"v1"');
  assert.deepEqual(issueFieldsForUrl('github', null), { query: '', body: '' });
});

test('withRecentUse: GitHub から本人・本名・よく付いているものを足し、読めなければ候補をそのまま返す', async () => {
  const issue = (logins, names) => ({ assignees: { nodes: logins.map((login) => ({ login })) }, labels: { nodes: names.map((name) => ({ name })) } });
  const { f, calls } = fake({
    '/graphql': { data: { viewer: { login: 'Bob' }, repository: { assignableUsers: { nodes: [{ login: 'alice', name: 'Alice A', avatarUrl: 'https://x/1' }] }, issues: { nodes: [issue(['Bob'], ['bug']), issue(['alice'], []), issue(['alice'], ['bug', 'ui'])] } } } },
  });
  const o = await withRecentUse(GH, 'tok', options, f);
  assert.deepEqual(calls[0].body.variables, { owner: 'o', name: 'r' });
  assert.equal(o.me, 'Bob');
  assert.deepEqual(o.assignees[0], { login: 'alice', id: 11, name: 'Alice A', avatar: 'https://x/1' });
  assert.deepEqual(o.recent, { assignees: ['alice', 'Bob'], labels: ['bug', 'ui'] });
  assert.deepEqual(await withRecentUse(GH, 'tok', options, fake({}).f), options);
});

test('withRecentUse: GitLab は最近の Issue から数える', async () => {
  const { f } = fake({ '/api/v4/user': { username: 'carol' }, '/api/v4/projects/g%2Fr/issues': [{ assignees: [{ username: 'carol' }], labels: ['doing'] }] });
  const o = await withRecentUse(GL, 'tok', options, f);
  assert.deepEqual([o.me, o.recent], ['carol', { assignees: ['carol'], labels: ['doing'] }]);
});
