// ファイルを作る（AI がアップロード用に files/ に置く）。文字のファイルはそのまま、
// Excel・Word・PowerPoint・PDF・PNG・zip は中身の指定から組み立てる。依存は足さず、形式は最小限の正しい形で書く。
// 書いたものは file-text.ts の extractFileText で読み戻せる（テストで往復を見ている）。
import { deflateRawSync, deflateSync } from 'node:zlib';
import { t } from './i18n';

/** 表のセル。数・真偽はそのまま、それ以外は文字。 */
export type MakeCell = string | number | boolean | null;

/** 作るファイルの中身の指定。形式ごとに使うものが違う（MAKE_FILE_FORMATS の説明を見る）。 */
export type MakeFileSpec = {
  /** 文字のファイルの中身。Excel では CSV、Word・PDF・PowerPoint では本文（見出し・表・区切りの書き方あり）。 */
  content?: string;
  /** Excel のシート。content より優先する。header はその行まで固定して絞り込みを付ける見出しの行（1 始まり）。 */
  sheets?: { name?: string; rows: MakeCell[][]; header?: number }[];
  /** zip に入れるファイル（それぞれ拡張子の形式で作る）。 */
  files?: ({ path: string } & MakeFileSpec)[];
  /** PNG の幅・高さ（px）と色（#RRGGBB）。 */
  width?: number;
  height?: number;
  color?: string;
};

/** そのまま書く文字のファイル。 */
const TEXT_EXT = ['.csv', '.tsv', '.txt', '.json', '.md', '.xml', '.html', '.htm', '.yaml', '.yml', '.log', '.svg', '.ics', '.vcf'];

/** 作れる形式と、中身の指定の仕方（道具の説明に使う）。 */
export const MAKE_FILE_FORMATS: { ext: string[]; how: string }[] = [
  { ext: TEXT_EXT, how: t('content にそのまま書く（UTF-8）') },
  { ext: ['.xlsx'], how: t('sheets に [{ name, rows: [[セル, …], …] }]（数は数のまま）。または content に CSV を書くと 1 シートになる') },
  { ext: ['.docx', '.pdf', '.rtf'], how: t('content に本文。1 行 1 段落、「# 」「## 」で始まる行は見出し、「| a | b |」の行が続くと表（docx）、「---」だけの行は改ページ') },
  { ext: ['.pptx'], how: t('content に本文。「---」だけの行でスライドを分け、各スライドの最初の行が題、残りが本文') },
  { ext: ['.png'], how: t('width・height（px、既定 64）と color（#RRGGBB、既定 #4F81BD）の単色の画像') },
  { ext: ['.zip'], how: t('files に [{ path, …中身の指定 }]。中のファイルもそれぞれの拡張子の形式で作る') },
];

export const MAKE_FILE_EXTS = new Set(MAKE_FILE_FORMATS.flatMap((f) => f.ext));

/** 指定の大きさの上限（文字）と、できたファイルの上限。 */
const MAX_INPUT = 512 * 1024;
const MAX_OUTPUT = 10 * 1024 * 1024;
const MAX_CELLS = 200_000;
const MAX_PIXELS = 4096 * 4096;

const ext = (name: string): string => /\.[^./\\]+$/.exec(name)?.[0]?.toLowerCase() ?? '';

