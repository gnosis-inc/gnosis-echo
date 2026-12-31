/**
 * URL が指す資料を 1 件だけ取ってくる（AI への依頼に添える用）。
 *
 * 参照（refs-remote）は「フォルダごとキャッシュに落として検索する」ためのもの。こちらは
 * 利用者がその場で貼った URL・選んだファイルを 1 件読むだけで、この関数自身はディスクに書かない。
 * ただし添付になった資料は、会話の記録として中身ごと端末に保存され、発言のたびに AI へ送られる（chat-store.ts）。
 *
 * - Notion のページ / データベース … 接続（Integration トークン）で API から読み、markdown にする
 * - Google ドライブ（ドキュメント / スプレッドシート / スライド / 置いてあるファイル）
 *   … 接続（サービスアカウント）で書き出す。中身の解釈は受け取り側に任せる
 * - それ以外の Web ページ … 認証なしで取る
 *
 * トークンを付けるのは api.notion.com と www.googleapis.com だけ（URL のホストには付けない）。
 * **読み取りだけ**で、書き込み系 API は呼ばない。
 */
import { connectionToken, driveServiceAccountToken } from './connections';
import { googleAccessToken, googlePickedToken } from './google-oauth';
import { urlLooksLikeLogin } from './login-wall';
import { api, notionBlockLines, notionPageId } from './refs-remote';
import { t } from './i18n';

export type RemoteDoc =
  /** そのまま読める文字。 */
  | ({ kind: 'text'; name: string; text: string } & ReadWith)
  /** ファイルの中身。何のファイルかは受け取り側が中身を見て決める。 */
  | ({ kind: 'bytes'; name: string; bytes: Uint8Array; contentType: string } & ReadWith)
  /** Google ドライブのフォルダ。1 件の資料ではないので、中から選んでもらう。 */
  | { kind: 'folder'; id: string; name: string };

/**
 * Google ドライブをサービスアカウントの鍵で読んだ印。利用者が自分で用意した鍵なので、送り先を絞らない。
 * 印の無いドライブの資料は Google のログインで読んだものとして扱い、送り先を絞る（印を付け忘れても絞る側に倒れる）。
 */
type ReadWith = { readWith?: 'service-account' };

export type RemoteService = 'notion' | 'gdrive' | 'web';

/** 1 件の大きさの上限。 */
const MAX_BYTES = 20 * 1024 * 1024;
const NOTION_VERSION = '2022-06-28';
/** データベースから読む行数の上限。 */
const MAX_DB_ROWS = 300;

