import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { blockedSite } from '@gnosis-echo/core';

const MAX_BYTES = 512 * 1024;
const LOCAL_BYTES = 1024 * 1024;
const MIME = /^image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)$/;
const DATA = /^data:image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
export type IconSource = { kind: 'web'; url: string } | { kind: 'electron'; root: string };

/** 画像は img の中だけで描く。main では画像を展開しない。 */
function imageData(data: Buffer, mime: string, limit = MAX_BYTES): string | undefined {
  return data.length && data.length <= limit && MIME.test(mime) ? `data:${mime};base64,${data.toString('base64')}` : undefined;
}

function webUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !blockedSite(url.href) ? url : undefined;
  } catch { return undefined; }
}

/** 一覧だけで接続するので、localhost も暗黙には許可しない。 */
export function confirmedIconOrigin(value: string, origins: string[] = []): boolean {
  const url = webUrl(value);
  return !!url && origins.includes(url.origin);
}

/** 登録した origin の画像だけ。認証・リダイレクトで別のサイトへ接続しない。 */
export async function fetchTargetIcon(base: string, hint?: string, request: typeof fetch = fetch): Promise<string | undefined> {
  const url = webUrl(base);
  const icon = url && webUrl(hint ?? new URL('/favicon.ico', url).href);
  if (!url || !icon || icon.origin !== url.origin) return;
  const res = await request(icon.href, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(5000) });
  const mime = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  if (!res.ok || !MIME.test(mime) || Number(res.headers.get('content-length')) > MAX_BYTES) {
    await res.body?.cancel();
    return;
  }
  const reader = res.body?.getReader();
  if (!reader) return;
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) return;
      chunks.push(Buffer.from(value));
    }
    return imageData(Buffer.concat(chunks), mime);
  } finally { await reader.cancel(); }
}

/** 設定コードを実行せず、アプリ内の慣用の画像だけ読む。リンク・特殊ファイルは辿らない。 */
export async function localTargetIcon(root: string): Promise<string | undefined> {
  for (const [name, mime] of [['build/icon.png', 'image/png'], ['resources/icon.png', 'image/png'], ['icon.png', 'image/png'], ['public/favicon.ico', 'image/x-icon']]) {
    try {
      const file = path.join(root, name);
      const real = await fs.realpath(file);
      if (real !== file) continue;
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > LOCAL_BYTES) continue;
      const icon = imageData(await fs.readFile(file), mime, LOCAL_BYTES);
      if (icon) return icon;
    } catch { /* 画像が無ければ次へ */ }
  }
}

type Entry = { icon?: string; pending?: Promise<void>; hint?: string; lastHint?: string; hintAt: number; tried: number };
type IconDeps = { dir: () => string; allowed: (url: string) => boolean; changed: () => void; fetch?: typeof fetch };
/** 一覧は待たせない。成功した画像は再起動後も使い、失敗では前の画像を消さない。 */
export class TargetIcons {
  private entries = new Map<string, Entry>();
  private active = 0;
  private waiting: Array<() => void> = [];
  private deps: IconDeps;
  constructor(deps: IconDeps) { this.deps = deps; }

  get(source: IconSource, hint?: string): string | undefined {
    if (source.kind === 'web' && (!webUrl(source.url) || !this.deps.allowed(source.url))) return;
    const key = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    let entry = this.entries.get(key);
    if (!entry) {
      // 一覧の数とは無関係に、ページから無限にキャッシュを増やせない。
      if (this.entries.size >= 128) return;
      entry = { tried: 0, hintAt: 0 };
      this.entries.set(key, entry);
    }
    const e = entry;
    if (hint && hint !== e.lastHint && Date.now() - e.hintAt > 60_000) {
      e.hint = hint;
      e.lastHint = hint;
      e.hintAt = Date.now();
    }
    if (!e.pending && (e.hint || Date.now() - e.tried > 60_000)) {
      e.pending = this.queuedLoad(key, source, e).catch(() => {}).finally(() => {
        e.pending = undefined;
        if (e.hint) this.get(source);
      });
    }
    return e.icon;
  }

  private async queuedLoad(key: string, source: IconSource, e: Entry): Promise<void> {
    if (this.active >= 4) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try { await this.load(key, source, e); }
    finally { const next = this.waiting.shift(); if (next) next(); else this.active--; }
  }

  private async load(key: string, source: IconSource, e: Entry): Promise<void> {
    const first = e.tried === 0;
    e.tried = Date.now();
    const file = path.join(this.deps.dir(), `${key}.txt`);
    if (first) {
      try {
        const stat = await fs.lstat(file);
        if (stat.isFile() && stat.size < LOCAL_BYTES * 1.4) {
          const cached = await fs.readFile(file, 'utf8');
          if (DATA.test(cached)) { e.icon = cached; this.deps.changed(); }
        }
      } catch { /* キャッシュなし */ }
    }
    // 覚えたものは使い続け、実際のページが新しいアイコンを知らせたときに更新する。
    if (e.icon && !e.hint) return;
    const hint = e.hint;
    e.hint = undefined;
    if (source.kind === 'web' && !this.deps.allowed(source.url)) return;
    const icon = source.kind === 'web' ? await fetchTargetIcon(source.url, hint, this.deps.fetch) : await localTargetIcon(source.root);
    if (!icon || icon === e.icon) return;
    e.icon = icon;
    this.deps.changed();
    await fs.mkdir(this.deps.dir(), { recursive: true });
    await fs.writeFile(file, icon, { mode: 0o600 });
    const files = (await fs.readdir(this.deps.dir())).filter((f) => /^[a-f0-9]{64}\.txt$/.test(f));
    if (files.length > 128) {
      const dated = await Promise.all(files.map(async (f) => ({ f, time: (await fs.stat(path.join(this.deps.dir(), f))).mtimeMs })));
      for (const old of dated.sort((a, b) => a.time - b.time).slice(0, files.length - 128)) await fs.rm(path.join(this.deps.dir(), old.f), { force: true });
    }
  }
}
