/**
 * 接続（net-config）の中継口を開く（#1141）。中継口 = 同梱の echo-net（packages/net）が 127.0.0.1 に開く合言葉つきの HTTP プロキシ。
 *
 * 1 つの接続につき PC で echo-net は 1 本だけ。アプリ・CLI・ランナーは台帳（net/<名前>.run）を見て同じ 1 本を使い回す。
 * 同じ鍵の WireGuard を 2 本張ると、相手は最後に届いた方へ返すので、両方が切れたりつながったりするため。
 * 終わるのは echo-net 自身が決める（通信が無いまま 15 分）。起動した側が先に終わっても、ほかの使い手を切らない。
 *
 * 合言葉と鍵は引数に載せず、標準入力で渡す（ほかの利用者のプロセスの一覧に見えないように）。台帳は暗号化して 0600。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { t } from './i18n';
import { NetError, commandProgram, netDir, readNetConnection } from './net-config';
import { openSession, sealSession } from './session-crypt';
import type { WarmupFetch } from './warmup';

/** 開いた中継口。password は記録・ログに出さない */
export type NetRelay = { name: string; host: '127.0.0.1'; port: number; username: string; password: string; server: string };

/** ランナーに中継口を渡す環境変数（中身は JSON の {server, username, password}） */
export const NET_PROXY_ENV = 'GNOSIS_ECHO_NET_PROXY';
/** echo-net の場所を直接渡す（呼ぶ側が子プロセスに引き継ぐ・試験が使う） */
export const NET_BIN_ENV = 'GNOSIS_ECHO_NET_BIN';

const USER = 'echo';
const STATUS_PATH = '/__echo-net/status';
const STOP_PATH = '/__echo-net/stop';
/** これより古い握手は「つながっていない」とみなす（keepalive が 25 秒ごと、鍵の替えは 2 分ごと） */
const HANDSHAKE_FRESH_S = 180;

type Registry = { pid: number; port: number; password: string; hash: string };

const exe = (): string => (process.platform === 'win32' ? 'echo-net.exe' : 'echo-net');
const hostTarget = (): string => `${{ darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform as string] ?? process.platform}-${process.arch}`;

/**
 * echo-net の場所。環境変数（利用者・呼ぶ側の明示）→ 呼ぶ側の候補（配布物の Resources/net など）→ ソースのビルド
 * （echo 自身の置き場から見た packages/net/bin/<os>-<arch>）の順。作業ディレクトリは探さない（取り込んだ他人のリポジトリに
 * 置かれた偽の echo-net に、標準入力で VPN の鍵を渡さないため）。見つからなければ NetError
 */
export function resolveNetBin(candidates: string[] = []): string {
  const fromEnv = process.env[NET_BIN_ENV];
  const own = (rel: string) => path.resolve(__dirname, rel, 'packages/net/bin', hostTarget(), exe());
  // packages/core/dist（ソースの CLI・ランナー）と apps/desktop/out/main（束ねたアプリの main）から見たリポジトリの一番上
  const dev = [own('../../..'), own('../../../..')];
  const all = [...(fromEnv ? [fromEnv] : []), ...candidates.map((c) => (path.basename(c).startsWith('echo-net') ? c : path.join(c, exe()))), ...dev];
  const found = all.find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
  if (!found) throw new NetError('no-binary', t('この版の echo には VPN の中継口（echo-net）が入っていません。ソースから動かしているなら Go を入れて npm run build をやり直してください'));
  return found;
}

/** コマンドが途中経過を出し続けるときに echo-net が待つ上限（秒。packages/net/relay の MaxOutputWait と同じ） */
const MAX_OUTPUT_WAIT_S = 180;

const registryPath = (userData: string, name: string): string => path.join(netDir(userData), `${name}.run`);
const lockPath = (userData: string, name: string): string => path.join(netDir(userData), `${name}.lock`);

function readRegistry(userData: string, name: string): Registry | null {
  try {
    const text = openSession(fs.readFileSync(registryPath(userData, name)));
    if (!text) return null;
    const r = JSON.parse(text) as Registry;
    return Number.isInteger(r.port) && typeof r.password === 'string' ? r : null;
  } catch {
    return null;
  }
}

function writeRegistry(userData: string, name: string, r: Registry): void {
  const file = registryPath(userData, name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, sealSession(JSON.stringify(r)), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * 同じ接続の起動を 1 つずつにする（アプリと CLI が同時に開いても 2 本にならない）。持ち主が落ちた鍵は 30 秒で取り直す。
 * 待つ長さは持ち主が起動を待つ長さ（コマンドで開く中継は readyTimeoutSeconds と MAX_OUTPUT_WAIT_S の長いほう + 10 秒）に合わせる
 */
async function withLock<T>(userData: string, name: string, waitMs: number, fn: () => Promise<T>): Promise<T> {
  const file = lockPath(userData, name);
  const deadline = Date.now() + Math.max(30_000, waitMs + 5_000);
  for (;;) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
      break;
    } catch {
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > 30_000) fs.rmSync(file, { force: true });
      } catch {
        // 消えた: すぐ取り直す
      }
      if (Date.now() > deadline) throw new NetError('start', t('接続「{name}」の中継口を開く順番を待ちきれませんでした', { name }));
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  // 持っている間は鍵の時刻を進める（コマンドで開く中継は起動に 30 秒より長くかかることがあり、待つ側に取り直させない）
  const keep = setInterval(() => {
    try {
      const now = new Date();
      fs.utimesSync(file, now, now);
    } catch {
      // 消えた: 次に取る人に任せる
    }
  }, 10_000);
  keep.unref();
  try {
    return await fn();
  } finally {
    clearInterval(keep);
    fs.rmSync(file, { force: true });
  }
}

