/**
 * リモート文書参照の取得: Notion ページ / Google Drive のフォルダ・ファイルを
 * ローカルキャッシュに markdown / テキストで落とし、ref search / show で
 * ローカル参照と同じように読めるようにする。
 *
 * 認証は connections（キーチェーン）から。**取得は読み取りだけ**で、
 * 書き込み系 API は一切呼ばない。
 */
import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import { connectionToken, driveServiceAccountToken } from './connections';

const NOTION_VERSION = '2022-06-28';
/** 暴走防止。1回の sync で取りに行くページ/ファイル数の上限。 */
const MAX_ITEMS = 100;

/**
 * リモートの名前（ページ題・ファイル名・フォルダ名）をローカルのファイル名にする。
 * 名前は相手側で自由に付けられる＝信頼できない入力。区切り文字と制御文字を潰し、
 * `.` / `..` のようにドットだけの名前（親ディレクトリへ抜ける）は無効にする。
 */
export function sanitize(name: string): string {
  const s = name
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-')
    .slice(0, 80)
    .trim();
  return /^\.*$/.test(s) ? 'untitled' : s;
}

/** root の外へ出る書き込み先を拒否する（sanitize をすり抜けた場合の最後の砦）。 */
export function within(root: string, target: string): string {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(t('取得先がキャッシュの外を指しています: {target}', { target }));
  }
  return target;
}

function resetDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

export async function api(
  url: string,
  headers: Record<string, string>,
  init?: RequestInit,
): Promise<Record<string, unknown>> {
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as Record<string, unknown>;
}

// ---- Notion ----

