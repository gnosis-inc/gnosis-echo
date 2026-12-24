// 名札（files/*.dvc）: 本体を置き場へ写して名札を書く・名札から本体を取る・中身が違えば置かない・files/ の外を指させない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { execFileSync } from 'node:child_process';
import { Project, fileOrTagIn, fileStoreOf, listFileTags, listFilesIn, pullFiles, readFileTag, renameProjectFile, setLocalFileStore, storeObject, trackFile, untrackFile, writeTestGraph, readTestGraph } from '../dist/index.js';

const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
// この PC の置き場の設定はアプリの保存領域に置くので、テストでは使い捨ての場所に向ける
process.env.GNOSIS_ECHO_USER_DATA = fs.mkdtempSync(`${os.tmpdir()}/echo-userdata-`);

function setup() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-tags-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599' });
  fs.mkdirSync(path.join(p.filesDir, 'big'), { recursive: true });
  const store = fs.mkdtempSync(`${os.tmpdir()}/echo-store-`);
  setLocalFileStore(p, store);
  return { p, store };
}

test('track: 本体を置き場へ写し、DVC と同じ形の名札を書き、本体を git から外す', async () => {
  const { p, store } = setup();
  const body = Buffer.alloc(1024 * 64, 7);
  fs.writeFileSync(path.join(p.filesDir, 'big', 'movie.mp4'), body);
  const tag = await trackFile(p, 'big/movie.mp4');
  assert.deepEqual(tag, { rel: 'big/movie.mp4', md5: md5(body), size: body.length, store });
  assert.deepEqual(fs.readFileSync(storeObject(store, tag.md5)), body);
  assert.ok(storeObject(store, tag.md5).endsWith(path.join('files', 'md5', tag.md5.slice(0, 2), tag.md5.slice(2))));
  const raw = YAML.parse(fs.readFileSync(path.join(p.filesDir, 'big', 'movie.mp4.dvc'), 'utf8'));
  assert.deepEqual(raw, { outs: [{ md5: tag.md5, size: body.length, hash: 'md5', path: 'movie.mp4' }] });
  assert.equal(fs.readFileSync(path.join(p.filesDir, 'big', '.gitignore'), 'utf8'), '/movie.mp4\n');
  // 2 回目でも .gitignore に重ねて書かない。一覧に名札は出ない
  await trackFile(p, 'big/movie.mp4');
  assert.equal(fs.readFileSync(path.join(p.filesDir, 'big', '.gitignore'), 'utf8'), '/movie.mp4\n');
  assert.deepEqual(listFilesIn(p.filesDir, { hideTags: true }).map((f) => f.rel), ['big/movie.mp4']);
  // 受け取ったファイルの一覧などでは .dvc も並ぶ
  assert.deepEqual(listFilesIn(p.filesDir).map((f) => f.rel), ['big/movie.mp4', 'big/movie.mp4.dvc']);
  assert.deepEqual(listFileTags(p.filesDir), [{ rel: tag.rel, md5: tag.md5, size: tag.size }]);
});

test('pull: 名札だけのファイルを置き場から取る。あるものは取らない', async () => {
  const { p } = setup();
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'x,y\n1,2\n');
  await trackFile(p, 'a.csv');
  fs.rmSync(path.join(p.filesDir, 'a.csv'));
  assert.equal(fileOrTagIn(p.filesDir, 'a.csv'), true);
  assert.deepEqual(await pullFiles(p), { pulled: ['a.csv'], failed: [] });
  assert.equal(fs.readFileSync(path.join(p.filesDir, 'a.csv'), 'utf8'), 'x,y\n1,2\n');
  assert.deepEqual(await pullFiles(p), { pulled: [], failed: [] });
});

