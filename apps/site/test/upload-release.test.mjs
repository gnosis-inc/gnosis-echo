// 配布スクリプトを別プロセスで実行し、R2・aws の代わりを使って公開と復旧を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('../scripts/upload-release.mjs', import.meta.url));
const version = JSON.parse(readFileSync(new URL('../../desktop/package.json', import.meta.url))).version;
const hash = (text) => createHash('sha512').update(text).digest('base64');
const feeds = ['latest-mac.yml', 'latest.yml'];
const artifacts = [`echo-${version}.dmg`, `echo Setup ${version}.exe`];
// Linux の CLI（更新フィードに載らない。版入りのファイルとして一緒に置く）
const cliFiles = [`gnosis-echo-cli-${version}-linux-x64.tar.gz`, `gnosis-echo-cli-${version}-linux-x64.tar.gz.sha256`];
const versioned = [...artifacts, ...cliFiles];
const old = 'version: 0.0.9\nfiles: []\n';
const object = (body) => ({ body, sha512: hash(body) });

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-upload-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'remote.json');
  const bootstrap = path.join(dir, 'mock.mjs');
  const save = (s) => writeFileSync(stateFile, JSON.stringify(s));
  const state = () => JSON.parse(readFileSync(stateFile));
  save({ objects: Object.fromEntries(feeds.map((f) => [f, object(old)])), writes: [], requests: [] });
  for (const [i, name] of artifacts.entries()) {
    const body = `artifact-${i}`;
    writeFileSync(path.join(dir, name), body);
    writeFileSync(path.join(dir, feeds[i]), `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${hash(body)}\n    size: ${body.length}\n`);
  }
  writeFileSync(path.join(dir, cliFiles[0]), 'cli-tarball');
  writeFileSync(path.join(dir, cliFiles[1]), `${createHash('sha256').update('cli-tarball').digest('hex')}  ${cliFiles[0]}\n`);
  writeFileSync(bootstrap, `
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import { readFileSync, writeFileSync } from 'node:fs';
    const file = process.env.ECHO_TEST_REMOTE;
    const read = () => JSON.parse(readFileSync(file));
    const save = (s) => writeFileSync(file, JSON.stringify(s));
    cp.spawnSync = (cmd, args, opts) => {
      if (cmd !== 'aws') throw new Error('Unexpected command');
      const s = read();
      const api = args[0] === 's3api';
      const key = api ? args[args.indexOf('--key') + 1] : args[3].split('/').at(-1);
      if (api && args[1] === 'delete-object') {
        if (key !== '.publish.lock') (s.deletes ??= []).push({ key, access: opts.env.AWS_ACCESS_KEY_ID, secret: opts.env.AWS_SECRET_ACCESS_KEY });
        delete s.objects[key]; save(s); return { status: 0 };
      }
      if (args.includes('--if-none-match') && s.objects[key]) return { status: 1 };
      if (key === '.publish.lock') { s.objects[key] = {}; save(s); return { status: 0 }; }
      s.writes.push({ key, args, access: opts.env.AWS_ACCESS_KEY_ID, secret: opts.env.AWS_SECRET_ACCESS_KEY });
      if (s.failUpload === key) { save(s); return { status: 1 }; }
      s.objects[key] = { body: readFileSync(api ? args[args.indexOf('--body') + 1] : args[2], 'utf8'), sha512: args[args.indexOf('--metadata') + 1].slice(7) };
      save(s);
      return { status: 0 };
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (url, opts = {}) => {
      const key = decodeURIComponent(new URL(url).pathname.split('/').at(-1));
      const s = read();
      s.requests.push({ key, method: opts.method ?? 'GET' }); save(s);
      if (s.httpError?.key === key && s.httpError.method === (opts.method ?? 'GET')) return new Response('', { status: 503 });
      if (key === 'release') return Response.json({ version: '${version}', assets: {} });
      const o = s.objects[key];
      if (!o) return new Response('', { status: 404 });
      return new Response(opts.method === 'HEAD' ? null : o.body, { headers: {
        'content-length': String(Buffer.byteLength(o.body)), ...(o.sha512 ? { 'x-echo-sha512': o.sha512 } : {}),
      } });
    };
  `);
  const run = (...args) => spawnSync(process.execPath, ['--import', pathToFileURL(bootstrap).href, script, dir, ...args], {
    encoding: 'utf8', timeout: 15000,
    env: { ...process.env, ECHO_TEST_REMOTE: stateFile, CLOUDFLARE_ACCOUNT_ID: 'test', R2_ACCESS_KEY_ID: 'test-access', R2_SECRET_ACCESS_KEY: 'test-secret' },
  });
  const backup = (name) => path.join(dir, 'previous', version, name);
  return { dir, run, save, state, backup };
}
const passes = (result) => assert.equal(result.status, 0, result.stdout + result.stderr);

