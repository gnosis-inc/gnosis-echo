import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewRepository } from './candidates.ts';
import { actOnTask, createTask, fetchProjectTasks, parseNewTask, parseTaskAction, taskBoardUrl, taskExcerpt, taskWriteFailure, type TaskItem } from './tasks.ts';
import { forgeWrite } from './forge-fixture.ts';
import type { Request } from './source.ts';

test('GitHub: 開いている Issue と PR を新しい順に。issues に混ざる PR は除き、リンクは応答から使わない', async () => {
  const repository = reviewRepository('https://github.com/example/app');
  const routes: string[] = [];
  const list = await fetchProjectTasks(repository, async (route) => {
    routes.push(route);
    if (route.startsWith('repos/example/app/issues?')) return [
      { number: 3, title: '一覧が遅い', updated_at: '2026-12-20T00:00:00Z', user: { login: 'alice' }, assignees: [], labels: [{ name: 'bug' }], html_url: 'https://untrusted.example/x' },
      { number: 4, title: 'PR です', updated_at: '2026-12-21T00:00:00Z', pull_request: {}, assignees: [], labels: [] },
    ];
    return [{ number: 4, title: '一覧を速くする', updated_at: '2026-12-21T00:00:00Z', user: { login: 'bob' }, assignees: [{ login: 'bob' }], labels: [], draft: true }];
  });
  assert.ok(routes.every((r) => /state=open&/.test(r)));
  assert.deepEqual(list.items.map((x) => [x.kind, x.number, x.url, x.draft]), [
    ['change', 4, 'https://github.com/example/app/pull/4', true],
    ['issue', 3, 'https://github.com/example/app/issues/3', false],
  ]);
  assert.deepEqual(list.items[1]!.labels, ['bug']);
  assert.equal(list.more, false);
});

test('GitLab: iid・担当・ラベル（文字列）を読み、MR のリンクは -/merge_requests', async () => {
  const repository = reviewRepository('https://git.example.test/group/app');
  const list = await fetchProjectTasks(repository, async (route) => {
    assert.match(route, /^projects\/group%2Fapp\/(issues|merge_requests)\?state=opened&/);
    return route.includes('/issues?')
      ? [{ iid: 7, title: '画面を足す', updated_at: '2026-12-01T00:00:00Z', author: { username: 'carol' }, assignees: [{ username: 'carol' }], labels: ['doing'] }]
      : [{ iid: 9, title: 'WIP: 画面', updated_at: '2026-12-02T00:00:00Z', author: { username: 'carol' }, assignees: [], labels: [], work_in_progress: true }];
  });
  assert.deepEqual(list.items.map((x) => x.url), ['https://git.example.test/group/app/-/merge_requests/9', 'https://git.example.test/group/app/-/issues/7']);
  assert.deepEqual(list.items[1]!.assignees, ['carol']);
  assert.deepEqual(list.items[1]!.labels, ['doing']);
  assert.equal(list.items[0]!.draft, true);
});

test('ラベルの色と本文の書き出しを読む。色は #rrggbb の形だけ', async () => {
  const row = { title: '画面', updated_at: '2026-12-01T00:00:00Z', assignees: [], labels: [{ name: 'bug', color: 'D73A4A' }, { name: 'x', color: 'red;background:url(//a)' }] };
  const github = await fetchProjectTasks(reviewRepository('https://github.com/example/app'), async (route) => (route.includes('/issues?') ? [{ ...row, number: 1, body: '保存が効かない' }] : []));
  assert.deepEqual([github.items[0]!.labels, github.items[0]!.labelColors, github.items[0]!.excerpt], [['bug', 'x'], { bug: '#d73a4a' }, '保存が効かない']);
  const gitlab = await fetchProjectTasks(reviewRepository('https://git.example.test/group/app'), async (route) => {
    assert.match(route, /with_labels_details=true/);
    return route.includes('/issues?') ? [{ ...row, iid: 1, labels: [{ name: 'bug', color: '#d73a4a' }], description: '保存が効かない' }] : [];
  });
  assert.deepEqual([gitlab.items[0]!.labels, gitlab.items[0]!.labelColors, gitlab.items[0]!.excerpt], [['bug'], { bug: '#d73a4a' }, '保存が効かない']);
});

