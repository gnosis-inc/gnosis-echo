// `gnosis-echo checks`: コミット・PR を変更にして、動いているアプリ（ここでは偽物の口）で AI の確認を流す。hook は本人の設定に書く
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const home = fs.mkdtempSync(process.platform === 'win32' ? path.join(os.tmpdir(), 'ec-') : '/tmp/ec-');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GNOSIS_ECHO_LANG = 'ja';
const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const core = await import(pathToFileURL(path.resolve(here, '../../core/dist/index.js')).href);
const hook = await import(pathToFileURL(path.resolve(here, '../dist/changes-hook.js')).href);

after(() => fs.rmSync(home, { recursive: true, force: true }));

/** テスト先（project.yaml のあるフォルダ）を git の中に作る */
function project(name) {
  const root = path.join(home, name);
  fs.mkdirSync(path.join(root, 'echo-test', 'app'), { recursive: true });
  fs.writeFileSync(path.join(root, 'echo-test', 'app', 'project.yaml'), 'name: app\nbaseUrl: http://localhost:3000\n');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, 'no-global-config'), GIT_AUTHOR_NAME: 'echo', GIT_AUTHOR_EMAIL: 'echo@example.invalid', GIT_COMMITTER_NAME: 'echo', GIT_COMMITTER_EMAIL: 'echo@example.invalid' };
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main'], { env });
  execFileSync('git', ['-C', root, 'add', '-A'], { env });
  execFileSync('git', ['-C', root, 'commit', '-q', '-m', 'init'], { env });
  return { root, dir: path.join(root, 'echo-test', 'app') };
}

function cli(args, cwd = home) {
  return new Promise((resolve, reject) => {
    // Node 22 の SQLite 実験警告だけを除き、アプリの stderr はそのまま検査する。
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', bin, ...args], { env: { ...process.env, HOME: home, USERPROFILE: home, GNOSIS_ECHO_LANG: 'ja' }, cwd, timeout: 15_000 });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ out, err, code }));
  });
}

const CHANGE = { id: '1b4f2c7e-0000-4000-8000-000000000001', at: '2026-11-08T00:00:00.000Z', url: `echo-change:${'a'.repeat(40)}`, head: 'a'.repeat(40), label: 'aaaaaaa', title: 'feat: x', branch: 'feat/x', trigger: 'cli', run: '1b4f2c7e-0000-4000-8000-000000000002', state: 'running', message: 'AI が確認中: 設定', summary: { ai: 1, human: 2, judgement: 1, tests: 2, testsPassed: 1 }, current: true };

test('changes start --auto: テスト先が近くに無い・アプリが動いていないときは何も出さずに 0 で終わる', async () => {
  const r = await cli(['changes', 'start', '--auto'], home);
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.equal(r.err, '');
  // --auto でなければ、テスト先が無いのは誤り
  const noProject = await cli(['changes', 'start'], home);
  assert.equal(noProject.code, 2);
  assert.match(noProject.err, /プロジェクトが見つかりません/);
});

