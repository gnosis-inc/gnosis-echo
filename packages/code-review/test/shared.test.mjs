import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordOf, readResult, saveResult } from '../src/results.mjs';
import { SHARED_REF, fetchShared, readShared, reviewRemote, shareResult, sharesResults } from '../src/shared.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';

const url = 'https://github.com/example/widget/pull/7';
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** 共有の remote（bare）と、そこを origin にした 2 台分の clone */
function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-shared-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'remote.git');
  git(dir, 'init', '-q', '--bare', remote);
  const clone = (name) => {
    const p = path.join(dir, name);
    git(dir, 'clone', '-q', remote, p);
    return p;
  };
  return { remote, one: clone('one'), two: clone('two') };
}

test('片方の PC が残した結果を、もう片方が fetch して読む。手元の置き場の結果より新しい方を出す', (t) => {
  const { one, two } = setup(t);
  assert.equal(fetchShared(two), false, 'まだ誰も書いていない');
  assert.deepEqual(readShared(two, url), []);
  shareResult(one, recordOf({ url, head: A, at: '2026-11-21T00:00:00.000Z', level: 2, decided: { mustFix: ['直す'] } }));
  assert.equal(readResult(two, url), null, 'fetch する前は見えない');
  assert.equal(fetchShared(two), true);
  assert.deepEqual(readResult(two, url, A).mustFix, ['直す']);
  assert.equal(readResult(two, url, A, { shared: false }), null, '手元の置き場には無い');
});

test('同じ変更の別の版・別の変更は積み、同じ版は上書き。押し負けたら取り直して積み直す', (t) => {
  const { one, two } = setup(t);
  shareResult(one, recordOf({ url, head: A, at: '2026-11-20T00:00:00.000Z', level: 3 }));
  // two は one の書き込みを知らないまま書く（push が押し負ける）
  shareResult(two, recordOf({ url, head: B, at: '2026-11-21T00:00:00.000Z', level: 1 }));
  shareResult(two, recordOf({ url: 'https://github.com/example/widget/pull/8', head: A, level: 0 }));
  fetchShared(one);
  assert.deepEqual(readShared(one, url).map((r) => r.risk), [1, 3], '両方の版が残る（新しい順）');
  shareResult(one, recordOf({ url, head: A, at: '2026-11-22T00:00:00.000Z', level: 0 }));
  fetchShared(two);
  assert.deepEqual(readShared(two, url, A).map((r) => r.risk), [0], '同じ版は上書き');
  assert.equal(readShared(two, 'https://github.com/example/widget/pull/8').length, 1);
  const before = git(one, 'rev-parse', SHARED_REF);
  shareResult(one, readShared(one, url, A)[0]);
  assert.equal(git(one, 'rev-parse', SHARED_REF), before, '同じ中身なら commit を足さない');
});

