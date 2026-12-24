// プロジェクトのファイル（files/ と受け取ったファイル）: 取り込み・使っているところ・名前を変えたときの参照の書き換え。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Project,
  fileIn,
  fileNameProblem,
  fileUses,
  importFileInto,
  listFilesIn,
  readScreen,
  readTestGraph,
  renameProjectFile,
  writeScreen,
  writeTestGraph,
} from '../dist/index.js';

const upload = (file) => ({ action: 'upload', file, describe: `${file} を選ぶ` });
const expect = { action: 'expectVisible', text: '済み', describe: '済みと出ている' };

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-files-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [{ id: 'admin', label: '管理者' }] });
  fs.mkdirSync(p.filesDir, { recursive: true });
  fs.writeFileSync(path.join(p.filesDir, 'sales.csv'), 'a,b\n1,2\n');
  writeScreen(p, {
    id: 's-top',
    title: 'トップ',
    path: '/',
    start: true,
    hands: [{ id: 'h-import', kind: 'op', title: '売上を取り込む', steps: [upload('sales.csv')] }],
  });
  writeTestGraph(p, {
    id: 't-import',
    title: '売上の取り込み',
    purpose: '取り込んだ売上が出る',
    features: ['取り込み'],
    nodes: [
      { id: 'a', steps: [upload('sales.csv'), upload('other.csv')] },
      { id: 'b', after: ['a'], check: { confirms: '取り込み', steps: [expect] } },
    ],
  });
  return p;
}

const tmpFile = (name, body) => {
  const f = path.join(fs.mkdtempSync(`${os.tmpdir()}/echo-src-`), name);
  fs.writeFileSync(f, body);
  return f;
};

test('取り込み: 中身が同じなら写さずに既にあるものを返し、名前だけ同じなら番号を付ける', () => {
  const p = makeProject();
  assert.equal(importFileInto(p.filesDir, tmpFile('copy-of-sales.csv', 'a,b\n1,2\n')), 'sales.csv');
  assert.equal(importFileInto(p.filesDir, tmpFile('sales.csv', 'a,b\n3,4\n')), 'sales-2.csv');
  assert.equal(importFileInto(p.filesDir, tmpFile('sales.csv', 'x\n')), 'sales-3.csv');
  assert.deepEqual(
    listFilesIn(p.filesDir).map((f) => f.rel),
    ['sales-2.csv', 'sales-3.csv', 'sales.csv'],
  );
});

test('使っているところ: テスト・遷移図の手を集める', () => {
  const p = makeProject();
  const uses = fileUses(p);
  assert.deepEqual(
    uses.get('sales.csv').map((u) => `${u.kind}:${u.id}`).sort(),
    ['hand:h-import', 'test:t-import'],
  );
  assert.deepEqual(uses.get('other.csv').map((u) => u.id), ['t-import']);
});

test('名前を変えると、テストと遷移図の upload の手も新しい名前になる', () => {
  const p = makeProject();
  assert.equal(renameProjectFile(p, 'sales.csv', '売上.csv'), '売上.csv');
  assert.ok(fs.existsSync(path.join(p.filesDir, '売上.csv')));
  assert.ok(!fs.existsSync(path.join(p.filesDir, 'sales.csv')));
  assert.equal(readScreen(p, 's-top').hands[0].steps[0].file, '売上.csv');
  const steps = readTestGraph(p, 't-import').nodes[0].steps;
  assert.deepEqual(steps.map((s) => s.file), ['売上.csv', 'other.csv']);
});

test('名前を変える: 重なる名前・区切りを含む名前は拒む', () => {
  const p = makeProject();
  fs.writeFileSync(path.join(p.filesDir, 'b.csv'), 'b');
  assert.throws(() => renameProjectFile(p, 'sales.csv', 'b.csv'), /同じ名前/);
  assert.throws(() => renameProjectFile(p, 'sales.csv', '../x.csv'), /使えません/);
  assert.ok(fileNameProblem('.hidden'));
  assert.equal(fileNameProblem('売上 2026.csv'), null);
});

test('置き場の外は指させない', () => {
  const p = makeProject();
  assert.equal(fileIn(p.filesDir, '../project.yaml'), null);
  assert.ok(fileIn(p.filesDir, 'sales.csv'));
});

test('受け取ったファイルの置き場（_local/downloads）や _local がリンクなら、リンクの先に置かない', async () => {
  const { receivedPath, projectLocalDir } = await import('../dist/index.js');
  const outside = fs.mkdtempSync(`${os.tmpdir()}/echo-outside-`);
  const p = makeProject();
  fs.mkdirSync(path.join(p.root, '_local'));
  fs.symlinkSync(outside, path.join(p.root, '_local', 'downloads'));
  assert.throws(() => receivedPath(p, 'a.txt'), /リンク/);
  const q = makeProject();
  fs.symlinkSync(outside, path.join(q.root, '_local'));
  assert.throws(() => receivedPath(q, 'a.txt'), /リンク/);
  assert.throws(() => projectLocalDir(q.root, '', { noLinks: true }), /リンク/);
  // リンクの無いところはこれまでどおり
  const r = makeProject();
  assert.equal(path.dirname(receivedPath(r, 'a.txt')), path.join(r.root, '_local', 'downloads'));
  assert.deepEqual(fs.readdirSync(outside), []);
});
