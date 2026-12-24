// 古い Office 形式（.xls / .doc / .ppt）の文字の取り出し。
//
// どれも「複合ファイル」（CFB。FAT 方式のファイルシステムを 1 ファイルに詰めたもの）の中に、
// 形式ごとのストリーム（Workbook / WordDocument / PowerPoint Document）が入っている。
// 仕様は Microsoft の公開文書（MS-CFB / MS-XLS / MS-DOC / MS-PPT）。表示や書式は追わず、
// 「中に何の文字が入っているか」だけを取り出す。file-text.ts と同じく DOM にも Node にも依存しない。

import { formatSerialDate, isDateFormat } from './file-text';
import { t } from './i18n';

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECT = 0xffffffff;

/** CFB の先頭 8 バイト。 */
export function isCfb(b: Uint8Array): boolean {
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  return b.length >= 8 && sig.every((v, i) => b[i] === v);
}

/** 複合ファイルの読み口。ストリームを名前で取り出せる。 */
class Cfb {
  private readonly dv: DataView;
  private readonly sectorSize: number;
  private readonly fat: number[] = [];
  private readonly miniFat: number[] = [];
  private readonly entries: Array<{ name: string; type: number; start: number; size: number }> = [];
  private readonly cutoff: number;
  private miniStream: Uint8Array | null = null;

  constructor(private readonly b: Uint8Array) {
    if (b.length < 512) throw new Error(t('ファイルが壊れています'));
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    this.sectorSize = 1 << this.u16(0x1e);
    if (this.sectorSize !== 512 && this.sectorSize !== 4096) throw new Error(t('ファイルが壊れています'));
    this.cutoff = this.u32(0x38);

    // FAT の置き場（DIFAT）: 先頭 109 個はヘッダの中、残りは DIFAT セクタの鎖
    const fatSectors: number[] = [];
    for (let i = 0; i < 109; i++) fatSectors.push(this.u32(0x4c + i * 4));
    let difat = this.u32(0x44);
    for (let n = this.u32(0x48); n > 0 && difat < END_OF_CHAIN; n--) {
      const off = this.offsetOf(difat);
      const per = this.sectorSize / 4 - 1;
      for (let i = 0; i < per; i++) fatSectors.push(this.u32(off + i * 4));
      difat = this.u32(off + per * 4);
    }
    for (const s of fatSectors.slice(0, this.u32(0x2c))) {
      if (s >= END_OF_CHAIN) continue;
      const off = this.offsetOf(s);
      for (let i = 0; i < this.sectorSize / 4; i++) this.fat.push(this.u32(off + i * 4));
    }

    const miniFatBytes = this.chain(this.u32(0x3c));
    const mdv = new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset, miniFatBytes.byteLength);
    for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) this.miniFat.push(mdv.getUint32(i, true));

    const dir = this.chain(this.u32(0x30));
    const ddv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
    for (let p = 0; p + 128 <= dir.length; p += 128) {
      const len = Math.min(ddv.getUint16(p + 0x40, true), 64);
      const name = new TextDecoder('utf-16le').decode(dir.subarray(p, p + Math.max(0, len - 2)));
      this.entries.push({
        name,
        type: dir[p + 0x42]!,
        start: ddv.getUint32(p + 0x74, true),
        size: ddv.getUint32(p + 0x78, true),
      });
    }
  }

  private u16(o: number): number {
    return this.dv.getUint16(o, true);
  }
  private u32(o: number): number {
    return this.dv.getUint32(o, true);
  }
  private offsetOf(sector: number): number {
    const off = (sector + 1) * this.sectorSize;
    if (off + this.sectorSize > this.b.length) throw new Error(t('ファイルが壊れています'));
    return off;
  }

  /** 通常の FAT の鎖をつないだバイト列。 */
  private chain(start: number, size?: number): Uint8Array {
    const parts: Uint8Array[] = [];
    const seen = new Set<number>();
    for (let s = start; s < END_OF_CHAIN && s !== FREE_SECT; s = this.fat[s] ?? END_OF_CHAIN) {
      if (seen.has(s)) throw new Error(t('ファイルが壊れています'));
      seen.add(s);
      const off = this.offsetOf(s);
      parts.push(this.b.subarray(off, off + this.sectorSize));
    }
    return concat(parts, size);
  }

  /** ミニストリーム（小さいストリームの置き場）の鎖をつないだバイト列。 */
  private miniChain(start: number, size: number): Uint8Array {
    if (!this.miniStream) {
      const root = this.entries.find((e) => e.type === 5);
      this.miniStream = root ? this.chain(root.start, root.size) : new Uint8Array();
    }
    const parts: Uint8Array[] = [];
    const seen = new Set<number>();
    for (let s = start; s < END_OF_CHAIN && s !== FREE_SECT; s = this.miniFat[s] ?? END_OF_CHAIN) {
      if (seen.has(s)) throw new Error(t('ファイルが壊れています'));
      seen.add(s);
      parts.push(this.miniStream.subarray(s * 64, s * 64 + 64));
    }
    return concat(parts, size);
  }

  has(name: string): boolean {
    return this.entries.some((e) => e.type === 2 && e.name === name);
  }

  stream(name: string): Uint8Array | null {
    const e = this.entries.find((x) => x.type === 2 && x.name === name);
    if (!e) return null;
    return e.size < this.cutoff ? this.miniChain(e.start, e.size) : this.chain(e.start, e.size);
  }
}

