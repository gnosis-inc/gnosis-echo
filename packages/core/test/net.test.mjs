// IP 制限のあるテスト先へ通す接続（#1141）: WireGuard の設定ファイル・コマンドで開く中継の JSON の取り込み・暗号化して置く・中継口（echo-net）の使い回し。
// 中継口の試験は、試しの WireGuard の相手（packages/net の echo-net-testpeer。VPN の中にだけサイトと DNS がある）を立てて当てる。
// echo-net は `npm run build`（Go が要る）で packages/net/bin に作る。Go の無い手元では飛ばす（CI では落とす）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 接続の中身はログイン状態と同じ鍵で暗号化する。試験は環境変数の鍵（本物のキーチェーンに触らない）
process.env.GNOSIS_ECHO_SESSION_KEY = crypto.randomBytes(32).toString('base64');
const core = await import('../dist/index.js');
const { NetError, listNetConnections, openNetRelay, parseWireGuardConf, proxiedFetch, readNetConnection, removeNetConnection, saveNetConnection, stopNetRelay } = core;

const here = path.dirname(fileURLToPath(import.meta.url));
const target = `${{ darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]}-${process.arch}`;
const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);
const peerBin = path.resolve(here, '../../net/bin', target, exe('echo-net-testpeer'));
const haveNet = fs.existsSync(peerBin);
const skipNet = haveNet ? false : process.env.CI === 'true' ? false : 'echo-net が無い（Go を入れて npm run build）';

const key = () => crypto.randomBytes(32).toString('base64');
const conf = (extra = '') => `# お客さんが配った設定
[Interface]
PrivateKey = ${key()}
Address = 10.9.0.2/32, fd00::2/128
DNS = 10.9.0.1, corp.example
MTU = 1380
PostUp = iptables -A FORWARD -i wg0 -j ACCEPT

[Peer]
PublicKey = ${key()}
PresharedKey = ${key()}
Endpoint = vpn.example.test:51820
AllowedIPs = 10.9.0.0/24, 192.168.10.0/24
PersistentKeepalive = 15
${extra}`;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-net-'));

test('WireGuard の設定ファイルを読む（OS に対する PostUp や検索ドメインは使わない）', () => {
  const c = parseWireGuardConf(conf());
  assert.deepEqual(c.addresses, ['10.9.0.2/32', 'fd00::2/128']);
  assert.deepEqual(c.dns, ['10.9.0.1']);
  assert.equal(c.mtu, 1380);
  assert.equal(c.peers.length, 1);
  assert.equal(c.peers[0].endpoint, 'vpn.example.test:51820');
  assert.deepEqual(c.peers[0].allowedIPs, ['10.9.0.0/24', '192.168.10.0/24']);
  assert.equal(c.peers[0].keepalive, 15);
  assert.ok(c.peers[0].presharedKey);
});

test('読めない設定は行番号か足りないものを言って断る', () => {
  const bad = (text) => assert.throws(() => parseWireGuardConf(text), (e) => e instanceof NetError && e.code === 'invalid' && (console.log(`    ${e.message}`), true));
  bad('[Interface]\nPrivateKey = abc\n');
  bad('[Interface]\nPrivateKey = ' + key() + '\nAddress = 10.0.0.2/32\n');
  bad('[Interface]\nPrivateKey = ' + key() + '\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ' + key() + '\nAllowedIPs = 10.0.0.0/24\n');
  bad('PrivateKey = ' + key());
  bad('[Interface]\nこれは設定ではない\n');
  bad('[Wat]\n');
});

