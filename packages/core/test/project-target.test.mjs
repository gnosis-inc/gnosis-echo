// project.yaml の target: 古い形も読める・書くのは新しい形・Electron に Web 専用の項目は書けない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deleteTestGraph, planGraph, Project, PROJECT_FORMAT, writeTestGraph, ProjectConfig, requireBaseUrl, requireRunnable, writeLocalTarget, isAppTarget, NO_APP_BROWSER, NO_BASE_URL, NO_MOBILE_YET } from '@gnosis-echo/core';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-target-'));

test('一番上の baseUrl は web の target として読み、書くときも同じ形を保つ', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'project.yaml'), 'name: a\nbaseUrl: https://example.com/\n');
  const p = new Project(dir);
  const config = p.readConfig();
  assert.deepEqual(config.target, { kind: 'web', baseUrl: 'https://example.com/' });
  assert.equal(config.baseUrl, 'https://example.com/');
  p.writeConfig(config);
  const written = fs.readFileSync(path.join(dir, 'project.yaml'), 'utf8');
  assert.match(written, /^baseUrl: https:\/\/example.com\//m);
  assert.doesNotMatch(written, /^target:/m);
  assert.equal(p.readConfig().baseUrl, 'https://example.com/');
});

test('画面が baseUrl を編集して返したら、その値が target に入る', () => {
  const before = ProjectConfig.parse({ name: 'a', target: { kind: 'web', baseUrl: 'https://old.example/' } });
  const after = ProjectConfig.parse({ ...before, baseUrl: 'https://new.example/' });
  assert.deepEqual(after.target, { kind: 'web', baseUrl: 'https://new.example/' });
});

test('ファイルに target と違う baseUrl を書くと断る', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'project.yaml'), 'name: a\nbaseUrl: https://a.example/\ntarget: {kind: web, baseUrl: https://b.example/}\n');
  assert.throws(() => new Project(dir).readConfig(), /target/);
});

test('target の形の web も読める・Electron は target の形で書く', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'project.yaml'), 'name: a\ntarget: {kind: web, baseUrl: https://b.example/}\n');
  assert.equal(new Project(dir).readConfig().baseUrl, 'https://b.example/');
  const p = new Project(tmp());
  p.writeConfig(ProjectConfig.parse({ name: 'a', target: { kind: 'electron' } }));
  const written = fs.readFileSync(p.configPath, 'utf8');
  assert.match(written, /^target:/m);
  assert.doesNotMatch(written, /baseUrl/);
  assert.equal(p.readConfig().target.kind, 'electron');
});

test('Electron は URL 無しで走らせられ、ブラウザの入口は理由つきで断る', () => {
  const config = ProjectConfig.parse({ name: 'a', target: { kind: 'electron' } });
  assert.deepEqual(config.target, { kind: 'electron', cwd: '.', args: ['.'] });
  assert.equal(config.baseUrl, '');
  requireRunnable(config);
  assert.throws(() => requireBaseUrl(config), (e) => e.message === NO_APP_BROWSER);
  assert.match(NO_APP_BROWSER, /会話の AI に頼むと作れます/, '使えないと断るだけでなく、できることを伝える（#1748）');
  assert.throws(() => requireRunnable({ baseUrl: '' }), new RegExp(NO_BASE_URL.slice(0, 10)));
});

test('Electron に Web 専用の項目は書けない', () => {
  const target = { kind: 'electron' };
  for (const extra of [{ baseUrl: 'https://a.example/' }, { browser: 'webkit' }, { devices: ['iPhone 15'] }, { accounts: [{ id: 'a', label: 'A' }] }]) {
    assert.throws(() => ProjectConfig.parse({ name: 'a', target, ...extra }), JSON.stringify(extra));
  }
  assert.throws(() => ProjectConfig.parse({ name: 'a', target: { kind: 'electron', executable: '/bin/sh' } }));
});

