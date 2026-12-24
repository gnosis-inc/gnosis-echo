// git タブの操作（状態・ステージ・差分・コミット・pull・push・ブランチ・履歴・PR）のテスト。
// 手元の bare リポジトリをリモートに見立てて、実際の git で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  gitAbort,
  gitBranches,
  gitCommit,
  gitCommitFileDiff,
  gitCommitProject,
  gitPushWithPr,
  projectGitStatus,
  describeProjectGit,
  gitCreateBranch,
  gitDiffFile,
  gitDiscard,
  gitFetch,
  gitFreeBranchName,
  gitPublishFiles,
  gitLog,
  gitPull,
  gitPullRequest,
  gitPush,
  gitShowCommit,
  gitStage,
  gitStatus,
  gitUndoCommit,
  gitUnstage,
  parseStatusV2,
  parseUnifiedDiff,
  pullRequestUrl,
  pullRequestUrlFromPushOutput,
  redactCredentials,
  remoteWebUrl,
} from '../dist/index.js';

const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
  // Windows の runner は core.autocrlf=true で、取り出したファイルの改行が CRLF になる。中身を比べるので変換しない
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'false',
};
// git-sync は process.env を引き継ぐので、テストの間だけ名前を入れておく
Object.assign(process.env, ident);

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ident }, stdio: ['ignore', 'pipe', 'pipe'] });

