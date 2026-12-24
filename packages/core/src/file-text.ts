// ファイルの中の文字を取り出す（テキスト・HTML・Word / Excel / PowerPoint（新旧）・OpenDocument・zip の中身）。
// PDF だけは重い部品（pdfjs）が要るので、読み方を呼び出し側から渡す（ランナーが渡す）。
//
// 2 か所で使う:
//   - デスクトップの AI 添付資料（renderer の lib/attachments.ts）… 仕様書やチェックリストを AI に読ませる
//   - ランナーの expectDownload … ダウンロードしたファイルの中身を確かめる
// DOM にも Node にも依存しない（TextDecoder / Blob / DecompressionStream だけを使う）ので、
// renderer にもランナーにもそのまま入る。

import { isCfb, legacyOfficeText } from './file-text-legacy';
import { t } from './i18n';

/** Office ファイルを展開してよい大きさ（壊れた・悪意のある圧縮への備え）。 */
const MAX_UNZIPPED_BYTES = 80 * 1024 * 1024;

export function startsWith(b: Uint8Array, sig: number[], offset = 0): boolean {
  if (b.length < offset + sig.length) return false;
  return sig.every((v, i) => b[offset + i] === v);
}

// ---- テキスト ----

function tryDecode(b: Uint8Array, encoding: string): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(b);
  } catch {
    return null;
  }
}

/** テキストとして読めれば文字列を返す。UTF-8 / UTF-16（BOM 付き）/ Shift_JIS の順に試す。 */
export function decodeText(b: Uint8Array): string | null {
  if (startsWith(b, [0xff, 0xfe])) return tryDecode(b, 'utf-16le');
  if (startsWith(b, [0xfe, 0xff])) return tryDecode(b, 'utf-16be');
  // NUL を含むものはバイナリ（たまたま文字コードとして通ってしまうのを防ぐ）
  if (b.subarray(0, 8192).includes(0)) return null;
  // 日本の業務システムが出す CSV は Shift_JIS が多い
  return tryDecode(b, 'utf-8') ?? tryDecode(b, 'shift_jis');
}

// ---- zip（Office ファイルの入れ物）----

type ZipEntry = { method: number; compSize: number; offset: number; encrypted: boolean };

/** zip の目次を読む。zip でなければ null。 */
function readZipIndex(b: Uint8Array): Map<string, ZipEntry> | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const utf8 = new TextDecoder();
  const index = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) return null;
    const nameLen = dv.getUint16(p + 28, true);
    const rawName = b.subarray(p + 46, p + 46 + nameLen);
    // 名前が UTF-8 の印（bit 11）が無い zip は、Windows で作ると Shift_JIS のことが多い
    const name =
      dv.getUint16(p + 8, true) & 0x0800
        ? utf8.decode(rawName)
        : (tryDecode(rawName, 'utf-8') ?? tryDecode(rawName, 'shift_jis') ?? utf8.decode(rawName));
    index.set(name, {
      method: dv.getUint16(p + 10, true),
      encrypted: (dv.getUint16(p + 8, true) & 1) === 1,
      compSize: dv.getUint32(p + 20, true),
      offset: dv.getUint32(p + 42, true),
    });
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return index;
}

class Zip {
  private used = 0;
  constructor(
    private bytes_: Uint8Array,
    private index: Map<string, ZipEntry>,
  ) {}

  has(name: string): boolean {
    return this.index.has(name);
  }
  names(): string[] {
    return [...this.index.keys()];
  }

  /** 中のファイルを文字列で読む。無ければ null。 */
  async text(name: string): Promise<string | null> {
    const b = await this.bytes(name);
    return b === null ? null : new TextDecoder().decode(b);
  }

  /** 中のファイルをそのまま読む。無ければ null。 */
  async bytes(name: string): Promise<Uint8Array | null> {
    const e = this.index.get(name);
    if (!e) return null;
    if (e.encrypted) throw new Error(t('パスワードが掛かっています'));
    const b = this.bytes_;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (e.offset + 30 > b.length || dv.getUint32(e.offset, true) !== 0x04034b50) {
      throw new Error(t('ファイルが壊れています'));
    }
    const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    const comp = b.subarray(start, start + e.compSize);
    if (e.method === 0) {
      this.spend(comp.length);
      return comp;
    }
    if (e.method !== 8) throw new Error(t('対応していない圧縮方式です'));
    const reader = new Blob([comp as Uint8Array<ArrayBuffer>])
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'))
      .getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      try {
        this.spend(value.length);
      } catch (err) {
        void reader.cancel();
        throw err;
      }
      chunks.push(value);
      total += value.length;
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }

