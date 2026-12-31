import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { catchUpTips, fetchForCatchUp } from '@gnosis-echo/core';
import { AWAY_LIMIT, AwayWatch, seeAway, unreadCount, type AwayDeps } from './away-watch.ts';
import { ChangeFlow, type ChangeFlowDeps } from './change-flow.ts';
import { listChanges } from './changes.ts';
import { commitsBetween, readCommitReview } from './commit-source.ts';
import type { ReviewRun } from './types.ts';

/** 手元の bare リポジトリを origin に持つ作業フォルダと、ほかの人の clone */
function setup(t: TestContext) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-away-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=echo', '-c', 'user.email=echo@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (cwd: string, name: string) => { fs.writeFileSync(path.join(cwd, name), name); git(cwd, 'add', name); git(cwd, 'commit', '-q', '-m', name); return git(cwd, 'rev-parse', 'HEAD'); };
  git(base, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
  git(base, 'clone', '-q', 'remote.git', 'other');
  const other = path.join(base, 'other');
  git(other, 'checkout', '-q', '-B', 'main');
  commit(other, 'first');
  git(other, 'push', '-q', 'origin', 'main');
  git(base, 'clone', '-q', 'remote.git', 'mine');
  const mine = path.join(base, 'mine');
  let current: string | null = null;
  const calls = { fetch: 0, found: [] as string[] };
  const make = (over: Partial<AwayDeps> = {}) => new AwayWatch({
    targets: () => [{ root: mine, baseUrl: 'http://localhost:3000' }],
    isCurrent: (root) => root === current,
    tips: catchUpTips,
    fetch: async (root) => { calls.fetch++; return { auth: (await fetchForCatchUp(root))?.failure?.kind === 'auth' }; },
    commits: commitsBetween, read: readCommitReview, onFound: (root) => calls.found.push(root),
    ...over,
  }, 0);
  return { base, mine, other, git, commit, calls, make, open: (root: string | null) => { current = root; } };
}
/** まだ一覧で見ていない、見つけた変更の数 */
const awayCount = (root: string) => listChanges(root).filter((c) => c.away === 'new' && !c.superseded).length;
const titles = (root: string) => listChanges(root).filter((c) => !c.superseded).map((c) => c.title).sort();

test('開いていないテスト先: リモートに入った取り込みを 1 つずつ行にし、作業フォルダは動かさない', async (t) => {
  const r = setup(t), watch = r.make();
  const before = r.git(r.mine, 'rev-parse', 'HEAD');
  await watch.check();
  assert.deepEqual(titles(r.mine), []);
  r.commit(r.other, 'second');
  r.commit(r.other, 'third');
  r.git(r.other, 'push', '-q', 'origin', 'main');
  await watch.check();
  assert.deepEqual(titles(r.mine), ['second', 'third']);
  assert.equal(awayCount(r.mine), 2);
  assert.deepEqual(r.calls.found, [r.mine]);
  // 見つけただけでは、左上のアイコンに数を出さない（#1750）
  assert.equal(unreadCount(r.mine), 0);
  assert.equal(r.git(r.mine, 'rev-parse', 'HEAD'), before);
  assert.equal(fs.existsSync(path.join(r.mine, 'second')), false);
  assert.ok(listChanges(r.mine).every((c) => c.branch === 'main' && c.trigger === 'watch'));
  // 手元が追いついただけでは増えない
  r.git(r.mine, 'merge', '-q', '--ff-only', 'origin/main');
  await watch.check();
  assert.equal(awayCount(r.mine), 2);
});

test('閉じていた間にリモートに入った分は、最初の 1 回で拾う。同じリポジトリのテスト先が 2 つあっても両方に出る', async (t) => {
  const r = setup(t);
  // モノレポの中のテスト先 2 つ（echo-test/desktop と echo-test/site のような形）
  const [one, two] = ['one', 'two'].map((name) => path.join(r.mine, name)) as [string, string];
  for (const dir of [one, two]) fs.mkdirSync(dir);
  r.commit(r.other, 'second');
  r.git(r.other, 'push', '-q', 'origin', 'main');
  await r.make({ targets: () => [one, two].map((root) => ({ root, baseUrl: '' })) }).check();
  assert.deepEqual(r.calls.found, [one, two]);
});

test('手元のコミットも拾う。既定でないブランチは一番新しい 1 行に置き換える。一度に足すのは上限まで', async (t) => {
  const r = setup(t), watch = r.make();
  r.git(r.mine, 'checkout', '-q', '-b', 'feat');
  await watch.check();
  r.commit(r.mine, 'a');
  r.commit(r.mine, 'b');
  await watch.check();
  assert.deepEqual(titles(r.mine), ['b']);
  r.commit(r.mine, 'c');
  await watch.check();
  assert.deepEqual(titles(r.mine), ['c']);
  assert.equal(awayCount(r.mine), 1);
  for (let i = 0; i < AWAY_LIMIT + 2; i++) r.commit(r.other, `m${i}`);
  r.git(r.other, 'push', '-q', 'origin', 'main');
  await watch.check();
  assert.equal(awayCount(r.mine), 1 + AWAY_LIMIT);
});