function concat(parts: Uint8Array[], size?: number): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return size === undefined ? out : out.subarray(0, Math.min(size, total));
}

const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
const utf16 = (b: Uint8Array) => new TextDecoder('utf-16le').decode(b);

// ---- Excel 97-2003（BIFF8）----

/** BIFF の文字列を読む。途中で CONTINUE をまたぐ SST のために、読み口を差し替えられるようにしてある。 */
class BiffReader {
  /** 各区切り（SST 本体と続く CONTINUE）の中身。 */
  private seg = 0;
  pos = 0;
  constructor(private readonly segs: Uint8Array[]) {}

  private get cur(): Uint8Array {
    return this.segs[this.seg] ?? new Uint8Array();
  }
  private ensure(): void {
    while (this.pos >= this.cur.length && this.seg < this.segs.length - 1) {
      this.seg++;
      this.pos = 0;
    }
  }
  eof(): boolean {
    this.ensure();
    return this.pos >= this.cur.length;
  }
  u8(): number {
    this.ensure();
    return this.cur[this.pos++] ?? 0;
  }
  u16(): number {
    return this.u8() | (this.u8() << 8);
  }
  u32(): number {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }
  skip(n: number): void {
    for (let left = n; left > 0; ) {
      this.ensure();
      const take = Math.min(left, this.cur.length - this.pos);
      if (take <= 0) return;
      this.pos += take;
      left -= take;
    }
  }
  /** XLUnicodeRichExtendedString（cch は呼び出し側が読む）。区切りをまたぐと、次の区切りの先頭に文字幅の印が入る。 */
  chars(cch: number, high: boolean): string {
    let out = '';
    let wide = high;
    let left = cch;
    while (left > 0) {
      if (this.pos >= this.cur.length) {
        if (this.seg >= this.segs.length - 1) break;
        this.seg++;
        this.pos = 0;
        wide = (this.u8() & 1) === 1;
        continue;
      }
      const avail = Math.floor((this.cur.length - this.pos) / (wide ? 2 : 1));
      const take = Math.max(1, Math.min(left, avail));
      const bytes = this.cur.subarray(this.pos, this.pos + take * (wide ? 2 : 1));
      out += wide ? utf16(bytes) : latin1(bytes);
      this.pos += bytes.length;
      left -= take;
    }
    return out;
  }
  /** cch・flags から始まる文字列（rich / ext の付属部分は読み飛ばす）。 */
  string(cchBytes: 1 | 2): string {
    const cch = cchBytes === 1 ? this.u8() : this.u16();
    const flags = this.u8();
    const runs = flags & 0x08 ? this.u16() : 0;
    const ext = flags & 0x04 ? this.u32() : 0;
    const s = this.chars(cch, (flags & 1) === 1);
    this.skip(runs * 4 + ext);
    return s;
  }
}

type BiffRecord = { type: number; data: Uint8Array; offset: number };