/** 指定からファイルの中身を作る。作れないときは理由を書いた Error を投げる。 */
export function makeFileBytes(name: string, spec: MakeFileSpec, depth = 0): Uint8Array {
  const e = ext(name);
  if (!MAKE_FILE_EXTS.has(e)) throw new Error(t('{ext} は作れません（作れる形式: {list}）', { ext: e || t('拡張子の無いファイル'), list: [...MAKE_FILE_EXTS].join(' ') }));
  if (inputSize(spec) > MAX_INPUT) throw new Error(t('指定が大きすぎます（{n} KB まで）', { n: MAX_INPUT / 1024 }));
  const content = typeof spec.content === 'string' ? spec.content : '';
  let out: Uint8Array;
  if (TEXT_EXT.includes(e)) {
    if (!content) throw new Error(t('content が空です'));
    out = new TextEncoder().encode(content);
  } else if (e === '.xlsx') {
    const sheets = spec.sheets?.length ? spec.sheets : content ? [{ name: 'Sheet1', rows: parseDelimited(content, name) }] : [];
    if (sheets.length === 0) throw new Error(t('sheets か content（CSV）を書いてください'));
    out = xlsx(sheets);
  } else if (e === '.png') {
    out = png(spec.width ?? 64, spec.height ?? 64, spec.color ?? '#4F81BD');
  } else if (e === '.zip') {
    if (depth >= 2) throw new Error(t('zip の入れ子は 2 段までです'));
    if (!spec.files?.length) throw new Error(t('files に中に入れるファイルを書いてください'));
    const seen = new Set<string>();
    out = zip(
      spec.files.map((f) => {
        const p = String(f.path ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!p || p.split('/').some((x) => x === '..' || x === '')) throw new Error(t('zip の中の path が正しくありません: {path}', { path: f.path }));
        if (seen.has(p)) throw new Error(t('zip の中で path が重なっています: {path}', { path: p }));
        seen.add(p);
        try {
          return { name: p, data: makeFileBytes(p, f, depth + 1) };
        } catch (err) {
          throw new Error(t('zip の中の {path}: {error}', { path: p, error: err instanceof Error ? err.message : String(err) }));
        }
      }),
    );
  } else {
    if (!content.trim()) throw new Error(t('content が空です'));
    out = e === '.docx' ? docx(content) : e === '.pptx' ? pptx(content) : e === '.pdf' ? pdf(content) : rtf(content);
  }
  if (out.length > MAX_OUTPUT) throw new Error(t('できたファイルが大きすぎます（{n} MB まで）', { n: MAX_OUTPUT / 1024 / 1024 }));
  return out;
}

function inputSize(spec: MakeFileSpec): number {
  return JSON.stringify(spec).length;
}

// ---- 文字の小道具 ----

function xml(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const lines = (s: string): string[] => s.replace(/\r\n?/g, '\n').split('\n');

/** CSV / TSV を表にする（引用符の中の区切り・改行・"" に対応）。数に見える欄は数にする。 */
export function parseDelimited(text: string, name = ''): MakeCell[][] {
  const sep = ext(name) === '.tsv' || (!text.includes(',') && text.includes('\t')) ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  // 先頭の 0 を持つ番号（郵便番号・コード）は文字のまま
  return rows.map((r) => r.map((c) => (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(c) ? Number(c) : c)));
}

// ---- zip ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Uint8Array, start = 0xffffffff): number {
  let c = start;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** zip に詰める。名前は UTF-8 の印を立てる。mimetype（OpenDocument 等）だけは圧縮しない。 */
function zip(entries: { name: string; data: Uint8Array | string }[]): Uint8Array {
  const enc = new TextEncoder();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  // 2026-01-01 00:00（DOS 時刻）。中身が同じなら同じバイト列になるよう固定する
  const time = 0;
  const date = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const raw = typeof e.data === 'string' ? enc.encode(e.data) : e.data;
    const store = e.name === 'mimetype' || raw.length === 0;
    const body = store ? raw : new Uint8Array(deflateRawSync(raw));
    const crc = crc32(raw);
    const head = new Uint8Array(30 + name.length);
    const h = new DataView(head.buffer);
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x0800, true);
    h.setUint16(8, store ? 0 : 8, true);
    h.setUint16(10, time, true);
    h.setUint16(12, date, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, body.length, true);
    h.setUint32(22, raw.length, true);
    h.setUint16(26, name.length, true);
    head.set(name, 30);
    const dir = new Uint8Array(46 + name.length);
    const d = new DataView(dir.buffer);
    d.setUint32(0, 0x02014b50, true);
    d.setUint16(4, 20, true);
    d.setUint16(6, 20, true);
    d.setUint16(8, 0x0800, true);
    d.setUint16(10, store ? 0 : 8, true);
    d.setUint16(12, time, true);
    d.setUint16(14, date, true);
    d.setUint32(16, crc, true);
    d.setUint32(20, body.length, true);
    d.setUint32(24, raw.length, true);
    d.setUint16(28, name.length, true);
    d.setUint32(42, offset, true);
    dir.set(name, 46);
    local.push(head, body);
    central.push(dir);
    offset += head.length + body.length;
  }
  const cd = concat(central);
  const end = new Uint8Array(22);
  const v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, entries.length, true);
  v.setUint16(10, entries.length, true);
  v.setUint32(12, cd.length, true);
  v.setUint32(16, offset, true);
  return concat([...local, cd, end]);
}