test('pull: 置き場の中身が名札と違えば置かない・無ければ理由を返す', async () => {
  const { p, store } = setup();
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'right');
  const tag = await trackFile(p, 'a.csv');
  fs.rmSync(path.join(p.filesDir, 'a.csv'));
  fs.writeFileSync(storeObject(store, tag.md5), 'wrong');
  const r = await pullFiles(p);
  assert.deepEqual(r.pulled, []);
  assert.equal(r.failed[0].rel, 'a.csv');
  assert.equal(fs.existsSync(path.join(p.filesDir, 'a.csv')), false);
  assert.deepEqual(fs.readdirSync(p.filesDir).filter((f) => f.includes('.pull')), []);
  fs.rmSync(storeObject(store, tag.md5));
  assert.equal((await pullFiles(p)).failed.length, 1);
});

test('置き場が決まっていなければ、取るものがあるときだけ失敗を返す', async () => {
  const { p } = setup();
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'x');
  await trackFile(p, 'a.csv');
  setLocalFileStore(p, null);
  assert.equal(fileStoreOf(p), null);
  assert.deepEqual(await pullFiles(p), { pulled: [], failed: [] });
  fs.rmSync(path.join(p.filesDir, 'a.csv'));
  assert.equal((await pullFiles(p)).failed.length, 1);
  await assert.rejects(trackFile(p, 'a.csv'));
});

test('project.yaml の fileStore を使い、この PC の設定が先に効く', () => {
  const { p, store } = setup();
  setLocalFileStore(p, null);
  p.writeConfig({ ...p.readProjectConfig(), fileStore: '~/echo-files' });
  assert.equal(fileStoreOf(p), path.join(os.homedir(), 'echo-files'));
  setLocalFileStore(p, store);
  assert.equal(fileStoreOf(p), store);
  assert.throws(() => setLocalFileStore(p, 'relative/dir'));
  assert.equal(fileStoreOf(p), store);
});

test('名札は files/ の外・別の名前・形の違うハッシュを指せない', () => {
  const { p } = setup();
  const write = (rel, out) => fs.writeFileSync(path.join(p.filesDir, `${rel}.dvc`), YAML.stringify({ outs: [out] }));
  write('a.csv', { md5: '../../etc/passwd'.padEnd(32, 'x'), size: 1, path: 'a.csv' });
  write('b.csv', { md5: md5('b'), size: 1, path: '../b.csv' });
  write('c.csv', { md5: md5('c'), size: 1, path: 'c.csv' });
  assert.equal(readFileTag(p.filesDir, 'a.csv'), null);
  assert.equal(readFileTag(p.filesDir, 'b.csv'), null);
  assert.equal(readFileTag(p.filesDir, '../c.csv'), null);
  assert.deepEqual(listFileTags(p.filesDir).map((t) => t.rel), ['c.csv']);
});

test('pull: 人が差し替えた本体は上書きしない。echo が置いた古い版は、名札が新しくなったら取り直す', async () => {
  const { p } = setup();
  const file = path.join(p.filesDir, 'a.csv');
  fs.writeFileSync(file, 'v1');
  await trackFile(p, 'a.csv');
  // 人が差し替えた（大きさも中身も違う）→ 上書きせずに理由を返す
  fs.writeFileSync(file, 'edited by hand');
  const r = await pullFiles(p);
  assert.equal(r.failed.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'edited by hand');
  // 同じ大きさで中身だけ違っても上書きしない
  fs.writeFileSync(file, 'v9');
  assert.equal((await pullFiles(p)).failed.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'v9');
  // 名札が新しい版（v2）になり、手元は echo が置いた v1 のまま → 取り直す
  fs.writeFileSync(file, 'v2');
  await trackFile(p, 'a.csv');
  const tagV2 = fs.readFileSync(`${file}.dvc`, 'utf8');
  fs.writeFileSync(file, 'v1');
  await trackFile(p, 'a.csv');
  fs.writeFileSync(`${file}.dvc`, tagV2);
  assert.deepEqual(await pullFiles(p), { pulled: ['a.csv'], failed: [] });
  assert.equal(fs.readFileSync(file, 'utf8'), 'v2');
});