test('スマホ（Android）は avd か serial のどちらかが要り、テストの実行・ブラウザの入口はまだ断る（#1005）', () => {
  const config = ProjectConfig.parse({ name: 'a', target: { kind: 'mobile', platform: 'android', avd: 'Pixel_8_API_36', appId: 'com.example.app' } });
  assert.deepEqual(config.target, { kind: 'mobile', platform: 'android', avd: 'Pixel_8_API_36', appId: 'com.example.app' });
  assert.equal(config.baseUrl, '');
  assert.equal(isAppTarget(config.target), true);
  assert.equal(isAppTarget({ kind: 'web', baseUrl: '' }), false);
  assert.throws(() => requireRunnable(config), new RegExp(NO_MOBILE_YET.slice(0, 20)));
  assert.throws(() => requireBaseUrl(config), new RegExp(NO_MOBILE_YET.slice(0, 20)));
  assert.doesNotThrow(() => ProjectConfig.parse({ name: 'a', target: { kind: 'mobile', platform: 'android', serial: '192.168.0.2:5555' } }));
  assert.throws(() => ProjectConfig.parse({ name: 'a', target: { kind: 'mobile', platform: 'android' } }), /avd/);
  assert.throws(() => ProjectConfig.parse({ name: 'a', target: { kind: 'mobile', platform: 'ios', avd: 'x' } }));
});

test('スマホの target の値は形の決まった文字だけ（端末のシェルに命令を渡さない）', () => {
  const t = (extra) => ({ name: 'a', target: { kind: 'mobile', platform: 'android', avd: 'p', ...extra } });
  for (const extra of [{ appId: 'com.example;reboot' }, { appId: 'com.example.app $(id)' }, { appId: 'noDot' }, { avd: 'a b' }, { serial: '-s x' }, { serial: 'a;b' }]) {
    assert.throws(() => ProjectConfig.parse(t(extra)), JSON.stringify(extra));
  }
  // Web 専用の項目も書けない
  assert.throws(() => ProjectConfig.parse({ ...t({}), devices: ['iPhone 15'] }), /mobile/);
});

test('手元の URL の上書きは Electron に効かない', () => {
  const dir = tmp();
  const p = new Project(dir);
  p.writeConfig(ProjectConfig.parse({ name: 'a', target: { kind: 'electron' } }));
  writeLocalTarget(dir, 'https://a.example/');
  assert.equal(p.readConfig().baseUrl, '');
});

test('Electron では端末・秘密の入力を走らせる前に断る', () => {
  const p = new Project(tmp());
  p.writeConfig(ProjectConfig.parse({ name: 'a', target: { kind: 'electron' } }));
  const graph = (node) => ({ id: 't', title: 't', features: [], nodes: [{ id: 'a', after: [], ...node }] });
  const fill = { action: 'fill', describe: 'd', role: 'textbox', name: 'x', valueFrom: 'S' };
  assert.equal(planGraph(p, graph({ steps: [{ action: 'click', describe: 'd', role: 'button', name: 'x' }] })).problems.length, 0);
  assert.match(planGraph(p, graph({ steps: [fill] })).problems.join(), /S/);
  assert.match(planGraph(p, graph({ on: 'iPhone 15', steps: [{ action: 'click', describe: 'd', role: 'button', name: 'x' }] })).problems.join(), /on/);
});

test('手の page（アプリの中のどのページで動かすか）は Electron だけ。Web には書けない（#999）', () => {
  const graph = { id: 't', title: 't', features: [], nodes: [{ id: 'a', after: [], steps: [{ action: 'click', describe: 'd', role: 'button', name: 'x', page: '127.0.0.1' }] }] };
  const app = new Project(tmp());
  app.writeConfig(ProjectConfig.parse({ name: 'a', target: { kind: 'electron' } }));
  assert.deepEqual(planGraph(app, graph).problems, []);
  const web = new Project(tmp());
  web.writeConfig(ProjectConfig.parse({ name: 'a', baseUrl: 'https://example.com' }));
  assert.match(planGraph(web, graph).problems.join(), /page.*127\.0\.0\.1/);
});

