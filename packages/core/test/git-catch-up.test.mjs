// 開いたテスト先が共有のブランチより遅れていたら知らせ、早送りで追いつく（#989）のテスト。
// 手元の bare リポジトリをリモートに見立てて、実際の git で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { batchSshCommand, catchUp, catchUpState, classifyFetchError, describeCatchUp, fetchForCatchUp, lastFetch } from '../dist/index.js';

const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'false',
};
Object.assign(process.env, ident);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ident }, stdio: ['ignore', 'pipe', 'pipe'] });
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** リモート（bare）と、それを clone した手元（me）と、先に進める人（other）。テスト先は echo-test/ */
function makeRepos() {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-catchup-'));
  const remote = path.join(base, 'remote.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = path.join(base, 'seed');
  write(path.join(seed, 'echo-test', 'project.yaml'), 'name: svc\n');
  write(path.join(seed, 'echo-test', 'tests', 'login.yaml'), 'a\n');
  write(path.join(seed, 'app.js'), '1\n');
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
  const other = clone('other');
  return { base, remote, me, proj: path.join(me, 'echo-test'), other };
}

/** other が共有のブランチを進める: テストを 2 本足し、1 本変え、サービスのコードも変える */
function advance(other) {
  write(path.join(other, 'echo-test', 'tests', 'a.yaml'), 'a\n');
  write(path.join(other, 'echo-test', 'tests', 'b.yaml'), 'b\n');
  write(path.join(other, 'echo-test', 'tests', 'login.yaml'), 'a2\n');
  write(path.join(other, 'echo-test', 'model', 'screens', 's.yaml'), 's\n');
  write(path.join(other, 'app.js'), '2\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'more tests');
  write(path.join(other, 'echo-test', 'project.yaml'), 'name: svc\ndevices: [pc]\n');
  git(other, 'commit', '-q', '-am', 'devices');
  git(other, 'push', '-q');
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

test('遅れ: 取得してから数え、テスト先の tests/ の増減と project.yaml の変化を返す。早送り 1 回で追いつく', withRepos(async ({ proj, other }) => {
  advance(other);
  // まだ取得していないので遅れは見えない
  assert.equal((await catchUpState(proj)).behind, 0);
  const f = await fetchForCatchUp(proj);
  assert.equal(f.ok, true);
  assert.equal(f.remote, 'origin');
  const s = await catchUpState(proj, { fetch: f });
  assert.equal(s.target, 'origin/main');
  assert.equal(s.against, 'default');
  assert.equal(s.behind, 2);
  assert.equal(s.ahead, 0);
  assert.deepEqual(s.tests, { added: ['tests/a.yaml', 'tests/b.yaml'], changed: ['tests/login.yaml'], removed: [] });
  assert.equal(s.projectYamlChanged, true);
  assert.equal(s.canFastForward, true);
  assert.equal(s.block, null);
  assert.equal(s.fetchFailure, null);
  assert.ok(s.fetchedAt && Date.now() - Date.parse(s.fetchedAt) < 60_000, '最後に取得できた時刻');
  assert.match(describeCatchUp(s), /origin\/main より 2 コミット遅れています（テスト 追加 2・変更 1・削除 0・project\.yaml も変わる）/);

  const r = await catchUp(proj);
  assert.equal(r.ok, true);
  assert.equal(r.state, 'caught-up');
  assert.equal(r.behind, 2);
  assert.equal(fs.readFileSync(path.join(proj, 'tests', 'b.yaml'), 'utf8'), 'b\n');
  const after = await catchUpState(proj);
  assert.equal(after.behind, 0);
  assert.equal(describeCatchUp(after), null);
  assert.equal((await catchUp(proj)).state, 'up-to-date');
}));

test('追うブランチと別のブランチにいるときは知らせるだけで、追いつかない（echo はブランチを切り替えない）', withRepos(async ({ me, proj, other }) => {
  git(me, 'checkout', '-q', '-b', 'local-only');
  advance(other);
  await fetchForCatchUp(proj);
  const s = await catchUpState(proj);
  assert.equal(s.target, 'origin/main');
  assert.equal(s.against, 'default');
  assert.equal(s.branch, 'local-only');
  assert.equal(s.block, 'other-branch');
  assert.equal(s.canFastForward, false);
  const r = await catchUp(proj);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'other-branch');
  assert.equal(fs.existsSync(path.join(proj, 'tests', 'a.yaml')), false);
  assert.equal(git(me, 'branch', '--show-current').trim(), 'local-only');
}));

test('project.yaml の trackBranch のブランチを追う。そのブランチにいれば追いつき、main にいれば知らせるだけ', withRepos(async ({ me, proj, other }) => {
  git(other, 'checkout', '-q', '-b', 'develop');
  git(other, 'push', '-q', '-u', 'origin', 'develop');
  write(path.join(proj, 'project.yaml'), 'name: svc\ntrackBranch: develop\n');
  await fetchForCatchUp(proj);
  const onMain = await catchUpState(proj);
  assert.equal(onMain.target, 'origin/develop');
  assert.equal(onMain.against, 'tracked');
  assert.equal(onMain.block, 'other-branch');

  git(me, 'checkout', '-q', '-b', 'develop', '--track', 'origin/develop');
  write(path.join(other, 'echo-test', 'tests', 'd.yaml'), 'd\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'd');
  git(other, 'push', '-q');
  await fetchForCatchUp(proj);
  const s = await catchUpState(proj);
  assert.equal(s.target, 'origin/develop');
  assert.equal(s.block, null);
  assert.equal(s.behind, 1);
  assert.deepEqual(s.tests.added, ['tests/d.yaml']);
  assert.equal((await catchUp(proj)).ok, true);
  assert.equal(fs.existsSync(path.join(proj, 'tests', 'd.yaml')), true);
}));

test('手元にも新しいコミットがあるときは早送りせず理由を返す', withRepos(async ({ me, proj, other }) => {
  advance(other);
  write(path.join(proj, 'tests', 'mine.yaml'), 'm\n');
  git(me, 'add', '.');
  git(me, 'commit', '-q', '-m', 'mine');
  const head = git(me, 'rev-parse', 'HEAD').trim();
  await fetchForCatchUp(proj);
  const s = await catchUpState(proj);
  assert.equal(s.behind, 2);
  assert.equal(s.ahead, 1);
  assert.equal(s.block, 'diverged');
  assert.equal(s.canFastForward, false);
  const r = await catchUp(proj);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'diverged');
  assert.equal(git(me, 'rev-parse', 'HEAD').trim(), head);
}));

test('手元の変更と重なるときは何もしない（変更を消さない）。重ならない変更は追いついた後も残る', withRepos(async ({ me, proj, other }) => {
  advance(other);
  await fetchForCatchUp(proj);
  // 取り込む側でも変わるファイルを手元で書き換え、取り込む側で増えるファイルを手元に新規で置く
  write(path.join(proj, 'tests', 'login.yaml'), 'mine\n');
  write(path.join(proj, 'tests', 'a.yaml'), 'mine-a\n');
  // 重ならない変更（ステージ済み・未ステージ）
  write(path.join(proj, 'tests', 'keep.yaml'), 'keep\n');
  git(me, 'add', 'echo-test/tests/keep.yaml');
  const head = git(me, 'rev-parse', 'HEAD').trim();
  const s = await catchUpState(proj);
  assert.equal(s.block, 'overlap');
  assert.deepEqual(s.overlaps, ['echo-test/tests/a.yaml', 'echo-test/tests/login.yaml']);
  assert.match(describeCatchUp(s), /早送りできません: 手元の変更と重なります（echo-test\/tests\/a\.yaml, echo-test\/tests\/login\.yaml）/);
  const r = await catchUp(proj);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'overlap');
  assert.deepEqual(r.overlaps, ['echo-test/tests/a.yaml', 'echo-test/tests/login.yaml']);
  assert.equal(git(me, 'rev-parse', 'HEAD').trim(), head);
  assert.equal(fs.readFileSync(path.join(proj, 'tests', 'login.yaml'), 'utf8'), 'mine\n');
  assert.equal(fs.readFileSync(path.join(proj, 'tests', 'a.yaml'), 'utf8'), 'mine-a\n');

  // 重なる変更を退けると追いつけ、重ならない変更（ステージ済み・未ステージ）はそのまま残る
  git(me, 'checkout', '--', 'echo-test/tests/login.yaml');
  fs.rmSync(path.join(proj, 'tests', 'a.yaml'));
  write(path.join(me, 'notes.txt'), 'local\n');
  const ok = await catchUp(proj);
  assert.equal(ok.ok, true);
  assert.equal(fs.readFileSync(path.join(proj, 'tests', 'keep.yaml'), 'utf8'), 'keep\n');
  assert.equal(fs.readFileSync(path.join(me, 'notes.txt'), 'utf8'), 'local\n');
  assert.match(git(me, 'status', '--porcelain'), /^A {2}echo-test\/tests\/keep\.yaml$/m);
}));

test('取り込む側で増えるファイルが手元にあれば、.gitignore で無視していても重なりに数える（上書きしない）', withRepos(async ({ me, proj, other }) => {
  write(path.join(me, '.git', 'info', 'exclude'), 'echo-test/model/\n');
  write(path.join(proj, 'model', 'screens', 's.yaml'), 'local screen\n');
  advance(other);
  await fetchForCatchUp(proj);
  const s = await catchUpState(proj);
  assert.equal(s.block, 'overlap');
  assert.deepEqual(s.overlaps, ['echo-test/model/screens/s.yaml']);
  assert.equal((await catchUp(proj)).ok, false);
  assert.equal(fs.readFileSync(path.join(proj, 'model', 'screens', 's.yaml'), 'utf8'), 'local screen\n');
}));

test('確かめた後・早送りの前に書かれた無視しているファイルも上書きしない', withRepos(async ({ me, proj, other }) => {
  write(path.join(me, '.git', 'info', 'exclude'), 'echo-test/model/\n');
  advance(other);
  await fetchForCatchUp(proj);
  assert.equal((await catchUpState(proj)).canFastForward, true);
  const head = git(me, 'rev-parse', 'HEAD').trim();
  const r = await catchUp(proj, { afterCheck: () => write(path.join(proj, 'model', 'screens', 's.yaml'), 'written meanwhile\n') });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'overlap');
  assert.deepEqual(r.overlaps, ['echo-test/model/screens/s.yaml']);
  assert.equal(git(me, 'rev-parse', 'HEAD').trim(), head);
  assert.equal(fs.readFileSync(path.join(proj, 'model', 'screens', 's.yaml'), 'utf8'), 'written meanwhile\n');
}));