test('名前を変えると名札・本体・.gitignore・テストの参照が一緒に動く。名札を外すと本体も消える', async () => {
  const { p } = setup();
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'x');
  await trackFile(p, 'a.csv');
  const upload = { action: 'upload', file: 'a.csv', selector: '#f', describe: 'a.csv を選ぶ' };
  writeTestGraph(p, { id: 't', title: 't', purpose: 'p', features: ['f'], nodes: [{ id: 'n', after: [], steps: [upload] }] });
  assert.equal(renameProjectFile(p, 'a.csv', 'b.csv'), 'b.csv');
  assert.equal(fs.existsSync(path.join(p.filesDir, 'a.csv.dvc')), false);
  assert.equal(readFileTag(p.filesDir, 'b.csv').md5, md5('x'));
  assert.equal(fs.readFileSync(path.join(p.filesDir, 'b.csv'), 'utf8'), 'x');
  assert.equal(fs.readFileSync(path.join(p.filesDir, '.gitignore'), 'utf8').trim(), '/b.csv');
  assert.equal(readTestGraph(p, 't').nodes[0].steps[0].file, 'b.csv');
  // 本体が手元に無くても、名札だけで名前を変えられる
  fs.rmSync(path.join(p.filesDir, 'b.csv'));
  assert.equal(renameProjectFile(p, 'b.csv', 'c.csv'), 'c.csv');
  assert.ok(readFileTag(p.filesDir, 'c.csv'));
  await untrackFile(p, 'c.csv');
  assert.deepEqual(fs.readdirSync(p.filesDir).filter((f) => !f.startsWith('.')), ['big']);
});

test('名札として読めない .dvc はふつうのファイルとして並ぶ。.gitignore がリンクなら触らない', async () => {
  const { p } = setup();
  fs.writeFileSync(path.join(p.filesDir, 'plain.dvc'), 'not a tag');
  assert.deepEqual(listFilesIn(p.filesDir, { hideTags: true }).map((f) => f.rel), ['plain.dvc']);
  const outside = path.join(fs.mkdtempSync(`${os.tmpdir()}/echo-outside-`), 'target');
  fs.writeFileSync(outside, 'keep\n');
  fs.symlinkSync(outside, path.join(p.filesDir, '.gitignore'));
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'x');
  await trackFile(p, 'a.csv');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep\n');
});

test('名前を変えても、手直しした本体は手直ししたままと分かる（取り直しで上書きしない）', async () => {
  const { p } = setup();
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'v1');
  await trackFile(p, 'a.csv');
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'hand');
  renameProjectFile(p, 'a.csv', 'b.csv');
  assert.equal((await pullFiles(p)).failed.length, 1);
  assert.equal(fs.readFileSync(path.join(p.filesDir, 'b.csv'), 'utf8'), 'hand');
});

test('track: 本体がリンク・files/ の外なら写さない。写す先は project.yaml ではなくこの PC で決めた置き場だけ', async () => {
  const { p, store } = setup();
  const secret = path.join(fs.mkdtempSync(`${os.tmpdir()}/echo-secret-`), 'id_rsa');
  fs.writeFileSync(secret, 'secret');
  fs.symlinkSync(secret, path.join(p.filesDir, 'sample.csv'));
  await assert.rejects(trackFile(p, 'sample.csv'));
  fs.symlinkSync(path.dirname(secret), path.join(p.filesDir, 'linked'));
  await assert.rejects(trackFile(p, 'linked/id_rsa'));
  assert.deepEqual(fs.readdirSync(store), []);
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'x');
  setLocalFileStore(p, null);
  p.writeConfig({ ...p.readProjectConfig(), fileStore: store });
  await assert.rejects(trackFile(p, 'a.csv'), /この PC で決めて|on this PC/);
  assert.deepEqual(fs.readdirSync(store), []);
});

