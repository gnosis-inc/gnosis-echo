import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent, FormEvent, ReactNode } from 'react';
import {
  MAX_ATTACHMENTS,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  attachmentLabel,
  attachmentsLimitError,
  decodeText,
  droppedUrls,
  findUrls,
  ipcErrorMessage,
  readAttachment,
  shortUrl,
  sniffImage,
  sourceLabel,
  uniqueName,
} from './lib/attachments.js';
import type { AiAttachment } from './lib/attachments.js';
import { DrivePicker } from './DrivePicker';
import type { DriveFolder } from './DrivePicker';
import './ai-attachments.css';
import { t } from './lib/i18n.js';

/**
 * AI への依頼に添える資料（仕様書・画面キャプチャ・チェックリストなど）。
 *
 * ファイルの中身はここ（renderer）で読み、AI が読める形にしてから main に渡す。
 * 利用者が自分で選んだファイルしか通らないので、main に「このパスを読んで」と頼む口を作らずに済む。
 * 追加の入口: ボタン（ファイル選択）・ドロップ・貼り付け（画面キャプチャ）と、
 * URL（Notion・Google ドライブ・Web ページ）・Google ドライブの中から選ぶ。
 * URL とドライブは main が「接続」のトークンで取ってきて、中身の解釈はファイルと同じ道を通す。
 */

/** main が URL / ドライブから取ってきた資料。 */
type RemoteDoc = Awaited<ReturnType<typeof window.echo.fetchAttachmentUrl>>;

function canvasBlob(bmp: ImageBitmap, w: number, h: number, type: 'image/png' | 'image/jpeg'): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  if (type === 'image/jpeg') {
    // JPEG は透明を持てない。黒く潰れないよう白地に描く
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  return new Promise((resolve) => canvas.toBlob(resolve, type, 0.9));
}

/**
 * 画像を AI に渡せる形式・大きさに揃える。画像でなければそのまま返す。
 * そのまま渡せるもの（PNG / JPEG / GIF / WebP で上限内）には手を入れない。
 */
async function fitImage(type: string, bytes: Uint8Array): Promise<Uint8Array> {
  const direct = sniffImage(bytes);
  // SVG は文字として読ませる（図形の定義がそのまま読める）
  if (!direct && (!type.startsWith('image/') || type === 'image/svg+xml')) return bytes;
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: direct ?? type }));
  } catch {
    if (direct) return bytes;
    throw new Error(t('この画像形式は読めません（PNG か JPEG にして添付してください）'));
  }
  try {
    const long = Math.max(bmp.width, bmp.height);
    if (direct && long <= MAX_IMAGE_EDGE && bytes.length <= MAX_IMAGE_BYTES) return bytes;
    const scale = Math.min(1, MAX_IMAGE_EDGE / long);
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    // 画面キャプチャの文字が滲まないよう PNG を優先。写真（JPEG）や、PNG では大きすぎるときだけ JPEG
    let blob = direct === 'image/jpeg' ? null : await canvasBlob(bmp, w, h, 'image/png');
    if (!blob || blob.size > MAX_IMAGE_BYTES) blob = await canvasBlob(bmp, w, h, 'image/jpeg');
    if (!blob) throw new Error(t('画像を変換できませんでした'));
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bmp.close();
  }
}

const BLOCK_TAGS = new Set(
  'address article aside blockquote dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tr ul'.split(
    ' ',
  ),
);

/**
 * HTML から読む文字を取り出す。DOMParser はスクリプトを実行せず、画像なども読み込まない。
 * 段落・見出し・箇条書き・表の区切りだけ残す（装飾は要らない）。
 */
