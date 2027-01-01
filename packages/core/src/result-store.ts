import crypto from 'node:crypto';
import { z } from 'zod';
import { t } from './i18n';

/**
 * 実行の結果（記録と写真）をチームで見るための保存先。echo の公式（ワークスペースの箱）・GCS・S3・Azure Blob を同じ口で扱う。
 *
 * - できるのは 新しく置く・読む・一覧 だけ。上書きと削除の口は持たない（記録は追記だけ）
 * - 場所（ResultPlace）は git で配ってよい値だけ、鍵（ResultKey）は別に受け取る。鍵は理由の文にも URL にも出さない
 * - 自分の置き場へは PC から直接つなぎ、echo のサーバーは通らない
 * - 読んだ中身は、置き場に書ける別の人が作ったもの。使う側で形を確かめ、AI には指示でなく記録として渡す
 * - 各社の SDK は入れず、要る 3 つの口だけを HTTP で叩く（配布物を大きくしないため）
 */

const Bucket = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/);
/** 保存先の中のフォルダ（任意）。前後に / を付けない */
const Folder = z.string().refine((v) => nameOk(v)).optional();

/** 鍵を送る先。https だけ（手元で試すサーバーは http も可）。名前・パスワード・クエリ入りは断る */
const Endpoint = z.string().refine((v) => {
  try {
    const u = new URL(v);
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    return (u.protocol === 'https:' || (local && u.protocol === 'http:')) && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
});

export const ResultPlace = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('echo'), workspace: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }),
  z.object({ kind: z.literal('gcs'), bucket: Bucket, folder: Folder }),
  /** endpoint は S3 互換の置き場（R2・MinIO など）のときだけ */
  z.object({ kind: z.literal('s3'), bucket: Bucket, region: z.string().regex(/^[a-z0-9-]{1,40}$/), folder: Folder, endpoint: Endpoint.optional() }),
  /** container は https://<アカウント>.blob.core.windows.net/<コンテナ> */
  z.object({ kind: z.literal('azure'), container: Endpoint, folder: Folder }),
]);
export type ResultPlace = z.infer<typeof ResultPlace>;

/**
 * 保存先の鍵。for は人がこの鍵を入れた（送ると決めた）ときの場所。場所は git で配られて他人が書き換えられるので、
 * 違う場所には使わせない（openResultStore が送る前に断る。呼ぶ側の確かめ忘れでも鍵と結果が他人の置き場へ行かない）
 */
export type ResultKey = { for: ResultPlace } & ResultCredential;
export type ResultCredential =
  | { kind: 'echo'; server: string; token: () => Promise<string | null> }
  /** サービスアカウントの鍵の JSON（ダウンロードしたそのまま） */
  | { kind: 'gcs'; json: string }
  | { kind: 's3'; accessKeyId: string; secretAccessKey: string; sessionToken?: string }
  /** SAS（コンテナの URL の ? の後ろ） */
  | { kind: 'azure'; sas: string };

