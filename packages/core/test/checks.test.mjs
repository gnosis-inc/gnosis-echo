// テストを表の列に読み替える（tests/ から作る。別の置き場は無い）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, checkItemOf, listChecks, listTestGraphs, sortChecks, writeTestGraph } from '../dist/index.js';

function project() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-checks-`));
  p.writeConfig({ name: 'demo', baseUrl: 'http://127.0.0.1:1', accounts: [{ id: 'admin', label: '管理者' }, { id: 'member', label: 'メンバー' }] });
  return p;
}
const goto = { action: 'goto', path: '/', describe: 'トップを開く' };

test('行はテスト全部（番号・新機能つき）、どれも自分を流す行。番号があるか表から取り込んだものに「表にある」の印', () => {
  const p = project();
  writeTestGraph(p, { id: 't0002', title: '複数メンバーのロールを一度に変えられる', purpose: 'x', features: ['管理者画面 > メンバー管理'], nodes: [{ id: 'n1', steps: [{ action: 'goto', path: '/', describe: '開く' }] }], number: 2, tags: ['new'] });
  writeTestGraph(p, { id: 'th1a2b3c4d', title: '番号の無い表の行', purpose: 'x', features: ['監視'], nodes: [{ id: 'n1', steps: [{ action: 'goto', path: '/', describe: '開く' }] }], origin: { by: 'import', at: 't' } });
  writeTestGraph(p, { id: 't0010', title: '一覧を開ける', purpose: 'x', features: ['一覧', '共通'], number: '10', nodes: [{ id: 'n1', as: 'admin', steps: [goto] }, { id: 'n2', as: 'member', after: ['n1'], steps: [goto] }, { id: 'n3', as: 'admin', after: ['n2'], steps: [goto] }] });
  writeTestGraph(p, { id: 'login-ok', title: 'ログインできる', purpose: 'x', features: ['ログイン'], nodes: [{ id: 'n1', steps: [goto] }] });
  fs.writeFileSync(path.join(p.root, 'tests', 'broken.yaml'), 'id: [', 'utf8');

  const entries = listChecks(p);
  const items = entries.flatMap((e) => (e.ok ? [e.item] : []));
  const broken = entries.filter((e) => !e.ok);
  assert.deepEqual(broken.map((e) => e.file), ['broken.yaml']);
  assert.ok(!broken[0].error.includes(p.root), '理由に手元のパスを入れない');
  assert.deepEqual(items.map((i) => i.id).sort(), ['login-ok', 't0002', 't0010', 'th1a2b3c4d'], '番号の無い自動テストも行');
  assert.deepEqual(items.find((i) => i.id === 't0002'), {
    id: 't0002', number: '2', feature: '管理者画面 > メンバー管理', as: [], content: '複数メンバーのロールを一度に変えられる', newFeature: true, screens: [], tests: ['t0002'],
  });
  assert.deepEqual(items.find((i) => i.id === 't0010'), {
    id: 't0010', number: '10', feature: '一覧 / 共通', as: ['admin', 'member'], content: '一覧を開ける', newFeature: false, screens: [], tests: ['t0010'],
  });
  assert.deepEqual(items.find((i) => i.id === 'login-ok'), {
    id: 'login-ok', number: '', feature: 'ログイン', as: [], content: 'ログインできる', newFeature: false, screens: [], tests: ['login-ok'],
  });
  assert.equal(checkItemOf({ id: 'x', title: 't', purpose: 'p', features: ['f'], nodes: [{ id: 'n1', steps: [{ action: 'goto', path: '/', describe: '開く' }] }], number: 3 }).number, '3', '数の番号も文字にそろえる（CLI の番号指定と一致する）');
});

test('同じ id を名乗るファイルが 2 つあれば、どちらも行にせず壊れた件として出す', () => {
  const p = project();
  writeTestGraph(p, { id: 't0001', title: 'a', purpose: 'x', features: ['f'], nodes: [{ id: 'n1', steps: [{ action: 'goto', path: '/', describe: '開く' }] }], number: 1 });
  fs.copyFileSync(path.join(p.root, 'tests', 't0001.yaml'), path.join(p.root, 'tests', 'copy.yaml'));
  const entries = listChecks(p);
  assert.deepEqual(entries.map((e) => e.ok), [false, false]);
  assert.match(entries[0].error, /t0001 が複数のファイルにあります（copy\.yaml, t0001\.yaml）/);
});

test('tests/ のリンク・特殊なファイル・大きすぎるファイルは読まず、壊れた件として返す（画面を落とさない）', () => {
  const p = project();
  writeTestGraph(p, { id: 't0001', title: 'a', purpose: 'x', features: ['f'], nodes: [{ id: 'n1', steps: [{ action: 'goto', path: '/', describe: '開く' }] }], number: 1 });
  const outside = path.join(fs.mkdtempSync(`${os.tmpdir()}/echo-outside-`), 'secret.yaml');
  fs.writeFileSync(outside, 'id: t0009\ntitle: 外\npurpose: x\nfeatures: [f]\nnodes:\n  - {id: n1, steps: [{action: goto, path: /, describe: x}]}\nnumber: 9\n', 'utf8');
  fs.symlinkSync(outside, path.join(p.root, 'tests', 'link.yaml'));
  // 中身は正しいテスト（guard 無しなら読める）が、1 MB を超える
  fs.writeFileSync(path.join(p.root, 'tests', 'big.yaml'), `id: t0008\ntitle: 大きい\npurpose: x\nfeatures: [f]\nnodes:\n  - {id: n1, steps: [{action: goto, path: /, describe: x}]}\nnumber: 8\n# ${'x'.repeat(1024 * 1024 + 10)}\n`, 'utf8');
  const entries = listTestGraphs(p, { guard: true });
  assert.deepEqual(entries.map((e) => [e.ok, e.ok ? e.graph.id : e.file]), [[false, 'big.yaml'], [false, 'link.yaml'], [true, 't0001']]);
  // 守りはこの読み取りだけ。実行やテストの一覧が読む範囲（guard 無し）はこれまでどおり
  assert.deepEqual(listTestGraphs(p).map((e) => [e.ok, e.ok ? e.graph.id : e.file]), [[true, 't0008'], [true, 't0009'], [true, 't0001']]);
  assert.match(entries[1].error, /リンクや特殊なファイル/);
  assert.match(entries[0].error, /KB は大きすぎます/);
  assert.equal(listChecks(p).filter((e) => e.ok).length, 1, '外のファイルは行にならない');
});

