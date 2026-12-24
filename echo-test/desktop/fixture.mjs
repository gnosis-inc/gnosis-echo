// echo-test/desktop が開かせる使い捨てのテスト先（手元に変更のある git リポジトリ。手元の bare リポジトリを origin に持つ）を作る。
// project.yaml の起動の引数 --open-project が指す場所（.fixture/target）に、毎回作り直す。
// 起動は scripts/echo-test.mjs と scripts/ci.mjs が、テストの前に呼ぶ
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '.fixture', 'target');

export function makeFixture(dir = FIXTURE_DIR) {
  rmSync(path.dirname(dir), { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=echo-test', '-c', 'user.email=echo-test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  // リモートと共有する土台（空）。「最初」は手元だけのコミットにする（「変更」の一覧はリモートに無いコミットを拾う）
  git('commit', '-q', '--allow-empty', '-m', '土台');
  writeFileSync(path.join(dir, 'project.yaml'), 'name: fixture-target\ntarget:\n  kind: web\n  baseUrl: http://127.0.0.1:4390\n' +
      // Web の開発ボード（「タスク」の見出しの横に並び、押すとふつうのサイトとして開く #1535。board-url が確かめる）
      'boards:\n  - name: 社内ボード\n    url: https://127.0.0.1:4391/board\n' +
      // 以前からある Mailpit の受信口（新しくは選べないが、既にあるものは直せることを inbox-no-imap が確かめる）
      'inboxes:\n  - id: old-mailpit\n    kind: mailpit\n    url: http://127.0.0.1:8025\n' +
      // リポジトリの外のフォルダの参照（許可するまで読めない #1368。settings-ref-outside が確かめる）と、
      // http(s) 以外の URL の参照（「開く」は理由を出して断る。ref-open-web-only が確かめる #1367。指す先は無いので、断れていなくても何も起動しない）
      'references:\n  - id: outside-docs\n    path: ../outside-docs\n' +
      '  - id: local-script\n    url: file:///tmp/gnosis-echo-test-not-here.command\n    kind: web\n');
  mkdirSync(path.join(path.dirname(dir), 'outside-docs'), { recursive: true });
  writeFileSync(path.join(path.dirname(dir), 'outside-docs', 'spec.md'), '# 仕様\n');
  writeFileSync(path.join(dir, 'notes.md'), '# メモ\n\n最初の行\n');
  writeForge(path.join(path.dirname(dir), 'forge.json'));
  // 手元だけの置き場（変更の行・AI の確認の例。fixture-review.mjs）は git に入れない
  writeFileSync(path.join(dir, '.gitignore'), '_local/\n');
  // 試すテスト（gnosis-echo test add で作ったもの）。fixture-site.mjs の小さなサイトに当てる
  cpSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixture-tests'), path.join(dir, 'tests'), { recursive: true });
  // PDF の見た目を比べる基準の写し（fixture-tests/pdf-stamp.yaml が使う。LP の試すページの承認済みの PDF と同じ見た目）
  cpSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../site/looks/try-pdf-stamp.png'), path.join(dir, 'looks', 'approval-stamp.png'));
  git('add', '.');
  git('commit', '-q', '-m', '最初');
  saveSampleReview(dir, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(), execFileSync('git', ['rev-parse', 'HEAD~1'], { cwd: dir, encoding: 'utf8' }).trim());
  shareScreenCheck(dir);
  addRemote(dir);
  // 手元の変更: 書き換えたファイルと、新しいファイル
  writeFileSync(path.join(dir, 'notes.md'), '# メモ\n\n最初の行\n手元で足した行\n');
  writeFileSync(path.join(dir, 'todo.md'), '- 確かめる\n');
  // 手元の CI の試しの設定（--ci-host-config が指す）。runner は無く、届かない先を見るので「CI に届かない」で 0 本になる。
  // 止める・再開するは状態ファイル（同じ場所の ci-host-state.json）を書くだけなので、この PC の CI には触らない
  writeFileSync(path.join(path.dirname(dir), 'ci-host.yaml'), 'reach: [http://127.0.0.1:9/]\n');
  return dir;
}

/**
 * 偽の GitHub の応答（project.yaml の --forge-fixture が指す。タスクの読み取りが本物の API の代わりにこれを返す）。
 * テスト先の origin は手元の bare リポジトリなので、Issue・PR はここにだけある
 */
function writeForge(file) {
  const at = '2026-12-20T00:00:00Z';
  const repo = 'repos/example/board';
  const issue = { number: 12, title: 'ボードの列を並べ替えたい', state: 'open', updated_at: at, user: { login: 'alice' }, assignees: [{ login: 'bob' }], labels: [{ name: 'ui', color: '1d76db' }], body: '列を増やすと右端まで動かさないと見えない' };
  const pr = { number: 13, title: '列の並べ替えを足す', state: 'open', draft: true, updated_at: at, user: { login: 'bob' }, assignees: [], labels: [] };
  writeFileSync(file, JSON.stringify({
    repository: 'https://github.com/example/board',
    routes: {
      [`${repo}/issues?state=open&sort=updated&direction=desc&per_page=100`]: [issue],
      [`${repo}/pulls?state=open&sort=updated&direction=desc&per_page=100`]: [pr],
      [`${repo}/issues/12`]: issue,
      // 自分のアカウント（「タスク」で着手中へ動かすと担当に入る #1489。tests/task-write.yaml）
      user: { login: 'tester' },
    },
  }));
}

/**
 * 手元の bare リポジトリ（.fixture/remote.git）を origin として付ける（ネットワークは使わない #1327）。
 * リモートにあるのは空の土台と、その先のコミット: main は土台 + 1（手元の「最初」とは分かれている）、develop は土台 + 1 の別のブランチ。
 * develop ではテストも 1 本足している（手元に無いので、テストの一覧の下に「ほかのブランチ」として薄く出る #1468）。
 * 取得まで済ませておくので、アプリが裏で取得するのを待たなくても画面上部に遅れが出る（取り込みのお知らせ CatchUpNotice）。
 * 手元にもリモートに無いコミット（最初）があるので早送りはできない（「変更」の一覧・紙芝居のテストが最初を手元のコミットとして使う）
 */
function addRemote(dir) {
  const remote = path.join(path.dirname(dir), 'remote.git');
  const run = (args, opts = {}) => (execFileSync('git', args, { cwd: dir, encoding: 'utf8', ...opts }) ?? '').trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { stdio: 'ignore' });
  run(['remote', 'add', 'origin', remote]);
  const base = run(['rev-parse', 'HEAD~1']);
  // 手元の作業フォルダ・インデックスに触らずにコミットを作り、リモートにだけ置く
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, '.git', 'echo-test-remote-index'), GIT_AUTHOR_NAME: 'echo-test', GIT_AUTHOR_EMAIL: 'echo-test@example.invalid', GIT_COMMITTER_NAME: 'echo-test', GIT_COMMITTER_EMAIL: 'echo-test@example.invalid' };
  const commitOnTop = (files, message) => {
    run(['read-tree', base], { env });
    for (const [file, body] of Object.entries(files)) run(['update-index', '--add', '--cacheinfo', `100644,${run(['hash-object', '-w', '--stdin'], { input: body })},${file}`], { env });
    return run(['commit-tree', run(['write-tree'], { env }), '-p', base, '-m', message], { env });
  };
  const main = commitOnTop({ 'shared.md': '# 共有\n\nほかの人が足した行\n' }, 'ほかの人の変更');
  const develop = commitOnTop(
    {
      'develop.md': '# develop\n\n別のブランチの行\n',
      'tests/branch-trial.yaml': 'id: branch-trial\ntitle: 別のブランチで試しに作ったテスト\npurpose: develop でだけ足したテスト\nnodes: []\n',
    },
    '別のブランチの変更',
  );
  rmSync(env.GIT_INDEX_FILE, { force: true });
  run(['push', '-q', 'origin', `${main}:refs/heads/main`, `${develop}:refs/heads/develop`, 'refs/echo/reviews:refs/echo/reviews'], { stdio: 'ignore' });
  run(['fetch', '-q', 'origin'], { stdio: 'ignore' });
  run(['branch', '-q', '-u', 'origin/main', 'main']);
  run(['remote', 'set-head', 'origin', 'main'], { stdio: 'ignore' });
}

