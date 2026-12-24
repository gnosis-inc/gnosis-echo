/**
 * IP 制限のあるテスト先へ届けるための「接続」（#1141）。種類は 2 つ:
 * - WireGuard: 設定ファイル（wg-quick の形）。echo-net が echo の中だけで VPN を張る
 * - コマンドで開く中継: JSON（{@link CommandNetConfig}）。echo-net が指定のコマンド（ssh -D など）を起動し、それが開く SOCKS5 を通す
 *
 * 中身から種類を見分ける（{ で始まれば JSON）。
 * - テスト先の project.yaml には接続の名前だけを書く（{@link WorkspaceConfig} の net）。中身（鍵・相手の入口）は共有の git に入れない
 * - 中身はこの PC の echo の置き場（userData）の net/<名前>.conf に、ログイン状態と同じ鍵で暗号化して置く（session-crypt。
 *   Electron の safeStorage はアプリの中でしか開けず、CLI の run から読めないため）。鍵が無い PC は 0600 の平文
 * - 画面・記録・ログに出すのは名前と、鍵を含まない要約（{@link NetSummary}）だけ
 */
import fs from 'node:fs';
import path from 'node:path';
import { t } from './i18n';
import { openSession, sealSession } from './session-crypt';

/** 接続の名前（project.yaml の net に書くもの・ファイル名になる） */
export const NET_NAME = /^[A-Za-z0-9._-]{1,64}$/;

export type WireGuardPeer = {
  publicKey: string;
  presharedKey?: string;
  endpoint: string;
  allowedIPs: string[];
  keepalive?: number;
};

/** WireGuard の設定ファイルを読んだもの（echo-net に渡す形。packages/net/relay の Config と同じ名前） */
export type WireGuardConfig = {
  privateKey: string;
  addresses: string[];
  dns: string[];
  mtu?: number;
  peers: WireGuardPeer[];
};

/**
 * コマンドで開く中継の設定（JSON。packages/net/relay の Config と同じ名前）。command は argv（シェルは使う人が明示したときだけ）で、
 * どこかに {port} を書く（echo-net が選んだ空きポートに置き換え、そのポートの 127.0.0.1 にコマンドが SOCKS5 を開く）。
 * direct のホストだけは、HTTPS の CONNECT 443 のときにこの PC から直接つなぐ（ホスト名の完全一致）
 */
export type CommandNetConfig = { kind: 'command'; command: string[]; direct: string[]; readyTimeoutSeconds?: number };

/** 読んだ接続の中身（種類つき） */
export type NetConfig = ({ kind: 'wireguard' } & WireGuardConfig) | CommandNetConfig;

/** 鍵・コマンドの全文を含まない要約（一覧・画面・ログに出してよいもの）。program は実行ファイルの名前だけ */
export type NetSummary =
  | { name: string; kind: 'wireguard'; endpoints: string[]; allowedIPs: string[]; dns: string[] }
  | { name: string; kind: 'command'; program: string; direct: string[] };

/** 接続が使えない理由。テストの失敗とは別にして、理由を言って止まるのに使う */
export type NetErrorCode = 'name' | 'missing' | 'unreadable' | 'invalid' | 'no-binary' | 'start' | 'no-handshake';

export class NetError extends Error {
  readonly code: NetErrorCode;
  constructor(code: NetErrorCode, message: string) {
    super(message);
    this.name = 'NetError';
    this.code = code;
  }
}

const isKey = (text: string): boolean => {
  try {
    return Buffer.from(text, 'base64').length === 32 && /^[A-Za-z0-9+/]{42,43}=?$/.test(text);
  } catch {
    return false;
  }
};

const IP = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]*:[0-9a-fA-F:.]*)$/;
const list = (value: string): string[] => value.split(',').map((s) => s.trim()).filter(Boolean);

/**
 * WireGuard の設定ファイル（wg-quick の形: [Interface] と [Peer]）を読む。読めない所は行番号つきの NetError。
 * wg-quick が OS に対して行うもの（PostUp・Table・ListenPort など）は使わない（echo は OS に触らない）ので読み飛ばす
 */