test('確かめた後に入れ替えを断られたら（取得を待つ間にテストが始まった）、進まず busy を返す（#1041）', withRepos(async ({ me, proj, other }) => {
  advance(other);
  await fetchForCatchUp(proj);
  const head = git(me, 'rev-parse', 'HEAD').trim();
  const r = await catchUp(proj, { beforeSwap: () => '実行中はファイルを入れ替えられません' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'busy');
  assert.equal(r.message, '実行中はファイルを入れ替えられません');
  assert.equal(git(me, 'rev-parse', 'HEAD').trim(), head);
  assert.equal((await catchUp(proj, { beforeSwap: () => null })).ok, true);
}));

test('マージの途中・detached HEAD では早送りしない', withRepos(async ({ me, proj, other }) => {
  advance(other);
  await fetchForCatchUp(proj);
  git(me, 'checkout', '-q', '--detach');
  const d = await catchUpState(proj);
  assert.equal(d.block, 'detached');
  assert.equal(d.behind, 2);
  assert.equal((await catchUp(proj)).reason, 'detached');
  git(me, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(git(me, 'rev-parse', '--absolute-git-dir').trim(), 'MERGE_HEAD'), `${git(me, 'rev-parse', 'HEAD').trim()}\n`);
  assert.equal((await catchUpState(proj)).block, 'in-progress');
}));

test('取得の失敗は種類で返し（黙らない）、FETCH_HEAD が空になるので CLI からも分かる', withRepos(async ({ me, proj, base }) => {
  assert.equal((await fetchForCatchUp(proj)).ok, true);
  assert.notEqual((await lastFetch(proj)).at, null);
  git(me, 'remote', 'set-url', 'origin', path.join(base, 'gone.git'));
  const f = await fetchForCatchUp(proj);
  assert.equal(f.ok, false);
  assert.equal(f.failure.kind, 'not-found');
  assert.equal(f.failure.message, 'リモートが見つかりませんでした');
  assert.equal(f.failure.detail, undefined, '相手の文は種類が分かるときは渡さない');
  const s = await catchUpState(proj, { fetch: f });
  assert.equal(s.fetchFailure.kind, 'not-found');
  // 取得の結果を渡さなくても（CLI の --no-fetch）、直前の失敗は分かる
  const later = await catchUpState(proj);
  assert.equal(later.fetchFailure?.kind, 'other');
  assert.equal(later.fetchedAt, null);
  assert.match(describeCatchUp(later), /リモートの取得: 取得できませんでした/);
  assert.equal((await lastFetch(proj)).lastFailed, true);
}));

test('リモートが無ければ比べる相手は無し（何も出さない）', async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-catchup-solo-'));
  try {
    git(dir, 'init', '-q', '-b', 'main');
    write(path.join(dir, 'project.yaml'), 'name: x\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'x');
    const s = await catchUpState(dir);
    assert.equal(s.target, null);
    assert.equal(s.behind, 0);
    assert.equal(describeCatchUp(s), null);
    assert.equal((await fetchForCatchUp(dir)).failure.kind, 'no-remote');
    assert.equal((await catchUp(dir)).reason, 'no-target');
    // まだコミットの無いフォルダに共有のブランチを取得しても、「追いついている」とは言わない
    const empty = path.join(dir, 'empty');
    git(dir, 'init', '-q', '--bare', '-b', 'main', path.join(dir, 'remote.git'));
    git(dir, 'push', '-q', path.join(dir, 'remote.git'), 'main');
    git(dir, 'init', '-q', '-b', 'main', empty);
    git(empty, 'remote', 'add', 'origin', path.join(dir, 'remote.git'));
    assert.equal((await fetchForCatchUp(empty)).ok, true);
    git(empty, 'remote', 'set-head', 'origin', 'main');
    const none = await catchUp(empty);
    assert.equal(none.ok, false);
    assert.equal(none.reason, 'no-commits');

    // remote add しただけ（origin/HEAD が無い）なら、main があっても既定ブランチと決めつけない
    const added = path.join(dir, 'added');
    git(dir, 'clone', '-q', path.join(dir, 'remote.git'), added);
    git(added, 'checkout', '-q', '--detach');
    git(added, 'branch', '-q', '-D', 'main');
    git(added, 'checkout', '-q', '-b', 'work');
    git(added, 'remote', 'set-head', 'origin', '--delete');
    const guess = await catchUpState(added);
    assert.equal(guess.target, null);
    // 比べる相手がまだ無くても、取得の失敗は文で伝える（リモートが無いだけなら何も言わない）
    git(added, 'remote', 'set-url', 'origin', path.join(dir, 'gone.git'));
    const failed = await fetchForCatchUp(added);
    assert.match(describeCatchUp(await catchUpState(added, { fetch: failed })), /リモートの取得: リモートが見つかりませんでした/);
    assert.equal(describeCatchUp(await catchUpState(dir, { fetch: await fetchForCatchUp(dir) })), null);
    const plain = path.join(dir, '.git', 'not-a-repo');
    fs.mkdirSync(plain);
    assert.equal(await catchUpState(plain), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('守り: 取得・状態・早送りでリポジトリのフック・fsmonitor を動かさない', withRepos(async ({ me, proj, other, base }) => {
  const marker = path.join(base, 'ran');
  const hooks = path.join(base, 'hooks');
  fs.mkdirSync(hooks);
  for (const name of ['post-merge', 'reference-transaction', 'post-checkout', 'pre-merge-commit']) {
    fs.writeFileSync(path.join(hooks, name), `#!/bin/sh\necho ${name} >> "${marker}"\n`, { mode: 0o755 });
  }
  const monitor = path.join(base, 'monitor.sh');
  fs.writeFileSync(monitor, `#!/bin/sh\necho fsmonitor >> "${marker}"\n`, { mode: 0o755 });
  git(me, 'config', 'core.hooksPath', hooks);
  git(me, 'config', 'core.fsmonitor', monitor);
  advance(other);
  assert.equal((await fetchForCatchUp(proj)).ok, true);
  assert.equal((await catchUpState(proj)).behind, 2);
  assert.equal((await catchUp(proj)).ok, true);
  assert.equal(fs.existsSync(marker), false, fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '');
}));

test('SSH: 利用者の ssh の指定（core.sshCommand・GIT_SSH_COMMAND）を保ったまま BatchMode を足す', () => {
  const saved = process.env.GIT_SSH_COMMAND;
  try {
    delete process.env.GIT_SSH_COMMAND;
    assert.equal(batchSshCommand(null), 'ssh -o BatchMode=yes');
    assert.equal(batchSshCommand('ssh -i ~/.ssh/work -J bastion'), 'ssh -i ~/.ssh/work -J bastion -o BatchMode=yes');
    assert.equal(batchSshCommand('ssh -o BatchMode=yes'), 'ssh -o BatchMode=yes');
    assert.equal(batchSshCommand('ssh -i k -o BatchMode=no -p 2222'), 'ssh -i k -p 2222 -o BatchMode=yes', 'no の指定は外して yes にする');
    assert.equal(batchSshCommand('ssh -oBatchMode=no'), 'ssh -o BatchMode=yes');
    process.env.GIT_SSH_COMMAND = 'ssh -i env-key';
    assert.equal(batchSshCommand('ssh -i config-key'), 'ssh -i env-key -o BatchMode=yes', '環境の指定は git の設定より強い（git と同じ）');
  } finally {
    if (saved === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = saved;
  }
});

test('取得の失敗の種類: 認証 → 見つからない → つながらない の順に見る', () => {
  assert.equal(classifyFetchError('git@host: Permission denied (publickey).\nfatal: Could not read from remote repository.'), 'auth');
  assert.equal(classifyFetchError("fatal: could not read Username for 'https://host': terminal prompts disabled"), 'auth');
  assert.equal(classifyFetchError('remote: Repository not found.\nfatal: repository not found'), 'not-found');
  assert.equal(classifyFetchError("fatal: unable to access 'https://host/x.git/': Could not resolve host: host"), 'network');
  assert.equal(classifyFetchError('something odd'), 'other');
});