/** リモート（bare）と、それを clone した手元 2 つ。手元には echo-test/ とサービスのコードがある。 */
function makeRepos() {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-gitsync-'));
  const remote = path.join(base, 'remote.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = path.join(base, 'seed');
  fs.mkdirSync(path.join(seed, 'echo-test', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(seed, 'echo-test', 'project.yaml'), 'name: svc\n');
  fs.writeFileSync(path.join(seed, 'echo-test', 'tests', 'login.yaml'), 'a\nb\nc\n');
  fs.writeFileSync(path.join(seed, 'app.js'), '1\n');
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'init');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-q', '-u', 'origin', 'main');
  const clone = (name) => {
    const dir = path.join(base, name);
    git(base, 'clone', '-q', remote, dir);
    return dir;
  };
  const me = clone('me');
  return { base, remote, me, proj: path.join(me, 'echo-test'), other: clone('other') };
}

function withRepos(fn) {
  return async () => {
    const r = makeRepos();
    try {
      await fn(r);
    } finally {
      fs.rmSync(r.base, { recursive: true, force: true });
    }
  };
}

test('parseStatusV2: ステージ済み・未ステージ・新規・衝突・名前変更を分けて読む', () => {
  const out = [
    '# branch.oid 0123456789abcdef',
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 a b echo-test/tests/a b.yaml',
    '1 MM N... 100644 100644 100644 a b app.js',
    '1 A. N... 000000 100644 100644 a b echo-test/tests/new.yaml',
    '2 R. N... 100644 100644 100644 a b R100 echo-test/tests/c.yaml',
    'echo-test/tests/old.yaml',
    'u UU N... 100644 100644 100644 100644 a b c x.txt',
    '? echo-test/files/x.png',
    '',
  ].join('\0');
  const s = parseStatusV2(out);
  assert.equal(s.branch, 'main');
  assert.equal(s.head, '0123456');
  assert.equal(s.upstream, 'origin/main');
  assert.equal(s.ahead, 2);
  assert.equal(s.behind, 1);
  assert.deepEqual(s.staged, [
    { path: 'app.js', kind: 'M' },
    { path: 'echo-test/tests/new.yaml', kind: 'A' },
    { path: 'echo-test/tests/c.yaml', kind: 'R', origPath: 'echo-test/tests/old.yaml' },
  ]);
  assert.deepEqual(s.unstaged, [
    { path: 'echo-test/tests/a b.yaml', kind: 'M' },
    { path: 'app.js', kind: 'M' },
    { path: 'echo-test/files/x.png', kind: '?' },
  ]);
  assert.deepEqual(s.conflicts, [{ path: 'x.txt', kind: 'U' }]);
  assert.equal(parseStatusV2('# branch.oid (initial)\0# branch.head (detached)\0').branch, null);
});

test('parseUnifiedDiff: 行番号を両側に振る', () => {
  const d = parseUnifiedDiff(
    ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,3 +1,3 @@', ' a', '-b', '+B', ' c', '\\ No newline at end of file', ''].join('\n'),
  );
  assert.equal(d.added, 1);
  assert.equal(d.removed, 1);
  assert.deepEqual(
    d.hunks[0].lines.map((l) => [l.type, l.old, l.new, l.text]),
    [
      ['ctx', 1, 1, 'a'],
      ['del', 2, null, 'b'],
      ['add', null, 2, 'B'],
      ['ctx', 3, 3, 'c'],
    ],
  );
  assert.equal(parseUnifiedDiff('Binary files a/x.png and b/x.png differ\n').binary, true);
});

test('URL: リモートから PR を作る画面を組み立てる', () => {
  assert.equal(remoteWebUrl('git@github.com:o/r.git'), 'https://github.com/o/r');
  assert.equal(remoteWebUrl('https://x:tok@github.com/o/r.git'), 'https://github.com/o/r');
  assert.equal(remoteWebUrl('ssh://git@gitlab.example.com:2222/g/sub/r.git'), 'https://gitlab.example.com/g/sub/r');
  assert.equal(pullRequestUrl('git@github.com:o/r.git', 'echo/x', 'main'), 'https://github.com/o/r/compare/main...echo%2Fx?expand=1');
  assert.equal(
    pullRequestUrl('git@gitlab.com:g/r.git', 'feat', 'main'),
    'https://gitlab.com/g/r/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat&merge_request%5Btarget_branch%5D=main',
  );
  assert.equal(pullRequestUrl('/tmp/remote.git', 'feat', 'main'), null);
  assert.equal(
    pullRequestUrlFromPushOutput("remote: Create a pull request for 'x' on GitHub by visiting:\nremote:      https://github.com/o/r/pull/new/x\n"),
    'https://github.com/o/r/pull/new/x',
  );
  assert.equal(redactCredentials('fatal: https://u:p@h/r'), 'fatal: https://h/r');
});

test('gitStatus: git 管理外は null。リポジトリ全体を見て、プロジェクトの位置も返す', withRepos(async ({ base, me, proj }) => {
  const plain = path.join(base, 'plain');
  fs.mkdirSync(plain);
  assert.equal(await gitStatus(plain), null);

  fs.writeFileSync(path.join(proj, 'tests', 'a.yaml'), 'a\n');
  fs.writeFileSync(path.join(me, 'app.js'), '2\n');
  const s = await gitStatus(proj);
  assert.equal(s.prefix, 'echo-test/');
  assert.equal(s.branch, 'main');
  assert.equal(s.upstream, 'origin/main');
  assert.equal(s.remote, 'origin');
  assert.equal(s.defaultBranch, 'main');
  assert.equal(s.inProgress, null);
  assert.deepEqual(s.staged, []);
  assert.deepEqual(s.unstaged, [
    { path: 'app.js', kind: 'M' },
    { path: 'echo-test/tests/a.yaml', kind: '?' },
  ]);
}));

test('ステージ・外す・捨てる、差分', withRepos(async ({ me, proj }) => {
  fs.writeFileSync(path.join(proj, 'tests', 'login.yaml'), 'a\nB\nc\n');
  fs.writeFileSync(path.join(proj, 'tests', 'new.yaml'), 'x\ny\n');
  fs.writeFileSync(path.join(me, 'app.js'), '2\n');

  const d = await gitDiffFile(proj, 'echo-test/tests/login.yaml');
  assert.deepEqual(d.hunks[0].lines.filter((l) => l.type !== 'ctx').map((l) => [l.type, l.text]), [['del', 'b'], ['add', 'B']]);
  const n = await gitDiffFile(proj, 'echo-test/tests/new.yaml');
  assert.equal(n.added, 2);
  assert.equal(n.hunks[0].lines[0].new, 1);

  await gitStage(proj, ['echo-test/tests/login.yaml', 'echo-test/tests/new.yaml']);
  let s = await gitStatus(proj);
  assert.deepEqual(s.staged.map((c) => c.path), ['echo-test/tests/login.yaml', 'echo-test/tests/new.yaml']);
  assert.equal((await gitDiffFile(proj, 'echo-test/tests/login.yaml', { staged: true })).added, 1);
  assert.equal((await gitDiffFile(proj, 'echo-test/tests/login.yaml')).hunks.length, 0);

  await gitUnstage(proj, ['echo-test/tests/new.yaml']);
  s = await gitStatus(proj);
  assert.deepEqual(s.staged.map((c) => c.path), ['echo-test/tests/login.yaml']);

  await gitDiscard(proj, ['app.js', 'echo-test/tests/new.yaml']);
  assert.equal(fs.readFileSync(path.join(me, 'app.js'), 'utf8'), '1\n');
  assert.equal(fs.existsSync(path.join(proj, 'tests', 'new.yaml')), false);

  await assert.rejects(gitStage(proj, ['../outside']), /リポジトリの外/);
  await assert.rejects(gitStage(proj, ['--all']), /扱えないパス/);
}));

test('コミット: ステージしたものだけ。無ければ全部（スマートコミット）。取り消し', withRepos(async ({ me, proj }) => {
  fs.writeFileSync(path.join(proj, 'tests', 'a.yaml'), 'a\n');
  fs.writeFileSync(path.join(me, 'app.js'), '2\n');
  await gitStage(proj, ['echo-test/tests/a.yaml']);
  await gitCommit(proj, 'テストを足す');
  assert.equal(git(me, 'show', '--name-only', '--format=', 'HEAD').trim(), 'echo-test/tests/a.yaml');
  assert.deepEqual((await gitStatus(proj)).unstaged.map((c) => c.path), ['app.js']);

  await gitCommit(proj, '残りも');
  assert.equal(git(me, 'show', '--name-only', '--format=', 'HEAD').trim(), 'app.js');
  await assert.rejects(gitCommit(proj, '空'), /コミットする変更がありません/);
  await assert.rejects(gitCommit(proj, '  '), /メッセージが空/);

  await gitUndoCommit(proj);
  assert.deepEqual((await gitStatus(proj)).staged.map((c) => c.path), ['app.js']);
}));

test('push → 相手が fetch → pull で届く。両方進むと早送りは断り、rebase で積み直せる', withRepos(async ({ proj, other }) => {
  fs.writeFileSync(path.join(proj, 'tests', 'a.yaml'), 'a\n');
  await gitCommit(proj, 'a');
  await assert.rejects(gitPush(proj), /既定のブランチ（main）には直接 push しません/);
  await gitCreateBranch(proj, 'feat');
  await gitPush(proj);
  assert.equal((await gitStatus(proj)).ahead, 0);

  const otherProj = path.join(other, 'echo-test');
  await gitCreateBranch(otherProj, 'feat');
  fs.writeFileSync(path.join(otherProj, 'tests', 'b.yaml'), 'b\n');
  await gitCommit(otherProj, 'b');
  await gitFetch(otherProj);
  git(other, 'branch', '-q', '-u', 'origin/feat');
  const s = await gitStatus(otherProj);
  assert.equal(s.behind, 1);
  assert.equal(s.ahead, 1);
  await assert.rejects(gitPull(otherProj), /早送りでは取り込めません/);
  await gitPull(otherProj, { rebase: true });
  assert.equal(fs.readFileSync(path.join(otherProj, 'tests', 'a.yaml'), 'utf8'), 'a\n');
  const after = await gitStatus(otherProj);
  assert.equal(after.behind, 0);
  assert.equal(after.ahead, 1);
}));

test('ブランチ: 一覧・作る', withRepos(async ({ proj, other }) => {
  const otherProj = path.join(other, 'echo-test');
  await gitCreateBranch(otherProj, 'feat/x');
  await gitPush(otherProj);
  await gitFetch(proj);

  const list = await gitBranches(proj);
  assert.ok(list.some((b) => b.name === 'main' && !b.remote && b.current));
  assert.ok(list.some((b) => b.name === 'origin/feat/x' && b.remote));
  assert.ok(!list.some((b) => b.name === 'origin' || b.name === 'origin/HEAD'));

  await assert.rejects(gitCreateBranch(proj, 'bad name'), /使えません/);
  await assert.rejects(gitCreateBranch(proj, '--orphan'), /使えません/);
}));

test('衝突したマージの中止', withRepos(async ({ me, proj }) => {
  // 同じ行を両側で変えてマージ → 衝突
  git(me, 'switch', '-q', '-c', 'side');
  fs.writeFileSync(path.join(proj, 'tests', 'login.yaml'), 'side\n');
  await gitCommit(proj, 'side');
  git(me, 'switch', '-q', 'main');
  fs.writeFileSync(path.join(proj, 'tests', 'login.yaml'), 'main\n');
  await gitCommit(proj, 'main');
  try {
    git(me, 'merge', 'side');
  } catch {
    // 衝突で失敗するのが正しい
  }
  const s = await gitStatus(proj);
  assert.equal(s.inProgress, 'merge');
  assert.deepEqual(s.conflicts.map((c) => c.path), ['echo-test/tests/login.yaml']);
  await gitAbort(proj);
  const after = await gitStatus(proj);
  assert.equal(after.inProgress, null);
  assert.equal(after.conflicts.length, 0);
}));

test('履歴: プロジェクトだけに絞れる。コミットの中身と差分', withRepos(async ({ me, proj }) => {
  fs.writeFileSync(path.join(me, 'app.js'), '2\n');
  await gitCommit(proj, 'アプリだけ');
  fs.writeFileSync(path.join(proj, 'tests', 'login.yaml'), 'a\nB\nc\n');
  await gitCommit(proj, 'テストだけ');

  assert.deepEqual((await gitLog(proj)).map((c) => c.subject), ['テストだけ', 'アプリだけ', 'init']);
  assert.deepEqual((await gitLog(proj, { onlyProject: true })).map((c) => c.subject), ['テストだけ', 'init']);

  const [head] = await gitLog(proj, { limit: 1 });
  assert.match(head.refs, /HEAD -> main/);
  const detail = await gitShowCommit(proj, head.sha);
  assert.deepEqual(detail.files, [{ path: 'echo-test/tests/login.yaml', kind: 'M' }]);
  const d = await gitCommitFileDiff(proj, head.sha, 'echo-test/tests/login.yaml');
  assert.deepEqual(d.hunks[0].lines.filter((l) => l.type !== 'ctx').map((l) => l.text), ['b', 'B']);

  const [first] = (await gitLog(proj)).slice(-1);
  const root = await gitShowCommit(proj, first.sha);
  assert.equal(root.files.length, 3);
  assert.equal((await gitCommitFileDiff(proj, first.sha, 'app.js')).added, 1);
  await assert.rejects(gitShowCommit(proj, 'HEAD; rm'), /指せません/);
}));

test('gitPullRequest: 既定ブランチの上なら新しいブランチを切って push し、main は元の位置に戻す', withRepos(async ({ remote, proj }) => {
  fs.writeFileSync(path.join(proj, 'tests', 'z.yaml'), 'z\n');
  await gitCommit(proj, '先にコミット');
  fs.writeFileSync(path.join(proj, 'tests', 'a.yaml'), 'a\n');
  const r = await gitPullRequest(proj, 'テストを足す');
  assert.equal(r.created, true);
  assert.match(r.branch, /^echo\/tests-\d{8}-\d{6}$/);
  assert.equal(r.url, null); // 手元のパスのリモートは PR の画面が無い
  const s = await gitStatus(proj);
  assert.equal(s.branch, r.branch);
  assert.equal(s.upstream, `origin/${r.branch}`);
  assert.deepEqual([...s.staged, ...s.unstaged], []);
  assert.deepEqual(
    git(remote, 'log', '--format=%s', r.branch).trim().split('\n'),
    ['テストを足す', '先にコミット', 'init'],
  );
  // main は remote にも手元にも進んでいない
  assert.equal(git(remote, 'log', '--format=%s', 'main').trim(), 'init');
  assert.equal(git(proj, 'rev-parse', 'main'), git(proj, 'rev-parse', 'origin/main'));

  // 機能ブランチの上ならそのまま積む。名前を指定すれば使う
  fs.writeFileSync(path.join(proj, 'tests', 'b.yaml'), 'b\n');
  const r2 = await gitPullRequest(proj, 'もう 1 つ');
  assert.equal(r2.created, false);
  assert.equal(r2.branch, r.branch);
  git(proj, 'switch', '-q', 'main');
  fs.writeFileSync(path.join(proj, 'tests', 'c.yaml'), 'c\n');
  assert.equal((await gitPullRequest(proj, 'c', 'tests/c')).branch, 'tests/c');
}));

test('gitPublishFiles: 作業ツリーと今のブランチに触らず、指定のファイルだけをブランチに積んで push する', withRepos(async ({ remote, me, proj }) => {
  fs.writeFileSync(path.join(proj, 'tests', 'a.yaml'), 'a\n');
  fs.writeFileSync(path.join(proj, 'tests', 'b.yaml'), 'b\n');
  fs.mkdirSync(path.join(proj, 'model'));
  fs.writeFileSync(path.join(proj, 'model', 's.yaml'), 's\n');
  fs.writeFileSync(path.join(me, 'app.js'), '2\n');
  git(me, 'add', 'app.js');
  const before = await gitStatus(proj);

  const r1 = await gitPublishFiles(proj, { branch: 'echo/login', files: ['echo-test/tests/a.yaml', 'echo-test/model'], message: 'a を足す' });
  assert.equal(r1.created, true);
  assert.match(r1.commit, /^[0-9a-f]{7}$/);
  assert.equal(r1.url, null);
  // 手元は何も変わっていない（ブランチ・ステージ・未追跡）
  assert.deepEqual(await gitStatus(proj), before);
  assert.deepEqual(
    git(remote, 'show', '--name-only', '--format=%s', 'echo/login').trim().split('\n').filter(Boolean),
    ['a を足す', 'echo-test/model/s.yaml', 'echo-test/tests/a.yaml'],
  );

  // 2 件目は同じブランチの先に積む。同時に来ても順に積む
  fs.writeFileSync(path.join(proj, 'tests', 'c.yaml'), 'c\n');
  const [r2, r3] = await Promise.all([
    gitPublishFiles(proj, { branch: 'echo/login', files: ['echo-test/tests/b.yaml'], message: 'b を足す' }),
    gitPublishFiles(proj, { branch: 'echo/login', files: ['echo-test/tests/c.yaml'], message: 'c を足す' }),
  ]);
  assert.equal(r2.created, false);
  assert.equal(r3.created, false);
  // 同時に来た 2 件はどちらが先でもよい（取り合わずに 1 本の上に積まれていること）
  const subjects = git(remote, 'log', '--format=%s', 'echo/login').trim().split('\n');
  assert.deepEqual([...subjects.slice(0, 2)].sort(), ['b を足す', 'c を足す']);
  assert.deepEqual(subjects.slice(2), ['a を足す', 'init']);
  assert.equal(git(remote, 'log', '--format=%s', 'main').trim(), 'init');

  // 変わっていなければ積まない
  const same = await gitPublishFiles(proj, { branch: 'echo/login', files: ['echo-test/tests/a.yaml'], message: 'もう一度' });
  assert.equal(same.commit, null);
  assert.equal(git(remote, 'log', '-1', '--format=%s', 'echo/login').trim(), subjects[0]);

  await assert.rejects(gitPublishFiles(proj, { branch: 'main', files: ['echo-test/tests/a.yaml'], message: 'x' }), /チェックアウトしている/);
  await assert.rejects(gitPublishFiles(proj, { branch: 'echo/x', files: ['echo-test/tests/none.yaml'], message: 'x' }), /積むファイルがありません/);
}));

test('gitPublishFiles: 遅れた作業ツリーから積んでも、積む先にだけある画面は消えず、積む先の変更も戻らない (#990)', withRepos(async ({ remote, me, proj, other }) => {
  const otherProj = path.join(other, 'echo-test');
  const model = (dir) => path.join(dir, 'model');
  fs.mkdirSync(model(otherProj));
  fs.writeFileSync(path.join(model(otherProj), 's.yaml'), 'a\nb\nc\n');
  fs.writeFileSync(path.join(model(otherProj), 'old.yaml'), 'old\n');
  fs.writeFileSync(path.join(model(otherProj), 't.yaml'), 'x\ny\nz\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'model');
  git(other, 'push', '-q');
  git(me, 'pull', '-q');
  // 他の人が先に進める（新しい画面・既存の画面の別の行・同じ画面の同じ行）
  fs.writeFileSync(path.join(model(otherProj), 'b.yaml'), 'b\n');
  fs.writeFileSync(path.join(model(otherProj), 's.yaml'), 'a\nb\nC\n');
  fs.writeFileSync(path.join(model(otherProj), 't.yaml'), 'x\ny\nZ-other\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'other');
  git(other, 'push', '-q');
  // 手元は取り込まず（遅れたまま）、echo が書く
  git(me, 'fetch', '-q');
  fs.writeFileSync(path.join(model(proj), 's.yaml'), 'A\nb\nc\n');
  fs.writeFileSync(path.join(model(proj), 't.yaml'), 'x\ny\nZ-me\n');
  fs.writeFileSync(path.join(model(proj), 'n.yaml'), 'n\n');
  fs.rmSync(path.join(model(proj), 'old.yaml'));
  fs.writeFileSync(path.join(proj, 'tests', 'a.yaml'), 'a\n');
  const before = await gitStatus(proj);

  // 同じ行がぶつかる画面があると、テストがその画面の手を使っているかもしれないので何も積まない
  const held = await gitPublishFiles(proj, { branch: 'echo/late', files: ['echo-test/tests/a.yaml', 'echo-test/model'], message: 'a を足す' });
  assert.equal(held.commit, null);
  assert.deepEqual(held.skipped, [{ path: 'echo-test/model/t.yaml', reason: 'conflict' }]);
  assert.throws(() => git(remote, 'rev-parse', '--verify', 'refs/heads/echo/late'));
  assert.deepEqual(await gitStatus(proj), before);

  // ぶつからなければ積む
  fs.writeFileSync(path.join(model(proj), 't.yaml'), 'x\ny\nz\n');
  const r = await gitPublishFiles(proj, { branch: 'echo/late', files: ['echo-test/tests/a.yaml', 'echo-test/model'], message: 'a を足す' });
  assert.equal(r.created, true);
  assert.deepEqual(r.skipped, []);
  const show = (f) => git(remote, 'show', `echo/late:echo-test/${f}`);
  assert.equal(show('model/b.yaml'), 'b\n'); // 積む先にだけある画面は残る
  assert.equal(show('model/s.yaml'), 'A\nb\nC\n'); // 別の行の変更は両方残る
  assert.equal(show('model/t.yaml'), 'x\ny\nZ-other\n'); // 手元で変えていない画面は積む先のまま
  assert.equal(show('model/n.yaml'), 'n\n');
  assert.equal(show('tests/a.yaml'), 'a\n');
  assert.throws(() => show('model/old.yaml')); // 手元で消したものは消える
  assert.equal(git(remote, 'log', '--format=%s', '-2', 'echo/late').trim(), 'a を足す\nother');
}));

test('gitPublishFiles: 同じブランチへ続けて積むと、前に積んだ画面に足した手も積まれる (#990)', withRepos(async ({ remote, proj, other }) => {
  const otherProj = path.join(other, 'echo-test');
  const screen = path.join(proj, 'model', 's.yaml');
  fs.mkdirSync(path.dirname(screen));
  fs.writeFileSync(screen, 'hands:\n  - h1\n');
  const r1 = await gitPublishFiles(proj, { branch: 'echo/more', files: ['echo-test/model'], message: '1 件目' });
  assert.deepEqual(r1.skipped, []);
  // 間に他の人が既定ブランチを進めても、このブランチは枝分かれした所の上に積み続ける
  fs.writeFileSync(path.join(otherProj, 'tests', 'x.yaml'), 'x\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'other');
  git(other, 'push', '-q');
  git(proj, 'fetch', '-q');
  fs.writeFileSync(screen, 'hands:\n  - h1\n  - h2\n');
  const r2 = await gitPublishFiles(proj, { branch: 'echo/more', files: ['echo-test/model'], message: '2 件目' });
  assert.deepEqual(r2.skipped, []);
  assert.match(r2.commit, /^[0-9a-f]{7}$/);
  assert.equal(git(remote, 'show', 'echo/more:echo-test/model/s.yaml'), 'hands:\n  - h1\n  - h2\n');
  assert.deepEqual(git(remote, 'show', '--name-only', '--format=', 'echo/more').trim().split('\n'), ['echo-test/model/s.yaml']);

  // 前に積んだ新しい画面を手元で消し、前に積んだ変更を元に戻して積み直すと、積む先からも消え・戻る
  fs.writeFileSync(path.join(proj, 'tests', 'login.yaml'), 'a\nb\nc\nd\n');
  const r3 = await gitPublishFiles(proj, { branch: 'echo/more', files: ['echo-test/model', 'echo-test/tests/login.yaml'], message: '3 件目' });
  assert.match(r3.commit, /^[0-9a-f]{7}$/);
  assert.equal(git(remote, 'show', 'echo/more:echo-test/tests/login.yaml'), 'a\nb\nc\nd\n');
  fs.rmSync(screen);
  fs.writeFileSync(path.join(proj, 'tests', 'login.yaml'), 'a\nb\nc\n');
  const r4 = await gitPublishFiles(proj, { branch: 'echo/more', files: ['echo-test/model', 'echo-test/tests/login.yaml'], message: '取り消す' });
  assert.deepEqual(r4.skipped, []);
  assert.match(r4.commit, /^[0-9a-f]{7}$/);
  assert.throws(() => git(remote, 'show', 'echo/more:echo-test/model/s.yaml'));
  assert.equal(git(remote, 'show', 'echo/more:echo-test/tests/login.yaml'), 'a\nb\nc\n');

  // 中身が同じでも、実行の権限だけを変えたら積む
  if (process.platform !== 'win32') {
    fs.chmodSync(path.join(proj, 'tests', 'login.yaml'), 0o755);
    const r5 = await gitPublishFiles(proj, { branch: 'echo/more', files: ['echo-test/tests/login.yaml'], message: '権限' });
    assert.match(r5.commit, /^[0-9a-f]{7}$/);
    assert.match(git(remote, 'ls-tree', 'echo/more', 'echo-test/tests/login.yaml'), /^100755 /);
  }
}));

test('gitPublishFiles: 共有の側だけで変えた権限は、手元が中身を変えても残す (#990)', withRepos(async ({ remote, proj, other }) => {
  if (process.platform === 'win32') return;
  git(other, 'update-index', '--chmod=+x', 'echo-test/tests/login.yaml');
  git(other, 'commit', '-q', '-m', 'chmod');
  git(other, 'push', '-q');
  git(proj, 'fetch', '-q');
  fs.writeFileSync(path.join(proj, 'tests', 'login.yaml'), 'a\nb\nc\nd\n');
  const r = await gitPublishFiles(proj, { branch: 'echo/mode', files: ['echo-test/tests/login.yaml'], message: 'd を足す' });
  assert.match(r.commit, /^[0-9a-f]{7}$/);
  assert.match(git(remote, 'ls-tree', 'echo/mode', 'echo-test/tests/login.yaml'), /^100755 /);
  assert.equal(git(remote, 'show', 'echo/mode:echo-test/tests/login.yaml'), 'a\nb\nc\nd\n');
}));

test('gitFreeBranchName: 名前を整え、手元・リモートで使われていれば番号を付ける', withRepos(async ({ proj }) => {
  assert.equal(await gitFreeBranchName(proj, 'Login Tests'), 'echo/login-tests');
  assert.equal(await gitFreeBranchName(proj, 'echo/ログイン'), 'echo/tests');
  fs.writeFileSync(path.join(proj, 'tests', 'a.yaml'), 'a\n');
  await gitPublishFiles(proj, { branch: 'echo/login-tests', files: ['echo-test/tests/a.yaml'], message: 'a' });
  git(proj, 'branch', '-D', 'echo/login-tests');
  // 手元から消しても、リモートにあれば使わない
  assert.equal(await gitFreeBranchName(proj, 'echo/login-tests'), 'echo/login-tests-2');
}));

test('エージェント向け: 状態・コミット・push はプロジェクトのフォルダの中だけを扱う', withRepos(async ({ remote, me, proj }) => {
  fs.rmSync(path.join(proj, 'tests', 'login.yaml'));
  fs.writeFileSync(path.join(proj, 'tests', 'new.yaml'), 'x\n');
  fs.writeFileSync(path.join(me, 'app.js'), '2\n');
  // 先にステージしてあったプロジェクトの外のファイルも巻き込まない
  git(me, 'add', 'app.js');

  const s = await projectGitStatus(proj);
  assert.deepEqual(s.changes.map((c) => `${c.kind} ${c.path}`).sort(), ['? tests/new.yaml', 'D tests/login.yaml']);
  assert.equal(s.outside, 1);
  const text = describeProjectGit(s);
  assert.match(text, /削除 tests\/login.yaml/);
  assert.match(text, /プロジェクトの外の変更: 1 件/);

  await assert.rejects(gitCommitProject(proj, 'x'), /既定のブランチ（main）には直接コミットしません/);
  await assert.rejects(gitPushWithPr(proj), /既定のブランチ（main）には直接 push しません/);
  await gitCreateBranch(proj, 'echo/cleanup');
  await assert.rejects(gitCommitProject(proj, 'x', ['../app.js']), /プロジェクトのフォルダの外/);
  const c = await gitCommitProject(proj, '古いテストを消す');
  assert.equal(c.files, 2);
  assert.deepEqual(git(me, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort(), ['echo-test/tests/login.yaml', 'echo-test/tests/new.yaml']);
  // 外のファイルはステージに残ったまま
  assert.equal(git(me, 'diff', '--cached', '--name-only').trim(), 'app.js');
  await assert.rejects(gitCommitProject(proj, 'もう一度'), /コミットする変更がありません/);

  const p = await gitPushWithPr(proj);
  assert.equal(p.branch, 'echo/cleanup');
  assert.match(git(remote, 'branch', '--list', 'echo/cleanup'), /echo\/cleanup/);
}));