test('as は節の as と、use で呼ぶテストの as（守りを通して読めたものだけ。参照先を読み直さないので、特殊なファイルを指していても止まらない）', async () => {
  const p = project();
  writeTestGraph(p, { id: 'as-admin', title: '管理者で開く', purpose: 'x', features: ['f'], nodes: [{ id: 'n1', as: 'admin', steps: [goto] }] });
  writeTestGraph(p, { id: 't0020', title: '管理者の画面が出る', purpose: 'x', features: ['f'], number: 20, nodes: [{ id: 'n1', use: 'as-admin' }, { id: 'n2', after: ['n1'], in: 'common', steps: [{ action: 'goto', path: 'https://mail.example.test/', describe: 'メールを開く' }] }] });
  // 参照先が FIFO でも行は組める（一覧の守りが弾き、読み直さない）
  writeTestGraph(p, { id: 't0021', title: '壊れた参照', purpose: 'x', features: ['f'], number: 21, nodes: [{ id: 'n1', use: 'blocked' }] });
  if (process.platform !== 'win32') {
    const { execFileSync } = await import('node:child_process');
    execFileSync('mkfifo', [path.join(p.root, 'tests', 'blocked.yaml')]);
  }
  const entries = listChecks(p);
  const row = entries.find((e) => e.ok && e.item.id === 't0020');
  assert.deepEqual(row.item.as, ['admin']);
  assert.deepEqual(entries.find((e) => e.ok && e.item.id === 't0021').item.as, []);
  if (process.platform !== 'win32') assert.ok(entries.some((e) => !e.ok && e.file === 'blocked.yaml'));
  assert.deepEqual(checkItemOf({ id: 'x', title: 't', purpose: 'p', features: ['f'], nodes: [{ id: 'n1', as: 'member', after: [], steps: [goto] }] }).as, ['member'], 'project が無ければ節の as');
});

test('並びは番号の自然順、番号の無いテストは後ろに id 順', () => {
  const sorted = sortChecks([{ id: 'b', number: '' }, { id: 't0010', number: '10' }, { id: 'a', number: '' }, { id: 't3-1', number: '3-1' }, { id: 't0002', number: '2' }]);
  assert.deepEqual(sorted.map((x) => x.id), ['t0002', 't3-1', 't0010', 'a', 'b']);
});

test('tests/ が無ければ行は無い', () => {
  assert.deepEqual(listChecks(project()), []);
});
