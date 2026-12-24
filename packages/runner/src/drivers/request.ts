import { SECRET_ENV_PREFIX, blockedSite, resolveSecretFor, type Step } from '@gnosis-echo/core';
import dns from 'node:dns/promises';
import net from 'node:net';
import { t } from '../i18n';

type RequestStep = Extract<Step, { action: 'request' }>;

const MAX_BODY = 1_000_000;

/** `data.items.0.id` の道筋で JSON の値を取り出す。無ければ null。文字・数・真偽は文字にする */
export function pickJson(text: string, pathExpr: string): string | null {
  let cur: unknown;
  try {
    cur = JSON.parse(text);
  } catch {
    return null;
  }
  for (const key of pathExpr.split('.')) {
    if (cur === null || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[key];
  }
  if (typeof cur === 'string') return cur;
  if (typeof cur === 'number' || typeof cur === 'boolean') return String(cur);
  return null;
}

/** 証跡・エラーに出す URL（クエリと認証情報は伏せる） */
export function shownUrl(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

// クラウドの VM・CI で動かしたとき、その機械の資格情報を渡すメタデータの口（リンクローカル）。テスト先がここにあることは無い。
// 手元（loopback）・社内（私設アドレス）は開発中のテスト先としてふつうに使うので止めない
const LINK_LOCAL = new net.BlockList();
LINK_LOCAL.addSubnet('169.254.0.0', 16, 'ipv4');
LINK_LOCAL.addSubnet('fe80::', 10, 'ipv6');
LINK_LOCAL.addAddress('fd00:ec2::254', 'ipv6');
const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata.goog']);

/** IP の文字がリンクローカル（メタデータの口）か。::ffff:169.254.x.x の形も見る */
export function isLinkLocal(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  const addr = mapped ?? ip;
  const kind = net.isIP(addr);
  return kind !== 0 && LINK_LOCAL.check(addr, kind === 4 ? 'ipv4' : 'ipv6');
}

/** 送り先がメタデータの口なら断る（名前で・引いたアドレスで）。名前を引けないときは fetch に任せる */
export async function refuseMetadata(url: URL, lookup: (host: string) => Promise<Array<{ address: string }>> = (h) => dns.lookup(h, { all: true })): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  const refuse = () => new Error(t('request はクラウドのメタデータの口（{host}）へは送れません', { host }));
  if (METADATA_HOSTS.has(host) || isLinkLocal(host)) throw refuse();
  if (net.isIP(host)) return;
  const found = await lookup(host).catch(() => []);
  if (found.some((a) => isLinkLocal(a.address))) throw refuse();
}

/**
 * HTTP リクエストを送る。秘密は送り先の origin が許可されているものだけ付け、リダイレクトは辿らない（秘密を別の所へ運ばない）。
 * 取り出した値は onTook に渡す。ヘッダ・本文・応答は証跡にもエラーにも出さない
 */
export async function execRequest(
  step: RequestStep,
  /** 相対 URL を解決する（/ で始まるものは基準の URL から） */
  resolve: (url: string) => string,
  timeoutMs: number,
  onTook: (name: string, value: string, origins?: string[]) => void,
  isCancelled?: () => boolean,
  /** メールから取った値は、送り先がその値を許した origin のときだけ送る（違えば throw） */
  assertMail?: (destination: string) => void,
  /** 送った結果（method・クエリ無しの URL・状態コード）。証跡に残す */
  report?: (r: { method: string; url: string; status: number }) => void,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(step.url.startsWith('/') ? resolve(step.url) : step.url);
  } catch {
    throw new Error(t('URL として読めません: {url}', { url: step.url.split('?')[0] }));
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(t('request は http(s) の URL だけ送れます'));
  // 取り出せなかった値が {{名前}} のまま残っていたら送らない（消す・作るを宙ぶらりんな値で送らない）
  const open = /\{\{[A-Za-z_][A-Za-z0-9_]*\}\}/.exec(JSON.stringify([step.url, step.body, step.headers]));
  if (open) throw new Error(t('値 {name} が取り出せていないので送りません', { name: open[0] }));
  assertMail?.(url.href);
  if (blockedSite(url.href)) throw new Error(t('このサイトは開けません（{path}）', { path: shownUrl(url) }));
  await refuseMetadata(url);

  const headers: Record<string, string> = {};
  const secrets: string[] = [];
  for (const [name, v] of Object.entries(step.headers ?? {})) {
    if (typeof v === 'string') {
      headers[name] = v;
      continue;
    }
    const secret = resolveSecretFor(v.valueFrom, url.origin);
    if (!secret) {
      throw new Error(
        t('秘密 "{name}" が見つかりません。`gnosis-echo secret set {name}` で登録するか、環境変数 {env} を設定してください', {
          name: v.valueFrom,
          env: `${SECRET_ENV_PREFIX}${v.valueFrom}`,
        }),
      );
    }
    secrets.push(secret.value);
    headers[name] = `${v.prefix ?? ''}${secret.value}`;
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const poll = setInterval(() => {
    if (isCancelled?.()) ac.abort();
  }, 500);
  let status: number;
  let text: string;
  try {
    const res = await fetch(url, { method: step.method, headers, body: step.body, redirect: 'manual', signal: ac.signal });
    status = res.status;
    text = (await res.text()).slice(0, MAX_BODY);
  } catch (e) {
    const msg = ac.signal.aborted ? t('{s} 秒以内に応答がありませんでした', { s: Math.round(timeoutMs / 1000) }) : (e as Error).cause ? String(((e as Error).cause as Error).message ?? '') : (e as Error).message;
    throw new Error(`${step.method} ${shownUrl(url)}: ${secrets.reduce((m, s) => m.split(s).join('[secret]'), msg)}`);
  } finally {
    clearTimeout(timer);
    clearInterval(poll);
  }

  report?.({ method: step.method, url: shownUrl(url), status });
  const ok = step.status !== undefined ? status === step.status : status >= 200 && status < 300;
  if (!ok) {
    if (status >= 300 && status < 400) throw new Error(t('{method} {url} は {status} で別の場所を指しています。リダイレクトは辿らないので、URL を行き先に直してください', { method: step.method, url: shownUrl(url), status: String(status) }));
    throw new Error(t('{method} {url} の状態コードは {status} でした（期待: {want}）', { method: step.method, url: shownUrl(url), status: String(status), want: step.status !== undefined ? String(step.status) : '2xx' }));
  }
  const take = step.take;
  if (take) {
    const value = take.json !== undefined ? pickJson(text, take.json) : (() => {
      const m = new RegExp(take.pattern!).exec(text);
      return m ? (m[1] ?? m[0]) : null;
    })();
    if (value === null) throw new Error(t('応答に値「{name}」の取り出し先がありません', { name: take.name }));
    // secret: true の値（新しいトークン等）は、取った送り先の origin にだけ使える
    onTook(take.name, value, take.secret ? [url.origin] : undefined);
  }
}
