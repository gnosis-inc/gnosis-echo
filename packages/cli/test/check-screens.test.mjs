// テスト ↔ 画面（checks screens / link / confirm / reject）。ブラウザは使わない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.GNOSIS_ECHO_LANG = 'ja';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const repo = path.resolve(here, '../../..');
const core = await import(pathToFileURL(path.join(repo, 'packages/core/dist/index.js')).href);

function cli(dir, args) {
  const r = spawnSync(process.execPath, [bin, ...args, '--project', dir], {
    encoding: 'utf8',
    env: { ...process.env, GNOSIS_ECHO_SESSIONS_DIR: path.join(dir, '_nosessions'), GNOSIS_ECHO_USER_DATA: path.join(dir, '_userdata') },
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-checks-'));
  const p = new core.Project(dir);
  p.writeConfig({ name: 'demo', baseUrl: 'http://127.0.0.1:1', headed: false, accounts: [{ id: 'admin', label: '管理者' }] });
  core.writeScreen(p, {
    id: 's-top',
    title: 'トップ',
    path: '/',
    start: true,
    hands: [{ id: 'h-to-list', kind: 'move', title: '一覧へ', to: 's-list', steps: [{ action: 'click', role: 'link', name: '一覧', describe: '一覧へ' }] }],
  });
  core.writeScreen(p, { id: 's-list', title: '一覧', path: '/list', hands: [{ id: 'h-make', kind: 'op', title: '作る', to: 's-list', steps: [{ action: 'click', role: 'button', name: '作る', describe: '作る' }] }] });
  core.writeScreen(p, { id: 's-admin', title: '管理画面', path: '/admin', hands: [] });
  // 節のあるテスト（通る画面は route から）
  core.writeTestGraph(p, { id: 'make', title: '作る', purpose: 'x', features: ['作る'], number: 1, nodes: [{ id: 'a', after: [], use: 'h-make' }] });
  return dir;
}

test('screens: 通る画面を行ごとに出す（節のあるテストは遷移図の route から）', () => {
  const dir = project();
  let r = cli(dir, ['checks', 'screens', '--json']);
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  const make = j.items.find((i) => i.id === 'make');
  assert.deepEqual(make.screens.map((s) => [s.id, s.by, s.tests]), [['s-top', 'route', ['make']], ['s-list', 'route', ['make']]]);
  r = cli(dir, ['checks', 'screens']);
  assert.match(r.out, /· 1\. make  作る/);
  // --screen でその画面を通る行だけ
  assert.deepEqual(JSON.parse(cli(dir, ['checks', 'screens', '--screen', 's-list', '--json']).out).items.map((i) => i.id), ['make']);
  assert.equal(cli(dir, ['checks', 'screens', '--screen', 's-nope']).code, 2);
  // 使えない副コマンドは断る
  assert.equal(cli(dir, ['checks', 'link', 'make', '--screen', 's-admin']).code, 2);
});
