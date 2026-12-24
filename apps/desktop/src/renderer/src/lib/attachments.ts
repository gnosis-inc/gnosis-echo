// AI に渡す添付資料の読み取り。
//
// 利用者が選んだファイル（仕様書・画面キャプチャ・チェックリストなど）を、Claude が読める
// 3 つの形のどれかに直す:
//   - text  … テキスト類はそのまま。Word / Excel / PowerPoint（新旧）・OpenDocument・RTF・zip は中の文字を取り出す
//   - image … PNG / JPEG / GIF / WebP
//   - pdf   … そのまま渡す（文字も図も読める）
// 読めない形式・大きすぎるものは黙って削らず、その場でエラーにして利用者に伝える
//（一部だけ読ませると「読んだはず」の前提でテストが作られてしまうため）。
//
// DOM に依存しない（node:test でも動く）。画像の縮小だけは canvas が要るので呼び出し側で行う。
// 文字の取り出し（文字コード・Office）は core の file-text.ts（ダウンロードの確認と共用）。

import { decodeText, documentText, isPdf, rtfText, startsWith } from '@gnosis-echo/core/file-text';
import { t } from './i18n.js';

export { decodeText };

export type AiImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export type AiAttachment = (
  | { name: string; kind: 'text'; text: string }
  | { name: string; kind: 'image'; mediaType: AiImageType; data: string }
  | { name: string; kind: 'pdf'; data: string }
) & {
  /** URL や Google ドライブから取ったものは、その出どころ（表示と重複の判定に使う。AI には送らない）。 */
  source?: string;
  /** Google ドライブをサービスアカウントの鍵で読んだ印（送り先を絞るかどうかの判定に使う。AI には送らない）。 */
  readWith?: 'service-account';
};

/** 添付できる件数。 */
export const MAX_ATTACHMENTS = 10;
/** 1 ファイルの大きさの上限。 */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** 画像 1 枚の上限（API は 1 枚 5MB まで。base64 で膨らむ分を見込む）。 */
export const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024;
/** 画像の長辺の目安。これより大きい画像は呼び出し側で縮小してから渡す。 */
export const MAX_IMAGE_EDGE = 2576;
/** 画像・PDF の合計の上限（API の 1 リクエスト 32MB に収める）。 */
export const MAX_BINARY_TOTAL_BYTES = 20 * 1024 * 1024;
/** テキストの合計文字数の上限。 */
export const MAX_TEXT_TOTAL_CHARS = 300_000;

const SUPPORTED = t('PDF・画像・Word・Excel・PowerPoint・テキスト・zip');

// ---- 形式の判定 ----

/** 先頭バイトから、そのまま Claude に渡せる画像形式を判定する。 */
export function sniffImage(b: Uint8Array): AiImageType | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(b, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

function toBase64(b: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < b.length; i += 0x8000) {
    bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** base64 の文字数から元のバイト数を出す。 */
export function base64Bytes(data: string): number {
  const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - pad;
}

// ---- 入口 ----

/**
 * 1 ファイルを添付の形に直す。読めないものは利用者向けの文で Error を投げる。
 * 画像は PNG / JPEG / GIF / WebP で MAX_IMAGE_BYTES 以下のものだけを受ける
 *（それ以外の画像は呼び出し側で変換・縮小してから渡す）。
 */
export async function readAttachment(name: string, bytes: Uint8Array): Promise<AiAttachment> {
  if (bytes.length === 0) throw new Error(t('空のファイルです'));
  if (bytes.length > MAX_FILE_BYTES) {
    throw new Error(
      t('大きすぎます（{size}。1 ファイル {max} まで）', { size: formatBytes(bytes.length), max: formatBytes(MAX_FILE_BYTES) }),
    );
  }

  const image = sniffImage(bytes);
  if (image) {
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw new Error(
        t('画像が大きすぎます（{size}。{max} まで）', { size: formatBytes(bytes.length), max: formatBytes(MAX_IMAGE_BYTES) }),
      );
    }
    return { name, kind: 'image', mediaType: image, data: toBase64(bytes) };
  }

  if (isPdf(bytes)) {
    return { name, kind: 'pdf', data: toBase64(bytes) };
  }

  let doc: Awaited<ReturnType<typeof documentText>>;
  try {
    doc = await documentText(bytes);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      /^(中身を|パスワード)/.test(msg) ? msg : t('この形式は読めません（{supported}に対応）', { supported: SUPPORTED }),
    );
  }
  if (doc) {
    if (!doc.text.trim()) {
      throw new Error(t('文字が見つかりませんでした（図や画像だけの資料は PDF にして添付してください）'));
    }
    return { name, kind: 'text', text: doc.text };
  }

  const text = decodeText(bytes);
  if (text === null) throw new Error(t('この形式は読めません（{supported}に対応）', { supported: SUPPORTED }));
  if (!text.trim()) throw new Error(t('空のファイルです'));
  if (text.startsWith('{\\rtf')) return { name, kind: 'text', text: rtfText(text) };
  return { name, kind: 'text', text: text.replace(/^﻿/, '') };
}