export function parseWireGuardConf(text: string): WireGuardConfig {
  const config: WireGuardConfig = { privateKey: '', addresses: [], dns: [], peers: [] };
  let section: 'interface' | 'peer' | null = null;
  let peer: WireGuardPeer | null = null;
  const fail = (line: number, message: string): never => {
    throw new NetError('invalid', t('WireGuard の設定の {line} 行目: {message}', { line, message }));
  };
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/[#;].*$/, '').trim();
    const n = i + 1;
    if (!line) return;
    const head = /^\[(\w+)\]$/.exec(line);
    if (head) {
      const name = head[1].toLowerCase();
      if (name === 'interface') {
        section = 'interface';
      } else if (name === 'peer') {
        section = 'peer';
        peer = { publicKey: '', endpoint: '', allowedIPs: [] };
        config.peers.push(peer);
      } else {
        fail(n, t('知らない節です（[{name}]）', { name: head[1] }));
      }
      return;
    }
    const eq = line.indexOf('=');
    if (eq < 0) fail(n, t('「名前 = 値」の形ではありません'));
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    if (section === 'interface') {
      if (key === 'privatekey') {
        if (!isKey(value)) fail(n, t('PrivateKey が鍵の形ではありません'));
        config.privateKey = value;
      } else if (key === 'address') {
        config.addresses.push(...list(value));
      } else if (key === 'dns') {
        // DNS には IP のほかに検索ドメインも書ける。echo は名前を引くのに IP だけを使う
        config.dns.push(...list(value).filter((v) => IP.test(v)));
      } else if (key === 'mtu') {
        const mtu = Number(value);
        if (!Number.isInteger(mtu) || mtu < 576 || mtu > 65535) fail(n, t('MTU が数ではありません'));
        config.mtu = mtu;
      }
    } else if (section === 'peer' && peer) {
      const p: WireGuardPeer = peer;
      if (key === 'publickey') {
        if (!isKey(value)) fail(n, t('PublicKey が鍵の形ではありません'));
        p.publicKey = value;
      } else if (key === 'presharedkey') {
        if (!isKey(value)) fail(n, t('PresharedKey が鍵の形ではありません'));
        p.presharedKey = value;
      } else if (key === 'endpoint') {
        if (!/^(\[[0-9a-fA-F:]+\]|[^\s:]+):\d{1,5}$/.test(value)) fail(n, t('Endpoint は「名前か IP:ポート」の形です'));
        p.endpoint = value;
      } else if (key === 'allowedips') {
        p.allowedIPs.push(...list(value));
      } else if (key === 'persistentkeepalive') {
        const k = value.toLowerCase() === 'off' ? 0 : Number(value);
        if (!Number.isInteger(k) || k < 0 || k > 65535) fail(n, t('PersistentKeepalive が数ではありません'));
        if (k > 0) p.keepalive = k;
      }
    } else {
      fail(n, t('[Interface] か [Peer] の前に設定があります'));
    }
  });
  if (!config.privateKey) throw new NetError('invalid', t('WireGuard の設定に [Interface] の PrivateKey がありません'));
  if (config.addresses.length === 0) throw new NetError('invalid', t('WireGuard の設定に [Interface] の Address がありません'));
  if (config.peers.length === 0) throw new NetError('invalid', t('WireGuard の設定に [Peer] がありません'));
  config.peers.forEach((p, i) => {
    if (!p.publicKey) throw new NetError('invalid', t('WireGuard の設定の {n} 番目の [Peer] に PublicKey がありません', { n: i + 1 }));
    // echo は相手から呼ばれるのを待てない（OS にポートを開けない）ので、相手の入口が要る
    if (!p.endpoint) throw new NetError('invalid', t('WireGuard の設定の {n} 番目の [Peer] に Endpoint がありません', { n: i + 1 }));
    if (p.allowedIPs.length === 0) throw new NetError('invalid', t('WireGuard の設定の {n} 番目の [Peer] に AllowedIPs がありません', { n: i + 1 }));
  });
  return config;
}

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const COMMAND_KEYS = new Set(['kind', 'command', 'direct', 'readyTimeoutSeconds']);

/** コマンドで開く中継の設定（JSON）を読む。読めなければ理由つきの NetError */
export function parseCommandConf(text: string): CommandNetConfig {
  const fail = (message: string): never => {
    throw new NetError('invalid', t('コマンドで開く中継の設定: {message}', { message }));
  };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return fail(t('JSON として読めません（{error}）', { error: e instanceof Error ? e.message : String(e) }));
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(t('JSON のオブジェクトではありません'));
  const o = raw as Record<string, unknown>;
  const unknown = Object.keys(o).filter((k) => !COMMAND_KEYS.has(k));
  if (unknown.length) fail(t('知らない項目です（{list}）', { list: unknown.join(', ') }));
  if (o.kind !== 'command') fail(t('kind は "command" です'));
  const command = o.command;
  if (!Array.isArray(command) || command.length === 0 || command.length > 64 || !command.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 4096)) {
    fail(t('command は空でない文字列の配列です（例: ["ssh", "-N", "-D", "127.0.0.1:{port}", "bastion"]）'));
  }
  const argv = command as string[];
  if (!argv.some((a) => a.includes('{port}'))) fail(t('command のどこかに {port} を書いてください（SOCKS を開くポートを echo が決めて入れます）'));
  const direct = o.direct ?? [];
  if (!Array.isArray(direct) || !direct.every((h) => typeof h === 'string')) fail(t('direct はホスト名の配列です'));
  const hosts = (direct as string[]).map((h) => h.trim().toLowerCase().replace(/\.$/, ''));
  const badHost = hosts.find((h) => !HOSTNAME.test(h) || /\.(?:internal|local|localhost)$/.test(h));
  if (badHost !== undefined) fail(t('direct に書けるのは外のホスト名だけです（IP・ポート・* は書けません）: {host}', { host: badHost }));
  const ready = o.readyTimeoutSeconds;
  if (ready !== undefined && (typeof ready !== 'number' || !Number.isInteger(ready) || ready < 1 || ready > 600)) fail(t('readyTimeoutSeconds は 1〜600 の整数です'));
  return { kind: 'command', command: argv, direct: [...new Set(hosts)], ...(ready !== undefined ? { readyTimeoutSeconds: ready as number } : {}) };
}