/** URL がどのサービスのものか。http(s) 以外は受け付けない。 */
export function remoteService(url: string): RemoteService {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(t('URL として読めません'));
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(t('http(s) の URL だけを読めます'));
  const host = u.hostname.toLowerCase();
  const under = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (under('notion.so') || under('notion.site') || under('notion.com')) return 'notion';
  if (host === 'drive.google.com' || host === 'docs.google.com') return 'gdrive';
  return 'web';
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---- Notion ----

type RichText = Array<{ plain_text?: string }>;
const plain = (rt: unknown): string => ((rt as RichText | undefined) ?? []).map((r) => r.plain_text ?? '').join('');

/** プロパティの値を 1 行の文字にする。知らない型は空にする（壊れた表にしない）。 */
function propertyText(p: Record<string, unknown> | undefined): string {
  if (!p) return '';
  const v = p[String(p.type)] as unknown;
  if (v === null || v === undefined) return '';
  switch (p.type) {
    case 'title':
    case 'rich_text':
      return plain(v);
    case 'number':
    case 'url':
    case 'email':
    case 'phone_number':
    case 'created_time':
    case 'last_edited_time':
      return String(v);
    case 'checkbox':
      return v ? '✓' : '';
    case 'select':
    case 'status':
      return (v as { name?: string }).name ?? '';
    case 'multi_select':
      return (v as Array<{ name?: string }>).map((x) => x.name ?? '').join(', ');
    case 'date': {
      const d = v as { start?: string; end?: string | null };
      return d.end ? `${d.start} → ${d.end}` : (d.start ?? '');
    }
    case 'people':
    case 'files':
      return (v as Array<{ name?: string }>).map((x) => x.name ?? '').join(', ');
    case 'created_by':
    case 'last_edited_by':
      return (v as { name?: string }).name ?? '';
    case 'unique_id': {
      const id = v as { prefix?: string | null; number?: number };
      return `${id.prefix ? `${id.prefix}-` : ''}${id.number ?? ''}`;
    }
    case 'formula':
    case 'rollup': {
      // 中に type 付きの値がもう一段入っている
      const inner = v as Record<string, unknown>;
      if (inner.type === 'array') {
        return ((inner.array as Array<Record<string, unknown>>) ?? []).map(propertyText).filter(Boolean).join(', ');
      }
      return propertyText(inner);
    }
    case 'string':
    case 'boolean':
      return String(v);
    default:
      return '';
  }
}

/** 表のセルに入れられる形にする（タブ区切り・1 行 1 レコードを保つ）。 */
const cell = (s: string): string => s.replace(/\r?\n/g, ' ⏎ ').replace(/\t/g, ' ');

/** データベースの行を、タイトル列を先頭にしたタブ区切りの表にする。 */
export async function notionDatabaseLines(id: string, headers: Record<string, string>): Promise<string[]> {
  type Row = { properties?: Record<string, Record<string, unknown>> };
  const rows: Row[] = [];
  let cursor: string | undefined;
  let more = false;
  do {
    const res = await api(`https://api.notion.com/v1/databases/${id}/query`, { ...headers, 'Content-Type': 'application/json' }, {
      method: 'POST',
      body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
    });
    rows.push(...((res.results ?? []) as Row[]));
    more = Boolean(res.has_more);
    cursor = more ? String(res.next_cursor) : undefined;
  } while (cursor && rows.length < MAX_DB_ROWS);
  if (rows.length === 0) return [t('（行がありません）')];

  const columns: string[] = [];
  for (const row of rows) {
    for (const [name, p] of Object.entries(row.properties ?? {})) {
      if (columns.includes(name)) continue;
      if (p.type === 'title') columns.unshift(name);
      else columns.push(name);
    }
  }
  const lines = [columns.map(cell).join('\t')];
  for (const row of rows.slice(0, MAX_DB_ROWS)) {
    lines.push(columns.map((c) => cell(propertyText(row.properties?.[c]))).join('\t'));
  }
  if (more || rows.length > MAX_DB_ROWS) lines.push(t('（{n} 行までを読みました。続きは含まれていません）', { n: MAX_DB_ROWS }));
  return lines;
}

/** Notion のページかデータベースを 1 件、文字にして返す。 */
export async function notionDocument(url: string, headers: Record<string, string>): Promise<RemoteDoc> {
  const id = notionPageId(url);
  let page: Record<string, unknown>;
  try {
    page = await api(`https://api.notion.com/v1/pages/${id}`, headers);
  } catch (pageError) {
    // データベースの URL はページとしては引けない
    let db: Record<string, unknown>;
    try {
      db = await api(`https://api.notion.com/v1/databases/${id}`, headers);
    } catch {
      throw new Error(
        t('Notion のページを読めませんでした。ページ右上の「…」→「コネクト」で Integration を追加してあるか確かめてください（{error}）', { error: message(pageError) }),
      );
    }
    const title = plain(db.title) || t('Notion データベース');
    return { kind: 'text', name: title, text: [`# ${title}`, '', ...(await notionDatabaseLines(id, headers))].join('\n') };
  }

  const properties = (page.properties ?? {}) as Record<string, Record<string, unknown>>;
  const title = propertyText(Object.values(properties).find((p) => p.type === 'title')) || t('Notion ページ');
  // データベースの 1 行でもあるページは、プロパティ（状態・担当など）も資料の一部
  const props = Object.entries(properties)
    .filter(([, p]) => p.type !== 'title')
    .map(([name, p]) => [name, propertyText(p)] as const)
    .filter(([, value]) => value)
    .map(([name, value]) => `- ${name}: ${cell(value)}`);
  const body = await notionBlockLines(id, headers, {
    childPage: (child) => [t('→ 子ページ「{title}」（中身は含めていません）', { title: child.title })],
    childDatabase: async (child) => {
      const rows = await notionDatabaseLines(child.id, headers).catch((e) => [t('（読めませんでした: {error}）', { error: message(e) })]);
      return ['', t('## データベース「{title}」', { title: child.title }), ...rows, ''];
    },
  });
  return {
    kind: 'text',
    name: title,
    // 末尾の空行だけ落とす（表の最後の行のタブは列の位置なので残す）
    text: [`# ${title}`, ...props, '', ...body].join('\n').replace(/\n+$/, ''),
  };
}

// ---- Google ドライブ ----

export type DriveEntry = {
  id: string;
  name: string;
  mimeType: string;
  folder: boolean;
  modifiedTime?: string;
};

const FOLDER_MIME = 'application/vnd.google-apps.folder';

/**
 * Google のファイル（実体を持たない）を書き出す形式。
 * - ドキュメントは markdown（見出し・表が残る）
 * - スプレッドシートは xlsx（csv は先頭のシートしか出ない。xlsx なら全シートが入る）
 * - スライドは PDF（図が主役のことが多い。文字だけでは伝わらない）
 */
const GOOGLE_EXPORTS: Record<string, { mime: string; ext: string; text?: boolean }> = {
  'application/vnd.google-apps.document': { mime: 'text/markdown', ext: '', text: true },
  'application/vnd.google-apps.spreadsheet': {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: '.xlsx',
  },
  'application/vnd.google-apps.presentation': { mime: 'application/pdf', ext: '.pdf' },
  'application/vnd.google-apps.drawing': { mime: 'image/png', ext: '.png' },
};

/** ドライブの id（URL や API から来る値）。クエリやパスに埋めるので形を確かめる。 */
function driveId(id: string): string {
  if (!/^[\w-]{5,}$/.test(id)) throw new Error(t('Google ドライブの id として読めません'));
  return id;
}

/** Google ドライブ / ドキュメントの URL からファイル・フォルダの id を取り出す。 */
export function driveFileId(url: string): string {
  const u = new URL(url);
  const id =
    u.pathname.match(/\/folders\/([\w-]+)/)?.[1] ?? u.pathname.match(/\/d\/([\w-]+)/)?.[1] ?? u.searchParams.get('id');
  if (!id) throw new Error(t('Google ドライブの URL からファイルを読み取れません（ファイルを開いたときの URL を貼ってください）'));
  return driveId(id);
}

/** 応答の本体を上限付きで読む。 */
async function readCapped(res: Response, what: string): Promise<Uint8Array> {
  const tooBig = new Error(t('{what} は大きすぎます（{n}MB まで）', { what, n: MAX_BYTES / 1024 / 1024 }));
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw tooBig;
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      void reader.cancel();
      throw tooBig;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** ドライブのファイルを 1 件取る。Google のファイルは読める形式に書き出す。 */
export async function driveDocument(id: string, headers: Record<string, string>, unreadable?: (error: string) => string): Promise<RemoteDoc> {
  const base = `https://www.googleapis.com/drive/v3/files/${driveId(id)}`;
  let meta: { id: string; name: string; mimeType: string; size?: string };
  try {
    meta = (await api(`${base}?fields=id,name,mimeType,size&supportsAllDrives=true`, headers)) as typeof meta;
  } catch (e) {
    throw new Error(
      unreadable
        ? unreadable(message(e))
        : t('Google ドライブのファイルを読めませんでした。ファイル（か入っているフォルダ）を接続のサービスアカウントに共有してあるか確かめてください（{error}）', { error: message(e) }),
    );
  }
  if (meta.mimeType === FOLDER_MIME) return { kind: 'folder', id: meta.id, name: meta.name };

  const exp = GOOGLE_EXPORTS[meta.mimeType];
  if (!exp && meta.mimeType.startsWith('application/vnd.google-apps.')) {
    throw new Error(t('「{name}」はこの種類の Google ファイルで、読めません（ドキュメント・スプレッドシート・スライドに対応）', { name: meta.name }));
  }
  if (!exp && Number(meta.size ?? 0) > MAX_BYTES) {
    throw new Error(t('「{name}」は大きすぎます（{n}MB まで）', { name: meta.name, n: MAX_BYTES / 1024 / 1024 }));
  }
  const res = await fetch(exp ? `${base}/export?mimeType=${encodeURIComponent(exp.mime)}` : `${base}?alt=media&supportsAllDrives=true`, {
    headers,
  });
  if (!res.ok) {
    throw new Error(t('「{name}」を取得できませんでした: {status} {body}', { name: meta.name, status: res.status, body: (await res.text()).slice(0, 200) }));
  }
  if (exp?.text) return { kind: 'text', name: meta.name, text: await res.text() };
  return {
    kind: 'bytes',
    name: meta.name + (exp?.ext ?? ''),
    bytes: await readCapped(res, t('「{name}」', { name: meta.name })),
    contentType: exp?.mime ?? meta.mimeType,
  };
}

/**
 * ドライブの中を一覧する（選ぶ画面用）。フォルダが先、新しい順、100 件まで。
 * - query あり … 名前で探す（見える範囲すべて）
 * - folderId あり … そのフォルダの中
 * - どちらも無し … 入口: 共有ドライブと、直接共有されているもの
 */
export async function driveList(
  opts: { folderId?: string; query?: string },
  headers: Record<string, string>,
): Promise<DriveEntry[]> {
  const query = opts.query?.trim();
  const where = query
    ? `name contains '${query.replace(/[\\']/g, '\\$&')}'`
    : opts.folderId
      ? `'${driveId(opts.folderId)}' in parents`
      : 'sharedWithMe = true';
  const params = new URLSearchParams({
    q: `${where} and trashed = false`,
    fields: 'files(id,name,mimeType,modifiedTime)',
    orderBy: 'folder,modifiedTime desc',
    pageSize: '100',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    corpora: 'allDrives',
  });
  const res = await api(`https://www.googleapis.com/drive/v3/files?${params}`, headers);
  const files = ((res.files ?? []) as Array<Omit<DriveEntry, 'folder'>>).map((f) => ({
    ...f,
    folder: f.mimeType === FOLDER_MIME,
  }));
  if (query || opts.folderId) return files;
  // 共有ドライブは「共有されているもの」には出ないので、入口に並べる
  const drives = await api('https://www.googleapis.com/drive/v3/drives?pageSize=100&fields=drives(id,name)', headers).catch(
    () => ({}) as Record<string, unknown>,
  );
  const shared = ((drives.drives ?? []) as Array<{ id: string; name: string }>).map((d) => ({
    id: d.id,
    name: d.name,
    mimeType: FOLDER_MIME,
    folder: true,
  }));
  return [...shared, ...files];
}

// ---- Web ページ ----

/** 認証なしで URL を取る。ログイン画面に飛ばされたら、その画面を資料にしてしまわないよう断る。 */
export async function webDocument(url: string): Promise<RemoteDoc> {
  let res: Response;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(30_000),
      headers: { 'User-Agent': 'gnosis-echo', Accept: 'text/html,application/pdf;q=0.9,*/*;q=0.8' },
    });
  } catch (e) {
    throw new Error(t('ページを取得できませんでした（{error}）', { error: message(e) }));
  }
  if (res.status === 401 || res.status === 403 || (res.url !== url && urlLooksLikeLogin(res.url, new URL(url).origin))) {
    throw new Error(t('ログインが必要なページのようです。PDF などに書き出してファイルとして添付してください'));
  }
  if (!res.ok) throw new Error(t('ページを取得できませんでした: {status} {text}', { status: res.status, text: res.statusText }));
  const u = new URL(res.url || url);
  const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
  return {
    kind: 'bytes',
    name: last || u.hostname,
    bytes: await readCapped(res, t('このページ')),
    contentType: res.headers.get('content-type') ?? '',
  };
}