test('形の違う記録・場所と中身の食い違う記録は読まない。形の違うものは書かない', (t) => {
  const { one } = setup(t);
  assert.throws(() => shareResult(one, { url, head: A }), /形が正しくありません/);
  shareResult(one, recordOf({ url, head: A, level: 1 }));
  // 誰かが別の版の中身を A の場所に置いた・壊れた JSON を置いた
  const tmp = path.join(one, '.git', 'tmp-index');
  const env = { ...process.env, GIT_INDEX_FILE: tmp };
  const dir = git(one, 'ls-tree', '--name-only', SHARED_REF);
  const put = (name, text) => {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: one, input: text, encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${dir}/${name}`], { cwd: one, env });
  };
  execFileSync('git', ['read-tree', SHARED_REF], { cwd: one, env });
  put(`${A}.json`, JSON.stringify(recordOf({ url, head: B, level: 0 })));
  put(`${B}.json`, '{壊れた');
  const tree = execFileSync('git', ['write-tree'], { cwd: one, env, encoding: 'utf8' }).trim();
  const commit = execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit-tree', tree, '-m', 'x'], { cwd: one, encoding: 'utf8' }).trim();
  git(one, 'update-ref', SHARED_REF, commit);
  assert.deepEqual(readShared(one, url), []);
});

test('push の直前に他の PC が書いても（押し負け）、取り直して両方を残す', (t) => {
  const { one, two } = setup(t);
  shareResult(one, recordOf({ url, head: A, level: 3 }));
  let raced = false;
  const run = (cmd, args, opts) => {
    if (!raced && args.includes('push')) {
      raced = true;
      shareResult(one, recordOf({ url: 'https://github.com/example/widget/pull/9', head: A, level: 2 }));
    }
    return execFileSync(cmd, args, opts);
  };
  shareResult(two, recordOf({ url, head: B, level: 1 }), { run });
  assert.ok(raced);
  fetchShared(one);
  assert.deepEqual(readShared(one, url).map((r) => r.head).sort(), [A, B]);
  assert.equal(readShared(one, 'https://github.com/example/widget/pull/9').length, 1, '割り込んだ方も消えない');
});

test('同じ版なら、共有の結果より手元で回した結果を出す（時刻を新しく書かれても手元の必ず直すものを隠さない）', (t) => {
  const { one, two } = setup(t);
  saveResult(two, recordOf({ url, head: A, at: '2026-11-21T00:00:00.000Z', level: 3, decided: { mustFix: ['手元で見た件'] } }));
  shareResult(one, recordOf({ url, head: A, at: '2099-01-01T00:00:00.000Z', level: 0 }));
  shareResult(one, recordOf({ url, head: B, at: '2026-11-22T00:00:00.000Z', level: 1 }));
  fetchShared(two);
  assert.deepEqual(readResult(two, url, A).mustFix, ['手元で見た件']);
  assert.equal(readResult(two, url).head, B, '別の版は新しい方');
});

test('読み書きする remote は gitlab があればそれ（repositoryFor と同じ）。読んだものには別の PC の印が付き、書き直しても印は残さない', (t) => {
  const { remote, one } = setup(t);
  assert.equal(reviewRemote(one), 'origin');
  git(one, 'remote', 'rename', 'origin', 'gitlab');
  assert.equal(reviewRemote(one), 'gitlab');
  shareResult(one, recordOf({ url, head: A, level: 1 }));
  assert.equal(git(one, 'ls-remote', remote, SHARED_REF).length > 0, true, 'gitlab の名前の remote へ push した');
  const [read] = readShared(one, url);
  assert.equal(read.source, 'shared');
  shareResult(one, { ...read, at: '2026-11-23T00:00:00.000Z' });
  const blob = git(one, 'cat-file', 'blob', `${SHARED_REF}:${git(one, 'ls-tree', '--name-only', SHARED_REF)}/${A}.json`);
  assert.ok(!blob.includes('source'));
});

test('共有するかは作業フォルダの config.yaml の shareResults で決める（無い・false・壊れていれば共有しない）', (t) => {
  const { one } = setup(t);
  assert.equal(sharesResults(one), false, '設定が無い');
  mkdirSync(path.join(one, 'docs/review'), { recursive: true });
  const set = (text) => writeFileSync(path.join(one, 'docs/review/config.yaml'), text);
  set('requiredChecks: [result]\n');
  assert.equal(sharesResults(one), false);
  set('shareResults: true # 共有する\n');
  assert.equal(sharesResults(one), true);
  set('shareResults: [壊れた');
  assert.equal(sharesResults(one), false);
});

test('記録とスクショを 1 回の commit で置き、もう片方が読む。スクショは中身と名前が合うものだけ（#1271）', async (t) => {
  const { shareFiles, readFile, readShot } = await import('../src/shared.mjs');
  const { shotName } = await import('../src/screen.mjs');
  const { one, two } = setup(t);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 255]);
  const name = shotName(png);
  const before = git(one, 'rev-list', '--count', '--all');
  shareFiles(one, url, [{ name: `shots/${name}`, body: png }, { name: `${A}.screen.json`, body: '{"x":1}\n' }]);
  assert.equal(Number(git(one, 'rev-list', '--count', SHARED_REF)), 1, '1 回の commit');
  assert.ok(before);
  fetchShared(two);
  assert.equal(readFile(two, url, `${A}.screen.json`), '{"x":1}');
  assert.deepEqual(readShot(two, url, name), png, 'バイナリのまま読める');
  assert.equal(readShot(two, url, 'f'.repeat(32) + '.png'), null, '無いもの');
  assert.equal(readShot(two, url, '../x.png'), null, '形の違う名前');
  assert.throws(() => shareFiles(one, url, [{ name: `shots/${'0'.repeat(32)}.png`, body: png }]), /名前が正しくありません/, '中身と合わない名前では置かない');
  assert.throws(() => shareFiles(one, url, [{ name: '../x', body: 'x' }]), /名前が正しくありません/);
});
