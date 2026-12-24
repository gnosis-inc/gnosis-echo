// リポジトリの中のプロジェクト（echo-test/）の発見と初期化のテスト。実際に git リポジトリを作って確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  initProject,
  initRepoProject,
  isElectronAppDir,
  electronTargetFor,
  listRepoProjects,
  requireBaseUrl,
  resolveOpenTarget,
  adaptStarterTestForApp,
  readTestGraph,
  planTest,
  STARTER_TEST_ID,
} from '../dist/index.js';

function tmp() {
  return fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-repo-'));
}
function makeRepo() {
  const repo = path.join(tmp(), 'service');
  fs.mkdirSync(path.join(repo, 'apps', 'web'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  return repo;
}
const input = (name) => ({ name, baseUrl: 'https://example.com', headed: false });

test('echo-test/ が無いリポジトリ: 中のどこを選んでも repo として見つかり、空', () => {
  const repo = makeRepo();
  const t = resolveOpenTarget(path.join(repo, 'apps', 'web'));
  assert.equal(t.kind, 'repo');
  assert.equal(t.root, repo);
  assert.deepEqual(t.projects, []);
});

test('initRepoProject: echo-test/ に作り、.gitignore を書く（リポジトリ自身の参照は書かない＝自動の参照に任せる）', () => {
  const repo = makeRepo();
  const p = initRepoProject(repo, input('svc'));
  assert.equal(p.root, path.join(repo, 'echo-test'));
  assert.match(fs.readFileSync(path.join(p.root, '.gitignore'), 'utf8'), /^runs\/$/m);
  assert.match(fs.readFileSync(path.join(p.root, '.gitignore'), 'utf8'), /^_local\/$/m);
  assert.ok(fs.existsSync(path.join(p.root, 'tests')));
  assert.ok(!fs.existsSync(p.casesDir));
  assert.deepEqual(p.readConfig().references, []);

  const t = resolveOpenTarget(repo);
  assert.equal(t.kind, 'repo');
  assert.equal(t.projects.length, 1);
  assert.equal(t.projects[0].relative, 'echo-test');
  assert.equal(t.projects[0].ok && t.projects[0].name, 'svc');
});

test('echo-test/ 自体がプロジェクトなら 2 つ目は作れない', () => {
  const repo = makeRepo();
  initRepoProject(repo, input('a'));
  assert.throws(() => initRepoProject(repo, input('b')), /既にプロジェクト/);
});

test('モノレポ形: echo-test/<app>/ が並んでいれば隣に作り、一覧は名前順', () => {
  const repo = makeRepo();
  initProject(path.join(repo, 'echo-test', 'web-app'), input('web-app'));
  const p = initRepoProject(repo, input('Admin Console'));
  assert.equal(p.root, path.join(repo, 'echo-test', 'admin-console'));
  assert.deepEqual(listRepoProjects(repo).map((x) => x.relative), ['echo-test/admin-console', 'echo-test/web-app']);
  // プロジェクトそのものを選べば、それを開く
  assert.deepEqual(resolveOpenTarget(p.root), { kind: 'project', dir: p.root });
});

test('git 管理外のフォルダは none', () => {
  assert.equal(resolveOpenTarget(tmp()).kind, 'none');
});

test('initProject は既存の .gitignore を上書きしない', () => {
  const dir = path.join(tmp(), 'p');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, '.gitignore'), 'mine\n');
  initProject(dir, input('p'));
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), 'mine\n');
});

test('URL 空でも作れて開ける（アプリは先に開き、URL は開いた画面で入れる）。ブラウザを使う入口は断る', () => {
  const repo = makeRepo();
  const project = initRepoProject(repo, { name: 'service', baseUrl: '', headed: true });
  const config = project.readConfig();
  assert.equal(config.baseUrl, '');
  assert.throws(() => requireBaseUrl(config), /対象サービスの URL がまだありません/);
  // 入れたら通る
  project.writeConfig({ ...config, baseUrl: 'https://example.com' });
  assert.equal(requireBaseUrl(project.readConfig()), 'https://example.com');
  // 空以外の壊れた値は今までどおり弾く
  assert.throws(() => project.writeConfig({ ...config, baseUrl: 'example' }));
});