export type ResultStoreProblem = 'auth' | 'missing' | 'full' | 'network' | 'failed';
export class ResultStoreError extends Error {
  readonly problem: ResultStoreProblem;
  constructor(problem: ResultStoreProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

export type ResultItem = { name: string; size: number };
export type ResultPage = { items: ResultItem[]; /** 続きがあるとき、次の list に渡す */ next?: string };
export interface ResultStore {
  /** 新しく置く。もうあれば書き換えずに 'exists'（送り直しなら済みとみなせる） */
  put(name: string, data: Uint8Array, type?: string): Promise<'created' | 'exists'>;
  /** 無ければ null */
  get(name: string): Promise<Buffer | null>;
  /** prefix で始まるものを 1 ページ分 */
  list(prefix: string, next?: string): Promise<ResultPage>;
}

export type ResultFetch = (url: string, init: { method: string; headers: { [name: string]: string }; body?: Uint8Array; redirect: 'error'; signal: AbortSignal }) => Promise<Response>;
export type ResultStoreOptions = {
  fetch?: ResultFetch;
  now?: () => Date;
  /** テスト用: GCS の API の場所 */
  gcsApi?: string;
};

const TIMEOUT_MS = 60_000;
const GCS_API = 'https://storage.googleapis.com';
const GCS_TOKEN = 'https://oauth2.googleapis.com/token';
const AZURE_VERSION = '2021-08-06';

/** 置けるものの名前。公式の箱の規則（packages/protocol の README）と同じにし、どの保存先でもそのまま URL に書けるようにする */
function nameOk(name: string): boolean {
  const parts = name.split('/');
  return name.length <= 512 && parts.length <= 8 && parts.every((s) => /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/.test(s) && !s.endsWith('.__gen'));
}
function checkName(name: string): string {
  if (!nameOk(name)) throw new ResultStoreError('failed', t('結果の保存先に置けない名前です'));
  return name;
}
/** 一覧の始まり。最後の / と、名前の途中で切れたものも許す */
function checkPrefix(prefix: string): string {
  if (prefix !== '') checkName(prefix.replace(/\/$/, ''));
  return prefix;
}

/** 応答を理由へ。本文・URL は入れない（SAS や署名が混ざりうる） */
function problemOf(status: number): ResultStoreError {
  if (status === 401 || status === 403) return new ResultStoreError('auth', t('結果の保存先が鍵を受け付けませんでした（権限か期限を確かめてください）'));
  if (status === 404) return new ResultStoreError('missing', t('結果の保存先が見つかりません'));
  return new ResultStoreError('failed', t('結果の保存先が失敗しました（{status}）', { status }));
}

type Send = (method: string, url: string, headers?: { [name: string]: string }, body?: Uint8Array) => Promise<Response>;

function sender(o: ResultStoreOptions): Send {
  const f: ResultFetch = o.fetch ?? ((url, init) => fetch(url, init as RequestInit));
  return async (method, url, headers = {}, body) => {
    try {
      // 転送は追わない（鍵つきの要求を別の場所へ送らない）
      return await f(url, { method, headers, ...(body ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new ResultStoreError('network', t('結果の保存先に接続できませんでした'));
    }
  };
}

const bytes = async (r: Response): Promise<Buffer> => {
  try {
    return Buffer.from(await r.arrayBuffer());
  } catch {
    throw new ResultStoreError('network', t('結果の保存先に接続できませんでした'));
  }
};
const badReply = () => new ResultStoreError('failed', t('結果の保存先の応答を読めませんでした'));
async function jsonOf<T>(r: Response): Promise<T> {
  const text = (await bytes(r)).toString('utf8');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw badReply();
  }
}

const unxml = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]!);
const tagOf = (xml: string, name: string): string | undefined => {
  const v = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];
  return v === undefined ? undefined : unxml(v);
};
const blocks = (xml: string, name: string): string[] => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]!);

/** 保存先の中のフォルダを付け外しする */
function inFolder(folder: string | undefined) {
  const base = folder ? `${folder}/` : '';
  return {
    key: (name: string) => base + checkName(name),
    prefix: (p: string) => base + checkPrefix(p),
    /** 一覧の 1 件。echo が置かない名前（人が置いたものなど）は捨てる */
    items: (all: Array<{ name?: string; size: number }>): ResultItem[] =>
      all.flatMap(({ name, size }) => {
        if (!name?.startsWith(base)) return [];
        const rel = name.slice(base.length);
        return nameOk(rel) && Number.isFinite(size) ? [{ name: rel, size }] : [];
      }),
  };
}

const query = (q: { [k: string]: string | undefined }) =>
  Object.entries(q)
    .filter((e): e is [string, string] => e[1] !== undefined)
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

const sha256 = (d: string | Uint8Array) => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (key: string | Buffer, d: string) => crypto.createHmac('sha256', key).update(d).digest();