// ---- Excel ----

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types';

function rels(list: { id: string; type: string; target: string }[]): string {
  return `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">${list
    .map((r) => `<Relationship Id="${r.id}" Type="${NS_REL}/${r.type}" Target="${r.target}"/>`)
    .join('')}</Relationships>`;
}

function contentTypes(overrides: { part: string; type: string }[]): string {
  return `${XML_HEAD}<Types xmlns="${NS_CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides
    .map((o) => `<Override PartName="${o.part}" ContentType="${o.type}"/>`)
    .join('')}</Types>`;
}

function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function sheetNames(sheets: { name?: string }[]): string[] {
  const used = new Set<string>();
  return sheets.map((s, i) => {
    const base = (String(s.name ?? '').replace(/[[\]:*?/\\]/g, '_').trim() || `Sheet${i + 1}`).slice(0, 31);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 28)}(${n})`;
    used.add(name.toLowerCase());
    return name;
  });
}

function xlsx(sheets: { name?: string; rows: MakeCell[][]; header?: number }[]): Uint8Array {
  const cells = sheets.reduce((n, s) => n + (Array.isArray(s.rows) ? s.rows.reduce((m, r) => m + (Array.isArray(r) ? r.length : 0), 0) : 0), 0);
  if (cells > MAX_CELLS) throw new Error(t('セルが多すぎます（{n} 個まで）', { n: MAX_CELLS }));
  const shared: string[] = [];
  const sharedIndex = new Map<string, number>();
  const str = (s: string): number => {
    let i = sharedIndex.get(s);
    if (i === undefined) {
      i = shared.length;
      shared.push(s);
      sharedIndex.set(s, i);
    }
    return i;
  };
  const names = sheetNames(sheets);
  const sheetXml = sheets.map((s) => {
    const list = Array.isArray(s.rows) ? s.rows : [];
    // 見出しの行まで固定し、見出しの行に絞り込みを付ける（見出しが 1 行目でなくても並べ替え・絞り込みができる）
    const header = Number.isInteger(s.header) && s.header! >= 1 && s.header! <= list.length ? s.header! : 0;
    const width = list.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 1), 0);
    const views = header
      ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${header}" topLeftCell="A${header + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${header + 1}" sqref="A${header + 1}"/></sheetView></sheetViews>`
      : '';
    const filter = header && width > 0 ? `<autoFilter ref="A${header}:${colName(width - 1)}${list.length}"/>` : '';
    const rows = list.map((r, ri) => {
      const cs = (Array.isArray(r) ? r : [r])
        .map((v, ci) => {
          const ref = `${colName(ci)}${ri + 1}`;
          if (v === null || v === undefined || v === '') return '';
          if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
          if (typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
          return `<c r="${ref}" t="s"><v>${str(String(v))}</v></c>`;
        })
        .join('');
      return `<row r="${ri + 1}">${cs}</row>`;
    });
    return `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_REL}">${views}<sheetData>${rows.join('')}</sheetData>${filter}</worksheet>`;
  });
  const ss = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip([
    {
      name: '[Content_Types].xml',
      data: contentTypes([
        { part: '/xl/workbook.xml', type: `${ss}.sheet.main+xml` },
        ...sheets.map((_, i) => ({ part: `/xl/worksheets/sheet${i + 1}.xml`, type: `${ss}.worksheet+xml` })),
        { part: '/xl/styles.xml', type: `${ss}.styles+xml` },
        { part: '/xl/sharedStrings.xml', type: `${ss}.sharedStrings+xml` },
      ]),
    },
    { name: '_rels/.rels', data: rels([{ id: 'rId1', type: 'officeDocument', target: 'xl/workbook.xml' }]) },
    {
      name: 'xl/workbook.xml',
      data: `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_REL}"><sheets>${names
        .map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: rels([
        ...sheets.map((_, i) => ({ id: `rId${i + 1}`, type: 'worksheet', target: `worksheets/sheet${i + 1}.xml` })),
        { id: `rId${sheets.length + 1}`, type: 'styles', target: 'styles.xml' },
        { id: `rId${sheets.length + 2}`, type: 'sharedStrings', target: 'sharedStrings.xml' },
      ]),
    },
    ...sheetXml.map((data, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data })),
    {
      name: 'xl/styles.xml',
      data: `${XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    },
    {
      name: 'xl/sharedStrings.xml',
      data: `${XML_HEAD}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared
        .map((s) => `<si><t xml:space="preserve">${xml(s)}</t></si>`)
        .join('')}</sst>`,
    },
  ]);
}