function htmlToText(html: string): { title: string; text: string } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = doc.title.trim();
  doc.querySelectorAll('script, style, noscript, template, iframe, svg, head').forEach((n) => n.remove());
  let out = '';
  const walk = (node: Node, pre: boolean): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += pre ? (node.nodeValue ?? '') : (node.nodeValue ?? '').replace(/\s+/g, ' ');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).tagName.toLowerCase();
    if (tag === 'br') {
      out += '\n';
      return;
    }
    const block = BLOCK_TAGS.has(tag);
    if (block && !out.endsWith('\n')) out += '\n';
    if (/^h[1-6]$/.test(tag)) out += `${'#'.repeat(Number(tag[1]))} `;
    if (tag === 'li') out += '- ';
    for (const child of Array.from(node.childNodes)) walk(child, pre || tag === 'pre');
    if (tag === 'td' || tag === 'th') out += '\t';
    if (block && !out.endsWith('\n')) out += '\n';
  };
  if (doc.body) walk(doc.body, false);
  const text = out
    .split('\n')
    // 行頭の空白 1 つは詰めた跡。2 つ以上は pre の字下げなので残す
    .map((line) => line.replace(/[ \t]+$/, '').replace(/^ (?! )/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text };
}

/** URL / ドライブから取ったファイルの中身を添付の形にする。HTML はページの文字を取り出す。 */
async function fromBytes(doc: Extract<RemoteDoc, { kind: 'bytes' }>, taken: string[]): Promise<AiAttachment> {
  const type = (doc.contentType.split(';')[0] ?? '').trim().toLowerCase();
  const head = new TextDecoder().decode(doc.bytes.subarray(0, 512)).trimStart().toLowerCase();
  if (type === 'text/html' || type === 'application/xhtml+xml' || /^<(!doctype html|html)/.test(head)) {
    const charset = /charset=["']?([\w-]+)/i.exec(doc.contentType)?.[1];
    let html: string | null = null;
    if (charset) {
      try {
        html = new TextDecoder(charset).decode(doc.bytes);
      } catch {
        /* 知らない文字コード名。下の自動判定に任せる */
      }
    }
    html ??= decodeText(doc.bytes);
    const page = html === null ? null : htmlToText(html);
    // 画面を JavaScript で組み立てるページは、取ってきた HTML に本文が無い
    if (!page || page.text.length < 40) {
      throw new Error(t('ページの本文を読み取れませんでした（表示に JavaScript が要るページは読めません。PDF にして添付してください）'));
    }
    return { name: uniqueName(page.title || doc.name, taken), kind: 'text', text: page.text };
  }
  return readAttachment(uniqueName(doc.name, taken), await fitImage(type, doc.bytes));
}

/** ファイルか URL（ブラウザのタブ・リンク）を運んでいるドラッグか。入力欄の文字の移動は含めない。 */
function droppable(e: DragEvent): boolean {
  const types = Array.from(e.dataTransfer.types);
  return types.includes('Files') || types.includes('text/uri-list');
}

export type AiAttachmentsState = ReturnType<typeof useAiAttachments>;

export function useAiAttachments() {
  const [items, setItems] = useState<AiAttachment[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [reading, setReading] = useState(0);
  const [dragging, setDragging] = useState(false);
  /** Google ドライブから選ぶ画面。開いていれば、最初に見せるフォルダ（null は入口）。 */
  const [drive, setDrive] = useState<{ start: DriveFolder | null } | null>(null);
  // 読み込みは非同期で、続けて追加されることがある。最新の一覧は ref で持つ
  const latest = useRef<AiAttachment[]>([]);

  const commit = useCallback((next: AiAttachment[]) => {
    latest.current = next;
    setItems(next);
  }, []);

  const addFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setReading((n) => n + 1);
      const errs: string[] = [];
      try {
        for (const file of files) {
          const shown = file.name || t('貼り付けた画像');
          try {
            if (latest.current.length >= MAX_ATTACHMENTS) {
              throw new Error(t('添付できるのは {n} 件までです', { n: MAX_ATTACHMENTS }));
            }
            const bytes = await fitImage(file.type, new Uint8Array(await file.arrayBuffer()));
            const taken = latest.current.map((a) => a.name);
            const next = [...latest.current, await readAttachment(uniqueName(shown, taken), bytes)];
            const over = attachmentsLimitError(next);
            if (over) throw new Error(over);
            commit(next);
          } catch (e) {
            errs.push(t('「{name}」を添付できません: {reason}', { name: shown, reason: e instanceof Error ? e.message : String(e) }));
          }
        }
      } finally {
        setErrors(errs);
        setReading((n) => n - 1);
      }
    },
    [commit],
  );

  /**
   * main に取ってきてもらった資料を添付にする。source は出どころの URL。
   * Google ドライブのフォルダだった場合は添付せず、そのフォルダを返す（中から選んでもらう）。
   * errs を渡すと、失敗をそこに溜めて画面には出さない（複数を続けて添付するとき、後の成功で前の失敗を消さないため）
   */
  const addRemote = useCallback(
    async (shown: string, source: string, load: () => Promise<RemoteDoc>, errs?: string[]): Promise<DriveFolder | null> => {
      setReading((n) => n + 1);
      try {
        if (latest.current.length >= MAX_ATTACHMENTS) throw new Error(t('添付できるのは {n} 件までです', { n: MAX_ATTACHMENTS }));
        if (latest.current.some((a) => a.source === source)) throw new Error(t('既に添付してあります'));
        const doc = await load();
        if (doc.kind === 'folder') return { id: doc.id, name: doc.name };
        const taken = latest.current.map((a) => a.name);
        let attachment: AiAttachment;
        if (doc.kind === 'text') {
          if (!doc.text.trim()) throw new Error(t('文字が見つかりませんでした'));
          attachment = { name: uniqueName(doc.name, taken), kind: 'text', text: doc.text };
        } else {
          attachment = await fromBytes(doc, taken);
        }
        const next = [...latest.current, { ...attachment, source, ...(doc.readWith ? { readWith: doc.readWith } : {}) }];
        const over = attachmentsLimitError(next);
        if (over) throw new Error(over);
        commit(next);
        if (!errs) setErrors([]);
      } catch (e) {
        const message = t('「{name}」を添付できません: {reason}', { name: shown, reason: ipcErrorMessage(e) });
        if (errs) errs.push(message);
        else setErrors([message]);
      } finally {
        setReading((n) => n - 1);
      }
      return null;
    },
    [commit],
  );

  /** URL（Notion・Google ドライブ・Web ページ）が指す資料を添付する。 */
  const addUrl = useCallback(
    (url: string) => addRemote(shortUrl(url), url, () => window.echo.fetchAttachmentUrl(url)),
    [addRemote],
  );

  /** Google ドライブのファイルを添付する（選ぶ画面から）。 */
  const addDriveFile = useCallback(
    (file: { id: string; name: string }, errs?: string[]) =>
      addRemote(file.name, `https://drive.google.com/open?id=${file.id}`, () => window.echo.fetchDriveFile(file.id), errs),
    [addRemote],
  );

  /** ログインしていれば Google の画面で選ぶ（複数可）、サービスアカウントなら echo の一覧で選ぶ（フォルダから始められるのはこちらだけ）。 */
  const openDrive = useCallback(
    async (start: DriveFolder | null = null) => {
      try {
        const picked = await window.echo.pickDriveFiles();
        if (picked === 'list') setDrive({ start });
        else if (picked) {
          // 1 件ずつ添付し、失敗は全部まとめて残す（後の成功で前の失敗を消さない）
          const errs: string[] = [];
          for (const file of picked) await addDriveFile(file, errs);
          setErrors(errs);
        }
      } catch (e) {
        setErrors([ipcErrorMessage(e)]);
      }
    },
    [addDriveFile],
  );

  /** URL を添付する。Google ドライブのフォルダだったら、その中から選ぶ画面を開く。 */
  const loadUrl = useCallback(
    async (url: string) => {
      const folder = await addUrl(url);
      if (folder) await openDrive(folder);
    },
    [addUrl, openDrive],
  );

  const closeDrive = useCallback(() => setDrive(null), []);

  const remove = useCallback(
    (index: number) => commit(latest.current.filter((_, i) => i !== index)),
    [commit],
  );

  const dismissErrors = useCallback(() => setErrors([]), []);

  const clear = useCallback(() => {
    commit([]);
    setErrors([]);
    setDragging(false);
    setDrive(null);
  }, [commit]);

  /**
   * ドロップを受ける要素に付ける。ファイルと URL（ブラウザのタブ・リンク）を受ける。
   * 画面全体を覆う要素に付けること（受け手のない場所に落とすと、ウィンドウがそれを開こうとする。
   * main 側でも遷移は止めてあるが、落とした人には何も起きないように見える）。
   * 内側の受け手が先に取ったドロップは、外側（画面全体）には渡さない。
   * `before` は、落とされたものを添付する直前に呼ぶ（ダイアログを開く・空にする、など）。
   * `enabled` は関数でもよい。そのときはドラッグが来た時点で判定する（描画時の DOM はひとつ前の状態なので）。
   */
  const dropProps = (enabled: boolean | (() => boolean), before?: () => void) => ({
    onDragOver: (e: DragEvent) => {
      if (!droppable(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const on = typeof enabled === 'function' ? enabled() : enabled;
      e.dataTransfer.dropEffect = on ? 'copy' : 'none';
      if (on) setDragging(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!droppable(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setDragging(false);
      if (!(typeof enabled === 'function' ? enabled() : enabled)) return;
      const files = Array.from(e.dataTransfer.files);
      const types = Array.from(e.dataTransfer.types);
      const urls = files.length > 0 ? [] : droppedUrls(types, (t) => e.dataTransfer.getData(t));
      if (files.length === 0 && urls.length === 0) return;
      before?.();
      if (files.length > 0) void addFiles(files);
      // URL は 1 件ずつ順に（同時に取りに行って件数の上限をすり抜けないように）
      else void urls.reduce((p, u) => p.then(() => loadUrl(u)), Promise.resolve());
    },
  });

  /** 入力欄に付ける。画面キャプチャなど、ファイルだけが貼り付けられたときに添付にする。 */
  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    // Excel のセルなどは文字と画像の両方を持つ。文字があるなら普通の貼り付けに任せる
    if (files.length === 0 || e.clipboardData.types.includes('text/plain')) return;
    e.preventDefault();
    void addFiles(files);
  };

  return {
    items,
    errors,
    reading: reading > 0,
    dragging,
    addFiles,
    addUrl,
    loadUrl,
    addDriveFile,
    drive,
    openDrive,
    closeDrive,
    remove,
    clear,
    dismissErrors,
    dropProps,
    onPaste,
  };
}

/** 一覧の左に出す種類の印（URL から取ったものはサービス名、ファイルは拡張子。無ければ「文」）。 */
function markOf(a: AiAttachment): string {
  if (a.source) return sourceLabel(a.source);
  if (a.kind === 'pdf') return 'PDF';
  const ext = /\.([A-Za-z0-9]{1,4})$/.exec(a.name)?.[1];
  return ext ? ext.toUpperCase() : t('文');
}

export function AiAttachmentField({
  state,
  disabled,
  requestText = '',
  children,
  tools,
}: {
  state: AiAttachmentsState;
  disabled?: boolean;
  /** 依頼文。中に URL があれば「資料として読み込む」を提案する。 */
  requestText?: string;
  /** 入力欄。添えたものの下、道具の行の上に置く */
  children?: ReactNode;
  /** 道具の行の ＋ の右に並べるもの（誰として・送る） */
  tools?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [urlOpen, setUrlOpen] = useState(false);
  const [url, setUrl] = useState('');
  const full = state.items.length >= MAX_ATTACHMENTS;
  const off = disabled || full;
  // ＋ のメニューは外を押したら閉じる
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);
  const pick = (fn: () => void) => () => {
    setMenuOpen(false);
    fn();
  };

  const submitUrl = (e: FormEvent) => {
    e.preventDefault();
    const target = url.trim();
    if (!target || off) return;
    setUrl('');
    setUrlOpen(false);
    void state.loadUrl(target);
  };
  // 依頼文に URL を貼っただけでは AI は中身を読めない。読み込むかどうかは利用者が決める
  const suggestions = findUrls(requestText)
    .filter((u) => !state.items.some((a) => a.source === u))
    .slice(0, 3);

  return (
    <div className="attach">
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void state.addFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      {urlOpen && (
        <form className="attach-url" onSubmit={submitUrl}>
          <input
            type="text"
            autoFocus
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setUrlOpen(false)}
            placeholder={t('Notion・Google ドキュメント・Web ページなどの URL')}
            disabled={off}
          />
          <button type="submit" disabled={off || !url.trim()}>
            {t('読み込む')}
          </button>
          <button type="button" className="attach-x" aria-label={t('やめる')} onClick={() => setUrlOpen(false)}>
            ×
          </button>
        </form>
      )}
      {suggestions.map((u) => (
        <button type="button" className="attach-suggest" key={u} disabled={off} title={u} onClick={() => void state.loadUrl(u)}>
          {t('🔗 資料として読み込む: {url}', { url: shortUrl(u, 40) })}
        </button>
      ))}
      {state.items.length > 0 && (
        <ul className="attach-list">
          {state.items.map((a, i) => (
            <li key={a.name} title={a.kind === 'text' ? a.text.slice(0, 600) : (a.source ?? a.name)}>
              {a.kind === 'image' ? (
                <img className="attach-thumb" src={`data:${a.mediaType};base64,${a.data}`} alt="" />
              ) : (
                <span className={`attach-mark ${a.kind}`}>{markOf(a)}</span>
              )}
              <span className="attach-name">{a.name}</span>
              <span className="attach-meta">{attachmentLabel(a)}</span>
              <button
                type="button"
                className="attach-x"
                aria-label={t('{name} を外す', { name: a.name })}
                disabled={disabled}
                onClick={() => state.remove(i)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {state.reading && <div className="attach-reading">{t('読み込み中…')}</div>}
      {state.errors.map((msg) => (
        <div className="uierror" key={msg} title={t('クリックで閉じる')} onClick={state.dismissErrors}>
          {msg}
        </div>
      ))}
      {children}
      <div className="attach-row">
        <div className="attach-add" ref={menuRef}>
          <button type="button" className="attach-plus" disabled={off} title={t('資料を添える')} aria-label={t('資料を添える')} onClick={() => setMenuOpen((v) => !v)}>
            {t('＋')}
          </button>
          {menuOpen && (
            <div className="attach-menu" role="menu">
              <button type="button" role="menuitem" title={t('PDF・画像・Word・Excel・PowerPoint・テキスト')} onClick={pick(() => input.current?.click())}>
                {t('ファイル')}
              </button>
              <button type="button" role="menuitem" title={t('Notion・Google ドキュメント / スプレッドシート / スライド・Web ページ')} onClick={pick(() => setUrlOpen(true))}>
                URL
              </button>
              <button type="button" role="menuitem" onClick={pick(() => state.openDrive())}>
                {t('Google ドライブ')}
              </button>
            </div>
          )}
        </div>
        {tools}
      </div>
      {state.drive && (
        <DrivePicker
          start={state.drive.start}
          onPick={(file) => {
            state.closeDrive();
            void state.addDriveFile(file);
          }}
          onClose={state.closeDrive}
        />
      )}
    </div>
  );
}