test('initProject はエージェント向けの入口（AGENTS.md・CLAUDE.md）を置き、既にあれば上書きしない', () => {
  const dir = path.join(tmp(), 'p');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'mine\n');
  initProject(dir, input('p'));
  assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /gnosis-echo agent-context/);
  assert.equal(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), 'mine\n');
});

test('一番上が Electron のアプリのリポジトリか見分け、そのアプリを起動する target を作れる', () => {
  const repo = makeRepo();
  assert.equal(isElectronAppDir(repo), false);
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ main: 'out/main/index.js', devDependencies: { electron: '^44.0.0' } }));
  assert.equal(isElectronAppDir(repo), true);
  // 作るときは決めつけない（URL の Web のまま）
  const project = initRepoProject(repo, { name: 'app', baseUrl: '', headed: true });
  assert.equal(project.readConfig().target.kind, 'web');
  // 人が選んだら書き換える
  project.writeConfig({ ...project.readConfig(), target: electronTargetFor(project.root, repo) });
  assert.deepEqual(project.readConfig().target, { kind: 'electron', cwd: '..', args: ['.'] });
  assert.equal(electronTargetFor(path.join(repo, 'echo-test', 'a'), repo).cwd, '../..');
  assert.equal(electronTargetFor(repo, repo).cwd, '.');
  // 壊れた package.json・electron の無いものは違う
  fs.writeFileSync(path.join(repo, 'package.json'), '{broken');
  assert.equal(isElectronAppDir(repo), false);
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ dependencies: { react: '1' } }));
  assert.equal(isElectronAppDir(repo), false);
  // ふつうのファイルでないもの（名前付きパイプ）・大きすぎるものは読まない（読むと固まる・重い）
  fs.rmSync(path.join(repo, 'package.json'));
  if (process.platform !== 'win32') {
    execFileSync('mkfifo', [path.join(repo, 'package.json')]);
    assert.equal(isElectronAppDir(repo), false);
    fs.rmSync(path.join(repo, 'package.json'));
  }
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ devDependencies: { electron: '1' }, pad: 'x'.repeat(1024 * 1024) }));
  assert.equal(isElectronAppDir(repo), false);
});

test('initProject は初期テスト（押せないボタン・文字の重なり）を置き、同じ名前のテストがあれば上書きしない', () => {
  const dir = path.join(tmp(), 'p');
  const project = initProject(dir, input('p'));
  const graph = readTestGraph(project, STARTER_TEST_ID);
  assert.deepEqual(graph.nodes.map((n) => n.id), ['open', 'layout']);
  assert.equal(graph.nodes[0].steps[0].action, 'goto');
  assert.equal(graph.nodes[1].check.steps[0].action, 'expectNoOverlap');
  // そのまま実行できる形（実行の計画が作れる）
  const planned = planTest(project, STARTER_TEST_ID);
  assert.deepEqual([planned.problems, planned.warnings], [[], []]);
  // アプリ用の形も計画が作れる
  adaptStarterTestForApp(project);
  assert.deepEqual(planTest(project, STARTER_TEST_ID).problems, []);

  const dir2 = path.join(tmp(), 'q');
  fs.mkdirSync(path.join(dir2, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir2, 'tests', `${STARTER_TEST_ID}.yaml`), 'mine\n');
  initProject(dir2, input('q'));
  assert.equal(fs.readFileSync(path.join(dir2, 'tests', `${STARTER_TEST_ID}.yaml`), 'utf8'), 'mine\n');
});

test('Electron のアプリに切り替えると、置いたままの初期テストだけ goto の無い形にする', () => {
  const project = initProject(path.join(tmp(), 'p'), input('p'));
  assert.equal(adaptStarterTestForApp(project), true);
  assert.deepEqual(readTestGraph(project, STARTER_TEST_ID).nodes.map((n) => n.id), ['layout']);
  // 人が書き換えたものは触らない
  const edited = initProject(path.join(tmp(), 'q'), input('q'));
  const file = path.join(edited.root, 'tests', `${STARTER_TEST_ID}.yaml`);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('title: ', 'title: 手直し '));
  assert.equal(adaptStarterTestForApp(edited), false);
});