// ---- 本文（Word・PDF・RTF 共通の読み方）----

type Block = { kind: 'p'; text: string } | { kind: 'h'; level: 1 | 2; text: string } | { kind: 'table'; rows: string[][] } | { kind: 'break' };

/** 本文を段落・見出し・表・改ページに分ける。 */
function blocks(content: string): Block[] {
  const out: Block[] = [];
  for (const line of lines(content)) {
    const t = line.trim();
    if (t === '---') out.push({ kind: 'break' });
    else if (/^##\s/.test(t)) out.push({ kind: 'h', level: 2, text: t.replace(/^##\s+/, '') });
    else if (/^#\s/.test(t)) out.push({ kind: 'h', level: 1, text: t.replace(/^#\s+/, '') });
    else if (/^\|.*\|$/.test(t)) {
      if (/^\|[\s:|-]+\|$/.test(t)) continue; // | --- | --- | の区切り行
      const row = t
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
      const last = out[out.length - 1];
      if (last?.kind === 'table') last.rows.push(row);
      else out.push({ kind: 'table', rows: [row] });
    } else out.push({ kind: 'p', text: line });
  }
  return out;
}

// ---- Word ----

const TABLE_BORDERS = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
  .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`)
  .join('');

function docx(content: string): Uint8Array {
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
  const body = blocks(content)
    .map((b) => {
      if (b.kind === 'p') return `<w:p>${b.text ? run(b.text) : ''}</w:p>`;
      if (b.kind === 'h') return `<w:p><w:pPr><w:pStyle w:val="Heading${b.level}"/></w:pPr>${run(b.text)}</w:p>`;
      if (b.kind === 'break') return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
      const cols = Math.max(...b.rows.map((r) => r.length));
      const grid = Array.from({ length: cols }, () => `<w:gridCol w:w="${Math.floor(9000 / cols)}"/>`).join('');
      const trs = b.rows
        .map((r) => `<w:tr>${Array.from({ length: cols }, (_, i) => `<w:tc><w:p>${r[i] ? run(r[i]!) : ''}</w:p></w:tc>`).join('')}</w:tr>`)
        .join('');
      // 表の後ろには段落が要る（表で終わる本文を Word は壊れていると見る）
      return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${TABLE_BORDERS}</w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${trs}</w:tbl><w:p/>`;
    })
    .join('');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const styles = `${XML_HEAD}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Yu Gothic"/><w:sz w:val="21"/><w:lang w:val="en-US" w:eastAsia="ja-JP"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders>${TABLE_BORDERS}</w:tblBorders></w:tblPr></w:style></w:styles>`;
  const wp = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return zip([
    {
      name: '[Content_Types].xml',
      data: contentTypes([
        { part: '/word/document.xml', type: `${wp}.document.main+xml` },
        { part: '/word/styles.xml', type: `${wp}.styles+xml` },
      ]),
    },
    { name: '_rels/.rels', data: rels([{ id: 'rId1', type: 'officeDocument', target: 'word/document.xml' }]) },
    {
      name: 'word/document.xml',
      data: `${XML_HEAD}<w:document xmlns:w="${W}" xmlns:r="${NS_REL}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    },
    { name: 'word/_rels/document.xml.rels', data: rels([{ id: 'rId1', type: 'styles', target: 'styles.xml' }]) },
    { name: 'word/styles.xml', data: styles },
  ]);
}

// ---- RTF ----

function rtf(content: string): Uint8Array {
  const esc = (s: string) =>
    [...s]
      .map((ch) => {
        if (ch === '\\' || ch === '{' || ch === '}') return `\\${ch}`;
        const code = ch.codePointAt(0)!;
        if (code < 0x80) return ch;
        // RTF の \u は 16 ビット符号付き。BMP の外はサロゲートの 2 つに分ける
        return [...ch.split('')].map((u) => `\\u${(u.charCodeAt(0) << 16) >> 16}?`).join('');
      })
      .join('');
  const body = blocks(content)
    .map((b) => {
      if (b.kind === 'break') return '\\page\n';
      if (b.kind === 'h') return `{\\b\\fs${b.level === 1 ? 32 : 26} ${esc(b.text)}}\\par\n`;
      if (b.kind === 'table') return b.rows.map((r) => `${esc(r.join('\t'))}\\par\n`).join('');
      return `${esc(b.text)}\\par\n`;
    })
    .join('');
  return new TextEncoder().encode(`{\\rtf1\\ansi\\ansicpg1252\\uc1\\deff0{\\fonttbl{\\f0\\fnil Yu Gothic;}}\\f0\\fs21\n${body}}`);
}

// ---- PowerPoint ----

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';

function textBox(id: number, name: string, x: number, y: number, cx: number, cy: number, paras: string[], size: number, bold: boolean): string {
  const ps = (paras.length ? paras : [''])
    .map((t) => `<a:p>${t ? `<a:r><a:rPr lang="ja-JP" sz="${size}"${bold ? ' b="1"' : ''}/><a:t>${xml(t)}</a:t></a:r>` : ''}<a:endParaRPr lang="ja-JP" sz="${size}"/></a:p>`)
    .join('');
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${ps}</p:txBody></p:sp>`;
}

const EMPTY_TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const THEME = (() => {
  const clr = (n: string, v: string) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = (w: number) => `<a:ln w="${w}"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>`;
  return `${XML_HEAD}<a:theme xmlns:a="${NS_A}" name="Office"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>${clr('dk2', '1F497D')}${clr('lt2', 'EEECE1')}${clr('accent1', '4F81BD')}${clr('accent2', 'C0504D')}${clr('accent3', '9BBB59')}${clr('accent4', '8064A2')}${clr('accent5', '4BACC6')}${clr('accent6', 'F79646')}${clr('hlink', '0000FF')}${clr('folHlink', '800080')}</a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst>${solid}${solid}${solid}</a:fillStyleLst><a:lnStyleLst>${line(9525)}${line(25400)}${line(38100)}</a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${solid}${solid}${solid}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
})();

function pptx(content: string): Uint8Array {
  const slides: { title: string; body: string[] }[] = [];
  let cur: string[] = [];
  const flush = () => {
    const ls = [...cur];
    while (ls.length && !ls[0]!.trim()) ls.shift();
    while (ls.length && !ls[ls.length - 1]!.trim()) ls.pop();
    if (ls.length) slides.push({ title: ls[0]!.trim().replace(/^#+\s*/, ''), body: ls.slice(1).map((l) => l.replace(/^\s*[-*]\s+/, '')) });
    cur = [];
  };
  for (const l of lines(content)) {
    if (l.trim() === '---') flush();
    else cur.push(l);
  }
  flush();
  if (slides.length === 0) throw new Error(t('content が空です'));
  // 16:9（12192000 x 6858000 EMU）
  const CX = 12192000;
  const CY = 6858000;
  const ns = `xmlns:a="${NS_A}" xmlns:r="${NS_REL}" xmlns:p="${NS_P}"`;
  const pml = 'application/vnd.openxmlformats-officedocument.presentationml';
  const slideXml = slides.map(
    (s) =>
      `${XML_HEAD}<p:sld ${ns}><p:cSld><p:spTree>${EMPTY_TREE}${textBox(2, 'Title', 457200, 274638, CX - 914400, 1143000, [s.title], 3600, true)}${textBox(3, 'Body', 457200, 1600200, CX - 914400, CY - 2057400, s.body, 2000, false)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
  );
  return zip([
    {
      name: '[Content_Types].xml',
      data: contentTypes([
        { part: '/ppt/presentation.xml', type: `${pml}.presentation.main+xml` },
        { part: '/ppt/slideMasters/slideMaster1.xml', type: `${pml}.slideMaster+xml` },
        { part: '/ppt/slideLayouts/slideLayout1.xml', type: `${pml}.slideLayout+xml` },
        { part: '/ppt/theme/theme1.xml', type: 'application/vnd.openxmlformats-officedocument.theme+xml' },
        ...slides.map((_, i) => ({ part: `/ppt/slides/slide${i + 1}.xml`, type: `${pml}.slide+xml` })),
      ]),
    },
    { name: '_rels/.rels', data: rels([{ id: 'rId1', type: 'officeDocument', target: 'ppt/presentation.xml' }]) },
    {
      name: 'ppt/presentation.xml',
      data: `${XML_HEAD}<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides
        .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`)
        .join('')}</p:sldIdLst><p:sldSz cx="${CX}" cy="${CY}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data: rels([
        { id: 'rId1', type: 'slideMaster', target: 'slideMasters/slideMaster1.xml' },
        { id: 'rId2', type: 'theme', target: 'theme/theme1.xml' },
        ...slides.map((_, i) => ({ id: `rId${i + 3}`, type: 'slide', target: `slides/slide${i + 1}.xml` })),
      ]),
    },
    {
      name: 'ppt/slideMasters/slideMaster1.xml',
      data: `${XML_HEAD}<p:sldMaster ${ns}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    },
    {
      name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      data: rels([
        { id: 'rId1', type: 'slideLayout', target: '../slideLayouts/slideLayout1.xml' },
        { id: 'rId2', type: 'theme', target: '../theme/theme1.xml' },
      ]),
    },
    {
      name: 'ppt/slideLayouts/slideLayout1.xml',
      data: `${XML_HEAD}<p:sldLayout ${ns} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: rels([{ id: 'rId1', type: 'slideMaster', target: '../slideMasters/slideMaster1.xml' }]) },
    { name: 'ppt/theme/theme1.xml', data: THEME },
    ...slideXml.flatMap((data, i) => [
      { name: `ppt/slides/slide${i + 1}.xml`, data },
      { name: `ppt/slides/_rels/slide${i + 1}.xml.rels`, data: rels([{ id: 'rId1', type: 'slideLayout', target: '../slideLayouts/slideLayout1.xml' }]) },
    ]),
  ]);
}

