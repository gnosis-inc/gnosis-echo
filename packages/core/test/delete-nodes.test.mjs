// ノードのまとめて削除のテスト。子だけ残る選び方は拒み、拒んだときは 1 件も消さない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { Project } from '../dist/index.js';

/** a ─ b ─ c と a ─ d、別のルート e。 */
function makeTree() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-delete-`));
  const a = p.createNode({ title: 'a', test: false });
  const b = p.createNode({ from: a.id, title: 'b', test: false });
  const c = p.createNode({ from: b.id, title: 'c', test: true });
  const d = p.createNode({ from: a.id, title: 'd', test: true });
  const e = p.createNode({ title: 'e', test: true });
  return { p, a: a.id, b: b.id, c: c.id, d: d.id, e: e.id };
}
const ids = (p) => p.listNodes().flatMap((x) => (x.ok ? [x.node.id] : [])).sort();

test('親と配下を一緒に選べば、順番に関係なく消せる', () => {
  const t = makeTree();
  t.p.deleteNodes([t.a, t.b, t.c, t.d]);
  assert.deepEqual(ids(t.p), [t.e]);
});

test('離れた葉同士もまとめて消せる', () => {
  const t = makeTree();
  t.p.deleteNodes([t.c, t.e]);
  assert.deepEqual(ids(t.p), [t.a, t.b, t.d].sort());
});

test('子が選ばれていない親を含むと拒み、何も消さない', () => {
  const t = makeTree();
  const before = ids(t.p);
  assert.throws(() => t.p.deleteNodes([t.e, t.a, t.b, t.c]), new RegExp(t.d));
  assert.deepEqual(ids(t.p), before);
});

test('無いノードを含むと拒み、何も消さない', () => {
  const t = makeTree();
  const before = ids(t.p);
  assert.throws(() => t.p.deleteNodes([t.e, 'n-9999']), /n-9999/);
  assert.deepEqual(ids(t.p), before);
});