test('project.yaml の format: 保存で今の版を書き、無ければ版 1、新しい版や不正な値は開かない', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-format-'));
  const project = new Project(root);
  project.writeConfig(ProjectConfig.parse({ name: 'x', baseUrl: 'https://example.com' }));
  const file = path.join(root, 'project.yaml');
  const saved = fs.readFileSync(file, 'utf8');
  assert.match(saved, new RegExp(`^format: ${PROJECT_FORMAT}\\n`));
  assert.equal(project.readConfig().baseUrl, 'https://example.com');
  fs.writeFileSync(file, 'baseUrl: https://example.com\n');
  assert.equal(project.readConfig().baseUrl, 'https://example.com');
  fs.writeFileSync(file, `format: ${PROJECT_FORMAT + 1}\nbaseUrl: https://example.com\nfuture: 1\n`);
  assert.throws(() => project.readConfig(), new RegExp(`${PROJECT_FORMAT + 1}`));
  assert.equal(fs.readFileSync(file, 'utf8').includes('future'), true);
  for (const bad of ['"2"', '0', '1.5']) {
    fs.writeFileSync(file, `format: ${bad}\nbaseUrl: https://example.com\n`);
    assert.throws(() => project.readConfig());
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('新しい形式のテスト先ではテストの保存・削除を断り、ファイルを変えない', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-format-'));
  const project = new Project(root);
  fs.mkdirSync(path.join(root, 'tests'));
  const kept = path.join(root, 'tests', 'a.yaml');
  fs.writeFileSync(kept, 'future: 1\n');
  fs.writeFileSync(path.join(root, 'project.yaml'), `format: ${PROJECT_FORMAT + 1}\nbaseUrl: https://example.com\n`);
  assert.throws(() => deleteTestGraph(project, 'a'), /gnosis-echo/);
  assert.throws(() => writeTestGraph(project, { id: 'a' }), /gnosis-echo/);
  fs.writeFileSync(path.join(root, 'project.yaml'), '<<<<<<< HEAD\nformat: [\n');
  assert.throws(() => deleteTestGraph(project, 'a'));
  assert.equal(fs.readFileSync(kept, 'utf8'), 'future: 1\n');
  fs.rmSync(root, { recursive: true, force: true });
});

test('boards は名前と https の URL の並びとして読み、ほかの項目を保存しても残る。https でない URL・知らない項目は断る（#1535）', () => {
  const dir = tmp();
  const file = path.join(dir, 'project.yaml');
  fs.writeFileSync(file, 'name: a\nbaseUrl: https://example.com/\nboards:\n  - name: 開発\n    url: https://board.example.test/dev?team=1\n');
  const p = new Project(dir);
  const boards = [{ name: '開発', url: 'https://board.example.test/dev?team=1' }];
  assert.deepEqual(p.readConfig().boards, boards);
  p.writeConfig({ ...p.readProjectConfig(), name: 'b' });
  assert.deepEqual(new Project(dir).readConfig().boards, boards);
  for (const url of ['http://board.example.test/', 'file:///etc/hosts', 'javascript:alert(1)', 'board.example.test', '']) {
    assert.throws(() => ProjectConfig.parse({ name: 'a', baseUrl: '', boards: [{ name: '開発', url }] }), /https|url/i, url);
  }
  assert.throws(() => ProjectConfig.parse({ name: 'a', baseUrl: '', boards: [{ name: '', url: 'https://board.example.test/' }] }));
  assert.throws(() => ProjectConfig.parse({ name: 'a', baseUrl: '', boards: [{ name: '開発', url: 'https://board.example.test/', file: 'x' }] }));
  assert.equal('boards' in ProjectConfig.parse({ name: 'a', baseUrl: '' }), false);
});
