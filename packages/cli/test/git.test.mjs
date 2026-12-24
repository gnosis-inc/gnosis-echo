// `gnosis-echo git …`（テストのプロジェクトのフォルダの中だけを扱う git）のテスト。
// 手元の bare リポジトリをリモートに見立てて、実際の git で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 子の CLI は日本語で出す（端末のロケールに左右されない）
process.env.GNOSIS_ECHO_LANG = 'ja';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const env = { ...process.env, ...ident };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
const cli = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });

test('git: 状態・ブランチ・コミット・push はプロジェクトの中だけ。既定のブランチには積まない', () => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-cli-git-'));
  try {
    const remote = path.join(base, 'remote.git');
    git(base, 'init', '-q', '--bare', '-b', 'main', remote);
    const me = path.join(base, 'me');
    const proj = path.join(me, 'echo-test');
    fs.mkdirSync(path.join(proj, 'cases'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'project.yaml'), 'name: svc\nbaseUrl: https://example.test\n');
    fs.writeFileSync(path.join(proj, 'cases', 'old.yaml'), 'x\n');
    fs.writeFileSync(path.join(me, 'app.js'), '1\n');
    git(base, 'init', '-q', '-b', 'main', me);
    git(me, 'add', '.');
    git(me, 'commit', '-q', '-m', 'init');
    git(me, 'remote', 'add', 'origin', remote);
    git(me, 'push', '-q', '-u', 'origin', 'main');

    fs.rmSync(path.join(proj, 'cases'), { recursive: true });
    fs.writeFileSync(path.join(me, 'app.js'), '2\n');

    const st = cli(proj, 'git', 'status');
    assert.equal(st.status, 0, st.stderr);
    assert.match(st.stdout, /ブランチ: main/);
    assert.match(st.stdout, /削除 cases\/old.yaml/);
    assert.match(st.stdout, /プロジェクトの外の変更: 1 件/);

    const onMain = cli(proj, 'git', 'commit', '--message', '古い操作を消す');
    assert.equal(onMain.status, 1);
    assert.match(onMain.stderr, /既定のブランチ（main）には直接コミットしません/);

    assert.equal(cli(proj, 'git', 'branch', 'echo/cleanup', '--create').status, 0);
    const c = cli(proj, 'git', 'commit', '--message', '古い操作を消す', '--json');
    assert.equal(c.status, 0, c.stderr);
    assert.equal(JSON.parse(c.stdout).files, 1);
    assert.equal(git(me, 'status', '--porcelain').trim(), 'M app.js', 'プロジェクトの外は残る');

    const p = cli(proj, 'git', 'push', '--json');
    assert.equal(p.status, 0, p.stderr);
    assert.equal(JSON.parse(p.stdout).branch, 'echo/cleanup');
    assert.match(git(remote, 'log', '--format=%s', 'echo/cleanup'), /古い操作を消す/);

    const bad = cli(proj, 'git', 'rebase');
    assert.equal(bad.status, 2);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('新しい形式のテスト先は test rm で消さず、更新を案内する', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-format-'));
  fs.writeFileSync(path.join(dir, 'project.yaml'), 'format: 99\nname: x\nbaseUrl: https://example.test\n');
  fs.mkdirSync(path.join(dir, 'tests'));
  const kept = path.join(dir, 'tests', 'a.yaml');
  fs.writeFileSync(kept, 'future: 1\n');
  const r = cli(dir, 'test', 'rm', 'a', '--project', dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /アプリを更新/);
  assert.equal(fs.readFileSync(kept, 'utf8'), 'future: 1\n');
  const g = cli(dir, 'git', 'status', '--project', dir);
  assert.doesNotMatch(g.stderr, /アプリを更新/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('git status は共有のブランチとの差を返し、git catch-up が早送りで追いつく（#989）', () => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-cli-catchup-'));
  try {
    const remote = path.join(base, 'remote.git');
    git(base, 'init', '-q', '--bare', '-b', 'main', remote);
    const seed = path.join(base, 'seed');
    fs.mkdirSync(path.join(seed, 'echo-test', 'tests'), { recursive: true });
    fs.writeFileSync(path.join(seed, 'echo-test', 'project.yaml'), 'name: svc\nbaseUrl: https://example.test\n');
    git(base, 'init', '-q', '-b', 'main', seed);
    git(seed, 'add', '.');
    git(seed, 'commit', '-q', '-m', 'init');
    git(seed, 'remote', 'add', 'origin', remote);
    git(seed, 'push', '-q', '-u', 'origin', 'main');
    const me = path.join(base, 'me');
    git(base, 'clone', '-q', remote, me);
    const proj = path.join(me, 'echo-test');
    // 共有のブランチにテストが 1 本増える
    fs.writeFileSync(path.join(seed, 'echo-test', 'tests', 'new.yaml'), 'x\n');
    git(seed, 'add', '.');
    git(seed, 'commit', '-q', '-m', 'new test');
    git(seed, 'push', '-q');
    const noCi = { ...env, CI: '' };
    const run = (...args) => spawnSync(process.execPath, [bin, ...args], { cwd: proj, encoding: 'utf8', env: noCi });

    // --no-fetch では取りに行かない
    const stale = JSON.parse(run('git', 'status', '--json', '--no-fetch').stdout);
    assert.equal(stale.catchUp.behind, 0);
    // 最後の取得が古ければ status が取りに行く
    const fetchHead = git(me, 'rev-parse', '--path-format=absolute', '--git-path', 'FETCH_HEAD').trim();
    if (!fs.existsSync(fetchHead)) fs.writeFileSync(fetchHead, 'x\tnot-for-merge\tx\n');
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(fetchHead, old, old);
    const st = run('git', 'status', '--json');
    assert.equal(st.status, 0, st.stderr);
    const sj = JSON.parse(st.stdout);
    const c = sj.catchUp;
    assert.equal(sj.behind, 1, '従来の behind も取得の後に読む（catchUp と同じ時点）');
    assert.equal(c.target, 'origin/main');
    assert.equal(c.behind, 1);
    assert.deepEqual(c.tests.added, ['tests/new.yaml']);
    assert.equal(c.canFastForward, true);
    assert.equal(c.fetchFailure, null);
    const text = run('git', 'status', '--no-fetch');
    assert.match(text.stdout, /共有のブランチ origin\/main より 1 コミット遅れています（テスト 追加 1・変更 0・削除 0）/);

    // 重なる新規ファイルがあると何もせず 1 で終わる
    fs.mkdirSync(path.join(proj, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'tests', 'new.yaml'), 'mine\n');
    const refused = run('git', 'catch-up', '--json');
    assert.equal(refused.status, 1);
    const rj = JSON.parse(refused.stdout);
    assert.equal(rj.ok, false);
    assert.equal(rj.reason, 'overlap');
    assert.deepEqual(rj.overlaps, ['echo-test/tests/new.yaml']);
    assert.equal(fs.readFileSync(path.join(proj, 'tests', 'new.yaml'), 'utf8'), 'mine\n');

    fs.rmSync(path.join(proj, 'tests', 'new.yaml'));
    const ok = run('git', 'catch-up');
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /origin\/main に追いつきました（1 コミット、テスト 追加 1・変更 0・削除 0）/);
    // Windows の runner は core.autocrlf=true で取り出すので、改行をそろえて比べる
    assert.equal(fs.readFileSync(path.join(proj, 'tests', 'new.yaml'), 'utf8').replace(/\r\n/g, '\n'), 'x\n');
    assert.match(run('git', 'catch-up').stdout, /origin\/main に追いついています/);
    // 取得できなければ、前に取得した版と比べた結果だと出す
    git(me, 'remote', 'set-url', 'origin', path.join(base, 'gone.git'));
    const offline = run('git', 'catch-up');
    assert.equal(offline.status, 0);
    assert.match(offline.stdout, /取得できませんでした（リモートが見つかりませんでした）。前に取得した版と比べています\norigin\/main に追いついています/);
    assert.equal(JSON.parse(run('git', 'catch-up', '--json').stdout).fetch.ok, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('git catch-up は、同じテスト先でアプリがテストを流している間は断る（#1041）。git branch は既にあるブランチへ切り替えない', async () => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-cli-busy-'));
  // Unix ソケットのパスは 104 バイトまでなので、アプリの口の置き場（HOME）は短い所に置く
  const home = fs.mkdtempSync(process.platform === 'win32' ? path.join(os.tmpdir(), 'ec-') : '/tmp/ec-');
  let fake = null;
  try {
    const remote = path.join(base, 'remote.git');
    git(base, 'init', '-q', '--bare', '-b', 'main', remote);
    const seed = path.join(base, 'seed');
    fs.mkdirSync(path.join(seed, 'echo-test', 'tests'), { recursive: true });
    fs.writeFileSync(path.join(seed, 'echo-test', 'project.yaml'), 'name: svc\nbaseUrl: https://example.test\n');
    git(base, 'init', '-q', '-b', 'main', seed);
    git(seed, 'add', '.');
    git(seed, 'commit', '-q', '-m', 'init');
    git(seed, 'remote', 'add', 'origin', remote);
    git(seed, 'push', '-q', '-u', 'origin', 'main');
    git(seed, 'branch', 'other');
    git(seed, 'push', '-q', 'origin', 'other');
    const me = path.join(base, 'me');
    git(base, 'clone', '-q', remote, me);
    const proj = path.join(me, 'echo-test');
    fs.writeFileSync(path.join(seed, 'echo-test', 'tests', 'new.yaml'), 'x\n');
    git(seed, 'add', '.');
    git(seed, 'commit', '-q', '-m', 'new test');
    git(seed, 'push', '-q');

    const run = (...args) =>
      spawnSync(process.execPath, [bin, ...args], { cwd: proj, encoding: 'utf8', env: { ...env, CI: '', HOME: home, USERPROFILE: home } });
    // 偽のアプリ: 口を開き、status に開いているテスト先と busy を答える
    const coreIndex = path.resolve(here, '../../core/dist/index.js');
    const script = path.join(base, 'fake-app.mjs');
    fs.writeFileSync(
      script,
      `import { serveControl } from ${JSON.stringify(pathToFileURL(coreIndex).href)};
const [root, busy] = process.argv.slice(2);
await serveControl({ app: 'fake', handle: async () => ({ ok: true, op: 'status', app: 'fake', projectRoot: root, projectName: 'svc', browserOpen: false, url: null, title: null, busy: busy === 'none' ? null : busy }) });
process.stdout.write('ready\\n');
setInterval(() => {}, 1000);
`,
    );
    const start = (root, busy) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script, root, busy], { env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ['ignore', 'pipe', 'inherit'] });
        child.on('error', reject);
        child.stdout.once('data', () => resolve(child));
      });
    const stop = async () => {
      if (!fake) return;
      const c = fake;
      fake = null;
      await new Promise((r) => {
        c.once('exit', r);
        c.kill();
      });
    };
    const behind = () => fs.existsSync(path.join(proj, 'tests', 'new.yaml'));

    // 流している間は、追いつかない
    fake = await start(proj, 'run');
    const j = run('git', 'catch-up', '--json');
    assert.equal(j.status, 1);
    assert.deepEqual({ ok: JSON.parse(j.stdout).ok, reason: JSON.parse(j.stdout).reason }, { ok: false, reason: 'busy' });
    assert.equal(run('git', 'catch-up').stdout.trim(), '実行中はファイルを入れ替えられません');
    assert.equal(behind(), false);
    // 組み立て中も断る
    await stop();
    fake = await start(proj, 'build');
    assert.equal(run('git', 'catch-up').stdout.trim(), '確認項目を組み立てている最中はファイルを入れ替えられません');
    assert.equal(behind(), false);
    // 同じ作業フォルダ（git のルート）の別のテスト先を流していても、ファイルは入れ替わるので断る
    await stop();
    const sibling = path.join(me, 'echo-test-site');
    fs.mkdirSync(sibling, { recursive: true });
    fake = await start(sibling, 'run');
    assert.equal(run('git', 'catch-up').stdout.trim(), '実行中はファイルを入れ替えられません');
    assert.equal(behind(), false);
    // 別の作業フォルダのテスト先を流しているだけなら今までどおり
    await stop();
    fake = await start(path.join(base, 'elsewhere'), 'run');
    assert.equal(run('git', 'catch-up').status, 0);
    assert.equal(behind(), true);
    // echo はブランチを切り替えない（追うブランチは 1 本）。既にあるブランチを名指ししても動かず、--create で新しく切るだけ
    await stop();
    fake = await start(proj, 'none');
    const sw = run('git', 'branch', 'other');
    assert.notEqual(sw.status, 0);
    assert.match(sw.stderr + sw.stdout, /echo はブランチを切り替えません/);
    assert.equal(git(me, 'branch', '--show-current').trim(), 'main');
    const made = run('git', 'branch', 'echo/new', '--create');
    assert.equal(made.status, 0, made.stderr);
    assert.equal(git(me, 'branch', '--show-current').trim(), 'echo/new');
  } finally {
    if (fake) fake.kill();
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('git: 画面の git の欄と同じ操作（差分・ステージ・取り消し・stash・pull・中止）', () => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-cli-git-more-'));
  try {
    const remote = path.join(base, 'remote.git');
    git(base, 'init', '-q', '--bare', '-b', 'main', remote);
    const me = path.join(base, 'me');
    const proj = path.join(me, 'echo-test');
    fs.mkdirSync(path.join(proj, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'project.yaml'), 'name: svc\nbaseUrl: https://example.test\n');
    fs.writeFileSync(path.join(proj, 'tests', 'a.yaml'), 'one\n');
    git(base, 'init', '-q', '-b', 'main', me);
    // Windows の runner は core.autocrlf=true。取り出し直し（discard）で改行が CRLF にならないよう、この作業フォルダでは変えない
    git(me, 'config', 'core.autocrlf', 'false');
    git(me, 'add', '.');
    git(me, 'commit', '-q', '-m', 'init');
    git(me, 'remote', 'add', 'origin', remote);
    git(me, 'push', '-q', '-u', 'origin', 'main');
    git(me, 'switch', '-q', '-c', 'work');

    // パスはプロジェクトのフォルダからの相対
    fs.writeFileSync(path.join(proj, 'tests', 'a.yaml'), 'two\n');
    const d = cli(proj, 'git', 'diff', 'tests/a.yaml');
    assert.equal(d.status, 0, d.stderr);
    assert.match(d.stdout, /^-one$/m);
    assert.match(d.stdout, /^\+two$/m);

    assert.equal(cli(proj, 'git', 'stage', 'tests/a.yaml').status, 0);
    assert.equal(git(me, 'diff', '--cached', '--name-only').trim(), 'echo-test/tests/a.yaml');
    const staged = JSON.parse(cli(proj, 'git', 'diff', 'tests/a.yaml', '--staged', '--json').stdout);
    assert.equal(staged[0].added, 1);
    assert.equal(cli(proj, 'git', 'unstage', 'tests/a.yaml').status, 0);
    assert.equal(git(me, 'diff', '--cached', '--name-only').trim(), '');

    // 捨てるのは --yes が無ければ断る
    const no = cli(proj, 'git', 'discard', 'tests/a.yaml');
    assert.equal(no.status, 2, '使い方の誤りは 2');
    assert.match(no.stderr, /--yes/);
    assert.equal(cli(proj, 'git', 'discard', 'tests/a.yaml', '--yes').status, 0);
    // Windows の git は取り出すときに改行を CRLF にすることがある
    assert.equal(fs.readFileSync(path.join(proj, 'tests', 'a.yaml'), 'utf8').replace(/\r\n/g, '\n'), 'one\n');

    // stash と pop
    fs.writeFileSync(path.join(proj, 'tests', 'b.yaml'), 'new\n');
    assert.equal(cli(proj, 'git', 'stash', 'メモ').status, 0);
    assert.equal(fs.existsSync(path.join(proj, 'tests', 'b.yaml')), false);
    assert.equal(cli(proj, 'git', 'stash', 'pop').status, 0);
    assert.equal(fs.existsSync(path.join(proj, 'tests', 'b.yaml')), true);

    // コミットの中身と取り消し
    git(me, 'add', '.');
    git(me, 'commit', '-q', '-m', 'b を足す');
    const sha = git(me, 'rev-parse', 'HEAD').trim();
    const show = JSON.parse(cli(proj, 'git', 'show', sha, '--json').stdout);
    assert.equal(show.subject, 'b を足す');
    assert.deepEqual(show.files.map((f) => f.path), ['echo-test/tests/b.yaml']);
    assert.match(cli(proj, 'git', 'show', sha, 'tests/b.yaml').stdout, /^\+new$/m);
    assert.equal(cli(proj, 'git', 'undo').status, 0);
    assert.equal(git(me, 'log', '-1', '--format=%s').trim(), 'init');
    assert.equal(git(me, 'diff', '--cached', '--name-only').trim(), 'echo-test/tests/b.yaml');

    // fetch・pull（追跡していないブランチは断る）・途中の操作が無いときの abort
    assert.equal(cli(proj, 'git', 'fetch').status, 0);
    const pull = cli(proj, 'git', 'pull');
    assert.equal(pull.status, 1);
    assert.match(pull.stderr, /追跡していません/);
    const ab = cli(proj, 'git', 'abort');
    assert.equal(ab.status, 1);
    assert.match(ab.stderr, /途中の操作はありません/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
