// テストのタグの付け外し（画面）: コメントを残して tags だけ書き換える・リンクをたどらない・候補の一覧。
// 形の決まり（normalizeTag / normalizeTags）と読むときの注意は test-graph.test.mjs（#623）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Project,
  TAG_MAX_COUNT,
  listTestGraphs,
  listTestTags,
  planTest,
  readTestGraph,
  rewriteSteps,
  setTestTags,
  tagRunLabel,
  writeTestGraph,
} from '../dist/index.js';

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-tags-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [] });
  return p;
}

const graph = (patch = {}) => ({
  id: 'open-top',
  title: 'トップを開ける',
  purpose: 'トップが開くこと',
  features: ['トップ'],
  nodes: [
    { id: 'a1', steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }], after: [] },
    { id: 'c1', after: ['a1'], check: { confirms: 'トップ', causedBy: 'a1', steps: [{ action: 'expectVisible', text: 'Top', describe: 'Top が出る' }] } },
  ],
  ...patch,
});

test('候補の一覧は整えたタグを数える（合わないものは数えない）', () => {
  const p = makeProject();
  fs.mkdirSync(path.join(p.root, 'tests'), { recursive: true });
  const y = `${fs.readFileSync(path.join(makeProjectWith(graph({ tags: ['smoke'] })).root, 'tests', 'open-top.yaml'), 'utf8')}`;
  fs.writeFileSync(path.join(p.root, 'tests', 'open-top.yaml'), y.replace('tags:\n  - smoke', 'tags: [Smoke, ログイン, smoke]'));
  const entries = listTestGraphs(p);
  assert.equal(entries[0].ok, true);
  const r = planTest(p, 'open-top');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.plan.tags, ['smoke']);
  assert.equal(r.warnings.filter((w) => w.includes('ログイン')).length, 1);
  assert.deepEqual(listTestTags(p), [{ tag: 'smoke', count: 1 }]);
});

function makeProjectWith(g) {
  const p = makeProject();
  writeTestGraph(p, g);
  return p;
}

test('既存タグの誤記は無関係な手の保存を妨げず、付け外しで新しい不正なタグは断る', () => {
  for (const yaml of ['[123, Smoke]', 'smoke', '[ログイン]', 'null']) {
    const p = makeProjectWith(graph());
    const file = path.join(p.root, 'tests', 'open-top.yaml');
    fs.appendFileSync(file, `\ntags: ${yaml}\n`);
    const original = readTestGraph(p, 'open-top').tags;
    rewriteSteps(p, (step) => step.action === 'goto', (step) => {
      step.path = '/updated';
      return true;
    });
    const saved = readTestGraph(p, 'open-top');
    assert.deepEqual(saved.tags, original, yaml);
    assert.equal(saved.nodes[0].steps[0].path, '/updated', yaml);
    const before = fs.readFileSync(file, 'utf8');
    assert.throws(() => setTestTags(p, saved.id, ['different tag']));
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  }
});

test('付け外しは tags の項だけ書き換え、手で書いたコメントと並びを残す', () => {
  const p = makeProject();
  fs.mkdirSync(path.join(p.root, 'tests'), { recursive: true });
  const file = path.join(p.root, 'tests', 'open-top.yaml');
  fs.writeFileSync(
    file,
    [
      '# 人が書いたコメント',
      'id: open-top',
      'title: トップを開ける',
      'purpose: トップが開くこと',
      'features: [トップ]',
      'nodes:',
      '  - id: a1',
      '    steps:',
      '      - { action: goto, path: /, describe: トップを開く }   # 手のコメント',
      '',
    ].join('\n'),
  );
  assert.deepEqual(setTestTags(p, 'open-top', ['Smoke', 'nightly', 'smoke']), ['smoke', 'nightly']);
  const after = fs.readFileSync(file, 'utf8');
  assert.ok(after.startsWith('# 人が書いたコメント\n'));
  assert.ok(after.includes('# 手のコメント'));
  assert.ok(after.includes('tags: [ smoke, nightly ]'), after);
  assert.deepEqual(readTestGraph(p, 'open-top').tags, ['smoke', 'nightly']);
  // 外すと項ごと消える
  assert.deepEqual(setTestTags(p, 'open-top', []), []);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('tags'));
  // 合わないタグは断り、ファイルは変えない
  assert.throws(() => setTestTags(p, 'open-top', ['ログイン']), /ログイン/);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('tags'));
  assert.throws(() => setTestTags(p, 'nope', ['smoke']));
});

