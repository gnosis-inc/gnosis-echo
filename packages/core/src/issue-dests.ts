/**
 * できた Issue の複製を送る先（Slack・Discord・Notion）。Issue そのものは GitHub・GitLab に作り（git-sync.ts の gitCreateIssue）、そのリンクを添えて送る。
 *
 * - Slack と Discord は Webhook の URL だけで投稿できる。URL が鍵そのものなので、一覧ごと OS キーチェーン（ツール自身の秘密）に置き、
 *   画面・ログ・エラー文には出さない。送り先のホストは本物の Webhook の形だけに限る（転送も追わない）
 * - Notion は「接続」の Integration トークンを使い、選んだページかデータベースの下に 1 ページ作る
 * - 出す直前に、秘密らしい値を伏せる（gitCreateIssue と同じ maskSecrets）
 */
import { randomUUID } from 'node:crypto';
import { connectionToken } from './connections';
import { t } from './i18n';
import { isNoEntryError } from './keychain-chunks';
import { maskedCount, maskSecrets } from './secret-scan';
import { readInternalSecretStrict, resolveInternalSecret, setInternalSecret } from './secrets';

export type IssueDestKind = 'slack' | 'discord' | 'notion';
type NotionParent = { type: 'page_id' | 'data_source_id'; id: string };
export type IssueDest = { id: string; name: string } & ({ kind: 'slack' | 'discord'; url: string } | { kind: 'notion'; parent: NotionParent });
/** 画面に渡す形（Webhook の URL は渡さない） */
export type IssueDestView = { id: string; kind: IssueDestKind; name: string };
export type IssueDestInput = { kind: IssueDestKind; name: string; url: string };
export type IssueSent = { id: string; name: string; kind: IssueDestKind; ok: boolean; url?: string; reason?: string; /** Slack・Discord で本文が途中まで */ cut?: boolean };
export type IssueMessage = { title: string; body: string; png?: Uint8Array | null; /** 元の Issue（GitHub・GitLab） */ issueUrl: string };

const SECRET = 'GNOSIS_ECHO_ISSUE_DESTS';
const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2026-12-01';
const SLACK_MAX = 3900;
const DISCORD_TITLE_MAX = 256;
const DISCORD_BODY_MAX = 4000;
const TIMEOUT_MS = 60_000;

const LABEL: Record<IssueDestKind, string> = { slack: 'Slack', discord: 'Discord', notion: 'Notion' };
export const issueDestLabel = (kind: IssueDestKind): string => LABEL[kind];

/** 本物の Webhook の URL だけを通す（ほかのホストへ本文を送らせない） */
export function webhookUrl(kind: 'slack' | 'discord', raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const ok =
    kind === 'slack'
      ? /^hooks\.slack(-gov)?\.com$/.test(u.hostname) && /^\/services\/\w+\/\w+\/\w+$/.test(u.pathname)
      : /^((ptb|canary)\.)?discord(app)?\.com$/.test(u.hostname) && /^\/api(\/v\d+)?\/webhooks\/\d+\/[\w-]+$/.test(u.pathname);
  // Discord は ?thread_id= で決まったスレッドに送れる。ほかの指定は落とす
  const thread = kind === 'discord' ? u.searchParams.get('thread_id') : null;
  return ok ? `${u.origin}${u.pathname}${thread && /^\d+$/.test(thread) ? `?thread_id=${thread}` : ''}` : null;
}

/** Notion のページ・データベースの URL（か id）から id。?v= はビューの id なので見ない */
export function notionIdOf(raw: string): string | null {
  const text = raw.trim();
  let path = text;
  if (/^https?:/i.test(text)) {
    try {
      const u = new URL(text);
      if (!/(^|\.)notion\.(so|com|site)$/.test(u.hostname)) return null;
      // 一覧の上に開いたページは ?p= に入る
      path = u.searchParams.get('p') ?? u.pathname;
    } catch {
      return null;
    }
  }
  return /([0-9a-f]{32})$/i.exec(path.replace(/\/$/, '').replace(/-/g, ''))?.[1]?.toLowerCase() ?? null;
}

