import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentEnv, agentLabels, installAgents, planAgents, plistXml, shellQuote, uninstallAgents, validLabel } from '../dist/index.js';

const input = (over = {}) => ({
  label: 'com.example.ci',
  runnerConfig: '/Users/u/.gitlab-runner/config.toml',
  gitlabRunner: '/opt/homebrew/bin/gitlab-runner',
  cli: ['/Applications/x.app/Contents/MacOS/x', '/Applications/x.app/Contents/Resources/runner/cli.cjs'],
  configFile: '/Users/u/Library/Application Support/x/ci-host.yaml',
  env: { PATH: '/usr/bin:/opt/homebrew/bin' },
  logDir: '/tmp/logs',
  sleepwatcher: '/opt/homebrew/sbin/sleepwatcher',
  ...over,
});

test('runner 本体は自分で起きず、tick は 30 秒ごと、sleep は sleepwatcher から handoff', () => {
  const [runner, tick, sleep] = planAgents(input());
  assert.equal(runner.label, 'com.example.ci');
  assert.deepEqual(runner.args, ['/opt/homebrew/bin/gitlab-runner', 'run', '--config', '/Users/u/.gitlab-runner/config.toml']);
  assert.equal(runner.runAtLoad, false);
  assert.equal(runner.keepAlive, false);
  assert.equal(tick.label, 'com.example.ci.tick');
  assert.equal(tick.interval, 30);
  assert.deepEqual(tick.args.slice(2), ['ci', 'tick', '--config', '/Users/u/Library/Application Support/x/ci-host.yaml']);
  assert.equal(sleep.label, 'com.example.ci.sleep');
  assert.equal(sleep.keepAlive, true);
  // -s はシェルの文字列なので、空白を含むパスは引用する
  assert.equal(sleep.args[1], '-s');
  assert.match(sleep.args[2], / ci handoff --config '\/Users\/u\/Library\/Application Support\/x\/ci-host\.yaml'$/);
});

test('sleepwatcher が無ければ sleep を入れない', () => {
  assert.deepEqual(planAgents(input({ sleepwatcher: null })).map((p) => p.role), ['runner', 'tick']);
});

test('シェルの引用と plist の XML の書き方', () => {
  assert.equal(shellQuote('/a/b-c.yaml'), '/a/b-c.yaml');
  assert.equal(shellQuote("it's here"), `'it'\\''s here'`);
  const x = plistXml({ ...planAgents(input())[1], env: { NO_PROXY: 'a,<b>&c' } });
  assert.ok(x.includes('<key>Label</key><string>com.example.ci.tick</string>'));
  assert.ok(x.includes('<key>StartInterval</key><integer>30</integer>'));
  assert.ok(x.includes('<key>RunAtLoad</key><true/>'));
  assert.ok(x.includes('<string>a,&lt;b&gt;&amp;c</string>'));
});

test('launchd に渡す環境: PATH に Homebrew を足し、proxy を写し、同梱の CLI ならその変数も', () => {
  const plain = agentEnv({ PATH: '/usr/bin:/bin', HTTPS_PROXY: 'http://proxy:8080', no_proxy: 'localhost', HOME: '/u', SECRET: 'x' });
  assert.deepEqual(plain, { PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin', HTTPS_PROXY: 'http://proxy:8080', no_proxy: 'localhost' });
  const bundled = agentEnv({ PATH: '/opt/homebrew/bin', ELECTRON_RUN_AS_NODE: '1', GNOSIS_ECHO_PLAIN_NODE: '1', GNOSIS_ECHO_USER_DATA: '/d' });
  assert.deepEqual(bundled, { PATH: '/opt/homebrew/bin:/usr/local/bin', ELECTRON_RUN_AS_NODE: '1', GNOSIS_ECHO_PLAIN_NODE: '1', GNOSIS_ECHO_USER_DATA: '/d' });
});

/**
 * launchctl の代わり。bootstrap したラベルを「入っている」として覚える。終了コードは本物に合わせる
 * （入っていない print は 113、入っているものへの bootstrap は 5）
 */
function fakeLaunchctl({ stuck = false } = {}) {
  const calls = [];
  const loaded = new Set();
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    const label = (args.at(-1) ?? '').split(/[\\/]/).at(-1).replace(/\.plist$/, '');
    if (args[0] === 'bootstrap') {
      if (loaded.has(label)) return { code: 5, out: '' };
      loaded.add(label);
    }
    if (args[0] === 'bootout') {
      if (stuck) return { code: 1, out: '' };
      if (!loaded.delete(label)) return { code: 3, out: '' };
    }
    if (args[0] === 'print') return loaded.has(label) ? { code: 0, out: 'state = waiting' } : { code: 113, out: '' };
    return { code: 0, out: '' };
  };
  return { exec, calls, loaded };
}

test('入れる: bootout → 書く → bootstrap。同じ中身で入っていれば触らない（runner のジョブを切らない）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-launchd-'));
  const logDir = path.join(dir, 'logs');
  const plans = planAgents(input({ logDir }));
  const f = fakeLaunchctl();
  const first = await installAgents(plans, dir, { exec: f.exec });
  assert.deepEqual(first.map((r) => r.result), ['installed', 'installed', 'installed']);
  const uid = process.getuid?.() ?? 0; // Windows には getuid が無い（本体の domain() と同じ）
  assert.deepEqual(f.calls.slice(0, 3), [
    `launchctl bootout gui/${uid}/com.example.ci`,
    `launchctl bootstrap gui/${uid} ${path.join(dir, 'com.example.ci.plist')}`,
    `launchctl print gui/${uid}/com.example.ci`,
  ]);
  assert.ok(fs.readFileSync(path.join(dir, 'com.example.ci.tick.plist'), 'utf8').includes('<string>tick</string>'));
  assert.ok(fs.existsSync(logDir));

  f.calls.length = 0;
  const again = await installAgents(plans, dir, { exec: f.exec });
  assert.deepEqual(again.map((r) => r.result), ['same', 'same', 'same']);
  assert.ok(f.calls.every((c) => c.startsWith('launchctl print')), f.calls.join('\n'));

  // 中身が変わったもの（tick の設定の場所）だけ入れ直す
  f.calls.length = 0;
  const changed = await installAgents(planAgents(input({ logDir, configFile: '/other/ci-host.yaml' })), dir, { exec: f.exec });
  assert.deepEqual(changed.map((r) => r.result), ['same', 'installed', 'installed']);
  assert.ok(!f.calls.includes(`launchctl bootout gui/${uid}/com.example.ci`));
});