test('タグの付け外しはファイルと親ディレクトリのリンクをたどらない', (t) => {
  const outside = makeProjectWith(graph({ tags: ['outside'] }));
  const target = path.join(outside.root, 'tests', 'open-top.yaml');
  const before = fs.readFileSync(target, 'utf8');
  for (const kind of ['file', 'directory']) {
    const p = makeProject();
    try {
      if (kind === 'file') {
        fs.mkdirSync(path.join(p.root, 'tests'));
        fs.symlinkSync(target, path.join(p.root, 'tests', 'open-top.yaml'), 'file');
      } else {
        fs.symlinkSync(path.dirname(target), path.join(p.root, 'tests'), process.platform === 'win32' ? 'junction' : 'dir');
      }
    } catch (e) {
      if (e.code === 'EPERM') { t.skip('symlinks require permission on this system'); return; }
      throw e;
    }
    assert.throws(() => setTestTags(p, 'open-top', ['changed']), /リンク/);
    assert.equal(fs.readFileSync(target, 'utf8'), before, kind);
  }
});

test('タグの保存でハードリンク先のデータを書き換えない', () => {
  const outside = makeProjectWith(graph({ tags: ['outside'] }));
  const target = path.join(outside.root, 'tests', 'open-top.yaml');
  const before = fs.readFileSync(target, 'utf8');
  const p = makeProject();
  fs.mkdirSync(path.join(p.root, 'tests'));
  fs.linkSync(target, path.join(p.root, 'tests', 'open-top.yaml'));
  assert.throws(() => setTestTags(p, 'open-top', ['changed']), /リンク/);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
});

test('記録の名前はタグを #付きで並べる（CLI の出力と同じ形）', () => {
  assert.equal(tagRunLabel(['smoke', 'nightly']), '#smoke #nightly');
  assert.equal(tagRunLabel([]), '');
});

test('手で上限を超えて書いたタグも、画面に出る（上限までの）タグから減らせば保存でき、上限を超える保存は断る', () => {
  const p = makeProjectWith(graph());
  const file = path.join(p.root, 'tests', 'open-top.yaml');
  const many = Array.from({ length: TAG_MAX_COUNT + 2 }, (_, i) => `t${i}`);
  fs.appendFileSync(file, `\ntags: [${many.join(', ')}]\n`);
  // 画面に出るのは整えた（上限までの）タグ
  const shown = planTest(p, 'open-top').plan.tags;
  assert.deepEqual(shown, many.slice(0, TAG_MAX_COUNT));
  assert.throws(() => setTestTags(p, 'open-top', many));
  assert.deepEqual(setTestTags(p, 'open-top', shown.slice(0, -1)), many.slice(0, TAG_MAX_COUNT - 1));
  assert.deepEqual(readTestGraph(p, 'open-top').tags, many.slice(0, TAG_MAX_COUNT - 1));
  assert.deepEqual(planTest(p, 'open-top').warnings, []);
});

test('タグの保存が途中で失敗しても元の本文が残り、一時ファイルも残らない', (t) => {
  const p = makeProjectWith(graph({ tags: ['smoke'] }));
  const dir = path.join(p.root, 'tests');
  const file = path.join(dir, 'open-top.yaml');
  const before = fs.readFileSync(file, 'utf8');
  // 一時ファイルに半分書いたところで落ちる
  const realWrite = fs.writeSync;
  t.mock.method(fs, 'writeSync', (fd, buf, offset, length, ...rest) => {
    realWrite(fd, buf, offset, Math.max(1, Math.floor(length / 2)), ...rest);
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });
  assert.throws(() => setTestTags(p, 'open-top', ['nightly']), /ENOSPC/);
  fs.writeSync.mock.restore();
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), ['open-top.yaml']);
  // 置き換え（rename）で落ちる
  t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
  });
  assert.throws(() => setTestTags(p, 'open-top', ['nightly']), /EIO/);
  fs.renameSync.mock.restore();
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), ['open-top.yaml']);
  // 落ちなければ書ける
  assert.deepEqual(setTestTags(p, 'open-top', ['nightly']), ['nightly']);
  assert.deepEqual(readTestGraph(p, 'open-top').tags, ['nightly']);
  assert.deepEqual(fs.readdirSync(dir), ['open-top.yaml']);
});

test('タグの保存は元のファイルの権限を保つ', { skip: process.platform === 'win32' }, () => {
  const p = makeProjectWith(graph());
  const file = path.join(p.root, 'tests', 'open-top.yaml');
  for (const mode of [0o640, 0o604]) {
    fs.chmodSync(file, mode);
    setTestTags(p, 'open-top', [`m${mode.toString(8)}`]);
    assert.equal(fs.statSync(file).mode & 0o777, mode);
  }
});