test('changes start はテスト先のフォルダと参照を渡し、アプリの答えを出す。--auto は hook 向けに静かに頼む', async () => {
  const p = project('repo-a');
  const seen = [];
  // 取り込みとコミットを分けられない前のアプリのふり
  let old = false;
  const { close } = await core.serveControl({
    app: 'gnosis-echo-test',
    handle: async (req) => {
      seen.push(req);
      if (req.op === 'status') return { ok: true, op: 'status', app: 'gnosis-echo-test', projectRoot: p.dir, projectName: 'app', browserOpen: false, url: null, title: null };
      if (req.op === 'change-start') return { ok: true, op: 'change', change: CHANGE, started: !req.auto, ...(req.auto ? { skipped: 'この変更はもう確かめ始めています' } : {}) };
      if (req.op === 'change-list') return { ok: true, op: 'changes', auto: false, autos: { merge: false, commit: false }, changes: [CHANGE] };
      if (req.op === 'change-auto') return { ok: true, op: 'changes', auto: req.on === true, ...(old ? {} : { autos: { merge: req.on === true, commit: req.on === true && !req.when } }), changes: [] };
      if (req.op === 'change-stop' || req.op === 'change-takeover') return { ok: true, op: 'change', change: { ...CHANGE, state: 'stopped', message: '自動確認を停止しました' }, started: false };
      if (req.op === 'change-remove') return { ok: true, op: 'done' };
      if (req.op === 'change-seen') return { ok: true, op: 'change-screens', change: { ...CHANGE, seen: req.screen && req.on !== false ? [req.screen] : [] }, screens: [{ id: 'bulk', name: '一括編集', path: '/members/bulk', seen: Boolean(req.screen && req.on !== false) }] };
      return { ok: false, error: `unexpected ${req.op}` };
    },
  });
  try {
    const started = await cli(['changes', 'start', '--change', 'HEAD', '--json'], p.root);
    assert.equal(started.code, 0, started.err);
    const ask = seen.find((x) => x.op === 'change-start');
    assert.equal(fs.realpathSync(ask.dir), fs.realpathSync(p.dir));
    assert.equal(ask.ref, 'HEAD');
    assert.equal(ask.auto, undefined);
    assert.deepEqual(JSON.parse(started.out).change.label, 'aaaaaaa');

    const plain = await cli(['changes', 'start', '--url', 'http://localhost:4000'], p.dir);
    assert.equal(plain.code, 0, plain.err);
    assert.match(plain.out, /aaaaaaa  feat: x/);
    assert.match(plain.out, /AI が流した 1 · 人が触る 2 · 判定だけ 1 · 既存テスト 1\/2/);
    assert.match(plain.out, /流し始めました/);
    // --url はこのブランチだけの実行先の上書き（_local/targets.json）に置く
    assert.equal(core.readLocalTarget(p.dir), 'http://localhost:4000');
    const badUrl = await cli(['changes', 'start', '--url', 'ftp://x'], p.dir);
    assert.equal(badUrl.code, 2);

    seen.length = 0;
    const auto = await cli(['changes', 'start', '--auto'], p.root);
    assert.equal(auto.code, 0, auto.err);
    assert.equal(auto.out, '');
    assert.equal(seen.find((x) => x.op === 'change-start').auto, true);

    const list = await cli(['changes', 'list'], p.dir);
    assert.match(list.out, /自動で確かめる: 取り込み（merge）off・コミット（commit）off/);
    assert.match(list.out, /AI が確認中: 設定/);
    const on = await cli(['changes', 'auto', 'on', '--json'], p.dir);
    assert.equal(JSON.parse(on.out).auto, true);
    assert.equal(seen.find((x) => x.op === 'change-auto').on, true);
    const merge = await cli(['changes', 'auto', 'on', 'merge', '--json'], p.dir);
    assert.deepEqual(JSON.parse(merge.out).autos, { merge: true, commit: false });
    assert.equal(seen.findLast((x) => x.op === 'change-auto').when, 'merge');
    // 前のアプリに片方だけ頼むと両方が変わるので、頼まずに断る
    old = true;
    seen.length = 0;
    const older = await cli(['changes', 'auto', 'on', 'merge'], p.dir);
    assert.notEqual(older.code, 0);
    assert.ok(seen.every((x) => x.on === undefined));
    old = false;
    assert.equal((await cli(['changes', 'auto', 'on', 'push'], p.dir)).code, 2);
    const badAuto = await cli(['changes', 'auto', 'maybe'], p.dir);
    assert.equal(badAuto.code, 2);
    const stop = await cli(['changes', 'stop', CHANGE.id], p.dir);
    assert.match(stop.out, /止めました/);
    assert.equal(seen.find((x) => x.op === 'change-stop').id, CHANGE.id);
    const takeover = await cli(['changes', 'takeover', CHANGE.id, '--json'], p.dir);
    assert.equal(JSON.parse(takeover.out).change.state, 'stopped');
    const rm = await cli(['changes', 'rm', CHANGE.id, '--json'], p.dir);
    assert.equal(rm.code, 0, rm.err);
    assert.equal(seen.find((x) => x.op === 'change-remove').id, CHANGE.id);
    // 見た: id だけなら読むだけ、画面を渡すと見た、--off で外す（画面と同じ保存処理をアプリに頼む）
    const screens = await cli(['changes', 'seen', CHANGE.id], p.dir);
    assert.equal(screens.code, 0, screens.err);
    assert.match(screens.out, /未  bulk  一括編集  \/members\/bulk/);
    assert.equal(seen.findLast((x) => x.op === 'change-seen').screen, undefined);
    const mark = await cli(['changes', 'seen', CHANGE.id, 'bulk', '--json'], p.dir);
    assert.deepEqual(JSON.parse(mark.out).screens[0].seen, true);
    assert.deepEqual(seen.findLast((x) => x.op === 'change-seen'), { op: 'change-seen', id: CHANGE.id, screen: 'bulk', on: true, token: seen.findLast((x) => x.op === 'change-seen').token });
    await cli(['changes', 'seen', CHANGE.id, 'bulk', '--off'], p.dir);
    assert.equal(seen.findLast((x) => x.op === 'change-seen').on, false);
    assert.equal((await cli(['changes', 'seen'], p.dir)).code, 2);
    const noId = await cli(['changes', 'stop'], p.dir);
    assert.equal(noId.code, 2);
    const unknown = await cli(['checks', 'dance'], p.dir);
    assert.equal(unknown.code, 2);
  } finally {
    close();
  }
});

test('changes hook: 本人の ~/.claude/settings.json に PostToolUse を足し、2 回目は足さず、rm で外す。ほかの設定は残す', async () => {
  const file = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }] } }, null, 2));
  const shown = await cli(['changes', 'hook'], home);
  assert.equal(shown.code, 0, shown.err);
  assert.match(shown.out, /入っていません/);
  const installed = await cli(['changes', 'hook', 'install'], home);
  assert.equal(installed.code, 0, installed.err);
  assert.match(installed.out, /足しました/);
  const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(settings.permissions, { allow: ['Bash(ls)'] });
  assert.equal(settings.hooks.PreToolUse.length, 1);
  assert.equal(settings.hooks.PostToolUse.length, 1);
  assert.equal(settings.hooks.PostToolUse[0].matcher, 'Bash');
  assert.match(settings.hooks.PostToolUse[0].hooks[0].command, /gnosis-echo changes start --auto/);
  // コミットらしい操作のときだけ呼ぶ（sh の case で stdin を見る）
  assert.match(hook.HOOK_COMMAND, /git\*commit/);
  const again = await cli(['changes', 'hook', 'install', '--json'], home);
  assert.equal(JSON.parse(again.out).added, false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PostToolUse.length, 1);
  const removed = await cli(['changes', 'hook', 'rm'], home);
  assert.match(removed.out, /外しました/);
  const afterRm = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(afterRm.hooks.PostToolUse, undefined);
  assert.equal(afterRm.hooks.PreToolUse.length, 1);
  // 壊れた JSON は上書きしない
  fs.writeFileSync(file, '{ broken');
  const broken = await cli(['changes', 'hook', 'install'], home);
  assert.equal(broken.code, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
  // 設定が無ければ作る
  fs.rmSync(file);
  assert.equal(hook.withHook('').added, true);
  assert.deepEqual(JSON.parse(hook.withHook('').text).hooks.PostToolUse[0].matcher, 'Bash');
});