/** URL からページ id を取り出して UUID 形式にする。 */
export function notionPageId(url: string): string {
  const m = url.replace(/[?#].*$/, '').match(/([0-9a-f]{32})(?:$|\/)/i);
  if (!m) throw new Error(t('Notion のページ URL から id を読み取れません: {url}', { url }));
  const h = m[1].toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

type NotionBlock = {
  id: string;
  type: string;
  has_children?: boolean;
  [k: string]: unknown;
};

function richText(block: Record<string, unknown>, type: string): string {
  const data = block[type] as { rich_text?: Array<{ plain_text?: string }> } | undefined;
  return (data?.rich_text ?? []).map((r) => r.plain_text ?? '').join('');
}

/** ブロックを素朴な markdown 行にする。未知の型は本文テキストだけ拾う。 */
function renderBlock(b: NotionBlock): string {
  const t = b.type;
  const text = richText(b, t);
  switch (t) {
    case 'heading_1':
      return `# ${text}`;
    case 'heading_2':
      return `## ${text}`;
    case 'heading_3':
      return `### ${text}`;
    case 'bulleted_list_item':
      return `- ${text}`;
    case 'numbered_list_item':
      return `1. ${text}`;
    case 'to_do': {
      const checked = (b[t] as { checked?: boolean } | undefined)?.checked;
      return `- [${checked ? 'x' : ' '}] ${text}`;
    }
    case 'code': {
      const lang = (b[t] as { language?: string } | undefined)?.language ?? '';
      return '```' + lang + '\n' + text + '\n```';
    }
    case 'quote':
      return `> ${text}`;
    case 'divider':
      return '---';
    case 'child_page':
      return ''; // 再帰で別ファイルになる
    case 'table_row': {
      // 表の行は rich_text ではなく cells（セルごとの rich_text の配列）を持つ
      const cells = (b[t] as { cells?: Array<Array<{ plain_text?: string }>> } | undefined)?.cells ?? [];
      return cells.map((c) => c.map((r) => r.plain_text ?? '').join('')).join(' | ');
    }
    default:
      return text;
  }
}

export type NotionChild = { id: string; title: string };

/**
 * ブロックの子を再帰的に辿り、markdown の行にする（トグル等の入れ子はインデントを付けて平坦化）。
 * 子ページ・データベースの扱いは呼び出し側が決める（返した行がその位置に入る）。
 */
export async function notionBlockLines(
  blockId: string,
  headers: Record<string, string>,
  hooks: {
    childPage: (child: NotionChild) => string[] | Promise<string[]>;
    childDatabase: (child: NotionChild) => string[] | Promise<string[]>;
  },
): Promise<string[]> {
  const lines: string[] = [];
  const walk = async (id: string, depth: number): Promise<void> => {
    const indent = '  '.repeat(depth);
    let cursor: string | undefined;
    do {
      const res = await api(
        `https://api.notion.com/v1/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`,
        headers,
      );
      const blocks = (res.results ?? []) as NotionBlock[];
      for (const b of blocks) {
        if (b.type === 'child_page' || b.type === 'child_database') {
          const title = (b[b.type] as { title?: string } | undefined)?.title ?? b.id;
          const hook = b.type === 'child_page' ? hooks.childPage : hooks.childDatabase;
          for (const line of await hook({ id: b.id, title })) lines.push(indent + line);
          continue;
        }
        const rendered = renderBlock(b);
        if (rendered) lines.push(indent + rendered);
        if (b.has_children && depth < 6) await walk(b.id, depth + 1);
      }
      cursor = (res.has_more ? String(res.next_cursor) : undefined) as string | undefined;
    } while (cursor);
  };
  await walk(blockId, 0);
  return lines;
}

/**
 * ページとその子ページを markdown としてキャッシュに書く。
 * database はスキップする（構造化データはまだ扱わない。ファイル末尾に注記を残す）。
 */
export async function syncNotion(url: string, dir: string): Promise<number> {
  const tok = await connectionToken('notion');
  if (!tok) {
    throw new Error(
      t('Notion に未接続です。設定の「Notion・Google Drive」で Integration トークンを保存し、読みたいページに Integration を招待してください'),
    );
  }
  const headers = {
    Authorization: `Bearer ${tok.token}`,
    'Notion-Version': NOTION_VERSION,
  };
  resetDir(dir);
  let fileCount = 0;
  const queue: Array<{ id: string; title: string }> = [{ id: notionPageId(url), title: 'index' }];
  const seen = new Set<string>();
  while (queue.length > 0 && fileCount < MAX_ITEMS) {
    const page = queue.shift()!;
    if (seen.has(page.id)) continue;
    seen.add(page.id);
    let skippedDatabases = 0;
    const lines = await notionBlockLines(page.id, headers, {
      childPage: (child) => {
        queue.push(child);
        return [t('→ 子ページ: {title}', { title: child.title })];
      },
      childDatabase: () => {
        skippedDatabases++;
        return [];
      },
    });
    if (skippedDatabases > 0) {
      lines.push('', t('（このページの {n} 個のデータベースは取得対象外）', { n: skippedDatabases }));
    }
    fs.writeFileSync(within(dir, path.join(dir, `${sanitize(page.title)}.md`)), lines.join('\n'), 'utf8');
    fileCount++;
  }
  if (queue.length > 0) {
    fs.writeFileSync(
      path.join(dir, '_truncated.md'),
      t('ページ数が上限（{max}）に達したため、{n} ページを取得していません', { max: MAX_ITEMS, n: queue.length }),
      'utf8',
    );
  }
  return fileCount;
}

// ---- Google Drive ----

type DriveTarget =
  | { kind: 'folder'; id: string }
  | { kind: 'doc'; id: string }
  | { kind: 'sheet'; id: string }
  | { kind: 'file'; id: string };

export function driveTarget(url: string): DriveTarget {
  const u = new URL(url);
  const seg = (re: RegExp) => u.pathname.match(re)?.[1];
  const folder = seg(/\/folders\/([\w-]+)/);
  if (folder) return { kind: 'folder', id: folder };
  const doc = u.hostname === 'docs.google.com' ? seg(/\/document\/d\/([\w-]+)/) : undefined;
  if (doc) return { kind: 'doc', id: doc };
  const sheet = u.hostname === 'docs.google.com' ? seg(/\/spreadsheets\/d\/([\w-]+)/) : undefined;
  if (sheet) return { kind: 'sheet', id: sheet };
  // スライドなど、上のどれでもない /…/d/<id> はファイルとして扱う（種類は取得時にメタ情報で決まる）
  const file = seg(/\/d\/([\w-]+)/);
  if (file) return { kind: 'file', id: file };
  throw new Error(t('Google Drive の URL からフォルダ/ファイル id を読み取れません: {url}', { url }));
}

const EXPORTS: Record<string, { mime: string; ext: string }> = {
  'application/vnd.google-apps.document': { mime: 'text/markdown', ext: '.md' },
  'application/vnd.google-apps.spreadsheet': { mime: 'text/csv', ext: '.csv' },
  'application/vnd.google-apps.presentation': { mime: 'text/plain', ext: '.txt' },
};
const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024;

export async function syncGdrive(url: string, dir: string): Promise<number> {
  // サービスアカウントだけ。プロジェクトに書かれた URL を、本人のログインで読みに行かない
  const access = await driveServiceAccountToken();
  if (!access) throw new Error(t('Google Drive に未接続です。設定の「Notion・Google Drive」でサービスアカウントの JSON キーを保存し、読みたいフォルダをそのアドレスに共有してください'));
  const headers = { Authorization: `Bearer ${access}` };
  resetDir(dir);
  let count = 0;

  const saveFile = async (
    f: { id: string; name: string; mimeType: string; size?: string },
    outDir: string,
  ): Promise<void> => {
    if (count >= MAX_ITEMS) return;
    const exp = EXPORTS[f.mimeType];
    let res: Response;
    let outName: string;
    if (exp) {
      res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${f.id}/export?mimeType=${encodeURIComponent(exp.mime)}`,
        { headers },
      );
      outName = sanitize(f.name) + exp.ext;
    } else {
      if (Number(f.size ?? 0) > MAX_DOWNLOAD_BYTES) return; // 大きなバイナリは対象外
      res = await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`, { headers });
      outName = sanitize(f.name);
    }
    if (!res.ok) throw new Error(t('{name} の取得に失敗: {status}', { name: f.name, status: res.status }));
    fs.writeFileSync(within(dir, path.join(outDir, outName)), Buffer.from(await res.arrayBuffer()));
    count++;
  };

  const walkFolder = async (folderId: string, outDir: string): Promise<void> => {
    fs.mkdirSync(within(dir, outDir), { recursive: true });
    let pageToken: string | undefined;
    do {
      const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
      const res = await api(
        `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,size)&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true${pageToken ? `&pageToken=${pageToken}` : ''}`,
        headers,
      );
      for (const f of (res.files ?? []) as Array<{ id: string; name: string; mimeType: string; size?: string }>) {
        if (count >= MAX_ITEMS) return;
        if (f.mimeType === 'application/vnd.google-apps.folder') {
          await walkFolder(f.id, path.join(outDir, sanitize(f.name)));
        } else {
          await saveFile(f, outDir);
        }
      }
      pageToken = res.nextPageToken as string | undefined;
    } while (pageToken);
  };

  const target = driveTarget(url);
  if (target.kind === 'folder') {
    await walkFolder(target.id, dir);
  } else {
    const meta = (await api(
      `https://www.googleapis.com/drive/v3/files/${target.id}?fields=id,name,mimeType,size&supportsAllDrives=true`,
      headers,
    )) as { id: string; name: string; mimeType: string; size?: string };
    await saveFile(meta, dir);
  }
  return count;
}