function* biffRecords(b: Uint8Array, from = 0): Generator<BiffRecord> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let p = from; p + 4 <= b.length; ) {
    const type = dv.getUint16(p, true);
    const len = dv.getUint16(p + 2, true);
    yield { type, data: b.subarray(p + 4, p + 4 + len), offset: p };
    p += 4 + len;
  }
}

/** RK（整数か上位 30 ビットだけの浮動小数を詰めた数）を戻す。 */
function rkValue(rk: number): number {
  let v: number;
  if (rk & 2) v = rk >> 2;
  else {
    const dv = new DataView(new ArrayBuffer(8));
    dv.setUint32(4, rk & 0xfffffffc, true);
    v = dv.getFloat64(0, true);
  }
  return rk & 1 ? v / 100 : v;
}

function xlsText(cfb: Cfb): string {
  const wb = cfb.stream('Workbook') ?? cfb.stream('Book');
  if (!wb) throw new Error(t('ブックが見つかりません'));
  const sheets: Array<{ name: string; pos: number }> = [];
  const sst: string[] = [];
  const formats = new Map<number, string>();
  const xfFormat: number[] = [];
  let date1904 = false;

  const records = [...biffRecords(wb)];
  if (records[0]?.type !== 0x0809) throw new Error(t('Excel 97-2003 形式ではありません'));
  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;
    if (r.type === 0x000a) break; // ブック全体の部分の終わり
    const rd = new BiffReader([r.data]);
    if (r.type === 0x002f) throw new Error(t('パスワードが掛かっています'));
    if (r.type === 0x0085) {
      const pos = rd.u32();
      rd.skip(2);
      sheets.push({ pos, name: rd.string(1) });
    } else if (r.type === 0x041e) {
      const id = rd.u16();
      formats.set(id, rd.string(2));
    } else if (r.type === 0x00e0) {
      rd.skip(2);
      xfFormat.push(rd.u16());
    } else if (r.type === 0x0022) {
      date1904 = rd.u16() === 1;
    } else if (r.type === 0x00fc) {
      const segs = [r.data];
      while (records[i + 1]?.type === 0x003c) segs.push(records[++i]!.data);
      const sr = new BiffReader(segs);
      sr.skip(4);
      const unique = sr.u32();
      for (let n = 0; n < unique && !sr.eof(); n++) sst.push(sr.string(2));
    }
  }

  const isDate = (xf: number) => {
    const id = xfFormat[xf];
    return id !== undefined && isDateFormat(id, formats.get(id));
  };
  const num = (v: number, xf: number) => (isDate(xf) ? formatSerialDate(v, date1904) : String(v));

  const parts: string[] = [];
  for (const sheet of sheets) {
    const rows = new Map<number, string[]>();
    const put = (row: number, col: number, value: string) => {
      if (value === '') return;
      const cells = rows.get(row) ?? [];
      cells[col] = value.replace(/\r?\n/g, ' ⏎ ').replace(/\t/g, ' ');
      rows.set(row, cells);
    };
    let pendingFormula: { row: number; col: number } | null = null;
    let first = true;
    for (const r of biffRecords(wb, sheet.pos)) {
      if (first) {
        first = false;
        if (r.type !== 0x0809) break;
        continue;
      }
      if (r.type === 0x000a) break;
      const rd = new BiffReader([r.data]);
      const dv = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
      switch (r.type) {
        case 0x00fd: {
          // LABELSST
          const row = rd.u16();
          const col = rd.u16();
          rd.skip(2);
          put(row, col, sst[rd.u32()] ?? '');
          break;
        }
        case 0x0203: {
          // NUMBER
          const row = rd.u16();
          const col = rd.u16();
          const xf = rd.u16();
          put(row, col, num(dv.getFloat64(6, true), xf));
          break;
        }
        case 0x027e: {
          // RK
          const row = rd.u16();
          const col = rd.u16();
          const xf = rd.u16();
          put(row, col, num(rkValue(rd.u32()), xf));
          break;
        }
        case 0x00bd: {
          // MULRK（同じ行に並んだ RK）
          const row = rd.u16();
          let col = rd.u16();
          const count = (r.data.length - 6) / 6;
          for (let n = 0; n < count; n++, col++) {
            const xf = rd.u16();
            put(row, col, num(rkValue(rd.u32()), xf));
          }
          break;
        }
        case 0x0204: {
          // LABEL
          const row = rd.u16();
          const col = rd.u16();
          rd.skip(2);
          put(row, col, rd.string(2));
          break;
        }
        case 0x0205: {
          // BOOLERR
          const row = rd.u16();
          const col = rd.u16();
          rd.skip(2);
          const v = rd.u8();
          if (rd.u8() === 0) put(row, col, v ? 'TRUE' : 'FALSE');
          break;
        }
        case 0x0006: {
          // FORMULA。結果が文字列なら、直後の STRING レコードに入っている
          const row = rd.u16();
          const col = rd.u16();
          const xf = rd.u16();
          if (dv.getUint16(12, true) === 0xffff) {
            const kind = r.data[6];
            if (kind === 0) pendingFormula = { row, col };
            else if (kind === 1) put(row, col, r.data[8] ? 'TRUE' : 'FALSE');
          } else put(row, col, num(dv.getFloat64(6, true), xf));
          break;
        }
        case 0x0207: {
          // STRING（直前の FORMULA の結果）
          if (pendingFormula) put(pendingFormula.row, pendingFormula.col, rd.string(2));
          pendingFormula = null;
          break;
        }
      }
    }
    const lines = [...rows.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, cells]) => Array.from(cells, (x) => x ?? '').join('\t'));
    if (lines.length > 0) parts.push(`## ${t('シート「{name}」', { name: sheet.name })}\n${lines.join('\n')}`);
  }
  return parts.join('\n\n');
}

