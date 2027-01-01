// 人が書く YAML（project.yaml・テスト・遷移図）を echo が書き換えても、コメント・並び・書いていない既定値をそのまま残す（#991）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, addAccount, removeAccount, readTestGraph, writeLocalTarget, writeScreen, writeTestGraph } from '../dist/index.js';

const HAND_WRITTEN = `# 主のテスト先。URL は検証環境
name: 見本
baseUrl: https://app.example.test # 本番は使わない

# 管理者は 2FA 必須
accounts:
  - id: admin # 全部見える
    label: 管理者
  - id: member
    label: 一般
`;

function handWritten(text = HAND_WRITTEN) {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-keep-`));
  fs.writeFileSync(p.configPath, text);
  return p;
}

test('設定画面で名前を変えても、コメントが残り、既定値（format・trackers・devices 等）は書き足さない', () => {
  const p = handWritten();
  // 画面は読んだ設定（既定値が埋まった形）を丸ごと返してくる
  p.writeConfig({ ...p.readProjectConfig(), name: '見本 2' });
  assert.equal(fs.readFileSync(p.configPath, 'utf8'), HAND_WRITTEN.replace('name: 見本', 'name: 見本 2'));
});

test('何も変えずに保存したら、ファイルは一文字も変わらない', () => {
  const p = handWritten();
  p.writeConfig(p.readProjectConfig());
  assert.equal(fs.readFileSync(p.configPath, 'utf8'), HAND_WRITTEN);
});

test('前の版が書いた headed は読み飛ばし、別の項目を保存してもファイルには残る', () => {
  const p = handWritten(`${HAND_WRITTEN}headed: true\n`);
  assert.equal('headed' in p.readProjectConfig(), false);
  p.writeConfig({ ...p.readProjectConfig(), name: '見本 2' });
  assert.equal(fs.readFileSync(p.configPath, 'utf8'), `${HAND_WRITTEN.replace('name: 見本', 'name: 見本 2')}headed: true\n`);
});

test('既定値から変えた項目だけを書く（trackers の mode だけ、hosts は書かない）', () => {
  const p = handWritten();
  p.writeConfig({ ...p.readProjectConfig(), trackers: { mode: 'send', hosts: [] } });
  const text = fs.readFileSync(p.configPath, 'utf8');
  assert.match(text, /^trackers:\n {2}mode: send\n/m);
  assert.doesNotMatch(text, /headed/);
  assert.doesNotMatch(text, /hosts|devices|format|browser|viewport|stepTimeoutMs|references/);
  assert.match(text, /# 管理者は 2FA 必須/);
  assert.equal(p.readProjectConfig().trackers.mode, 'send');
});

test('アカウントを足す・消すと、残ったアカウントのコメントは残る', () => {
  const p = handWritten();
  addAccount(p, { id: 'guest', label: 'ゲスト' });
  let text = fs.readFileSync(p.configPath, 'utf8');
  assert.match(text, /- id: admin # 全部見える/);
  assert.match(text, /- id: guest\n {4}label: ゲスト/);
  removeAccount(p, 'member', path.join(fs.mkdtempSync(`${os.tmpdir()}/echo-keep-sess-`), 'member.json'));
  text = fs.readFileSync(p.configPath, 'utf8');
  assert.match(text, /# 主のテスト先/);
  assert.match(text, /- id: admin # 全部見える/);
  assert.deepEqual(p.readProjectConfig().accounts.map((a) => a.id), ['admin', 'guest']);
});

test('このブランチだけの URL（手元の上書き）は、アカウントを足しても project.yaml に書かない', () => {
  const p = handWritten();
  writeLocalTarget(p.root, 'http://localhost:5173');
  addAccount(p, { id: 'guest', label: 'ゲスト' });
  assert.match(fs.readFileSync(p.configPath, 'utf8'), /^baseUrl: https:\/\/app\.example\.test # 本番は使わない$/m);
});

test('target の形で書いた Web のテスト先は、その形のまま URL を書き換える', () => {
  const p = handWritten('# 対象\nname: 見本\ntarget:\n  kind: web # Web のアプリ\n  baseUrl: https://a.example.test\n');
  p.writeConfig({ ...p.readProjectConfig(), baseUrl: 'https://b.example.test' });
  assert.equal(fs.readFileSync(p.configPath, 'utf8'), '# 対象\nname: 見本\ntarget:\n  kind: web # Web のアプリ\n  baseUrl: https://b.example.test\n');
  assert.equal(p.readProjectConfig().baseUrl, 'https://b.example.test');
});

test('新しく作るときは、これまでどおり版（format）つきで全部書く', () => {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-keep-`));
  p.writeConfig({ name: '新規', baseUrl: 'https://app.example.test' });
  assert.match(fs.readFileSync(p.configPath, 'utf8'), /^format: 1$/m);
});

