// ぜんぶ実行はタスクの節のあるテストを流さない（#1001 の未決 3）。ブラウザを開かずに、選ばれなかったことを見る
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Project, writeTestGraph } from '@gnosis-echo/core';

const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));

test('run（既定の --all）はタスクの節のあるテストを理由つきで飛ばす', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-run-all-task-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-run-all-task-home-'));
  try {
    const p = new Project(dir);
    p.writeConfig({ name: 'x', baseUrl: 'http://127.0.0.1:9', accounts: [] });
    writeTestGraph(p, { id: 'task', title: 'タスク', purpose: 'x', features: ['F'], nodes: [{ id: 't1', task: { goal: '終わっている', persona: 'はじめての人', start: '/', confirms: 'F' } }] });
    const env = { ...process.env, GNOSIS_ECHO_LANG: 'ja', GNOSIS_ECHO_USER_DATA: home };
    const cli = (...args) => spawnSync(process.execPath, [bin, ...args, '--project', dir], { env, encoding: 'utf8', timeout: 30_000 });
    cli('accept-terms', '--yes');
    const r = cli('run');
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /タスクの節があるので、ぜんぶ実行では流しません/);
    assert.match(r.stderr, /走らせられるものがありません/);
    // --json でも、飛ばしたテストと理由が分かる（終了コードは同じ 2）
    const j = cli('run', '--json');
    assert.equal(j.status, 2, j.stdout + j.stderr);
    const body = JSON.parse(j.stdout);
    assert.deepEqual(body.skipped.map((s) => s.id), ['task']);
    assert.match(body.skipped[0].reason, /--test か --tag で選ぶ/);
    assert.ok(body.error);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('--test・--tag・--skip-tasks 付きの --all なら、入れ子でタスクの節を持つテストも対象に残る', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-run-pick-task-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-run-pick-task-home-'));
  try {
    const p = new Project(dir);
    // ログインの保存が無い名前付きのアカウントにして、対象に残ったものはブラウザを開く前にログインの理由で止まるようにする
    p.writeConfig({ name: 'x', baseUrl: 'http://127.0.0.1:9', accounts: [{ id: 'member', label: '一般' }] });
    writeTestGraph(p, { id: 'inner', title: '中', purpose: 'x', features: ['F'], nodes: [{ id: 't1', as: 'member', task: { goal: '終わっている', persona: 'はじめての人', start: '/', confirms: 'F' } }] });
    writeTestGraph(p, { id: 'outer', title: '外', purpose: 'x', features: ['F'], tags: ['ux'], nodes: [{ id: 'a', as: 'member', use: 'inner' }] });
    const env = { ...process.env, GNOSIS_ECHO_LANG: 'ja', GNOSIS_ECHO_USER_DATA: home, GNOSIS_ECHO_SESSIONS_DIR: path.join(home, 'sessions') };
    const cli = (...args) => spawnSync(process.execPath, [bin, ...args, '--project', dir], { env, encoding: 'utf8', timeout: 30_000 });
    cli('accept-terms', '--yes');
    for (const args of [['--test', 'outer'], ['--tag', 'ux'], ['--all', '--skip-tasks']]) {
      const r = cli('run', ...args);
      const all = r.stdout + r.stderr;
      assert.match(all, /としてログインしていません/, all);
      assert.doesNotMatch(all, /ぜんぶ実行では流しません/, all);
    }
    assert.match(cli('run').stdout, /outer.*ぜんぶ実行では流しません/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});
