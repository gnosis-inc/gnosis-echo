// IP 制限のあるテスト先（#1141）: `gnosis-echo run` が、取り込んだ WireGuard の接続（project.yaml の net）を通って、
// VPN の中にだけあるサイトのテストを通す。相手は試しの WireGuard の相手（packages/net の echo-net-testpeer）で、
// サイトの名前は VPN の中の DNS でしか引けない（OS の道からは届かない）。
// 接続がこの PC に無いときは、テストを始めずに理由を言って止まる（テストの失敗にしない）。
// 先に `npm run build`（echo-net は Go が要る）。Go の無い手元では飛ばす（CI では落とす）。headless の chromium を使う
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.GNOSIS_ECHO_LANG = 'ja';
// 接続の中身はログイン状態と同じ鍵で暗号化する。試験は環境変数の鍵（本物のキーチェーンに触らない）。子の CLI にも渡る
process.env.GNOSIS_ECHO_SESSION_KEY = crypto.randomBytes(32).toString('base64');

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const repo = path.resolve(here, '../../..');
const core = await import(pathToFileURL(path.join(repo, 'packages/core/dist/index.js')).href);
const target = `${{ darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]}-${process.arch}`;
const peerBin = path.join(repo, 'packages/net/bin', target, process.platform === 'win32' ? 'echo-net-testpeer.exe' : 'echo-net-testpeer');
const skip = fs.existsSync(peerBin) ? false : process.env.CI === 'true' ? false : 'echo-net が無い（Go を入れて npm run build）';

async function startPeer(t) {
  const child = spawn(peerBin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.stdin.end());
  return JSON.parse(
    await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (c) => {
        out += c;
        if (out.includes('\n')) resolve(out.slice(0, out.indexOf('\n')));
      });
      child.on('error', reject);
    }),
  );
}

test('net add で取り込んだ接続（project.yaml の net）を通って、run で VPN の中にだけあるサイトのテストが通る。接続が無ければ始めずに止まる', { skip, timeout: 180_000 }, async (t) => {
  const peer = await startPeer(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-run-net-'));
  const userData = path.join(dir, '_userdata');
  const p = new core.Project(dir);
  // サイトの名前（site.echo-vpn.test）は VPN の中の DNS でしか引けない
  p.writeConfig({ name: 'vpn', baseUrl: peer.siteUrl, net: 'customer-vpn', stepTimeoutMs: 5000, headed: false });
  const home = p.createNode({ title: 'トップを開く', test: false, steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] });
  core.writeTestGraph(p, {
    id: 'inside',
    title: 'VPN の中のサイトが開ける',
    purpose: 'IP 制限のあるテスト先に接続を通って届く',
    features: ['VPN の中のサイト'],
    nodes: [
      { id: 'a1', use: home.id },
      { id: 'c1', after: ['a1'], check: { confirms: 'VPN の中のサイト', causedBy: 'a1', steps: [{ action: 'expectVisible', text: 'VPN の中だけにあるサイト', describe: 'サイトの見出しが出る' }] } },
    ],
  });
  core.acceptTerms(userData, 'cli');
  const env = { ...process.env, GNOSIS_ECHO_USER_DATA: userData, GNOSIS_ECHO_SESSIONS_DIR: path.join(dir, '_sessions'), GNOSIS_ECHO_RUNS_QUOTA_MB: '0' };
  const cli = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, ...args, '--project', dir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c.toString()));
      child.stderr.on('data', (c) => (stderr += c.toString()));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  t.after(() => core.stopNetRelay(userData, 'customer-vpn'));

  // まだ取り込んでいない: テストを始めず、接続の名前と理由を言って止まる（終了コード 2 = テストの失敗の 1 と分ける）
  const missing = await cli('run', '--test', 'inside', '--json');
  assert.equal(missing.status, 2, missing.stderr + missing.stdout);
  assert.match(missing.stderr, /接続を使えないので、テストを始めません: 接続「customer-vpn」がこの PC にありません/);
  assert.equal(missing.stdout.trim(), '', '結果（JSON）は出さない = テストを走らせていない');

  // CLI で取り込む（net add）。鍵は出力しない。check で相手と握手できるか、list で一覧
  const confFile = path.join(dir, 'wg0.conf');
  fs.writeFileSync(confFile, peer.conf);
  const privateKey = /PrivateKey = (\S+)/.exec(peer.conf)[1];
  const added = await cli('net', 'add', 'customer-vpn', '--file', confFile);
  assert.equal(added.status, 0, added.stderr + added.stdout);
  assert.match(added.stdout, /net: customer-vpn/);
  assert.equal(added.stdout.includes(privateKey), false);
  const checked = await cli('net', 'check', '--json');
  assert.equal(checked.status, 0, checked.stderr + checked.stdout);
  assert.equal(JSON.parse(checked.stdout).ok, true, '名前を省くと project.yaml の net を確かめる');
  const listed = JSON.parse((await cli('net', 'list', '--json')).stdout);
  assert.deepEqual(listed.connections.map((c) => c.name), ['customer-vpn']);
  assert.equal(JSON.stringify(listed).includes(privateKey), false);

  // 取り込むと通る（ランナーのブラウザも、実行前の起動の確認も中継口を通る）
  const r = await cli('run', '--test', 'inside', '--json');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const j = JSON.parse(r.stdout);
  assert.equal(j.passed, 1);
  // 鍵と合言葉は記録・結果に出さない
  assert.equal(r.stdout.includes(privateKey), false);
  // 接続を外すと届かない（サイトは VPN の中にだけある。OS の道では名前も引けない）
  p.writeConfig({ ...p.readConfig(), net: undefined });
  const outside = await cli('run', '--test', 'inside', '--json');
  assert.equal(outside.status, 1, outside.stderr + outside.stdout);
  assert.equal(JSON.parse(outside.stdout).failed, 1);

  // 外す（net rm）と、もう確かめられない
  const removed = await cli('net', 'rm', 'customer-vpn');
  assert.equal(removed.status, 0, removed.stderr + removed.stdout);
  const gone = await cli('net', 'check', 'customer-vpn');
  assert.equal(gone.status, 1);
  assert.match(gone.stderr, /customer-vpn: つながりません: 接続「customer-vpn」がこの PC にありません/);

  const evidence = core.openProjectWithEvidence(dir, userData).project.caseResultDir(j.runId, 'inside');
  for (const f of fs.readdirSync(evidence, { recursive: true })) {
    const file = path.join(evidence, f);
    if (fs.statSync(file).isFile() && /\.(json|log|txt)$/.test(file)) assert.equal(fs.readFileSync(file, 'utf8').includes(privateKey), false, `${f} に鍵が出ている`);
  }
});