/** 接続の中身を読む。{ で始まればコマンドで開く中継（JSON）、それ以外は WireGuard の設定ファイル */
export function parseNetConf(text: string): NetConfig {
  return text.trimStart().startsWith('{') ? parseCommandConf(text) : { kind: 'wireguard', ...parseWireGuardConf(text) };
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe']);
const base = (p: string): string => p.split(/[\\/]/).pop() ?? p;

/**
 * 記録に出してよいコマンドの呼び名（実行ファイルの名前だけ）。シェルを通すときは、シェルに渡した文の最初のコマンドも付ける
 * （例: zsh → gcloud）。引数（ホスト・プロジェクト・鍵の場所）は出さない
 */
export function commandProgram(command: string[]): string {
  const first = base(command[0]);
  if (!SHELLS.has(first.toLowerCase())) return first;
  const i = command.findIndex((a, n) => n > 0 && /^(?:-\w*c|\/c|-command)$/i.test(a));
  const script = i > 0 ? command[i + 1] : undefined;
  const inner = script?.trim().replace(/^exec\s+/, '').split(/\s+/)[0];
  if (!inner) return first;
  // 文にほかのコマンド（; && | 改行 $( など）があれば … を付ける（最初の名前だけで中身を言い切らない）
  return `${first} → ${base(inner.replace(/^["']|["']$/g, ''))}${/[;&|\n`]|\$\(/.test(script ?? '') ? ' …' : ''}`;
}

export const netDir = (userData: string): string => path.join(userData, 'net');
const confPath = (userData: string, name: string): string => path.join(netDir(userData), `${name}.conf`);

function checkName(name: string): void {
  if (!NET_NAME.test(name)) throw new NetError('name', t('接続の名前は英数字と . _ - だけで、64 文字までです（{name}）', { name }));
}

export function summarizeNet(name: string, config: NetConfig): NetSummary {
  if (config.kind === 'command') return { name, kind: 'command', program: commandProgram(config.command), direct: config.direct };
  return {
    name,
    kind: 'wireguard',
    endpoints: config.peers.map((p) => p.endpoint),
    allowedIPs: config.peers.flatMap((p) => p.allowedIPs),
    dns: config.dns,
  };
}

/** 接続の中身（WireGuard の設定ファイルか、コマンドで開く中継の JSON）を、名前を付けてこの PC に置く（同じ名前は置き換え）。読めなければ NetError */
export function saveNetConnection(userData: string, name: string, text: string): NetSummary {
  checkName(name);
  const config = parseNetConf(text);
  fs.mkdirSync(netDir(userData), { recursive: true, mode: 0o700 });
  const file = confPath(userData, name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, sealSession(text), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return summarizeNet(name, config);
}

/** 置いた接続の中身。無ければ null。あるのに開けない（鍵が違う）・壊れていれば NetError */
export function readNetConnection(userData: string, name: string): { text: string; config: NetConfig } | null {
  checkName(name);
  let data: Buffer;
  try {
    data = fs.readFileSync(confPath(userData, name));
  } catch {
    return null;
  }
  const text = openSession(data);
  if (text === null) throw new NetError('unreadable', t('接続「{name}」の中身を開けません（この PC の echo の鍵が変わった可能性があります）。設定ファイルを取り込み直してください', { name }));
  return { text, config: parseNetConf(text) };
}

/** この PC にある接続の一覧（鍵を含まない要約。読めないものは名前だけで error を付ける） */
export function listNetConnections(userData: string): Array<NetSummary | { name: string; error: string }> {
  let files: string[];
  try {
    files = fs.readdirSync(netDir(userData)).filter((f) => f.endsWith('.conf'));
  } catch {
    return [];
  }
  return files
    .map((f) => f.slice(0, -'.conf'.length))
    .filter((name) => NET_NAME.test(name))
    .sort()
    .map((name) => {
      try {
        const found = readNetConnection(userData, name);
        return found ? summarizeNet(name, found.config) : { name, error: t('見つかりません') };
      } catch (e) {
        return { name, error: e instanceof Error ? e.message : String(e) };
      }
    });
}

/** 接続を外す（中身のファイルを消す）。動いている中継口は net-relay の stopNetRelay で止める */
export function removeNetConnection(userData: string, name: string): boolean {
  checkName(name);
  try {
    fs.unlinkSync(confPath(userData, name));
    return true;
  } catch {
    return false;
  }
}