test('upload: 片方の公開後に失敗しても、再実行で控えを残し、同じ配布物を再利用して両 OS を復旧できる', (t) => {
  const f = fixture(t);
  f.save({ ...f.state(), failUpload: 'latest.yml' });
  assert.equal(f.run().status, 1);
  const partial = f.state();
  assert.deepEqual(partial.writes.map((w) => w.key), [...[...versioned].sort(), ...feeds]);
  for (const w of partial.writes.slice(0, versioned.length)) assert.ok(w.args.includes('--if-none-match'));
  assert.notEqual(partial.objects['latest-mac.yml'].body, old);
  for (const name of feeds) assert.equal(readFileSync(f.backup(name), 'utf8'), old);
  f.save({ ...partial, writes: [], failUpload: undefined });
  passes(f.run());
  assert.deepEqual(f.state().writes.map((w) => w.key), feeds);
  for (const name of feeds) assert.equal(readFileSync(f.backup(name), 'utf8'), old);
  f.save({ ...f.state(), writes: [] });
  passes(f.run('--restore'));
  const restored = f.state();
  assert.deepEqual(restored.writes.map((w) => w.key), feeds);
  for (const name of feeds) assert.equal(restored.objects[name].body, old);
  for (const w of restored.writes) {
    assert.equal(w.access, 'test-access');
    assert.equal(w.secret, 'test-secret');
    assert.ok(w.args.includes('--endpoint-url'));
  }
});

for (const kind of ['missing', 'mismatch']) {
  test(`upload: Linux の CLI が ${kind === 'missing' ? '欠けている' : '.sha256 と合わない'}なら何も置かない`, (t) => {
    const f = fixture(t);
    if (kind === 'missing') rmSync(path.join(f.dir, cliFiles[1]));
    else writeFileSync(path.join(f.dir, cliFiles[0]), 'other-build');
    const result = f.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, kind === 'missing' ? /2 つちょうど/ : /合いません/);
    assert.deepEqual(f.state().writes, []);
  });
}

for (const kind of ['different', 'unknown-hash', 'head-error', 'feed-error']) {
  test(`upload: ${kind} なら配布物・更新情報を書き換えない`, (t) => {
    const f = fixture(t);
    const s = f.state();
    if (kind === 'different') s.objects[artifacts[0]] = object('different!');
    if (kind === 'unknown-hash') s.objects[artifacts[0]] = { body: 'artifact-0' };
    if (kind === 'head-error') s.httpError = { key: artifacts[0], method: 'HEAD' };
    if (kind === 'feed-error') s.httpError = { key: feeds[0], method: 'GET' };
    f.save(s);
    const result = f.run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, kind.endsWith('error') ? /HTTP 503/ : /すでに公開/);
    assert.deepEqual(f.state().writes, []);
  });
}

test('upload: 手元の sha512 が違えば公開先を読む前に止まり、dry-run は控えも配布物も書かない', (t) => {
  const f = fixture(t);
  passes(f.run('--dry-run'));
  assert.deepEqual(f.state().writes, []);
  for (const name of feeds) assert.equal(existsSync(f.backup(name)), false);
  writeFileSync(path.join(f.dir, artifacts[0]), 'changed');
  f.save({ ...f.state(), requests: [] });
  assert.equal(f.run().status, 1);
  assert.deepEqual(f.state().requests, []);
});

test('upload: 別の公開・復旧がロック中なら書き込まず、そのロックも消さない', (t) => {
  const f = fixture(t);
  f.save({ ...f.state(), objects: { ...f.state().objects, '.publish.lock': {} } });
  assert.equal(f.run().status, 1);
  assert.equal(f.run('--restore').status, 1);
  assert.deepEqual(f.state().writes, []);
  assert.ok(f.state().objects['.publish.lock']);
});

test('upload: 控えが片方欠けたら復旧前に停止し、ロックを解放する', (t) => {
  const f = fixture(t);
  passes(f.run());
  rmSync(f.backup('latest.yml'));
  f.save({ ...f.state(), writes: [] });
  assert.equal(f.run('--restore').status, 1);
  assert.deepEqual(f.state().writes, []);
  assert.equal(f.state().objects['.publish.lock'], undefined);
});