const basic = (password: string): string => `Basic ${Buffer.from(`${USER}:${password}`).toString('base64')}`;

/** 中継口の状態（握手の時刻・pid）。届かなければ null */
function control(port: number, password: string, method: 'GET' | 'POST', pathname: string, timeoutMs = 2000): Promise<{ status: number; body: string } | null> {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: { authorization: basic(password) }, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** 状態。handshake は WireGuard の握手、ready はコマンドで開く中継の SOCKS につながるか */
async function statusOf(port: number, password: string): Promise<{ handshake: number; pid: number; ready: boolean } | null> {
  const r = await control(port, password, 'GET', STATUS_PATH);
  if (!r || r.status !== 200) return null;
  try {
    const s = JSON.parse(r.body) as { handshake?: number; pid?: number; ready?: boolean };
    return { handshake: s.handshake ?? 0, pid: s.pid ?? 0, ready: s.ready === true };
  } catch {
    return null;
  }
}

/**
 * 台帳の echo-net に止める合図を送る（合言葉つき）。答えなければ何もしない: もう終わっている（通信が無いまま 15 分）のが普通で、
 * 台帳の pid は別のアプリに使い回されているかもしれないので、pid だけを根拠に止めない
 */
async function stopRegistry(r: Registry): Promise<void> {
  await control(r.port, r.password, 'POST', STOP_PATH);
}

/** echo-net を起動し、標準入力に設定を渡して、開いたポートを受け取る */
function launch(bin: string, payload: object, timeoutMs: number): Promise<{ port: number; pid: number }> {
  return new Promise((resolve, reject) => {
    // detached: 起動した側（CLI の run など）が先に終わっても、ほかの使い手のために残す（終わるのは echo-net が決める）
    const child = spawn(bin, [], { detached: true, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    const done = (fn: () => void) => {
      clearTimeout(timer);
      child.stdout.removeAllListeners('data');
      child.stdout.destroy();
      child.unref();
      fn();
    };
    const timer = setTimeout(() => done(() => {
      child.kill();
      reject(new NetError('start', t('VPN の中継口（echo-net）が {s} 秒たっても始まりません', { s: Math.round(timeoutMs / 1000) })));
    }), timeoutMs);
    child.on('error', (e) => done(() => reject(new NetError('start', t('VPN の中継口（echo-net）を起動できません: {error}', { error: e.message })))));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      out += c;
      const nl = out.indexOf('\n');
      if (nl < 0) return;
      let reply: { port?: number; pid?: number; error?: string };
      try {
        reply = JSON.parse(out.slice(0, nl)) as typeof reply;
      } catch {
        reply = { error: out.slice(0, nl) };
      }
      if (reply.port) {
        const port = reply.port;
        done(() => resolve({ port, pid: reply.pid ?? child.pid ?? 0 }));
      } else {
        done(() => reject(new NetError('start', reply.error ?? t('VPN の中継口（echo-net）が始まりませんでした'))));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

export type OpenNetOptions = {
  /** echo-net の場所（無ければ {@link resolveNetBin}） */
  bin?: string;
  /** 相手との握手（コマンドで開く中継は SOCKS につながること）を待つ長さ。既定 15 秒 */
  handshakeTimeoutMs?: number;
  /** 通信が無いまま何秒で echo-net が終わるか。既定 15 分（試験が短くする） */
  idleSeconds?: number;
};

/**
 * 接続 name の中継口を開いて返す。動いている echo-net があれば使い回し、無い・中身が変わった・答えない
 * （コマンドで開く中継はコマンドが落ちている）なら起動し直す。
 * 相手と握手できる（コマンドで開く中継は SOCKS につながる）まで待ち、できなければ NetError（テストの失敗とは別に、理由を言って止まるのに使う）
 */
export async function openNetRelay(userData: string, name: string, opts: OpenNetOptions = {}): Promise<NetRelay> {
  const found = readNetConnection(userData, name);
  if (!found) throw new NetError('missing', t('接続「{name}」がこの PC にありません。WireGuard の設定ファイルを取り込んでください', { name }));
  const { config } = found;
  const hash = crypto.createHash('sha256').update(found.text).digest('hex');
  // コマンドで開く中継は、echo-net がコマンドの SOCKS が開くまで待ってから返事をする（IAP・SSH の認証に数十秒かかる）
  const startMs = config.kind === 'command' ? Math.max(config.readyTimeoutSeconds ?? 60, MAX_OUTPUT_WAIT_S) * 1000 + 10_000 : 15_000;
  const relay = await withLock(userData, name, startMs, async () => {
    const current = readRegistry(userData, name);
    if (current && current.hash === hash) {
      const s = await statusOf(current.port, current.password);
      if (s && (config.kind !== 'command' || s.ready)) return current;
    }
    if (current) await stopRegistry(current);
    const password = crypto.randomBytes(24).toString('base64url');
    const bin = opts.bin ?? resolveNetBin();
    const started = await launch(bin, { name, ...config, password, ...(opts.idleSeconds ? { idleSeconds: opts.idleSeconds } : {}) }, startMs);
    const next: Registry = { pid: started.pid, port: started.port, password, hash };
    writeRegistry(userData, name, next);
    return next;
  });
  const deadline = Date.now() + (opts.handshakeTimeoutMs ?? 15_000);
  for (;;) {
    const s = await statusOf(relay.port, relay.password);
    if (s && (config.kind === 'command' ? s.ready : s.handshake > 0 && Date.now() / 1000 - s.handshake < HANDSHAKE_FRESH_S)) break;
    if (Date.now() > deadline) {
      if (!s) throw new NetError('no-handshake', t('接続「{name}」の中継口（echo-net）が答えません', { name }));
      if (config.kind === 'command') {
        throw new NetError('no-handshake', t('接続「{name}」の中継のコマンド（{program}）の SOCKS につながりません。踏み台への認証が切れていないかを確かめてください', { name, program: commandProgram(config.command) }));
      }
      const endpoints = config.peers.map((p) => p.endpoint).join(', ');
      throw new NetError('no-handshake', t('接続「{name}」の相手（{endpoint}）から返事がありません。VPN の入口が動いているか、設定ファイルの鍵が正しいかを確かめてください', { name, endpoint: endpoints }));
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { name, host: '127.0.0.1', port: relay.port, username: USER, password: relay.password, server: `http://127.0.0.1:${relay.port}` };
}

/** 動いている接続 name の echo-net を止める（中身を外したとき）。動いていなければ何もしない */
export async function stopNetRelay(userData: string, name: string): Promise<void> {
  const current = readRegistry(userData, name);
  if (current) await stopRegistry(current);
  fs.rmSync(registryPath(userData, name), { force: true });
}

/** ランナーの子プロセスに渡す環境変数（{@link NET_PROXY_ENV}） */
export function netProxyEnv(relay: NetRelay): Record<string, string> {
  return { [NET_PROXY_ENV]: JSON.stringify({ server: relay.server, username: relay.username, password: relay.password }) };
}

/** ランナーの側: 環境変数の中継口（Playwright の proxy の形）。無ければ undefined */
export function netProxyFromEnv(env: NodeJS.ProcessEnv = process.env): { server: string; username: string; password: string } | undefined {
  const raw = env[NET_PROXY_ENV];
  if (!raw) return undefined;
  try {
    const p = JSON.parse(raw) as { server?: unknown; username?: unknown; password?: unknown };
    if (typeof p.server === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(p.server) && typeof p.username === 'string' && typeof p.password === 'string') {
      return { server: p.server, username: p.username, password: p.password };
    }
  } catch {
    // 形が違う: 使わない
  }
  return undefined;
}

/**
 * 中継口を通して送る（実行前の起動の確認 warmupTarget に渡す）。https は CONNECT のトンネルの中で TLS を張る。
 * 中身は読まず、応答の状態だけ見る（起きたかが分かればよい）ので、検証環境の自前の証明書でも断らない
 */
export function proxiedFetch(relay: NetRelay): WarmupFetch {
  return (url, init) =>
    new Promise((resolve, reject) => {
      const target = new URL(url);
      const auth = basic(relay.password);
      const onResponse = (res: http.IncomingMessage) => resolve({ status: res.statusCode ?? 0, body: { cancel: async () => void res.destroy() } });
      const fail = (e: Error) => reject(e);
      if (target.protocol === 'http:') {
        const req = http.request({ host: relay.host, port: relay.port, method: 'GET', path: target.href, headers: { host: target.host, 'proxy-authorization': auth }, signal: init.signal }, onResponse);
        req.on('error', fail);
        req.end();
        return;
      }
      const port = target.port || '443';
      const connect = http.request({ host: relay.host, port: relay.port, method: 'CONNECT', path: `${target.hostname}:${port}`, headers: { host: `${target.hostname}:${port}`, 'proxy-authorization': auth }, signal: init.signal });
      connect.on('error', fail);
      connect.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          // 中継口が宛先に届かなかった（名前が引けない・つながらない）。ブラウザと同じく失敗として待ち直させる
          return reject(new Error(`echo-net: CONNECT ${res.statusCode}`));
        }
        const req = https.request(
          {
            host: target.hostname,
            port,
            method: 'GET',
            path: `${target.pathname}${target.search}`,
            headers: { host: target.host },
            signal: init.signal,
            agent: false,
            createConnection: () => tls.connect({ socket, ...(net.isIP(target.hostname) ? {} : { servername: target.hostname }), rejectUnauthorized: false }),
          },
          onResponse,
        );
        req.on('error', fail);
        req.end();
      });
      connect.end();
    });
}