// ---- Word 97-2003 ----

function docText(cfb: Cfb): string {
  const wd = cfb.stream('WordDocument');
  if (!wd || wd.length < 0x200) throw new Error(t('文書が見つかりません'));
  const dv = new DataView(wd.buffer, wd.byteOffset, wd.byteLength);
  if (dv.getUint16(0, true) !== 0xa5ec) throw new Error(t('Word 97-2003 形式ではありません'));
  const flags = dv.getUint16(0x0a, true);
  if (flags & 0x0100) throw new Error(t('パスワードが掛かっています'));
  const table = cfb.stream(flags & 0x0200 ? '1Table' : '0Table');
  if (!table) throw new Error(t('ファイルが壊れています'));

  // FIB の可変長部分を順にたどって、本文の断片表（Clx）の場所を求める
  let p = 32;
  const csw = dv.getUint16(p, true);
  p += 2 + csw * 2;
  const cslw = dv.getUint16(p, true);
  p += 2 + cslw * 4;
  p += 2; // cbRgFcLcb
  const fcClx = dv.getUint32(p + 33 * 8, true);
  const lcbClx = dv.getUint32(p + 33 * 8 + 4, true);
  const clx = table.subarray(fcClx, fcClx + lcbClx);
  const cdv = new DataView(clx.buffer, clx.byteOffset, clx.byteLength);

  let q = 0;
  while (clx[q] === 0x01) q += 3 + cdv.getInt16(q + 1, true); // Prc（書式の差分）は読み飛ばす
  if (clx[q] !== 0x02) throw new Error(t('ファイルが壊れています'));
  const lcb = cdv.getUint32(q + 1, true);
  const plc = q + 5;
  const n = (lcb - 4) / 12;
  let text = '';
  for (let i = 0; i < n; i++) {
    const cpStart = cdv.getUint32(plc + i * 4, true);
    const cpEnd = cdv.getUint32(plc + (i + 1) * 4, true);
    const fcRaw = cdv.getUint32(plc + (n + 1) * 4 + i * 8 + 2, true);
    const compressed = (fcRaw & 0x40000000) !== 0;
    const fc = fcRaw & 0x3fffffff;
    const count = cpEnd - cpStart;
    if (compressed) text += new TextDecoder('windows-1252').decode(wd.subarray(fc / 2, fc / 2 + count));
    else text += utf16(wd.subarray(fc, fc + count * 2));
  }
  return cleanWordText(text);
}