/** AWS の署名（Signature Version 4）のヘッダー。url のクエリは query() で並べたもの */
export function signS3(
  req: { method: string; url: string; headers: { [name: string]: string }; body?: Uint8Array },
  key: { accessKeyId: string; secretAccessKey: string; sessionToken?: string },
  region: string,
  at: Date,
): { [name: string]: string } {
  const u = new URL(req.url);
  const time = at.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = time.slice(0, 8);
  const hash = sha256(req.body ?? '');
  const headers: { [name: string]: string } = {
    ...Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v])),
    'x-amz-content-sha256': hash,
    'x-amz-date': time,
    ...(key.sessionToken ? { 'x-amz-security-token': key.sessionToken } : {}),
  };
  const signed: { [name: string]: string } = { ...headers, host: u.host };
  const names = Object.keys(signed).sort();
  const canonical = [req.method, u.pathname, u.search.slice(1), ...names.map((n) => `${n}:${signed[n]!.trim()}`), '', names.join(';'), hash].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const secret = hmac(hmac(hmac(hmac(`AWS4${key.secretAccessKey}`, day), region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', secret).update(['AWS4-HMAC-SHA256', time, scope, sha256(canonical)].join('\n')).digest('hex');
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${key.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

function s3Store(place: Extract<ResultPlace, { kind: 's3' }>, key: Extract<ResultKey, { kind: 's3' }>, o: ResultStoreOptions): ResultStore {
  const send = sender(o);
  const at = inFolder(place.folder);
  // バケット名に . があるとホスト名の証明書が合わないので、そのときと互換の置き場はパスに書く
  const base = place.endpoint
    ? `${place.endpoint.replace(/\/+$/, '')}/${place.bucket}`
    : place.bucket.includes('.')
      ? `https://s3.${place.region}.amazonaws.com/${place.bucket}`
      : `https://${place.bucket}.s3.${place.region}.amazonaws.com`;
  const call = (method: string, url: string, headers: { [name: string]: string } = {}, body?: Uint8Array) =>
    send(method, url, signS3({ method, url, headers, ...(body ? { body } : {}) }, key, place.region, o.now?.() ?? new Date()), body);
  return {
    async put(name, data, type = 'application/octet-stream') {
      const r = await call('PUT', `${base}/${at.key(name)}`, { 'content-type': type, 'if-none-match': '*' }, data);
      if (r.status === 412) return 'exists';
      if (!r.ok) throw problemOf(r.status);
      return 'created';
    },
    async get(name) {
      const r = await call('GET', `${base}/${at.key(name)}`);
      if (r.status === 404) {
        // バケットごと無いのを「まだ無い」と取り違えない
        if (tagOf((await bytes(r)).toString('utf8'), 'Code') === 'NoSuchBucket') throw problemOf(404);
        return null;
      }
      if (!r.ok) throw problemOf(r.status);
      return bytes(r);
    },
    async list(prefix, next) {
      const r = await call('GET', `${base}/?${query({ 'list-type': '2', prefix: at.prefix(prefix), 'continuation-token': next })}`);
      if (!r.ok) throw problemOf(r.status);
      const xml = (await bytes(r)).toString('utf8');
      if (!xml.includes('<ListBucketResult')) throw badReply();
      const more = tagOf(xml, 'IsTruncated') === 'true' ? tagOf(xml, 'NextContinuationToken') : undefined;
      return { items: at.items(blocks(xml, 'Contents').map((b) => ({ name: tagOf(b, 'Key'), size: Number(tagOf(b, 'Size')) }))), ...(more ? { next: more } : {}) };
    },
  };
}

function gcsStore(place: Extract<ResultPlace, { kind: 'gcs' }>, key: Extract<ResultKey, { kind: 'gcs' }>, o: ResultStoreOptions): ResultStore {
  const send = sender(o);
  const at = inFolder(place.folder);
  const api = o.gcsApi ?? GCS_API;
  const now = () => (o.now?.() ?? new Date()).getTime();
  let held: { token: string; until: number } | null = null;
  const token = async (): Promise<string> => {
    if (held && now() < held.until) return held.token;
    const badKey = () => new ResultStoreError('auth', t('GCS の鍵（サービスアカウントの JSON）を読めませんでした'));
    let assertion: string;
    try {
      const k = JSON.parse(key.json) as { client_email?: unknown; private_key?: unknown };
      if (typeof k.client_email !== 'string' || typeof k.private_key !== 'string') throw badKey();
      const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
      const iat = Math.floor(now() / 1000);
      // 送り先は決まった場所だけ（鍵の JSON の token_uri は使わない）
      const head = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/devstorage.read_write', aud: GCS_TOKEN, iat, exp: iat + 3600 })}`;
      assertion = `${head}.${crypto.sign('sha256', Buffer.from(head), k.private_key).toString('base64url')}`;
    } catch {
      throw badKey();
    }
    const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString();
    const r = await send('POST', GCS_TOKEN, { 'content-type': 'application/x-www-form-urlencoded' }, Buffer.from(body));
    // 鍵が消された・違うときは 400 で返る
    if (!r.ok) throw problemOf(r.status === 400 ? 401 : r.status);
    const v = await jsonOf<{ access_token?: unknown; expires_in?: unknown }>(r);
    if (typeof v.access_token !== 'string') throw badReply();
    held = { token: v.access_token, until: now() + (Number(v.expires_in) || 3600) * 1000 - 60_000 };
    return held.token;
  };
  const auth = async () => ({ authorization: `Bearer ${await token()}` });
  const objects = `/storage/v1/b/${place.bucket}/o`;
  return {
    async put(name, data, type = 'application/octet-stream') {
      const url = `${api}/upload${objects}?${query({ uploadType: 'media', ifGenerationMatch: '0', name: at.key(name) })}`;
      const r = await send('POST', url, { ...(await auth()), 'content-type': type }, data);
      if (r.status === 412) return 'exists';
      // 作るだけの権限の鍵では、もうあるものへ置くと 412 でなく 403 になりうる。あるかを見て、送り直しを失敗にしない
      if (r.status === 403 && (await send('GET', `${api}${objects}/${encodeURIComponent(at.key(name))}?fields=size`, await auth())).ok) return 'exists';
      if (!r.ok) throw problemOf(r.status);
      return 'created';
    },
    async get(name) {
      const r = await send('GET', `${api}${objects}/${encodeURIComponent(at.key(name))}?alt=media`, await auth());
      if (r.status === 404) return null;
      if (!r.ok) throw problemOf(r.status);
      return bytes(r);
    },
    async list(prefix, next) {
      const r = await send('GET', `${api}${objects}?${query({ prefix: at.prefix(prefix), pageToken: next, fields: 'items(name,size),nextPageToken' })}`, await auth());
      if (!r.ok) throw problemOf(r.status);
      const v = await jsonOf<{ items?: Array<{ name?: string; size?: string }>; nextPageToken?: string }>(r);
      return { items: at.items((v.items ?? []).map((i) => ({ ...(i.name ? { name: i.name } : {}), size: Number(i.size) }))), ...(v.nextPageToken ? { next: v.nextPageToken } : {}) };
    },
  };
}

function azureStore(place: Extract<ResultPlace, { kind: 'azure' }>, key: Extract<ResultKey, { kind: 'azure' }>, o: ResultStoreOptions): ResultStore {
  const send = sender(o);
  const at = inFolder(place.folder);
  const base = place.container.replace(/\/+$/, '');
  const sas = key.sas.trim().replace(/^\?/, '');
  const version = { 'x-ms-version': AZURE_VERSION };
  const code = (r: Response) => r.headers.get('x-ms-error-code');
  return {
    async put(name, data, type = 'application/octet-stream') {
      const r = await send('PUT', `${base}/${at.key(name)}?${sas}`, { ...version, 'x-ms-blob-type': 'BlockBlob', 'content-type': type, 'if-none-match': '*' }, data);
      // 409 はコンテナを消している途中などでも返るので、もうあるときだけを済みにする
      if (r.status === 412 || (r.status === 409 && code(r) === 'BlobAlreadyExists')) return 'exists';
      // 作るだけの権限の SAS では、もうあるものへ置くと 403 になる。あるかを見て、送り直しを失敗にしない
      if (r.status === 403 && (await send('HEAD', `${base}/${at.key(name)}?${sas}`, version)).ok) return 'exists';
      if (!r.ok) throw problemOf(r.status);
      return 'created';
    },
    async get(name) {
      const r = await send('GET', `${base}/${at.key(name)}?${sas}`, version);
      if (r.status === 404 && code(r) !== 'ContainerNotFound') return null;
      if (!r.ok) throw problemOf(r.status);
      return bytes(r);
    },
    async list(prefix, next) {
      const r = await send('GET', `${base}?${query({ restype: 'container', comp: 'list', prefix: at.prefix(prefix), marker: next })}&${sas}`, version);
      if (!r.ok) throw problemOf(r.status);
      const xml = (await bytes(r)).toString('utf8');
      if (!xml.includes('<EnumerationResults')) throw badReply();
      const more = tagOf(xml, 'NextMarker');
      return { items: at.items(blocks(xml, 'Blob').map((b) => ({ name: tagOf(b, 'Name'), size: Number(tagOf(b, 'Content-Length')) }))), ...(more ? { next: more } : {}) };
    },
  };
}

/** echo の公式（ワークスペースの箱。約束ごとは packages/protocol の workspace-blobs） */
function echoStore(place: Extract<ResultPlace, { kind: 'echo' }>, key: Extract<ResultKey, { kind: 'echo' }>, o: ResultStoreOptions): ResultStore {
  const send = sender(o);
  const base = `${key.server.replace(/\/+$/, '')}/v1/workspaces/${place.workspace}/blobs`;
  const call = async (method: string, url: string, headers: { [name: string]: string } = {}, body?: Uint8Array) => {
    const token = await key.token();
    if (!token) throw new ResultStoreError('auth', t('サインインしていません'));
    const r = await send(method, url, { ...headers, authorization: `Bearer ${token}` }, body);
    if (r.status !== 403) return r;
    const why = await jsonOf<{ error?: unknown }>(r).catch(() => null);
    if (why?.error === 'over_quota') throw new ResultStoreError('full', t('ワークスペースの結果の置き場がいっぱいです'));
    if (why?.error === 'not_available') throw new ResultStoreError('auth', t('このワークスペースのプランでは結果の置き場を使えません'));
    throw problemOf(403);
  };
  return {
    async put(name, data, type = 'application/octet-stream') {
      const r = await call('PUT', `${base}/${checkName(name)}`, { 'content-type': type, 'if-none-match': '*' }, data);
      if (r.status === 412) return 'exists';
      if (!r.ok) throw problemOf(r.status);
      return 'created';
    },
    async get(name) {
      const r = await call('GET', `${base}/${checkName(name)}`);
      if (r.status === 404) return null;
      if (!r.ok) throw problemOf(r.status);
      return bytes(r);
    },
    async list(prefix, next) {
      const r = await call('GET', `${base}?${query({ prefix: checkPrefix(prefix), after: next })}`);
      if (!r.ok) throw problemOf(r.status);
      const v = await jsonOf<{ items?: Array<{ name?: string; size?: number }>; next?: string }>(r);
      if (!Array.isArray(v?.items)) throw badReply();
      return { items: inFolder(undefined).items(v.items.map((i) => ({ ...(i.name ? { name: i.name } : {}), size: Number(i.size) }))), ...(v.next ? { next: v.next } : {}) };
    },
  };
}

/** 同じ場所か（書いた順や知らない項目の違いは見ない） */
export const sameResultPlace = (a: ResultPlace, b: ResultPlace) => JSON.stringify(ResultPlace.parse(a)) === JSON.stringify(ResultPlace.parse(b));

/** 保存先を開く。つながるかはここでは確かめない（GCS はバケットが無くても get は null。つなぐ設定では list を 1 回呼ぶ） */
export function openResultStore(place: ResultPlace, key: ResultKey, o: ResultStoreOptions = {}): ResultStore {
  if (!sameResultPlace(place, key.for)) throw new ResultStoreError('auth', t('結果の保存先が、鍵を入れたときと変わっています。送り先を確かめて、もう一度つないでください'));
  if (place.kind === 'echo' && key.kind === 'echo') return echoStore(place, key, o);
  if (place.kind === 'gcs' && key.kind === 'gcs') return gcsStore(place, key, o);
  if (place.kind === 's3' && key.kind === 's3') return s3Store(place, key, o);
  if (place.kind === 'azure' && key.kind === 'azure') return azureStore(place, key, o);
  throw new ResultStoreError('auth', t('結果の保存先と鍵の種類が合いません'));
}