test('本文の書き出し: 題のくり返し・見出し・記号・コメント・区切り線の後ろを除く', () => {
  assert.equal(taskExcerpt('一覧が遅い\n\n## 背景\n- [ ] **100 件**を超えると [一覧](https://a.test) が固まる\n![図](x.png)\n添付画像:\n- /tmp/a.png\n<!-- id:1 -->\n---\n自動で作成', '一覧が遅い'), '100 件を超えると 一覧 が固まる');
  assert.equal(taskExcerpt('一覧が遅い\n---\n自動で作成', '画面: 一覧が遅い'), '');
  assert.equal(taskExcerpt(null, 'x'), '');
  assert.equal([...taskExcerpt('あ'.repeat(500), 'x')].length, 161);
});

test('読めない応答は断る', async () => {
  const repository = reviewRepository('https://github.com/example/app');
  await assert.rejects(fetchProjectTasks(repository, async () => ({ message: 'Not Found' })));
  await assert.rejects(fetchProjectTasks(repository, async () => [{ number: 'x', title: 1 }]));
});

test('Web のボードは project.yaml の boards に書いてある URL だけを開く（#1535）', () => {
  const boards = [{ name: '開発', url: 'https://board.example.test/dev' }];
  assert.equal(taskBoardUrl(boards, 'https://board.example.test/dev'), 'https://board.example.test/dev');
  for (const url of ['https://board.example.test/', 'https://other.example.test/dev', 'file:///etc/hosts', '開発']) assert.throws(() => taskBoardUrl(boards, url));
  assert.throws(() => taskBoardUrl(undefined, 'https://board.example.test/dev'));
});

// 書き込み（#1489）: どの API にどの中身を送るか
type Call = { route: string; method: string; body?: unknown };
function recorder(answer: (route: string, method: string) => unknown = () => ({})): { calls: Call[]; request: Request } {
  const calls: Call[] = [];
  return { calls, request: async (route, init) => { const method = init?.method ?? 'GET'; calls.push({ route, method, ...(init?.body !== undefined ? { body: init.body } : {}) }); return answer(route, method); } };
}
const card = (over: Partial<TaskItem>): TaskItem => ({ kind: 'issue', number: 3, title: '一覧が遅い', url: 'x', assignees: [], labels: [], draft: false, updatedAt: '2026-12-20T00:00:00Z', ...over });
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

test('GitHub: 未着手 → 着手中 は自分を担当に足し、着手中 → 未着手 は担当を空にする', async () => {
  const repository = reviewRepository('https://github.com/example/app');
  const a = recorder((route) => (route === 'user' ? { login: 'me' } : {}));
  await actOnTask(repository, card({}), { kind: 'move', to: 'doing' }, a.request);
  assert.deepEqual(writes(a.calls), [{ route: 'repos/example/app/issues/3', method: 'PATCH', body: { assignees: ['me'] } }]);
  const b = recorder();
  await actOnTask(repository, card({ assignees: ['me', 'bob'] }), { kind: 'move', to: 'todo' }, b.request);
  assert.deepEqual(b.calls, [{ route: 'repos/example/app/issues/3', method: 'PATCH', body: { assignees: [] } }]);
});

test('GitHub: 担当・ラベル・閉じるは issues/<番号> の PATCH（PR にも同じ口）', async () => {
  const repository = reviewRepository('https://github.com/example/app');
  const r = recorder();
  await actOnTask(repository, card({ kind: 'change', number: 4 }), { kind: 'assignees', names: ['alice'] }, r.request);
  await actOnTask(repository, card({}), { kind: 'labels', names: ['bug', 'good first issue'] }, r.request);
  await actOnTask(repository, card({ kind: 'change', number: 4 }), { kind: 'close' }, r.request);
  assert.deepEqual(r.calls, [
    { route: 'repos/example/app/issues/4', method: 'PATCH', body: { assignees: ['alice'] } },
    { route: 'repos/example/app/issues/3', method: 'PATCH', body: { labels: ['bug', 'good first issue'] } },
    { route: 'repos/example/app/issues/4', method: 'PATCH', body: { state: 'closed' } },
  ]);
});