/** 添付全体が上限に収まっているか。収まっていなければ利用者向けの文を返す。 */
export function attachmentsLimitError(list: AiAttachment[]): string | null {
  if (list.length > MAX_ATTACHMENTS) return t('添付できるのは {n} 件までです', { n: MAX_ATTACHMENTS });
  let chars = 0;
  let binary = 0;
  for (const a of list) {
    if (a.kind === 'text') chars += a.text.length;
    else binary += base64Bytes(a.data);
  }
  if (chars > MAX_TEXT_TOTAL_CHARS) {
    return t('文字の量が多すぎます（合計 約{n}千字。{max}千字まで）。必要な部分だけに絞ってください', {
      n: Math.round(chars / 1000).toLocaleString(),
      max: MAX_TEXT_TOTAL_CHARS / 1000,
    });
  }
  if (binary > MAX_BINARY_TOTAL_BYTES) {
    return t('画像・PDF の合計が大きすぎます（{size}。{max} まで）', { size: formatBytes(binary), max: formatBytes(MAX_BINARY_TOTAL_BYTES) });
  }
  return null;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

/** 一覧に出す補足（種類と量）。 */
export function attachmentLabel(a: AiAttachment): string {
  if (a.kind === 'text') return t('{n} 字', { n: a.text.length.toLocaleString() });
  const size = formatBytes(base64Bytes(a.data));
  return a.kind === 'pdf' ? t('PDF・{size}', { size }) : t('画像・{size}', { size });
}

/** 同じ名前が既にあれば「名前 (2).ext」のように番号を付ける（AI が名前で資料を区別できるように）。 */
export function uniqueName(name: string, taken: string[]): string {
  if (!taken.includes(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

// ---- URL から取る資料 ----

/** 文章の中の URL を、出てきた順に重複なく取り出す（依頼文に貼られた URL を資料として読む提案用）。 */
export function findUrls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'「」『』（）、。]+/g)) {
    // 文末の句読点・閉じ括弧は URL の一部ではないことが多い
    const url = m[0].replace(/[.,;:!?)\]}>]+$/, '');
    try {
      new URL(url);
    } catch {
      continue;
    }
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

/**
 * ドロップされたものの中の URL を拾う（ブラウザのタブ・リンク・アドレスバー、Finder の .webloc など）。
 * `text/uri-list` が本命（1 行 1 件、`#` はコメント）。それが空なら `text/plain` の中から探す。
 * 文章だけのドラッグ（入力欄の文字の移動）は `text/uri-list` を持たないので、ここでは拾わない。
 */
export function droppedUrls(types: readonly string[], getData: (type: string) => string): string[] {
  if (!types.includes('text/uri-list')) return [];
  const out: string[] = [];
  for (const line of getData('text/uri-list').split(/\r?\n/)) {
    const url = line.trim();
    if (!url || url.startsWith('#') || !/^https?:\/\//.test(url)) continue;
    try {
      new URL(url);
    } catch {
      continue;
    }
    if (!out.includes(url)) out.push(url);
  }
  if (out.length === 0 && types.includes('text/plain')) return findUrls(getData('text/plain'));
  return out;
}

/** 出どころの URL がどのサービスのものか（一覧の印に使う）。 */
export function sourceLabel(url: string): 'Notion' | 'Drive' | 'Web' {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 'Web';
  }
  const under = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (under('notion.so') || under('notion.site') || under('notion.com')) return 'Notion';
  if (host === 'drive.google.com' || host === 'docs.google.com') return 'Drive';
  return 'Web';
}

/** URL を一覧やボタンに出せる長さにする（ホスト + パスの先頭）。 */
export function shortUrl(url: string, max = 48): string {
  let s = url.replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '');
  try {
    s = decodeURI(s);
  } catch {
    /* 壊れた % 表記はそのまま出す */
  }
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** main から返るエラーの前置き（Error invoking remote method …）を外す。 */
export function ipcErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