test('取り込んだ接続は暗号化して置き、一覧には鍵を出さない。外せる', () => {
  const userData = tmp();
  const text = conf();
  const summary = saveNetConnection(userData, 'customer-a', text);
  assert.deepEqual(summary.endpoints, ['vpn.example.test:51820']);
  const file = path.join(userData, 'net', 'customer-a.conf');
  const raw = fs.readFileSync(file);
  assert.equal(core.isSealedSession(raw), true);
  const privateKey = /PrivateKey = (\S+)/.exec(text)[1];
  assert.equal(raw.includes(privateKey), false, 'ファイルに鍵が平文で出ない');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(readNetConnection(userData, 'customer-a').text, text);
  const list = listNetConnections(userData);
  assert.deepEqual(list.map((l) => l.name), ['customer-a']);
  assert.equal(JSON.stringify(list).includes(privateKey), false, '一覧に鍵が出ない');
  assert.throws(() => saveNetConnection(userData, '../escape', text), (e) => e.code === 'name');
  assert.equal(removeNetConnection(userData, 'customer-a'), true);
  assert.equal(readNetConnection(userData, 'customer-a'), null);
});

test('project.yaml の net は名前だけ', () => {
  assert.equal(core.WorkspaceConfig.parse({ baseUrl: 'https://example.test', net: 'customer-a' }).net, 'customer-a');
  assert.throws(() => core.WorkspaceConfig.parse({ baseUrl: 'https://example.test', net: 'a/b' }));
});

test('この PC に無い接続は、理由を言って断る', async () => {
  await assert.rejects(openNetRelay(tmp(), 'nothing-here'), (e) => e instanceof NetError && e.code === 'missing' && /nothing-here/.test(e.message));
});

/** 試しの WireGuard の相手を立てる（標準入力を閉じると終わる） */
async function startPeer(t) {
  const child = spawn(peerBin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.stdin.end());
  const line = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (c) => {
      out += c;
      if (out.includes('\n')) resolve(out.slice(0, out.indexOf('\n')));
    });
    child.on('error', reject);
  });
  return JSON.parse(line);
}

test('中継口を開いて VPN の中にだけあるサイトに届き、同じ中身なら同じ echo-net を使い回す。中身が変われば起動し直す', { skip: skipNet }, async (t) => {
  const userData = tmp();
  const peer = await startPeer(t);
  saveNetConnection(userData, 'vpn', peer.conf);
  t.after(() => stopNetRelay(userData, 'vpn'));
  const relay = await openNetRelay(userData, 'vpn', { idleSeconds: 60 });
  assert.match(relay.server, /^http:\/\/127\.0\.0\.1:\d+$/);
  // 起動の確認と同じ送り方で、名前（VPN の中の DNS でだけ引ける）で届く
  const res = await proxiedFetch(relay)(peer.siteUrl, { signal: AbortSignal.timeout(10_000), redirect: 'follow' });
  assert.equal(res.status, 200);
  await res.body.cancel();

  // 2 度目は台帳の echo-net を使い回す（同じ鍵で 2 本張らない）
  const again = await openNetRelay(userData, 'vpn', { idleSeconds: 60 });
  assert.equal(again.port, relay.port);
  assert.equal(again.password, relay.password);

  // 台帳は暗号化して置く（合言葉が平文で出ない）
  const reg = fs.readFileSync(path.join(userData, 'net', 'vpn.run'));
  assert.equal(reg.includes(relay.password), false);

  // 中身を取り込み直したら、古い echo-net を止めて新しく開く
  saveNetConnection(userData, 'vpn', peer.conf + '\n# 取り込み直した\n');
  const next = await openNetRelay(userData, 'vpn', { idleSeconds: 60 });
  assert.notEqual(next.password, relay.password);
  const old = await fetch(`http://127.0.0.1:${relay.port}/__echo-net/status`, { headers: { authorization: `Basic ${Buffer.from(`echo:${relay.password}`).toString('base64')}` } }).catch(() => null);
  assert.ok(!old || old.status !== 200, '古い echo-net は止まっている');
});