/**
 * 最初のコミットに、AI が画面で確かめた結果（npm run review -- screen が共有の ref refs/echo/reviews に残す形 #1271）を置く。
 * 「変更を開く」画面の「AI が画面で確かめたもの」と紙芝居を確かめるため。スクショは LP の試すページの写しを使い回す
 */
function shareScreenCheck(dir) {
  const run = (args, opts = {}) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', ...opts }).trim();
  const head = run(['rev-parse', 'HEAD']);
  const url = `echo-change:${head}`;
  const key = crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);
  const png = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../site/looks/try-pdf-stamp.png'));
  const shot = `${crypto.createHash('sha256').update(png).digest('hex').slice(0, 32)}.png`;
  const record = {
    version: 1, url, head, at: new Date().toISOString(), projects: ['echo-test/desktop'],
    items: [
      { change: 'メモの画面で足した行が見える', result: 'done', note: '足した行が出ていた', project: 'echo-test/desktop', story: {
        frames: [
          { action: 'goto', describe: 'メモの画面を開く', status: 'passed', by: 'ai', why: '変わった画面から見る', url: 'http://127.0.0.1:4390/notes', screen: 'メモ', shot },
          { action: 'scroll', describe: '一番下まで送る', status: 'passed', by: 'ai', url: 'http://127.0.0.1:4390/notes', screen: 'メモ', shot },
        ],
        verdict: { ok: true, reason: 'メモの一番下に足した行が出ている' },
        impression: '画面を開くとすぐに足した行が見えた',
        stuck: [{ hand: 1, kind: 'not-found', note: '一番下までの送り方に迷った' }],
      } },
      { change: '前の版で作ったメモも開ける', result: 'not-judged', note: '前の版を画面の操作では作れない', cannotSetUp: true, project: 'echo-test/desktop' },
      { change: '保存の形が変わる', result: 'done', note: '画面では起こせない変更。根拠のテストが PR の差分に入っている', tested: true, tests: ['packages/core/test/notes.test.mjs'] },
    ],
  };
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, '.git', 'echo-test-shared-index'), GIT_AUTHOR_NAME: 'echo-test', GIT_AUTHOR_EMAIL: 'echo-test@example.invalid', GIT_COMMITTER_NAME: 'echo-test', GIT_COMMITTER_EMAIL: 'echo-test@example.invalid' };
  for (const [file, body] of [[`${key}/shots/${shot}`, png], [`${key}/${head}.screen.json`, `${JSON.stringify(record)}\n`]]) {
    const blob = run(['hash-object', '-w', '--stdin'], { input: body });
    run(['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { env });
  }
  const commit = run(['commit-tree', run(['write-tree'], { env }), '-m', 'screen'], { env });
  run(['update-ref', 'refs/echo/reviews', commit]);
  rmSync(env.GIT_INDEX_FILE, { force: true });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(makeFixture());

/**
 * 最初のコミットのコードレビューの結果（例）を置く（中身は fixture-review.mjs）。別のプロセスで書くのは、scripts/ci.mjs が
 * このファイルを読み込む plan の段（依存を入れる前）で、code-review の依存（yaml）を読ませないため
 */
function saveSampleReview(dir, head, base) {
  execFileSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixture-review.mjs'), dir, head, base], { stdio: 'inherit' });
}