test('既にある .dvc（名札として読めないもの）を track・名前の変更で上書きしない', async () => {
  const { p } = setup();
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'x');
  fs.writeFileSync(path.join(p.filesDir, 'a.csv.dvc'), 'my own dvc');
  await assert.rejects(trackFile(p, 'a.csv'));
  fs.writeFileSync(path.join(p.filesDir, 'b.csv'), 'y');
  await trackFile(p, 'b.csv');
  assert.throws(() => renameProjectFile(p, 'b.csv', 'a.csv'));
  assert.equal(fs.readFileSync(path.join(p.filesDir, 'a.csv.dvc'), 'utf8'), 'my own dvc');
  assert.equal(fs.readFileSync(path.join(p.filesDir, 'b.csv'), 'utf8'), 'y');
});

test('リンクにした覚えのファイルの先・リンクにした files/ の中身には書かない', async () => {
  const { p, store } = setup();
  const victim = path.join(fs.mkdtempSync(`${os.tmpdir()}/echo-victim-`), 'project.yaml');
  fs.writeFileSync(victim, 'name: other\n');
  fs.mkdirSync(path.join(p.root, '_local'), { recursive: true });
  fs.symlinkSync(victim, path.join(p.root, '_local', 'file-tags.json'));
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'x');
  await trackFile(p, 'a.csv');
  assert.equal(fs.readFileSync(victim, 'utf8'), 'name: other\n');
  // files/ そのものが外のフォルダへのリンク
  const outside = fs.mkdtempSync(`${os.tmpdir()}/echo-outside-files-`);
  fs.writeFileSync(path.join(outside, 'id_rsa'), 'secret');
  fs.rmSync(p.filesDir, { recursive: true });
  fs.symlinkSync(outside, p.filesDir);
  await assert.rejects(trackFile(p, 'id_rsa'));
  assert.deepEqual(fs.readdirSync(store).filter((f) => f !== 'files'), []);
  assert.equal(fs.existsSync(storeObject(store, md5('secret'))), false);
});

test('.gitignore では名前の型の文字を打ち消す', async () => {
  const { p } = setup();
  // * ? は Windows のファイル名に使えないので、[ ] と先頭の ! で確かめる
  fs.writeFileSync(path.join(p.filesDir, 'sample[1].csv'), 'x');
  fs.writeFileSync(path.join(p.filesDir, '!a.csv'), 'y');
  await trackFile(p, 'sample[1].csv');
  await trackFile(p, '!a.csv');
  assert.equal(fs.readFileSync(path.join(p.filesDir, '.gitignore'), 'utf8'), '/sample\\[1\\].csv\n/\\!a.csv\n');
});

test('git に入っている本体は名札にしない・名札だけのファイルと同じ名前に変えない', async () => {
  const { p } = setup();
  execFileSync('git', ['init', '-q', p.root]);
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'x');
  execFileSync('git', ['-C', p.root, 'add', 'files/a.csv']);
  await assert.rejects(trackFile(p, 'a.csv'), /git rm --cached/);
  fs.writeFileSync(path.join(p.filesDir, 'b.csv'), 'y');
  await trackFile(p, 'b.csv');
  fs.rmSync(path.join(p.filesDir, 'b.csv'));
  assert.throws(() => renameProjectFile(p, 'a.csv', 'b.csv'));
  // 名札として読めない .dvc（ふつうのファイル）とは重ならない
  fs.writeFileSync(path.join(p.filesDir, 'c.csv.dvc'), 'plain');
  execFileSync('git', ['-C', p.root, 'rm', '-q', '--cached', 'files/a.csv']);
  assert.equal(renameProjectFile(p, 'a.csv', 'c.csv'), 'c.csv');
  assert.equal(fs.readFileSync(path.join(p.filesDir, 'c.csv.dvc'), 'utf8'), 'plain');
});

test('覚えは worktree（files/ の場所）ごとに分ける', async () => {
  const { p, store } = setup();
  fs.writeFileSync(path.join(p.filesDir, 'a.csv'), 'v1');
  await trackFile(p, 'a.csv');
  const seen = JSON.parse(fs.readFileSync(path.join(p.root, '_local', 'file-tags.json'), 'utf8'));
  assert.deepEqual(Object.keys(seen), [`${path.resolve(p.filesDir)}\na.csv`]);
  assert.ok(store);
});