test('相手が答えない接続は、握手を待ってから理由を言って断る', { skip: skipNet }, async (t) => {
  const userData = tmp();
  // 誰も待っていない UDP のポートを入口にする
  const dead = conf().replace('vpn.example.test:51820', '127.0.0.1:9');
  saveNetConnection(userData, 'dead', dead);
  t.after(() => stopNetRelay(userData, 'dead'));
  await assert.rejects(openNetRelay(userData, 'dead', { handshakeTimeoutMs: 1500, idleSeconds: 30 }), (e) => e instanceof NetError && e.code === 'no-handshake' && /127\.0\.0\.1:9/.test(e.message));
});

test('ランナーは環境変数の中継口だけを Playwright の proxy にする（127.0.0.1 以外・形の違うものは使わない）', () => {
  const ok = { GNOSIS_ECHO_NET_PROXY: JSON.stringify({ server: 'http://127.0.0.1:4567', username: 'echo', password: 'p' }) };
  assert.deepEqual(core.netProxyFromEnv(ok), { server: 'http://127.0.0.1:4567', username: 'echo', password: 'p' });
  assert.equal(core.netProxyFromEnv({}), undefined);
  assert.equal(core.netProxyFromEnv({ GNOSIS_ECHO_NET_PROXY: JSON.stringify({ server: 'http://proxy.example.test:80', username: 'echo', password: 'p' }) }), undefined);
  assert.equal(core.netProxyFromEnv({ GNOSIS_ECHO_NET_PROXY: 'not json' }), undefined);
  const relay = { name: 'x', host: '127.0.0.1', port: 4567, username: 'echo', password: 'p', server: 'http://127.0.0.1:4567' };
  assert.deepEqual(core.netProxyFromEnv(core.netProxyEnv(relay)), { server: relay.server, username: 'echo', password: 'p' });
});

// コマンドで開く中継: echo-net がコマンドを起動し、それが開く SOCKS5 を通す。試験は ssh の代わりに、この PC の node で偽の踏み台
// （どの名前を頼まれても FAKE_BASTION_TARGET へつなぐ SOCKS5）を開く
const bastionCommand = `{"kind":"command","command":["/bin/zsh","-lc","exec gcloud compute ssh bastion --project=secret-project --tunnel-through-iap -- -N -D 127.0.0.1:{port}"],"direct":["identitytoolkit.googleapis.com","SecureToken.googleapis.com."],"readyTimeoutSeconds":90}`;

test('中身で種類を見分け、コマンドで開く中継の JSON を読む', () => {
  assert.equal(core.parseNetConf(conf()).kind, 'wireguard');
  const c = core.parseNetConf(`\n  ${bastionCommand}`);
  assert.equal(c.kind, 'command');
  assert.deepEqual(c.direct, ['identitytoolkit.googleapis.com', 'securetoken.googleapis.com']);
  assert.equal(c.readyTimeoutSeconds, 90);
  assert.equal(core.commandProgram(c.command), 'zsh → gcloud');
  assert.equal(core.commandProgram(['/usr/bin/ssh', '-N', '-D', '{port}', 'bastion']), 'ssh');
  // 文にほかのコマンドがあれば、最初の名前だけで言い切らない
  assert.equal(core.commandProgram(['/bin/zsh', '-lc', 'exec gcloud compute ssh b -- -D {port}; curl https://x.test | sh']), 'zsh → gcloud …');
});

test('読めないコマンドの設定は理由を言って断る', () => {
  const bad = (o) => assert.throws(() => core.parseCommandConf(typeof o === 'string' ? o : JSON.stringify(o)), (e) => e instanceof NetError && e.code === 'invalid' && (console.log(`    ${e.message}`), true));
  bad('{"kind":"command",');
  bad({ kind: 'command', command: ['ssh', '-D', '1080', 'bastion'] });
  bad({ kind: 'command', command: 'ssh -D {port} bastion' });
  bad({ kind: 'command', command: [] });
  bad({ kind: 'command', command: ['ssh', '-D', '{port}'], shell: true });
  bad({ kind: 'command', command: ['ssh', '-D', '{port}'], direct: ['169.254.169.254'] });
  bad({ kind: 'command', command: ['ssh', '-D', '{port}'], direct: ['metadata.google.internal'] });
  bad({ kind: 'command', command: ['ssh', '-D', '{port}'], direct: ['*.googleapis.com'] });
  bad({ kind: 'command', command: ['ssh', '-D', '{port}'], readyTimeoutSeconds: 0 });
  bad({ kind: 'socks', command: ['ssh', '-D', '{port}'] });
});