  private spend(n: number): void {
    this.used += n;
    if (this.used > MAX_UNZIPPED_BYTES) throw new Error(t('展開後の大きさが上限を超えています'));
  }
}

// ---- XML の小道具（Office の XML は機械が書く決まった形なので正規表現で足りる）----

export function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : '';
  });
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? decodeXml(m[1]!) : null;
}

/** .rels を読み、関係 ID → 入れ物の中のパス を返す。 */
async function readRels(zip: Zip, relsPath: string, baseDir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const xml = await zip.text(relsPath);
  if (!xml) return out;
  for (const m of xml.matchAll(/<Relationship\s([^>]*?)\/?>/g)) {
    const id = attr(m[1]!, 'Id');
    const target = attr(m[1]!, 'Target');
    if (!id || !target) continue;
    out.set(id, target.startsWith('/') ? target.slice(1) : baseDir + target);
  }
  return out;
}

// ---- Excel ----

/** 列記号（A, B, …, AA）を 0 始まりの番号へ。 */
function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

/** <si> や <is> の中の文字。ふりがな（rPh）は本文ではないので除く。 */
function richText(xml: string): string {
  const body = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += decodeXml(m[1]!);
  return out;
}

/** 日付・時刻として表示される書式か（組み込みの番号か、y/m/d/h/s を含む独自書式）。 */
export function isDateFormat(id: number, code: string | undefined): boolean {
  if ((id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58)) {
    return true;
  }
  // 引用符の中の文字（"年" など）と [赤] のような指定は書式の記号ではない
  return code !== undefined && /[ymdhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
}

/** セルの書式番号（s 属性）ごとに、日付書式かどうか。 */
async function readDateStyles(zip: Zip): Promise<boolean[]> {
  const xml = await zip.text('xl/styles.xml');
  if (!xml) return [];
  const custom = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt\s([^>]*?)\/?>/g)) {
    custom.set(Number(attr(m[1]!, 'numFmtId')), attr(m[1]!, 'formatCode') ?? '');
  }
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? '';
  return [...xfs.matchAll(/<xf\s([^>]*?)\/?>/g)].map((m) => {
    const id = Number(attr(m[1]!, 'numFmtId') ?? 0);
    return isDateFormat(id, custom.get(id));
  });
}