// ---- PDF ----

/**
 * A4 の PDF。日本語を通すため、フォントは埋め込まない CID フォント（Adobe-Japan1、UniJIS-UCS2-H）にする。
 * 表示側の日本語フォントで描かれ、文字の取り出し用に ToUnicode も付ける。BMP の外の文字（絵文字等）は 〓 にする。
 */
function pdf(content: string): Uint8Array {
  const W = 595;
  const H = 842;
  const M = 56;
  const charW = (code: number) => (code >= 0x20 && code < 0x7f ? 0.5 : 1);
  const hex = (s: string) =>
    [...s]
      .map((ch) => {
        const c = ch.codePointAt(0)!;
        return (c > 0xffff || (c < 0x20 && c !== 0x09) ? 0x3013 : c === 0x09 ? 0x20 : c).toString(16).padStart(4, '0');
      })
      .join('');
  /** 幅で折り返す（文字ごと。英単語の途中でも折る） */
  const wrap = (text: string, size: number): string[] => {
    const max = (W - 2 * M) / size;
    const out: string[] = [];
    let line = '';
    let w = 0;
    for (const ch of text) {
      const cw = charW(ch.codePointAt(0)!);
      if (w + cw > max && line) {
        out.push(line);
        line = '';
        w = 0;
      }
      line += ch;
      w += cw;
    }
    out.push(line);
    return out;
  };
  const pages: string[][] = [[]];
  let y = H - M;
  const put = (text: string, size: number, gap = 0) => {
    for (const l of wrap(text, size)) {
      const lh = size * 1.5;
      if (y - lh < M) {
        pages.push([]);
        y = H - M;
      }
      y -= lh;
      if (l) pages[pages.length - 1]!.push(`BT /F1 ${size} Tf ${M} ${y.toFixed(2)} Td <${hex(l)}> Tj ET`);
    }
    y -= gap;
  };
  for (const b of blocks(content)) {
    if (b.kind === 'break') {
      pages.push([]);
      y = H - M;
    } else if (b.kind === 'h') put(b.text, b.level === 1 ? 18 : 14, 4);
    else if (b.kind === 'table') for (const r of b.rows) put(r.join('    '), 10.5);
    else put(b.text, 10.5);
  }
  const objs: string[] = [];
  const add = (s: string) => objs.push(s);
  // 1 カタログ 2 ページの束 3 フォント 4 CID フォント 5 フォントの説明 6 ToUnicode、7 以降はページと中身の組
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(`<< /Type /Pages /Kids [${pages.map((_, i) => `${7 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  add('<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>');
  add('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 5 0 R /DW 1000 /W [1 95 500 231 632 500] >>');
  add('<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 6 /FontBBox [-437 -340 1147 1317] /ItalicAngle 0 /Ascent 1317 /Descent -349 /CapHeight 742 /StemV 80 >>');
  const cmap = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    // 符号（UCS-2）がそのまま Unicode。bfrange は下位バイトをまたげないので 256 ずつ、1 つの組は 100 個までに分ける
    ...chunks(
      Array.from({ length: 256 }, (_, i) => i)
        .filter((i) => i < 0xd8 || i > 0xdf)
        .map((i) => {
          const hi = i.toString(16).padStart(2, '0');
          return `<${hi}00> <${hi}ff> <${hi}00>`;
        }),
      100,
    ).map((rs) => `${rs.length} beginbfrange\n${rs.join('\n')}\nendbfrange`),
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n');
  add(`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`);
  for (const [i, ops] of pages.entries()) {
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${8 + i * 2} 0 R >>`);
    const body = ops.join('\n');
    add(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  }
  // 中身は ASCII だけ（文字は16進で書く）なので、文字数がそのままバイト数
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  for (const [i, o] of objs.entries()) {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

function chunks<T>(list: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

// ---- PNG ----

function png(width: number, height: number, color: string): Uint8Array {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  if (!(w >= 1 && h >= 1) || w * h > MAX_PIXELS) throw new Error(t('width・height は 1 以上、合わせて {n} 画素までにしてください', { n: MAX_PIXELS }));
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) throw new Error(t('color は #RRGGBB で書いてください'));
  const rgb = [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16));
  const row = new Uint8Array(1 + w * 3);
  for (let x = 0; x < w; x++) row.set(rgb, 1 + x * 3);
  const raw = new Uint8Array(row.length * h);
  for (let y = 0; y < h; y++) raw.set(row, y * row.length);
  const chunk = (type: string, data: Uint8Array) => {
    const b = new Uint8Array(12 + data.length);
    const v = new DataView(b.buffer);
    v.setUint32(0, data.length);
    b.set(new TextEncoder().encode(type), 4);
    b.set(data, 8);
    v.setUint32(8 + data.length, crc32(b.subarray(4, 8 + data.length)));
    return b;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array()),
  ]);
}
