// タスクの節 1 つだけのテストを足す（画面と会話の AI の共通の入口）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { Project, addTaskTest, planTest, readTestGraph, graphHasTask } from '../dist/index.js';

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-taskadd-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [] });
  return p;
}

test('目的と役柄だけで保存でき、始める画面はトップ・題は目的の頭になり、タスクの節として読める', () => {
  const p = makeProject();
  const r = addTaskTest(p, { goal: '  新しいメンバーを 1 人招待する ', persona: '初めて使う管理者' });
  assert.match(r.id, /^task-[0-9a-f]{6}$/);
  assert.equal(r.title, 'タスク: 新しいメンバーを 1 人招待する');
  const g = readTestGraph(p, r.id);
  assert.deepEqual(g.nodes.map((n) => n.task?.start), ['/']);
  assert.equal(g.nodes[0].task.goal, '新しいメンバーを 1 人招待する');
  assert.equal(planTest(p, r.id).problems.length, 0);
  assert.equal(graphHasTask(p, g), true);
});

test('始める画面・題・上限・タグを指定でき、長い目的の題は 40 字で切る', () => {
  const p = makeProject();
  const a = addTaskTest(p, { goal: 'x'.repeat(80), persona: '人', start: '/settings', title: '招待の使いやすさ', limits: { minutes: 5, actions: 30 }, tags: ['usability'] });
  const g = readTestGraph(p, a.id);
  assert.equal(a.title, '招待の使いやすさ');
  assert.deepEqual(g.nodes[0].task.limits, { minutes: 5, actions: 30 });
  assert.equal(g.nodes[0].task.start, '/settings');
  assert.deepEqual(g.tags, ['usability']);
  assert.equal(addTaskTest(p, { goal: 'x'.repeat(80), persona: '人' }).title.length, 'タスク: '.length + 40);
});

test('目的・役柄が空、上限が大きすぎる、タグが不正なら、書かずに理由を投げる', () => {
  const p = makeProject();
  assert.throws(() => addTaskTest(p, { goal: ' ', persona: '人' }), /目的/);
  assert.throws(() => addTaskTest(p, { goal: '目的', persona: '' }), /役柄/);
  assert.throws(() => addTaskTest(p, { goal: '目的', persona: '人', limits: { minutes: 999 } }), /上限/);
  assert.throws(() => addTaskTest(p, { goal: '目的', persona: '人', tags: ['!! bad'] }));
  assert.equal(fs.existsSync(`${p.root}/tests`) ? fs.readdirSync(`${p.root}/tests`).length : 0, 0);
});

test('何度足しても id は重ならない', () => {
  const p = makeProject();
  const ids = new Set(Array.from({ length: 8 }, () => addTaskTest(p, { goal: '同じ目的', persona: '同じ人' }).id));
  assert.equal(ids.size, 8);
});