/** Word の本文に混ざる制御文字を、表はタブ区切り・段落は改行に直す。フィールドは結果だけを残す。 */
function cleanWordText(raw: string): string {
  let out = '';
  // フィールド: \x13 コード \x14 結果 \x15。入れ子があるので深さで追う
  const stack: boolean[] = []; // true = 結果の部分
  for (const ch of raw) {
    if (ch === '\x13') stack.push(false);
    else if (ch === '\x14') {
      if (stack.length) stack[stack.length - 1] = true;
    } else if (ch === '\x15') stack.pop();
    else if (stack.length === 0 || stack[stack.length - 1]) out += ch;
  }
  return out
    .replace(/\x07\r?\x07/g, '\n') // セルの終わり + 行の終わり
    .replace(/\x07/g, '\t')
    .replace(/[\r\x0b\x0c]/g, '\n')
    .replace(/[\x00-\x08\x0e-\x1f]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---- PowerPoint 97-2003 ----

/**
 * 文字のレコード（TextCharsAtom / TextBytesAtom）を出てきた順に集める。マスター（「タイトルを入力」等の
 * ひな形）の中は除く。スライドの一覧と図形の中の両方に同じ文字が入るので、同じものは 1 つにする。上書き保存を重ねたファイルは古い版の文字も残っていることがあるが、
 * サービスがその場で作ったファイルを想定しているので追わない。
 */
function pptText(cfb: Cfb): string {
  const doc = cfb.stream('PowerPoint Document');
  if (!doc) throw new Error(t('スライドが見つかりません'));
  const dv = new DataView(doc.buffer, doc.byteOffset, doc.byteLength);
  const texts: string[] = [];
  const walk = (from: number, to: number, depth: number) => {
    for (let p = from; p + 8 <= to; ) {
      const verInstance = dv.getUint16(p, true);
      const ver = verInstance & 0x0f;
      const instance = verInstance >> 4;
      const type = dv.getUint16(p + 2, true);
      const len = dv.getUint32(p + 4, true);
      const end = Math.min(p + 8 + len, to);
      if (ver === 0x0f) {
        // 0x03F8 = MainMaster、0x0FF0 の instance 1 = マスターの文字の一覧
        const master = type === 0x03f8 || (type === 0x0ff0 && instance === 1);
        if (!master && depth < 32) walk(p + 8, end, depth + 1);
      } else if (type === 0x0fa0) texts.push(utf16(doc.subarray(p + 8, end)));
      else if (type === 0x0fa8) texts.push(latin1(doc.subarray(p + 8, end)));
      p = end;
    }
  };
  walk(0, doc.length, 0);
  const out = new Set<string>();
  for (const t of texts) {
    const s = t.replace(/[\r\x0b]/g, '\n').trim();
    if (s) out.add(s);
  }
  return [...out].join('\n');
}

// ---- 入口 ----

export type LegacyKind = 'xls' | 'doc' | 'ppt';

/** 古い Office 形式なら中の文字を取り出す。CFB でなければ null。読めなければ Error。 */
export function legacyOfficeText(bytes: Uint8Array): { kind: LegacyKind; text: string } | null {
  if (!isCfb(bytes)) return null;
  let cfb: Cfb;
  try {
    cfb = new Cfb(bytes);
  } catch (e) {
    throw new Error(t('中身を読み取れませんでした（{error}）', { error: e instanceof Error ? e.message : String(e) }));
  }
  const kind: LegacyKind | null =
    cfb.has('Workbook') || cfb.has('Book')
      ? 'xls'
      : cfb.has('WordDocument')
        ? 'doc'
        : cfb.has('PowerPoint Document')
          ? 'ppt'
          : null;
  if (!kind) {
    // パスワード付きの .xlsx / .docx / .pptx も CFB の入れ物（EncryptedPackage）になる
    if (cfb.has('EncryptedPackage')) throw new Error(t('パスワードが掛かっています'));
    throw new Error(t('Excel・Word・PowerPoint 以外の複合ファイルは読めません'));
  }
  try {
    return { kind, text: { xls: xlsText, doc: docText, ppt: pptText }[kind](cfb) };
  } catch (e) {
    throw new Error(t('中身を読み取れませんでした（{error}）', { error: e instanceof Error ? e.message : String(e) }));
  }
}