test('upload: 公開前に片方の OS の更新情報が無ければ「無かった」と記録し、復旧でそれを消して無い状態に戻す', (t) => {
  const f = fixture(t);
  const s = f.state();
  delete s.objects['latest.yml'];
  f.save(s);
  passes(f.run());
  assert.equal(readFileSync(f.backup('latest-mac.yml'), 'utf8'), old);
  assert.equal(existsSync(f.backup('latest.yml')), false);
  assert.deepEqual(JSON.parse(readFileSync(f.backup('manifest.json'), 'utf8')), { saved: ['latest-mac.yml'], absent: ['latest.yml'] });
  assert.ok(f.state().objects['latest.yml'].body.startsWith(`version: ${version}\n`));
  // 再実行しても一覧は書き換わらない（latest.yml はもう今回の版なので、ここで読むと「あった」に見える）
  passes(f.run());
  assert.deepEqual(JSON.parse(readFileSync(f.backup('manifest.json'), 'utf8')), { saved: ['latest-mac.yml'], absent: ['latest.yml'] });
  f.save({ ...f.state(), writes: [], deletes: [] });
  passes(f.run('--restore', '--dry-run'));
  assert.ok(f.state().objects['latest.yml']);
  passes(f.run('--restore'));
  const restored = f.state();
  assert.equal(restored.objects['latest-mac.yml'].body, old);
  assert.equal(restored.objects['latest.yml'], undefined);
  assert.deepEqual(restored.writes.map((w) => w.key), ['latest-mac.yml']);
  assert.deepEqual(restored.deletes.map((d) => d.key), ['latest.yml']);
  assert.equal(restored.deletes[0].access, 'test-access');
  assert.equal(restored.deletes[0].secret, 'test-secret');
  assert.equal(restored.objects['.publish.lock'], undefined);
});

test('upload: 控えの一覧に載っていない OS があれば、何も戻さず止める', (t) => {
  const f = fixture(t);
  passes(f.run());
  // 前の形（控えた名前だけの配列）や、片方の OS が載っていない一覧
  for (const listed of [['latest-mac.yml'], { saved: ['latest-mac.yml'], absent: [] }]) {
    writeFileSync(f.backup('manifest.json'), JSON.stringify(listed));
    f.save({ ...f.state(), writes: [], deletes: [] });
    const result = f.run('--restore');
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /控えの一覧が不正/);
    assert.deepEqual(f.state().writes, []);
    assert.deepEqual(f.state().deletes, []);
  }
});

test('upload: 公開ロックの後に読んだ公開中の版が新しければ、古い版で上書きしない', (t) => {
  const f = fixture(t);
  const s = f.state();
  s.objects['latest.yml'] = object('version: 9.9.9\nfiles: []\n');
  f.save(s);
  const result = f.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /もう 9\.9\.9 を配っています/);
  assert.deepEqual(f.state().writes, []);
});

test('upload --channel rc: 更新フィードは rc-mac.yml / rc.yml にだけ置き、正式に上げるときは同じ配布物のまま latest*.yml を置く', (t) => {
  const f = fixture(t);
  passes(f.run('--channel', 'rc'));
  const rc = f.state();
  assert.deepEqual(rc.writes.map((w) => w.key), [...[...versioned].sort(), 'rc-mac.yml', 'rc.yml']);
  for (const name of feeds) assert.equal(rc.objects[name].body, old);
  assert.equal(rc.objects['rc-mac.yml'].body, readFileSync(path.join(f.dir, 'latest-mac.yml'), 'utf8'));
  assert.equal(existsSync(path.join(f.dir, 'previous')), false);
  // 正式に上げる: 版入りのファイルは照らして飛ばし、latest*.yml だけ置く（控えも作る）
  f.save({ ...rc, writes: [] });
  passes(f.run());
  assert.deepEqual(f.state().writes.map((w) => w.key), feeds);
  for (const name of feeds) assert.equal(readFileSync(f.backup(name), 'utf8'), old);
});

test('upload --channel rc: 新しい rc を古い rc で上書きしない', (t) => {
  const f = fixture(t);
  f.save({ ...f.state(), objects: { ...f.state().objects, 'rc-mac.yml': object('version: 99.0.0\nfiles: []\n') } });
  const result = f.run('--channel', 'rc');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /99\.0\.0/);
  assert.deepEqual(f.state().writes, []);
  assert.equal(f.run('--channel', 'beta').status, 1);
});