// コマンドで開く中継: ssh -D の代わりに、node で偽の踏み台（どの名前を頼まれても試しのサイトへつなぐ SOCKS5）を開くコマンド
const fakeBastion = String.raw`
const net = require('node:net');
net.createServer((c) => {
  c.once('data', () => {
    c.write(Buffer.from([5, 0]));
    c.once('data', () => {
      const up = net.connect(Number(process.env.FAKE_BASTION_TARGET), '127.0.0.1', () => {
        c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        c.pipe(up).pipe(c);
      });
      up.on('error', () => c.destroy());
    });
  });
}).listen(Number(process.argv.at(-1)), '127.0.0.1');
`;

test('net add でコマンドで開く中継を取り込み、run が踏み台の先でしか引けない名前のサイトのテストを通す。出力にコマンドの全文を出さない', { skip, timeout: 180_000 }, async (t) => {
  const http = await import('node:http');
  const site = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>bastion</title><h1>踏み台の先のサイト</h1>'));
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  t.after(() => site.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-run-net-cmd-'));
  const userData = path.join(dir, '_userdata');
  const p = new core.Project(dir);
  // app.bastion.test は手元では引けない（踏み台の側でだけ引ける名前の代わり）
  p.writeConfig({ name: 'bastion', baseUrl: 'http://app.bastion.test/', net: 'bastion', stepTimeoutMs: 5000, headed: false });
  const home = p.createNode({ title: 'トップを開く', test: false, steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] });
  core.writeTestGraph(p, {
    id: 'behind',
    title: '踏み台の先のサイトが開ける',
    purpose: 'コマンドで開く中継を通って届く',
    features: ['踏み台の先のサイト'],
    nodes: [
      { id: 'a1', use: home.id },
      { id: 'c1', after: ['a1'], check: { confirms: '踏み台の先のサイト', causedBy: 'a1', steps: [{ action: 'expectVisible', text: '踏み台の先のサイト', describe: 'サイトの見出しが出る' }] } },
    ],
  });
  core.acceptTerms(userData, 'cli');
  const env = { ...process.env, GNOSIS_ECHO_USER_DATA: userData, GNOSIS_ECHO_SESSIONS_DIR: path.join(dir, '_sessions'), GNOSIS_ECHO_RUNS_QUOTA_MB: '0', FAKE_BASTION_TARGET: String(site.address().port) };
  const cli = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, ...args, '--project', dir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c.toString()));
      child.stderr.on('data', (c) => (stderr += c.toString()));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  t.after(() => core.stopNetRelay(userData, 'bastion'));

  const file = path.join(dir, 'bastion.json');
  fs.writeFileSync(file, JSON.stringify({ kind: 'command', command: [process.execPath, '-e', fakeBastion, '{port}'], direct: ['identitytoolkit.googleapis.com'] }));
  const added = await cli('net', 'add', 'bastion', '--file', file);
  assert.equal(added.status, 0, added.stderr + added.stdout);
  assert.match(added.stdout, /コマンドで開く中継: node/);
  assert.match(added.stdout, /identitytoolkit\.googleapis\.com/);
  assert.equal(added.stdout.includes('createServer'), false, 'コマンドの全文を出さない');
  const checked = await cli('net', 'check');
  assert.equal(checked.status, 0, checked.stderr + checked.stdout);
  assert.match(checked.stdout, /中継のコマンドの SOCKS につながりました/);

  const r = await cli('run', '--test', 'behind', '--json');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(JSON.parse(r.stdout).passed, 1);
  assert.equal(r.stdout.includes('createServer'), false);
});