/** Excel の日付（1900 年からの通し日数）を読める形にする。そのままでは 46258 のような数にしか見えない。 */
export function formatSerialDate(serial: number, date1904: boolean): string {
  const ms = Math.round(((date1904 ? serial + 1462 : serial) - 25569) * 86_400_000);
  const iso = new Date(ms).toISOString();
  const time = iso.slice(11, 19).replace(/:00$/, '');
  if (serial < 1) return time; // 時刻だけ
  return Number.isInteger(serial) ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

/** 表の 1 シート。rows は行 × 列の文字で、空のセルは ''。行の位置は Excel の行番号に合わせ、空の行は []。 */
export type SheetRows = { name: string; rows: string[][] };

/**
 * Excel の上限（行 1,048,576・列 16,384）。これを超える番号は壊れたファイルなので無視する。
 * 空の行の穴埋めも合計で抑える（相手が作ったファイルの行番号だけで、読み取りを止められないように）。
 */
const XLSX_MAX_ROWS = 1_048_576;
const XLSX_MAX_COLS = 16_384;
const XLSX_MAX_PAD_ROWS = 10_000;

/** Excel のシートを行 × 列のまま読む（表からのテストの取り込みが列を見分けるのに使う）。 */
async function xlsxSheets(zip: Zip): Promise<SheetRows[]> {
  const shared: string[] = [];
  const sst = await zip.text('xl/sharedStrings.xml');
  if (sst) {
    for (const m of sst.matchAll(/<si\s*\/>|<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) {
      shared.push(m[1] ? richText(m[1]) : '');
    }
  }
  const rels = await readRels(zip, 'xl/_rels/workbook.xml.rels', 'xl/');
  const workbook = (await zip.text('xl/workbook.xml')) ?? '';
  const dateStyles = await readDateStyles(zip);
  const date1904 = /<workbookPr\b[^>]*\sdate1904="(?:1|true)"/.test(workbook);
  const sheets: SheetRows[] = [];
  for (const s of workbook.matchAll(/<sheet\s([^>]*?)\/?>/g)) {
    const name = attr(s[1]!, 'name') ?? '';
    const file = rels.get(attr(s[1]!, 'r:id') ?? '');
    const xml = file ? await zip.text(file) : null;
    if (!xml) continue;
    const rows: string[][] = [];
    let padded = 0;
    for (const row of xml.matchAll(/<row\b([^>]*?)\/>|<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const head = row[1] ?? row[2] ?? '';
      const r = Number(attr(head, 'r'));
      // 行番号どおりに置くのは、順に増えていて穴が小さいときだけ。おかしな番号はただ次の行として読む
      const gap = Number.isFinite(r) && r >= 1 && r <= XLSX_MAX_ROWS ? r - 1 - rows.length : -1;
      const at = gap >= 0 && padded + gap <= XLSX_MAX_PAD_ROWS ? r - 1 : rows.length;
      padded += at - rows.length;
      while (rows.length < at) rows.push([]);
      const cells: string[] = [];
      let next = 0;
      for (const c of (row[3] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1]!, 'r');
        const col = ref ? columnIndex(ref) : next;
        if (col < 0 || col >= XLSX_MAX_COLS) continue;
        next = col + 1;
        const inner = c[2] ?? '';
        const type = attr(c[1]!, 't');
        const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        let value = '';
        if (type === 'inlineStr') value = richText(inner);
        else if (v === undefined) value = '';
        else if (type === 's') value = shared[Number(v)] ?? '';
        else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
        else if ((!type || type === 'n') && dateStyles[Number(attr(c[1]!, 's') ?? -1)] && Number.isFinite(Number(v))) {
          value = formatSerialDate(Number(v), date1904);
        } else value = decodeXml(v);
        if (value === '') continue;
        while (cells.length < col) cells.push('');
        cells[col] = value;
      }
      rows[at] = cells;
    }
    sheets.push({ name, rows });
  }
  return sheets;
}

async function xlsxText(zip: Zip): Promise<string> {
  const parts: string[] = [];
  for (const { name, rows } of await xlsxSheets(zip)) {
    const lines: string[] = [];
    for (const cells of rows) {
      if (cells.length === 0) continue;
      // 表の形（タブ区切り・1 行 1 レコード）を保つため、セル内の改行は記号に置き換える
      lines.push(cells.map((x) => x.replace(/\r?\n/g, ' ⏎ ').replace(/\t/g, ' ')).join('\t'));
    }
    if (lines.length > 0) parts.push(`## ${t('シート「{name}」', { name })}\n${lines.join('\n')}`);
  }
  return parts.join('\n\n');
}

/** Excel（.xlsx）をシートごとの行 × 列として読む。Excel でなければ null。壊れていれば Error。CSV は csvRows。 */
export async function spreadsheetRows(bytes: Uint8Array): Promise<SheetRows[] | null> {
  if (!startsWith(bytes, [0x50, 0x4b])) return null;
  const index = readZipIndex(bytes);
  if (!index) throw new Error(t('ファイルが壊れています'));
  const zip = new Zip(bytes, index);
  if (!zip.has('xl/workbook.xml')) return null;
  return xlsxSheets(zip);
}

/** CSV（, 区切り。1 行目に , よりタブが多ければタブ区切り）を行 × 列に。引用符の中の改行・区切り・"" を扱う。 */
export function csvRows(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delim = (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// ---- Word ----

async function docxText(zip: Zip): Promise<string> {
  const xml = (await zip.text('word/document.xml')) ?? '';
  const lines: string[] = [];
  let cur = '';
  let cells: string[] = [];
  let depth = 0; // 表の入れ子の深さ。表の中は 1 行 = タブ区切りにする
  // 属性付きの <w:tab .../> は段落のタブ位置の定義（文字ではない）なので、属性なしだけを拾う
  const token =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab)\s*\/>|<w:(br|cr)\b[^>]*\/>|<(\/?)w:(p|tc|tr|tbl)(?:\s[^>]*)?>/g;
  for (const m of xml.matchAll(token)) {
    const [, text, tab, br, closing, tag] = m;
    if (text !== undefined) cur += decodeXml(text);
    else if (tab) cur += depth > 0 ? ' ' : '\t';
    else if (br) cur += depth > 0 ? ' ' : '\n';
    else if (tag === 'tbl') depth += closing ? -1 : 1;
    else if (!closing) continue;
    else if (tag === 'p') {
      if (depth > 0) cur += ' ';
      else {
        lines.push(cur);
        cur = '';
      }
    } else if (tag === 'tc') {
      cells.push(cur.trim());
      cur = '';
    } else if (tag === 'tr') {
      lines.push(cells.join('\t'));
      cells = [];
    }
  }
  if (cur) lines.push(cur);
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---- PowerPoint ----

async function pptxText(zip: Zip): Promise<string> {
  // スライドの並びは presentation.xml が持つ（ファイル名の番号は作った順で、並べ替えると食い違う）
  const rels = await readRels(zip, 'ppt/_rels/presentation.xml.rels', 'ppt/');
  const pres = (await zip.text('ppt/presentation.xml')) ?? '';
  let files = [...pres.matchAll(/<p:sldId\s([^>]*?)\/?>/g)]
    .map((m) => rels.get(attr(m[1]!, 'r:id') ?? ''))
    .filter((f): f is string => Boolean(f));
  if (files.length === 0) {
    const num = (n: string) => Number(/(\d+)\.xml$/.exec(n)?.[1] ?? 0);
    files = zip
      .names()
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => num(a) - num(b));
  }
  const parts: string[] = [];
  for (const [i, file] of files.entries()) {
    const xml = await zip.text(file);
    if (!xml) continue;
    let text = '';
    for (const m of xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>|<\/a:p>/g)) {
      text += m[1] !== undefined ? decodeXml(m[1]) : '\n';
    }
    text = text.replace(/\n{2,}/g, '\n').trim();
    if (text) parts.push(`## ${t('スライド {n}', { n: i + 1 })}\n${text}`);
  }
  return parts.join('\n\n');
}

// ---- OpenDocument（LibreOffice・Google ドキュメントの書き出し等）----

/** text:p などの中の文字。空白の連続（text:s）・タブ・改行の印を文字に戻す。 */
function odfInline(xml: string): string {
  return decodeXml(
    xml
      .replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (_m, n: string | undefined) => ' '.repeat(Math.min(Number(n ?? 1), 100)))
      .replace(/<text:tab\s*\/>/g, '\t')
      .replace(/<text:line-break\s*\/>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  );
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function odfParagraphs(xml: string): string[] {
  return [...xml.matchAll(/<text:(?:p|h)\b[^>]*?(?:\/>|>([\s\S]*?)<\/text:(?:p|h)>)/g)].map((m) => odfInline(m[1] ?? ''));
}

async function odsText(zip: Zip): Promise<string> {
  const xml = (await zip.text('content.xml')) ?? '';
  const parts: string[] = [];
  for (const tb of xml.matchAll(/<table:table\s([^>]*)>([\s\S]*?)<\/table:table>/g)) {
    const lines: string[] = [];
    for (const row of tb[2]!.matchAll(/<table:table-row\b[^>]*?(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      const cells: string[] = [];
      for (const c of (row[1] ?? '').matchAll(
        /<table:(?:covered-)?table-cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g,
      )) {
        const value = odfParagraphs(c[2] ?? '').join(' ⏎ ').replace(/\t/g, ' ');
        // 空のセルは末尾まで何千と繰り返されることがある。中身のあるものだけ繰り返しを展開する
        const repeat = Number(attr(c[1]!, 'table:number-columns-repeated') ?? 1);
        for (let i = 0; i < (value ? Math.min(repeat, 100) : Math.min(repeat, 1)); i++) cells.push(value);
      }
      while (cells.length && !cells[cells.length - 1]) cells.pop();
      if (cells.length) lines.push(cells.join('\t'));
    }
    if (lines.length) parts.push(`## ${t('シート「{name}」', { name: attr(tb[1]!, 'table:name') ?? '' })}\n${lines.join('\n')}`);
  }
  return parts.join('\n\n');
}

async function odtText(zip: Zip): Promise<string> {
  // 表の行は 1 段落にまとめ、セルをタブで区切る（Word・Excel と同じ形）
  const xml = ((await zip.text('content.xml')) ?? '').replace(
    /<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/g,
    (_m, row: string) =>
      '<text:p>' +
      [...row.matchAll(/<table:table-cell\b[^>]*?(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g)]
        .map((c) => escapeXml(odfParagraphs(c[1] ?? '').join(' ')))
        .join('<text:tab/>') +
      '</text:p>',
  );
  return odfParagraphs(xml).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function odpText(zip: Zip): Promise<string> {
  const xml = (await zip.text('content.xml')) ?? '';
  const parts: string[] = [];
  let n = 0;
  for (const page of xml.matchAll(/<draw:page\b[^>]*>([\s\S]*?)<\/draw:page>/g)) {
    n++;
    const text = odfParagraphs(page[1]!).filter((x) => x.trim()).join('\n');
    if (text) parts.push(`## ${t('スライド {n}', { n })}\n${text}`);
  }
  return parts.join('\n\n');
}

// ---- HTML ----

const HTML_ENTITIES: Record<string, string> = { nbsp: ' ', yen: '¥', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–' };

/** 画面に見える文字だけにする（タグ・スクリプト・スタイルを除き、ブロックは改行、表のセルはタブ）。 */
export function htmlText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|head)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(t[dh])\b[^>]*>/gi, '\t')
    .replace(/<(br|hr)\b[^>]*>|<\/?(p|div|li|ul|ol|tr|table|h[1-6]|section|article|header|footer|nav|main|aside|pre|blockquote|dt|dd|dl|form|fieldset|caption|figure|figcaption)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&([a-z]+);/gi, (m, e: string) => HTML_ENTITIES[e.toLowerCase()] ?? m);
  return decodeXml(text)
    .split('\n')
    .map((line) =>
      line
        .split('\t')
        .map((c) => c.replace(/[ 　\r]+/g, ' ').trim())
        .join('\t')
        .replace(/^\t+|\t+$/g, ''),
    )
    .filter((line) => line.trim())
    .join('\n');
}

// ---- RTF ----

/** 中身ではない部分（フォント表・色・スタイル・文書情報・画像など）。 */
const RTF_SKIP = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'listtable', 'listoverridetable', 'rsidtbl',
  'generator', 'xmlnstbl', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'filetbl',
  'revtbl', 'object', 'fldinst',
]);

const RTF_CODEPAGE: Record<number, string> = {
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1252: 'windows-1252',
};

/** RTF の本文の文字。書式は捨て、段落は改行・表のセルはタブにする。 */
export function rtfText(rtf: string): string {
  type Group = { skip: boolean; uc: number };
  const stack: Group[] = [];
  let g: Group = { skip: false, uc: 1 };
  let decoder = new TextDecoder('windows-1252');
  let out = '';
  // \'hh で書かれたバイト。Shift_JIS は 2 バイトで 1 文字なので、まとめてから文字にする
  let pending: number[] = [];
  // \uN の後ろにある「読めない環境向けの代わりの文字」を読み飛ばす数
  let skipChars = 0;
  const flush = () => {
    if (pending.length) out += decoder.decode(new Uint8Array(pending));
    pending = [];
  };
  const emit = (s: string) => {
    if (g.skip) return;
    flush();
    out += s;
  };
  for (let i = 0; i < rtf.length; i++) {
    const ch = rtf[i]!;
    if (ch === '{') {
      stack.push(g);
      g = { ...g };
      continue;
    }
    if (ch === '}') {
      flush();
      g = stack.pop() ?? g;
      continue;
    }
    if (ch === '\r' || ch === '\n') continue;
    if (ch !== '\\') {
      if (skipChars > 0) skipChars--;
      else emit(ch);
      continue;
    }
    const next = rtf[i + 1] ?? '';
    if (next === '\\' || next === '{' || next === '}') {
      i++;
      if (skipChars > 0) skipChars--;
      else emit(next);
      continue;
    }
    if (next === "'") {
      const byte = parseInt(rtf.slice(i + 2, i + 4), 16);
      i += 3;
      if (skipChars > 0) skipChars--;
      else if (!g.skip && Number.isFinite(byte)) pending.push(byte);
      continue;
    }
    if (next === '\n' || next === '\r') {
      // 行末の \ は \par と同じ（Mac の書き出しはこれで段落を区切る）
      i++;
      emit('\n');
      continue;
    }
    if (next === '*') {
      g.skip = true;
      i++;
      continue;
    }
    const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i + 1, i + 40));
    if (!m) {
      i++;
      continue;
    }
    i += m[0].length;
    const word = m[1]!;
    const arg = m[2] === undefined ? undefined : Number(m[2]);
    skipChars = 0;
    if (RTF_SKIP.has(word)) g.skip = true;
    else if (['par', 'line', 'row', 'sect', 'page'].includes(word)) emit('\n');
    else if (word === 'tab' || word === 'cell') emit('\t');
    else if (word === 'uc' && arg !== undefined) g.uc = arg;
    else if (word === 'u' && arg !== undefined) {
      emit(String.fromCharCode(arg < 0 ? arg + 65536 : arg));
      skipChars = g.uc;
    } else if (word === 'ansicpg' && arg !== undefined && RTF_CODEPAGE[arg]) {
      decoder = new TextDecoder(RTF_CODEPAGE[arg]);
    }
  }
  flush();
  return out
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function looksLikeHtml(name: string | undefined, text: string): boolean {
  if (name && /\.x?html?$/i.test(name)) return true;
  return /^\s*(<!doctype html|<html[\s>])/i.test(text.slice(0, 1024));
}

// ---- 入口 ----

export type FileKind =
  | 'text'
  | 'html'
  | 'rtf'
  | 'pdf'
  | 'xlsx'
  | 'docx'
  | 'pptx'
  | 'xls'
  | 'doc'
  | 'ppt'
  | 'ods'
  | 'odt'
  | 'odp'
  | 'zip';

/** 人に見せる形式の名前。 */
export const FILE_KIND_LABEL: { [K in FileKind]: string } = {
  text: t('テキスト'),
  html: 'HTML',
  rtf: t('リッチテキスト'),
  pdf: 'PDF',
  xlsx: 'Excel',
  docx: 'Word',
  pptx: 'PowerPoint',
  xls: 'Excel 97-2003',
  doc: 'Word 97-2003',
  ppt: 'PowerPoint 97-2003',
  ods: t('OpenDocument 表計算'),
  odt: t('OpenDocument 文書'),
  odp: t('OpenDocument プレゼンテーション'),
  zip: 'zip',
};

/** 読める形式の一覧（エラー文や案内に使う）。 */
export const READABLE_FORMATS =
  t('CSV・テキスト・HTML・JSON・RTF、Excel・Word・PowerPoint（.xlsx / .xls など新旧とも）、PDF、OpenDocument、zip の中身');

export type FileTextOptions = {
  /** ファイル名。HTML かどうかの見分けに使う。 */
  name?: string;
  /** PDF の文字の読み方。無ければ PDF は読めない（Error）。読み残しがあれば incomplete を付けて返す */
  pdfText?: (bytes: Uint8Array) => Promise<string | { text: string; incomplete?: boolean }>;
  /** zip の入れ子の深さ（内部用）。 */
  depth?: number;
};

/** zip の中で読むファイルの数の上限。 */
const MAX_ARCHIVE_ENTRIES = 100;

/**
 * 文書の入れ物（zip / 複合ファイル）なら中の文字を取り出す: Office（新旧）・OpenDocument・ただの zip。
 * 入れ物でなければ null。入れ物だが読めない（壊れている・パスワード付き）ときは Error を投げる。
 */
export async function documentText(
  bytes: Uint8Array,
  opts: FileTextOptions = {},
): Promise<{ kind: FileKind; text: string; incomplete?: boolean } | null> {
  if (isCfb(bytes)) return legacyOfficeText(bytes);
  if (!startsWith(bytes, [0x50, 0x4b])) return null;
  const index = readZipIndex(bytes);
  if (!index) throw new Error(t('ファイルが壊れています'));
  const zip = new Zip(bytes, index);
  const mime = zip.has('mimetype') ? ((await zip.text('mimetype')) ?? '').trim() : '';
  const kind: FileKind = zip.has('xl/workbook.xml')
    ? 'xlsx'
    : zip.has('word/document.xml')
      ? 'docx'
      : zip.has('ppt/presentation.xml')
        ? 'pptx'
        : mime === 'application/vnd.oasis.opendocument.spreadsheet'
          ? 'ods'
          : mime === 'application/vnd.oasis.opendocument.text'
            ? 'odt'
            : mime === 'application/vnd.oasis.opendocument.presentation'
              ? 'odp'
              : 'zip';
  if (kind === 'zip') return { kind, ...(await archiveText(zip, opts)) };
  const extract = { xlsx: xlsxText, docx: docxText, pptx: pptxText, ods: odsText, odt: odtText, odp: odpText }[kind];
  try {
    return { kind, text: await extract(zip) };
  } catch (e) {
    throw new Error(t('中身を読み取れませんでした（{error}）', { error: e instanceof Error ? e.message : String(e) }));
  }
}

/** ただの zip: 中のファイルごとに見出しを付けて並べる。読めないものは理由だけ書く。 */
async function archiveText(zip: Zip, opts: FileTextOptions): Promise<{ text: string; incomplete?: boolean }> {
  const depth = opts.depth ?? 0;
  const all = zip.names().filter((n) => !n.endsWith('/'));
  const names = all.filter((n) => !/(^|\/)(__MACOSX\/|\.DS_Store$)/.test(n));
  const parts: string[] = [];
  // 見せないだけのファイルも読んではいない
  let incomplete = names.length < all.length;
  for (const [i, name] of names.entries()) {
    if (i >= MAX_ARCHIVE_ENTRIES) {
      incomplete = true;
      parts.push(t('（ほか {n} 件は読んでいません）', { n: names.length - i }));
      break;
    }
    let body: string;
    try {
      const inner = await zip.bytes(name);
      if (depth >= 1 && inner && (startsWith(inner, [0x50, 0x4b]) || isCfb(inner)) && !(await isOfficeZip(inner))) {
        incomplete = true;
        body = t('（zip の中の zip は読んでいません）');
      } else {
        const read = await extractFileText(inner ?? new Uint8Array(), { ...opts, name, depth: depth + 1 });
        body = read.text;
        if (read.incomplete) incomplete = true;
      }
    } catch (e) {
      incomplete = true;
      body = t('（読めません: {error}）', { error: e instanceof Error ? e.message : String(e) });
    }
    parts.push(`## ${t('ファイル「{name}」', { name })}\n${body}`);
  }
  return { text: parts.join('\n\n'), ...(incomplete ? { incomplete } : {}) };
}

async function isOfficeZip(b: Uint8Array): Promise<boolean> {
  if (isCfb(b)) return true;
  const index = readZipIndex(b);
  if (!index) return false;
  return ['xl/workbook.xml', 'word/document.xml', 'ppt/presentation.xml', 'mimetype'].some((n) => index.has(n));
}

/**
 * ファイルの中の文字を取り出す。形式は中身（先頭のバイト）で見分ける。
 * 読めないもの（画像・未対応の形式・パスワード付き等）は、人に見せる理由つきの Error を投げる。
 */
export async function extractFileText(
  bytes: Uint8Array,
  opts: FileTextOptions = {},
): Promise<{ kind: FileKind; text: string; incomplete?: boolean }> {
  if (bytes.length === 0) throw new Error(t('空のファイルです'));
  if (isPdf(bytes)) {
    if (!opts.pdfText) throw new Error(t('PDF の中身はここでは読めません'));
    try {
      const read = await opts.pdfText(bytes);
      return { kind: 'pdf', ...(typeof read === 'string' ? { text: read } : read) };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(/password/i.test(msg) ? t('パスワードが掛かっています') : t('中身を読み取れませんでした（{error}）', { error: msg }));
    }
  }
  if (imageType(bytes)) throw new Error(t('画像の中の文字は読めません'));
  const doc = await documentText(bytes, opts);
  if (doc) return doc;
  const text = decodeText(bytes);
  if (text === null) throw new Error(t('この形式は読めません（{formats}に対応）', { formats: READABLE_FORMATS }));
  const clean = text.replace(/^\uFEFF/, '');
  if (clean.startsWith('{\\rtf')) return { kind: 'rtf', text: rtfText(clean) };
  if (looksLikeHtml(opts.name, clean)) return { kind: 'html', text: htmlText(clean) };
  return { kind: 'text', text: clean };
}

export function isPdf(bytes: Uint8Array): boolean {
  return startsWith(bytes, [0x25, 0x50, 0x44, 0x46]);
}

/** 画像なら MIME タイプ（画面に出すため）。 */
export function imageType(b: Uint8Array): string | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(b, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (startsWith(b, [0x42, 0x4d])) return 'image/bmp';
  return null;
}