test('launchd が受け付けなければ failed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-launchd-'));
  const r = await installAgents(planAgents(input({ logDir: path.join(dir, 'logs'), sleepwatcher: null })), dir, { exec: async (_cmd, args) => (args[0] === 'print' ? { code: 113, out: '' } : { code: 0, out: '' }) });
  assert.deepEqual(r.map((x) => x.result), ['failed', 'failed']);
});

test('入れ直しで bootout も bootstrap も効かず古い登録が残ったら failed（入れ直せたと言わない）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-launchd-'));
  const logDir = path.join(dir, 'logs');
  const f = fakeLaunchctl({ stuck: true });
  // 前の版が入っている（中身が違うので入れ直しになる）
  for (const l of ['com.example.ci', 'com.example.ci.tick']) f.loaded.add(l);
  const r = await installAgents(planAgents(input({ logDir, sleepwatcher: null })), dir, { exec: f.exec });
  assert.deepEqual(r.map((x) => x.result), ['failed', 'failed']);
  assert.ok(f.loaded.has('com.example.ci'), '古い登録は残っている');
  // 流し直しても成功と言わない（入らなかった中身の plist を残さない）
  assert.ok(!fs.existsSync(path.join(dir, 'com.example.ci.plist')));
  const again = await installAgents(planAgents(input({ logDir, sleepwatcher: null })), dir, { exec: f.exec });
  assert.deepEqual(again.map((x) => x.result), ['failed', 'failed']);
});

test('入らなかったら、前に入っていた plist の中身に戻す', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-launchd-'));
  const logDir = path.join(dir, 'logs');
  const f = fakeLaunchctl();
  await installAgents(planAgents(input({ logDir, sleepwatcher: null })), dir, { exec: f.exec });
  const file = path.join(dir, 'com.example.ci.tick.plist');
  const old = fs.readFileSync(file, 'utf8');
  const stuck = fakeLaunchctl({ stuck: true });
  for (const l of f.loaded) stuck.loaded.add(l);
  const r = await installAgents(planAgents(input({ logDir, sleepwatcher: null, configFile: '/other/ci-host.yaml' })), dir, { exec: stuck.exec });
  assert.deepEqual(r.map((x) => x.result), ['same', 'failed']);
  assert.equal(fs.readFileSync(file, 'utf8'), old);
  const again = await installAgents(planAgents(input({ logDir, sleepwatcher: null, configFile: '/other/ci-host.yaml' })), dir, { exec: stuck.exec });
  assert.deepEqual(again.map((x) => x.result), ['same', 'failed']);
});

test('外す: sleep → tick → runner の順に bootout し、plist を消す', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-launchd-'));
  const f = fakeLaunchctl();
  await installAgents(planAgents(input({ logDir: path.join(dir, 'logs') })), dir, { exec: f.exec });
  f.calls.length = 0;
  const { removed, left } = await uninstallAgents('com.example.ci', dir, { exec: f.exec });
  assert.deepEqual(removed, ['com.example.ci.sleep', 'com.example.ci.tick', 'com.example.ci']);
  assert.deepEqual(left, []);
  assert.deepEqual(f.calls.filter((c) => c.includes('bootout')).map((c) => c.split('/').at(-1)), removed);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.plist')), []);
  assert.deepEqual(await uninstallAgents('com.example.ci', dir, { exec: f.exec }), { removed: [], left: [] });
});

test('bootout しても残っているものは left に分ける（外せたと言わない）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-launchd-'));
  const stuck = async (_cmd, args) => (args[0] === 'print' ? { code: 0, out: 'state = running' } : { code: 1, out: '' });
  const r = await uninstallAgents('com.example.ci', dir, { exec: stuck });
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.left, ['com.example.ci.sleep', 'com.example.ci.tick', 'com.example.ci']);
});

test('ラベルに / や .. があれば使わない（LaunchAgents の外を書き換えない）', () => {
  assert.ok(validLabel('biz.example.ci-runner_1'));
  for (const bad of ['../Preferences/com.x', 'a/b', 'a..b', '.hidden', '']) {
    assert.ok(!validLabel(bad), bad);
    assert.throws(() => agentLabels(bad));
  }
});