test('GitHub: 下書き ⇄ レビュー待ち は GraphQL。errors が返ったら権限の理由で断る', async () => {
  const repository = reviewRepository('https://github.com/example/app');
  const r = recorder((route) => (route.startsWith('repos/') ? { node_id: 'PR_1' } : { data: {} }));
  await actOnTask(repository, card({ kind: 'change', number: 4, draft: true }), { kind: 'move', to: 'review' }, r.request);
  await actOnTask(repository, card({ kind: 'change', number: 4 }), { kind: 'move', to: 'draft' }, r.request);
  const posts = writes(r.calls) as Array<{ route: string; body: { query: string; variables: unknown } }>;
  assert.deepEqual(posts.map((c) => [c.route, /markPullRequestReadyForReview/.test(c.body.query), c.body.variables]), [['graphql', true, { id: 'PR_1' }], ['graphql', false, { id: 'PR_1' }]]);
  const denied = recorder((route) => (route.startsWith('repos/') ? { node_id: 'PR_1' } : { errors: [{ type: 'FORBIDDEN' }] }));
  const e = await actOnTask(repository, card({ kind: 'change', number: 4 }), { kind: 'move', to: 'draft' }, denied.request).catch((x) => x);
  assert.match(taskWriteFailure(e, repository).message, /Read and write/);
});

test('動かせない列（Issue を PR の列へ・今と同じ列）は送らずに断る', async () => {
  const repository = reviewRepository('https://github.com/example/app');
  const r = recorder();
  await assert.rejects(actOnTask(repository, card({}), { kind: 'move', to: 'review' }, r.request));
  await assert.rejects(actOnTask(repository, card({}), { kind: 'move', to: 'todo' }, r.request));
  assert.deepEqual(r.calls, []);
});

test('GitLab: 担当は名前から ID を引いて assignee_ids、ラベルはカンマ区切り、閉じるは state_event', async () => {
  const repository = reviewRepository('https://git.example.test/group/app');
  const ids: Record<string, number> = { carol: 11, dave: 12 };
  const r = recorder((route) => {
    if (route === 'user') return { id: 99, username: 'me' };
    const m = /^users\?username=(.+)$/.exec(route);
    if (m) return ids[decodeURIComponent(m[1]!)] ? [{ id: ids[decodeURIComponent(m[1]!)] }] : [];
    return {};
  });
  await actOnTask(repository, card({ number: 7 }), { kind: 'move', to: 'doing' }, r.request);
  await actOnTask(repository, card({ number: 7, assignees: ['carol'] }), { kind: 'move', to: 'todo' }, r.request);
  await actOnTask(repository, card({ kind: 'change', number: 9 }), { kind: 'assignees', names: ['carol', 'dave'] }, r.request);
  await actOnTask(repository, card({ number: 7 }), { kind: 'labels', names: ['bug', 'doing'] }, r.request);
  await actOnTask(repository, card({ kind: 'change', number: 9 }), { kind: 'close' }, r.request);
  assert.deepEqual(writes(r.calls), [
    { route: 'projects/group%2Fapp/issues/7', method: 'PUT', body: { assignee_ids: [99] } },
    { route: 'projects/group%2Fapp/issues/7', method: 'PUT', body: { assignee_ids: [] } },
    { route: 'projects/group%2Fapp/merge_requests/9', method: 'PUT', body: { assignee_ids: [11, 12] } },
    { route: 'projects/group%2Fapp/issues/7', method: 'PUT', body: { labels: 'bug,doing' } },
    { route: 'projects/group%2Fapp/merge_requests/9', method: 'PUT', body: { state_event: 'close' } },
  ]);
  await assert.rejects(actOnTask(repository, card({}), { kind: 'assignees', names: ['nobody'] }, r.request), /nobody/);
});

test('GitLab: 下書き ⇄ レビュー待ち は題の頭の Draft: を付け外す', async () => {
  const repository = reviewRepository('https://git.example.test/group/app');
  let title = 'Draft: 画面を足す';
  const r = recorder((route, method) => (method === 'GET' ? { title } : {}));
  await actOnTask(repository, card({ kind: 'change', number: 9, draft: true }), { kind: 'move', to: 'review' }, r.request);
  title = '画面を足す';
  await actOnTask(repository, card({ kind: 'change', number: 9 }), { kind: 'move', to: 'draft' }, r.request);
  assert.deepEqual(writes(r.calls).map((c) => c.body), [{ title: '画面を足す' }, { title: 'Draft: 画面を足す' }]);
});

