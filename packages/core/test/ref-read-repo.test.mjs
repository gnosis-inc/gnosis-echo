// 自動の参照（プロジェクトを含む git リポジトリ）のテスト。実際に git リポジトリとプロジェクトを作る。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Project, REPO_REF_ID, listReferences, searchReferences, showReference } from '../dist/index.js';

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-repo-'));
  execFileSync('git', ['init', '-q', root]);
  fs.mkdirSync(path.join(root, 'apps/web/components'), { recursive: true });
  fs.writeFileSync(path.join(root, 'apps/web/components/Header.tsx'), 'export const Gear = () => <button data-testid="chat-settings-button"><Settings /></button>;\n');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=xyz-gear\n');
  const proj = path.join(root, 'echo-test/app');
  fs.mkdirSync(path.join(proj, 'cases'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'project.yaml'), 'name: app\nbaseUrl: https://example.test/\n');
  fs.writeFileSync(path.join(proj, 'cases/n-0001.yaml'), 'id: n-0001\ntitle: gear test\ntest: true\nsteps: []\n');
  return { root, proj };
}

test('git リポジトリの中のプロジェクトには、リポジトリが自動の参照として付く', () => {
  const { root, proj } = makeRepo();
  const project = new Project(proj);
  const refs = listReferences(project);
  const repo = refs.find((r) => r.ref.id === REPO_REF_ID);
  assert.ok(repo);
  assert.equal(repo.implicit, true);
  assert.equal(repo.available, true);
  assert.equal(fs.realpathSync.native(repo.resolved), fs.realpathSync.native(root));
  // 検索はソースに届き、echo のフォルダと .env には届かない
  const r = searchReferences(project, 'gear');
  assert.ok(r.matches.some((m) => m.file === 'apps/web/components/Header.tsx'));
  assert.ok(!r.matches.some((m) => m.file.startsWith('echo-test')));
  assert.ok(!r.matches.some((m) => m.file === '.env'));
  // 読み出しも同じ約束
  const shown = showReference(project, REPO_REF_ID, 'apps/web/components/Header.tsx');
  assert.equal(shown.kind, 'file');
  assert.throws(() => showReference(project, REPO_REF_ID, 'echo-test/app/cases/n-0001.yaml'), /参照しません/);
  assert.throws(() => showReference(project, REPO_REF_ID, '.env'), /\.env/);
  const dir = showReference(project, REPO_REF_ID, 'echo-test');
  assert.equal(dir.kind, 'dir');
  assert.ok(!dir.entries.some((e) => e.name === 'app'), '一覧にも echo のプロジェクトフォルダは出さない');
});

test('git 管理外のプロジェクトには自動の参照が付かない。宣言で repo を使えば宣言が勝つ', () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-plain-'));
  fs.mkdirSync(path.join(proj, 'cases'));
  fs.writeFileSync(path.join(proj, 'project.yaml'), 'name: plain\nbaseUrl: https://example.test/\n');
  // os.tmpdir 自体が git 管理下でない前提（CI/手元とも通常そう）
  assert.ok(!listReferences(new Project(proj)).some((r) => r.ref.id === REPO_REF_ID));

  const { proj: inRepo } = makeRepo();
  fs.writeFileSync(path.join(inRepo, 'project.yaml'), 'name: app\nbaseUrl: https://example.test/\nreferences:\n  - id: repo\n    path: ../../apps\n    note: 宣言した方\n');
  const refs = listReferences(new Project(inRepo));
  const repos = refs.filter((r) => r.ref.id === REPO_REF_ID);
  assert.equal(repos.length, 1);
  assert.equal(repos[0].implicit, undefined);
  assert.equal(repos[0].ref.note, '宣言した方');
});