test('テスト・遷移図の画面も、書き換えたところ以外のコメントを残す', () => {
  const p = handWritten();
  const graph = { id: 't0001', title: '一覧を開ける', purpose: 'x', features: ['一覧'], nodes: [{ id: 'n1', steps: [{ action: 'goto', path: '/', describe: '開く' }] }] };
  writeTestGraph(p, graph);
  const file = path.join(p.root, 'tests', 't0001.yaml');
  fs.writeFileSync(file, `# 人が足した説明\n${fs.readFileSync(file, 'utf8')}`);
  writeTestGraph(p, { ...readTestGraph(p, 't0001'), title: '一覧を開ける（改）' });
  assert.match(fs.readFileSync(file, 'utf8'), /^# 人が足した説明\n/);
  assert.equal(readTestGraph(p, 't0001').title, '一覧を開ける（改）');

  writeScreen(p, { id: 's-top', title: 'トップ', path: '/', hands: [] });
  const screen = path.join(p.root, 'model', 'screens', 's-top.yaml');
  fs.writeFileSync(screen, fs.readFileSync(screen, 'utf8').replace('title: トップ', 'title: トップ # ログイン後の最初'));
  writeScreen(p, { id: 's-top', title: 'トップ', path: '/home', hands: [] });
  assert.match(fs.readFileSync(screen, 'utf8'), /title: トップ # ログイン後の最初/);
  assert.match(fs.readFileSync(screen, 'utf8'), /path: \/home/);
});

test('別名（&a と *a）で共用したテストは、片方を直してももう片方は変わらない（そのときは丸ごと書く）', () => {
  const p = handWritten();
  fs.mkdirSync(path.join(p.root, 'tests'));
  const file = path.join(p.root, 'tests', 't0002.yaml');
  fs.writeFileSync(file, `id: t0002\ntitle: 共用\npurpose: x\nfeatures: [一覧]\nnodes:\n  - id: n1\n    steps: &ops\n      - action: goto\n        path: /\n        describe: 開く\n  - id: n2\n    after: [n1]\n    steps: *ops\n`);
  const graph = readTestGraph(p, 't0002');
  writeTestGraph(p, { ...graph, nodes: [{ ...graph.nodes[0], steps: [{ action: 'goto', path: '/a', describe: '開く' }] }, graph.nodes[1]] });
  const back = readTestGraph(p, 't0002');
  assert.equal(back.nodes[0].steps[0].path, '/a');
  assert.equal(back.nodes[1].steps[0].path, '/');
});

test('別名で共用した project.yaml の値を直しても、必須の値を落とさない', () => {
  const p = handWritten('name: 見本\nweb: &web\n  kind: web\n  baseUrl: https://a.example.test\ntarget: *web\n');
  // web は知らない項目なので読むと落ちる。ここで確かめたいのは target を直したあと読めること
  p.writeConfig({ ...p.readProjectConfig(), baseUrl: 'https://b.example.test' });
  assert.equal(p.readProjectConfig().baseUrl, 'https://b.example.test');
  assert.equal(p.readProjectConfig().target.kind, 'web');
});

test('操作の一つを直しても、その操作に付けたコメントは残る', () => {
  const p = handWritten();
  fs.mkdirSync(path.join(p.root, 'tests'));
  const file = path.join(p.root, 'tests', 't0003.yaml');
  fs.writeFileSync(file, `id: t0003\ntitle: 手順\npurpose: x\nfeatures: [一覧]\nnodes:\n  - id: n1\n    steps:\n      # 最初に一覧へ\n      - action: goto\n        path: /list\n        describe: 開く\n      - action: goto\n        path: /b\n        describe: 次\n`);
  const graph = readTestGraph(p, 't0003');
  const steps = graph.nodes[0].steps.map((s, i) => (i === 0 ? { ...s, path: '/list2' } : s));
  writeTestGraph(p, { ...graph, nodes: [{ ...graph.nodes[0], steps }] });
  assert.match(fs.readFileSync(file, 'utf8'), /# 最初に一覧へ\n {6}- action: goto\n {8}path: \/list2/);
});

test('値を変えても、その行の行末コメントは残る', () => {
  const p = handWritten();
  p.writeConfig({ ...p.readProjectConfig(), baseUrl: 'https://b.example.test' });
  assert.match(fs.readFileSync(p.configPath, 'utf8'), /^baseUrl: https:\/\/b\.example\.test # 本番は使わない$/m);
  p.writeConfig({ ...p.readProjectConfig(), accounts: [{ id: 'admin', label: '管理者' }, { id: 'member', label: '一般の人' }] });
  assert.match(fs.readFileSync(p.configPath, 'utf8'), /- id: admin # 全部見える/);
});

test('既定値の無い中の項目は落とさない（画面の幅だけを変えても高さを書く）', () => {
  const p = handWritten();
  p.writeConfig({ ...p.readProjectConfig(), viewport: { width: 1000, height: 720 } });
  assert.deepEqual(p.readProjectConfig().viewport, { width: 1000, height: 720 });
  assert.match(fs.readFileSync(p.configPath, 'utf8'), /# 管理者は 2FA 必須/);
});