test('既定でないブランチに入った PR / MR は、新しいふつうのコミットが来ても 1 件ずつ残す（#1683）', async (t) => {
  const r = setup(t);
  const read = async (root: string, sha: string) => {
    const pr = await readCommitReview(root, sha);
    const merge = /^Merge MR(\d+)$/.exec(pr.title);
    // 手元の bare リポジトリでは GitLab と分からないので、番号と比べる相手だけ本物の読み方（commit-source.test.ts）に合わせる
    return merge ? { ...pr, ancestor: r.git(root, 'rev-parse', `${sha}^1`), change: { ...pr.change!, ref: `!${merge[1]}` } } : pr;
  };
  const watch = r.make({ read });
  const merge = (n: number) => {
    r.git(r.mine, 'checkout', '-q', '-b', `mr${n}`);
    r.commit(r.mine, `file${n}`);
    r.git(r.mine, 'checkout', '-q', 'develop');
    r.git(r.mine, 'merge', '-q', '--no-ff', '-m', `Merge MR${n}`, `mr${n}`);
  };
  r.git(r.mine, 'checkout', '-q', '-b', 'develop');
  r.commit(r.mine, 'start');
  await watch.check();
  merge(1);
  await watch.check();
  merge(2);
  r.commit(r.mine, 'plain-a');
  r.commit(r.mine, 'plain-b');
  await watch.check();
  assert.deepEqual(titles(r.mine), ['Merge MR1', 'Merge MR2', 'plain-b']);
});

test('開いているテスト先には足さず取得もしない（CommitWatch と RemoteWatch が見る）。git でない・読めないテスト先は飛ばす', async (t) => {
  const r = setup(t);
  const plain = path.join(r.base, 'plain');
  fs.mkdirSync(plain);
  const watch = r.make({ targets: () => [plain, path.join(r.base, 'gone'), r.mine].map((root) => ({ root, baseUrl: '' })) });
  r.open(r.mine);
  await watch.check();
  r.commit(r.mine, 'x');
  await watch.check();
  assert.equal(r.calls.fetch, 0);
  assert.deepEqual(titles(r.mine), []);
  // 離れた後のコミットは拾う
  r.open(null);
  r.commit(r.mine, 'y');
  await watch.check();
  assert.ok(titles(r.mine).includes('y'));
});

test('認証で失敗したら取得を休み、開いたら解く', async (t) => {
  const r = setup(t);
  let fetches = 0;
  const watch = r.make({ fetch: async () => { fetches++; return { auth: true }; } });
  await watch.check();
  await watch.check();
  assert.equal(fetches, 1);
  r.open(r.mine);
  await watch.check();
  r.open(null);
  await watch.check();
  assert.equal(fetches, 2);
});

test('開いたとき: 自動で確かめる設定が入なら古い順に確かめ、別のテスト先に替わったら残りは次に回す。一覧を見ると件数から外れる', async (t) => {
  const r = setup(t), watch = r.make();
  await watch.check();
  for (const name of ['one', 'two', 'three']) r.commit(r.other, name);
  // 新しい順に並ぶよう、時刻をずらす
  r.git(r.other, 'rebase', '-q', '--root', '--exec', 'GIT_COMMITTER_DATE="2026-01-01T00:00:0$(git rev-list --count HEAD)Z" git -c user.name=echo -c user.email=echo@example.invalid commit -q --amend --no-edit');
  r.git(r.other, 'push', '-qf', 'origin', 'main');
  // 書き換え（force push）は一番新しい 1 つだけ
  await watch.check();
  assert.deepEqual(titles(r.mine), ['three']);
  // 同じ秒に入った 2 つも、古い順に確かめる
  const more = ['four', 'five'].map((name) => {
    r.commit(r.other, name);
    execFileSync('git', ['-c', 'user.name=echo', '-c', 'user.email=echo@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--amend', '--no-edit'], { cwd: r.other, env: { ...process.env, GIT_COMMITTER_DATE: '2026-01-02T00:00:00Z' } });
    return r.git(r.other, 'rev-parse', 'HEAD');
  });
  r.git(r.other, 'push', '-q', 'origin', 'main');
  await watch.check();
  assert.equal(awayCount(r.mine), 3);

  let epoch = 1, auto = false as boolean;
  const started: string[] = [];
  const deps = {
    root: () => r.mine, epoch: () => epoch, baseUrl: () => '', fetch: (ref: string, root: string) => readCommitReview(root, ref.replace('echo-change:', '')),
    openTab: async () => 't', showTab: () => false, activeTab: () => null, activateTab: () => {}, lookTab: async () => {},
    autoStart: async (url: string) => { started.push(url); if (started.length === 2) epoch++; return { id: `00000000-0000-4000-8000-00000000000${started.length}`, targets: [], unmapped: [] } as unknown as ReviewRun; },
    auto: () => ({ merge: auto, commit: auto }), setAuto: () => {}, owns: () => false, busy: () => false, stop: () => {}, readRun: () => null, changed: () => {},
  } satisfies ChangeFlowDeps;
  const flow = new ChangeFlow(deps);
  await flow.opened(r.mine);
  assert.equal(started.join(), '');
  auto = true;
  // on なら、一覧を見ても確かめる番は残る
  assert.equal(seeAway(r.mine, () => true), true);
  assert.equal(awayCount(r.mine), 0);
  assert.equal(seeAway(r.mine, () => true), false);
  await flow.opened(r.mine);
  assert.equal(started.length, 2);
  assert.equal(listChanges(r.mine).filter((c) => c.away).length, 1);
  await flow.opened(r.mine);
  assert.equal(started.length, 3);
  assert.ok(more.every((sha) => started.includes(`echo-change:${sha}`)));
  assert.equal(started.at(-1), `echo-change:${more[1]}`);
});