test('Issue を作る: GitHub は body、GitLab は description。返す行はリポジトリと番号からリンクを作る', async () => {
  const gh = recorder(() => ({ number: 12, title: '新しい', updated_at: '2026-12-22T00:00:00Z', html_url: 'https://untrusted.example/' }));
  const made = await createTask(reviewRepository('https://github.com/example/app'), { title: '新しい', body: '本文' }, gh.request);
  assert.deepEqual(gh.calls, [{ route: 'repos/example/app/issues', method: 'POST', body: { title: '新しい', body: '本文' } }]);
  assert.equal(made.url, 'https://github.com/example/app/issues/12');
  const gl = recorder(() => ({ iid: 5, title: '新しい', updated_at: '2026-12-22T00:00:00Z' }));
  await createTask(reviewRepository('https://git.example.test/group/app'), { title: '新しい', body: '本文' }, gl.request);
  assert.deepEqual(gl.calls, [{ route: 'projects/group%2Fapp/issues', method: 'POST', body: { title: '新しい', description: '本文' } }]);
});

test('書き込みの権限が無いとき（401・403・404）は、要る権限を理由に出す', () => {
  const gh = reviewRepository('https://github.com/example/app'), gl = reviewRepository('https://git.example.test/group/app');
  assert.match(taskWriteFailure(Object.assign(new Error('x'), { status: 403 }), gh).message, /Issues と Pull requests/);
  assert.match(taskWriteFailure(Object.assign(new Error('x'), { status: 401 }), gl).message, /api の権限/);
  assert.equal(taskWriteFailure(Object.assign(new Error('GitLab でジョブを起動できませんでした'), { status: 422 }), gl).message, 'GitLab に書き込めませんでした（HTTP 422）');
  assert.equal(taskWriteFailure(new Error('届かない'), gh).message, '届かない');
});

test('画面から来た操作と新しい Issue を確かめる', () => {
  assert.deepEqual(parseTaskAction({ kind: 'labels', names: [' bug ', 'bug', '', '@x'] }), { kind: 'labels', names: ['bug', 'x'] });
  assert.throws(() => parseTaskAction({ kind: 'move', to: 'done' }));
  assert.throws(() => parseTaskAction({ kind: 'labels', names: ['a,b'] }));
  assert.throws(() => parseTaskAction({ kind: 'delete' }));
  assert.throws(() => parseNewTask({ title: '  ', body: '' }));
  assert.deepEqual(parseNewTask({ title: ' 題 ', body: undefined }), { title: '題', body: '' });
});

test('試験の偽の GitHub（--forge-fixture）: 作る・担当・閉じるを覚え、一覧の読み取りに返す', () => {
  const list = 'repos/example/board/issues?state=open&sort=updated&direction=desc&per_page=100';
  const data = { repository: 'https://github.com/example/board', routes: { [list]: [{ number: 12, title: '前から', state: 'open', updated_at: '2026-12-20T00:00:00Z', assignees: [], labels: [] }] } as Record<string, unknown> };
  const made = forgeWrite(data, 'repos/example/board/issues', 'POST', { title: '新しい', body: '本文' }) as { number: number };
  assert.equal(made.number, 13);
  forgeWrite(data, 'repos/example/board/issues', 'POST', { title: '新しい', body: '本文' });
  assert.deepEqual((data.routes[list] as Array<{ number: number }>).map((r) => r.number), [14, 12]);
  forgeWrite(data, 'repos/example/board/issues/14', 'PATCH', { assignees: ['tester'] });
  assert.deepEqual((data.routes[list] as Array<{ assignees: unknown }>)[0]!.assignees, [{ login: 'tester' }]);
  forgeWrite(data, 'repos/example/board/issues/12', 'PATCH', { state: 'closed' });
  assert.deepEqual((data.routes[list] as Array<{ number: number }>).map((r) => r.number), [14]);
  assert.throws(() => forgeWrite(data, 'graphql', 'POST', {}), /404/);
  // PR も issues/<番号> で閉じられる（pulls の一覧から消える）
  const pulls = 'repos/example/board/pulls?state=open&sort=updated&direction=desc&per_page=100';
  data.routes[pulls] = [{ number: 20, title: 'PR', state: 'open', updated_at: '2026-12-20T00:00:00Z', assignees: [], labels: [] }];
  forgeWrite(data, 'repos/example/board/issues/20', 'PATCH', { state: 'closed' });
  assert.deepEqual(data.routes[pulls], []);
});