// ---- 入口（接続のトークンを引いて呼ぶ）----

async function notionHeaders(): Promise<Record<string, string>> {
  const tok = await connectionToken('notion');
  if (!tok) {
    throw new Error(
      t('Notion に未接続です。「設定 → Notion・Google Drive」で Integration トークンを保存し、読みたいページに Integration を追加してください'),
    );
  }
  return { Authorization: `Bearer ${tok.token}`, 'Notion-Version': NOTION_VERSION };
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** 人の操作（添付）で 1 件読む。いま選んだファイルはそのトークンで、次にログイン、読めなければサービスアカウントで読み直す。 */
async function driveFileByHand(id: string): Promise<RemoteDoc> {
  const justPicked = googlePickedToken(id);
  if (justPicked) return driveDocument(id, bearer(justPicked), unreadableByLogin);
  let login: string | null;
  try {
    login = await googleAccessToken();
  } catch (e) {
    // ログインの更新に失敗しても、サービスアカウントがあればそちらで読む
    const key = await driveServiceAccountToken();
    if (!key) throw e;
    return readWithKey(await driveDocument(id, bearer(key)));
  }
  if (login) {
    try {
      // ログインで読めるのは、ピッカーで選んだファイルだけ
      // 見つからない・権限が無い = まだ選ばれていない。それ以外（通信の失敗・Google 側の障害）は選び直しても直らないので分ける
      return await driveDocument(id, bearer(login), unreadableByLogin);
    } catch (e) {
      const key = await driveServiceAccountToken();
      if (!key) throw e;
      return readWithKey(await driveDocument(id, bearer(key)));
    }
  }
  const key = await driveServiceAccountToken();
  if (!key) throw new Error(t('Google ドライブに未接続です。「設定 → Notion・Google Drive」で接続してください'));
  return readWithKey(await driveDocument(id, bearer(key)));
}

/** URL が指す資料を 1 件取る。 */
export async function fetchRemoteDoc(url: string): Promise<RemoteDoc> {
  const target = url.trim();
  const service = remoteService(target);
  if (service === 'notion') return notionDocument(target, await notionHeaders());
  if (service === 'gdrive') return driveFileByHand(driveFileId(target));
  return webDocument(target);
}

/** Google ドライブのファイルを id で 1 件取る（選ぶ画面から）。 */
export async function fetchDriveFile(id: string): Promise<RemoteDoc> {
  return driveFileByHand(id);
}

/** ログインで読めなかったときの文。見つからない・権限が無い = まだ選ばれていない。それ以外（通信の失敗・Google 側の障害）は選び直しても直らないので分ける */
function unreadableByLogin(error: string): string {
  return /^40[34]\b/.test(error)
    ? t('このファイルはまだ echo で選ばれていないので読めません。添付の「Google ドライブ」から選んでください')
    : t('Google ドライブのファイルを読めませんでした。少し待ってからやり直してください（{status}）', { status: error.split(':')[0].slice(0, 60) });
}

/** 選んだファイルの名前を引く（選ぶ画面の後、添付の一覧に出す名前）。読めない id は名前を id のままにする */
export async function driveFileNames(ids: string[]): Promise<Array<{ id: string; name: string }>> {
  return Promise.all(
    ids.map(async (id) => {
      const token = googlePickedToken(id);
      if (!token) return { id, name: id };
      try {
        const meta = (await api(`https://www.googleapis.com/drive/v3/files/${driveId(id)}?fields=id,name&supportsAllDrives=true`, bearer(token))) as { name?: string };
        return { id, name: meta.name || id };
      } catch {
        return { id, name: id };
      }
    }),
  );
}

function readWithKey(doc: RemoteDoc): RemoteDoc {
  return doc.kind === 'folder' ? doc : { ...doc, readWith: 'service-account' };
}

/** Google ドライブの中を一覧する（選ぶ画面用）。 */
export async function listDriveFiles(opts: { folderId?: string; query?: string } = {}): Promise<DriveEntry[]> {
  const token = (await driveServiceAccountToken()) ?? (await googleAccessToken());
  if (!token) throw new Error(t('Google ドライブに未接続です。「設定 → Notion・Google Drive」で接続してください'));
  return driveList(opts, bearer(token));
}