function parse(raw: string | null | undefined): IssueDest[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? (list as IssueDest[]).filter((d) => d && typeof d.id === 'string' && typeof d.name === 'string' && d.kind in LABEL) : [];
  } catch {
    return [];
  }
}
const readDests = (): IssueDest[] => parse(resolveInternalSecret(SECRET)?.value);
/** 書き換えるとき用。読めない（キーチェーンの拒否など）ときは投げ、空の一覧で上書きしない */
function readForWrite(): IssueDest[] {
  try {
    return parse(readInternalSecretStrict(SECRET));
  } catch (e) {
    if (isNoEntryError(e)) return [];
    throw e;
  }
}
const viewOf = (d: IssueDest): IssueDestView => ({ id: d.id, kind: d.kind, name: d.name });

export const listIssueDests = (): IssueDestView[] => readDests().map(viewOf);

export function removeIssueDest(id: string): IssueDestView[] {
  const next = readForWrite().filter((d) => d.id !== id);
  setInternalSecret(SECRET, JSON.stringify(next));
  return next.map(viewOf);
}

/** 送り先を足す。Notion はここで中身を確かめる（読めないページを足させない）。Slack・Discord は投稿せずに確かめる方法が無いので形だけ見る */
export async function addIssueDest(input: IssueDestInput, fetchImpl: typeof fetch = fetch): Promise<IssueDestView[]> {
  if (!(input.kind in LABEL)) throw new Error(t('送り先の種類が分かりません'));
  const id = randomUUID().slice(0, 8);
  let dest: IssueDest;
  if (input.kind === 'notion') {
    const found = await findNotionParent(input.url, fetchImpl);
    dest = { id, kind: 'notion', name: input.name.trim() || found.title || LABEL.notion, parent: found.parent };
  } else {
    const url = webhookUrl(input.kind, input.url);
    if (!url) throw new Error(input.kind === 'slack' ? t('Slack の Incoming Webhook の URL ではありません（https://hooks.slack.com/services/…）') : t('Discord の Webhook の URL ではありません（https://discord.com/api/webhooks/…）'));
    dest = { id, kind: input.kind, name: input.name.trim() || LABEL[input.kind], url };
  }
  const list = readForWrite();
  if (list.some((d) => d.name === dest.name)) throw new Error(t('同じ名前の送り先があります: {name}', { name: dest.name }));
  const next = [...list, dest];
  setInternalSecret(SECRET, JSON.stringify(next));
  return next.map(viewOf);
}

/** 名前か id で選ぶ。無い名前は、1 つも送る前に候補を添えて投げる */
export function pickIssueDests(names: string[]): IssueDestView[] {
  const all = listIssueDests();
  return [...new Set(names)].map((n) => {
    const d = all.find((x) => x.id === n || x.name === n);
    if (!d) throw new Error(t('送り先がありません: {name}（あるのは {list}）', { name: n, list: all.map((x) => x.name).join(', ') || t('なし') }));
    return d;
  });
}