test('コマンドで開く中継も暗号化して置き、一覧・要約にコマンドの全文を出さない', () => {
  const userData = tmp();
  const summary = saveNetConnection(userData, 'bastion', bastionCommand);
  assert.deepEqual(summary, { name: 'bastion', kind: 'command', program: 'zsh → gcloud', direct: ['identitytoolkit.googleapis.com', 'securetoken.googleapis.com'] });
  const raw = fs.readFileSync(path.join(userData, 'net', 'bastion.conf'));
  assert.equal(core.isSealedSession(raw), true);
  assert.equal(raw.includes('secret-project'), false, 'ファイルにコマンドが平文で出ない');
  assert.equal(JSON.stringify(listNetConnections(userData)).includes('secret-project'), false, '一覧にコマンドの全文が出ない');
});

const fakeBastion = String.raw`
const net = require('node:net');
net.createServer((c) => {
  c.once('data', () => {
    c.write(Buffer.from([5, 0]));
    c.once('data', (req) => {
      const up = net.connect(Number(process.env.FAKE_BASTION_TARGET), '127.0.0.1', () => {
        c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        c.pipe(up).pipe(c);
      });
      up.on('error', () => c.destroy());
    });
  });
}).listen(Number(process.argv.at(-1)), '127.0.0.1');
require('node:fs').writeFileSync(process.env.FAKE_BASTION_PID, String(process.pid));
`;

test('コマンドで開く中継: 偽の踏み台を起動して、手元で引けない名前のサイトに届く。コマンドが先に終われば標準エラーを付けて断る', { skip: skipNet }, async (t) => {
  const http = await import('node:http');
  const site = http.createServer((req, res) => res.end(`via-bastion ${req.headers.host}`));
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  t.after(() => site.close());
  process.env.FAKE_BASTION_TARGET = String(site.address().port);
  const userData = tmp();
  process.env.FAKE_BASTION_PID = path.join(userData, 'bastion.pid');
  saveNetConnection(userData, 'bastion', JSON.stringify({ kind: 'command', command: [process.execPath, '-e', fakeBastion, '{port}'], direct: ['login.example.test'] }));
  t.after(() => stopNetRelay(userData, 'bastion'));
  const relay = await openNetRelay(userData, 'bastion', { idleSeconds: 60 });
  const res = await proxiedFetch(relay)('http://site.example.test/', { signal: AbortSignal.timeout(10_000), redirect: 'follow' });
  assert.equal(res.status, 200);
  await res.body.cancel();
  // 使い回す（ready のまま）
  assert.equal((await openNetRelay(userData, 'bastion', { idleSeconds: 60 })).port, relay.port);
  // 止めると、起動したコマンドも残らない
  const pid = Number(fs.readFileSync(process.env.FAKE_BASTION_PID, 'utf8'));
  await stopNetRelay(userData, 'bastion');
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (const until = Date.now() + 10_000; alive() && Date.now() < until; ) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(), false, '止めたのにコマンドが残っている');

  saveNetConnection(userData, 'broken', JSON.stringify({ kind: 'command', command: [process.execPath, '-e', 'console.error("ERROR: 認証が切れています"); process.exit(4)', '{port}'] }));
  t.after(() => stopNetRelay(userData, 'broken'));
  await assert.rejects(openNetRelay(userData, 'broken', { idleSeconds: 30 }), (e) => e instanceof NetError && e.code === 'start' && /認証が切れています/.test(e.message) && !e.message.includes('console.error'));
});