/** 選んだ送り先に送る。1 つの失敗でほかを止めず、送り先ごとの結果を返す */
export async function sendIssueToDests(ids: string[], raw: IssueMessage, fetchImpl: typeof fetch = fetch): Promise<{ sent: IssueSent[]; masked: number }> {
  const title = maskSecrets(raw.title.trim());
  const body = maskSecrets(raw.body.trim());
  if (!title.text) throw new Error(t('Issue の題が空です'));
  const m: IssueMessage = { ...raw, title: title.text, body: body.text };
  const all = readDests();
  const sent = await Promise.all(
    [...new Set(ids)].map(async (id): Promise<IssueSent> => {
      const d = all.find((x) => x.id === id);
      if (!d) return { id, name: id, kind: 'slack', ok: false, reason: t('送り先が消されています') };
      try {
        const r = d.kind === 'notion' ? await sendNotion(d.parent, m, fetchImpl) : await (d.kind === 'slack' ? sendSlack : sendDiscord)(d.url, m, fetchImpl);
        return { ...viewOf(d), ok: true, ...r };
      } catch (e) {
        return { ...viewOf(d), ok: false, reason: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  return { sent, masked: maskedCount(title.hits) + maskedCount(body.hits) };
}

type Extra = { url?: string; cut?: boolean; /** 送れたが足りないものがある */ reason?: string };

/** 送って返事を読む。Webhook の URL は鍵なので、つながらない理由に URL を混ぜない */
async function call(fetchImpl: typeof fetch, kind: IssueDestKind, url: string, init: RequestInit): Promise<{ status: number; ok: boolean; text: string; data: Record<string, unknown> }> {
  let res: Response;
  let text: string;
  try {
    res = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    text = await res.text();
  } catch (e) {
    const err = e as { name?: string; cause?: { code?: string } };
    throw new Error(t('{service} につながりませんでした（{detail}）', { service: LABEL[kind], detail: err.cause?.code ?? err.name ?? 'network' }));
  }
  let data: Record<string, unknown> = {};
  try {
    data = (JSON.parse(text) ?? {}) as Record<string, unknown>;
  } catch {
    // Slack の返事は JSON でない（ok / no_service など）
  }
  return { status: res.status, ok: res.ok, text, data };
}

function failed(kind: IssueDestKind, r: { status: number; text: string; data: Record<string, unknown> }): Error {
  const detail = typeof r.data.message === 'string' ? r.data.message : kind === 'slack' && /^[a-z_]{1,60}$/.test(r.text) ? r.text : '';
  const all = `${r.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`;
  if (kind !== 'notion' && (r.status === 401 || r.status === 404 || r.status === 410 || detail === 'no_service')) return new Error(t('{service} の Webhook が使えません。消されたか、止められています（{detail}）', { service: LABEL[kind], detail: all }));
  if (kind === 'notion' && r.status === 401) return new Error(t('Notion のトークンが通りませんでした。設定 → 接続 で入れ直してください'));
  if (kind === 'notion' && (r.status === 403 || r.status === 404)) return new Error(t('Notion に書き込めませんでした。ページに Integration を招待し、「コンテンツを挿入」の権限を付けてください（{detail}）', { detail: all }));
  return new Error(t('{service} に送れませんでした（{detail}）', { service: LABEL[kind], detail: all }));
}

/** 長さは文字の途中（サロゲートペア）で切らない */
function clip(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  return { text: `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`, cut: true };
}
/** コードの囲みの途中で切れたら閉じる */
const closeFence = (text: string) => ((text.match(/^```/gm)?.length ?? 0) % 2 === 1 ? `${text}\n\`\`\`` : text);

const slackEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function slackText(m: IssueMessage): { text: string; cut: boolean } {
  const head = [`*${slackEscape(m.title.replace(/\s+/g, ' '))}*`, slackEscape(m.issueUrl)].join('\n');
  // 見出しと太字だけ Slack の書き方に直す。< > & を逃がすので <!channel> などの呼び出しは効かない
  const body = slackEscape(m.body)
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*');
  const c = clip(body, Math.max(200, SLACK_MAX - head.length));
  // 逃がした記号（&amp; など）の途中で切れたら、その分を落とす
  const text = c.cut ? closeFence(c.text.replace(/&[a-z]{0,3}…$/, '…')) : c.text;
  return { text: [head, text].filter(Boolean).join('\n\n'), cut: c.cut };
}

async function sendSlack(url: string, m: IssueMessage, f: typeof fetch): Promise<Extra> {
  const { text, cut } = slackText(m);
  const r = await call(f, 'slack', url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, unfurl_links: false }) });
  if (!r.ok) throw failed('slack', r);
  return cut ? { cut } : {};
}

async function sendDiscord(url: string, m: IssueMessage, f: typeof fetch): Promise<Extra> {
  const c = clip(m.body, DISCORD_BODY_MAX);
  const payload = {
    // 本文に @everyone などがあっても誰も呼び出さない
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: clip(m.title, DISCORD_TITLE_MAX).text,
        description: c.cut ? closeFence(c.text) : c.text,
        url: m.issueUrl,
        ...(m.png ? { image: { url: 'attachment://screen.png' } } : {}),
      },
    ],
  };
  const post = (more: Record<string, unknown>) => {
    const form = new FormData();
    form.append('payload_json', JSON.stringify({ ...payload, ...more }));
    if (m.png) form.append('files[0]', new Blob([Buffer.from(m.png)], { type: 'image/png' }), 'screen.png');
    // 入り切らない本文は、全文をファイルで添える
    if (c.cut) form.append('files[1]', new Blob([m.body], { type: 'text/markdown' }), 'issue.md');
    return call(f, 'discord', `${url}${url.includes('?') ? '&' : '?'}wait=true`, { method: 'POST', body: form });
  };
  let r = await post({});
  // フォーラムのチャンネルはスレッドの題が要る（220001）。題の付いたスレッドとして送り直す（1 回目は投稿されていない）
  if (!r.ok && r.data.code === 220001) r = await post({ thread_name: clip(m.title, 100).text });
  if (!r.ok) throw failed('discord', r);
  return {};
}

async function notionHeaders(): Promise<Record<string, string>> {
  const tok = await connectionToken('notion');
  if (!tok) throw new Error(t('Notion が未接続です。設定 → 接続 で Notion のトークンを保存してください'));
  return { Authorization: `Bearer ${tok.token}`, 'Notion-Version': NOTION_VERSION };
}

const plain = (v: unknown): string => (Array.isArray(v) ? v.map((x) => (x as { plain_text?: string })?.plain_text ?? '').join('') : '');

async function findNotionParent(raw: string, f: typeof fetch): Promise<{ parent: NotionParent; title: string }> {
  const id = notionIdOf(raw);
  if (!id) throw new Error(t('Notion のページかデータベースの URL ではありません'));
  const headers = await notionHeaders();
  const db = await call(f, 'notion', `${NOTION_API}/databases/${id}`, { headers });
  if (db.ok) {
    const source = (db.data.data_sources as { id?: string }[] | undefined)?.[0]?.id;
    if (!source) throw new Error(t('このデータベースには書き込めません'));
    return { parent: { type: 'data_source_id', id: source }, title: plain(db.data.title) };
  }
  if (db.status !== 404 && db.status !== 400) throw failed('notion', db);
  const page = await call(f, 'notion', `${NOTION_API}/pages/${id}`, { headers });
  if (!page.ok) throw failed('notion', page);
  const title = Object.values((page.data.properties ?? {}) as Record<string, { type?: string; title?: unknown }>).find((p) => p?.type === 'title');
  return { parent: { type: 'page_id', id }, title: plain(title?.title) };
}

async function sendNotion(parent: NotionParent, m: IssueMessage, f: typeof fetch): Promise<Extra> {
  const auth = await notionHeaders();
  const json = { ...auth, 'Content-Type': 'application/json' };
  // 写しを先に上げる（ここで失敗すればページは作らない）
  let shot: string | null = null;
  if (m.png) {
    const made = await call(f, 'notion', `${NOTION_API}/file_uploads`, { method: 'POST', headers: json, body: '{}' });
    if (!made.ok || typeof made.data.id !== 'string') throw failed('notion', made);
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(m.png)], { type: 'image/png' }), 'screen.png');
    const up = await call(f, 'notion', `${NOTION_API}/file_uploads/${encodeURIComponent(made.data.id)}/send`, { method: 'POST', headers: auth, body: form });
    if (!up.ok) throw failed('notion', up);
    shot = made.data.id;
  }
  const markdown = [m.issueUrl, m.body].filter(Boolean).join('\n\n');
  const page = await call(f, 'notion', `${NOTION_API}/pages`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({
      parent: { type: parent.type, [parent.type]: parent.id },
      // title は題の列の id（データベースごとに名前が違っても同じ）
      properties: { title: { title: [{ text: { content: clip(m.title, 2000).text } }] } },
      markdown,
      markdown_version: 'v2',
    }),
  });
  if (!page.ok) throw failed('notion', page);
  const url = typeof page.data.url === 'string' && /^https:\/\/([\w-]+\.)*notion\.(so|com)\//.test(page.data.url) ? page.data.url : undefined;
  if (shot) {
    const put = await call(f, 'notion', `${NOTION_API}/blocks/${encodeURIComponent(String(page.data.id))}/children`, {
      method: 'PATCH',
      headers: json,
      body: JSON.stringify({ children: [{ type: 'image', image: { type: 'file_upload', file_upload: { id: shot } } }] }),
    }).catch(() => null);
    // ページはもうできているので、送り直しで 2 枚目を作らせない
    if (!put?.ok) return { ...(url ? { url } : {}), reason: t('ページは作りましたが、写しを付けられませんでした') };
  }
  return url ? { url } : {};
}
