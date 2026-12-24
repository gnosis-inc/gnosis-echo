import fs from 'node:fs';
import zlib from 'node:zlib';

/**
 * trace.zip（Playwright の trace）から、実行で使った秘密の値を消す（#1072）。
 *
 * trace には手の引数（fill の値・goto の URL）、DOM の写し（入力欄の中身）、通信（URL・本文）がそのまま残る。
 * 証拠として残す前に、中のファイルを全部開いて値の書き方（そのまま・URL エンコード・JSON の文字列）を
 * `[redacted]` に置き換えて書き直す。trace 本体（1 行 1 つの JSON）は構造を読み、文字列とキーの中だけを置き換える
 * （数字だけの値が時刻などの数と偶然一致しても、数は書き換えない。値は手の引数・DOM の写し・URL として文字列に入る）。
 * 画像（画面の写し）は書き換えない（中の文字は消せず、偶然の一致でバイトを壊すだけ。録画・スクショと同じ扱い）。
 *
 * 短い値は偶然の一致が多すぎるので、{@link TRACE_SCRUB_MIN} 文字より短い値があれば trace を消す。
 * 読めない zip（壊れている・知らない圧縮）も消す。どちらも「値が残るかもしれない trace」を残さないため
 */
export const TRACE_SCRUB_MIN = 4;
const MASK = Buffer.from('[redacted]');
const IMAGE = /\.(jpe?g|png|webp|gif|avif|bmp|ico)$/i;
/** Playwright が 1 行 1 つの JSON で書くファイル（trace 本体・通信・呼び出し元） */
const JSON_LINES = /\.(trace|network|stacks)$/;

/** trace の形を決める欄（出来事の種類・呼び出しの名前・つなぐ id）。ここに値が現れたら書き換えずに trace ごと消す */
const STRUCTURE = new Set(['type', 'method', 'class', 'apiName', 'callId', 'parentId', 'stepId', 'pageId', 'frameId', 'contextId', 'guid', 'sha1', 'version']);

/** 1 行 1 つの JSON を読み、文字列の中の値を消す。読めない行・形を決める欄（キー・{@link STRUCTURE}）に値がある行は throw（trace ごと消す） */
function scrubJsonLines(data: Buffer, forms: string[]): Buffer {
  const hit = (text: string) => forms.some((f) => text.includes(f));
  const strip = (text: string) => (hit(text) ? forms.reduce((x, f) => x.split(f).join('[redacted]'), text) : text);
  const unsafe = () => new Error('secret in trace structure');
  const visit = (v: unknown, key = ''): unknown => {
    if (typeof v === 'string') {
      if (STRUCTURE.has(key) && hit(v)) throw unsafe();
      return strip(v);
    }
    if (Array.isArray(v)) return v.map((x) => visit(x));
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => {
        if (hit(k)) throw unsafe();
        return [k, visit(x, k)];
      }));
    }
    return v;
  };
  const lines = data.toString('utf8').split('\n').map((line) => (hit(line) ? JSON.stringify(visit(JSON.parse(line))) : line));
  return Buffer.from(lines.join('\n'));
}

/** kept = 消す値が無い・scrubbed = 書き直した・short / unreadable = 消し切れないので trace を消した（短い値・読めない形か、値が trace の形を決める欄と重なった） */
export type ScrubOutcome = 'kept' | 'scrubbed' | 'short' | 'unreadable';

/** 値が trace の中に現れうる書き方（そのまま・URL エンコード・フォームの送信（空白が +）・JSON。長い順に置き換え、短い書き方が長い書き方の一部を壊さないように） */
export function secretForms(values: string[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (!v) continue;
    out.add(v);
    out.add(encodeURIComponent(v));
    out.add(new URLSearchParams({ v }).toString().slice(2));
    out.add(JSON.stringify(v).slice(1, -1));
  }
  return [...out].sort((a, b) => b.length - a.length);
}

function replaceBytes(buf: Buffer, from: Buffer, to: Buffer): Buffer {
  let i = buf.indexOf(from);
  if (i < 0) return buf;
  const parts: Buffer[] = [];
  let start = 0;
  while (i >= 0) {
    parts.push(buf.subarray(start, i), to);
    start = i + from.length;
    i = buf.indexOf(from, start);
  }
  parts.push(buf.subarray(start));
  return Buffer.concat(parts);
}

type Entry = { name: Buffer; flags: number; time: number; date: number; data: Buffer };

/** zip の中身を全部読む（中央の目次から。Playwright の trace はデータ記述子つきで書かれる） */
export function readZipEntries(zip: Buffer): Entry[] {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const out: Entry[] = [];
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error('broken zip');
    const flags = zip.readUInt16LE(p + 8);
    const method = zip.readUInt16LE(p + 10);
    const compSize = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const local = zip.readUInt32LE(p + 42);
    if (flags & 1) throw new Error('encrypted zip');
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error('broken zip');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const comp = zip.subarray(start, start + compSize);
    if (method !== 0 && method !== 8) throw new Error('unknown compression');
    out.push({
      name: Buffer.from(zip.subarray(p + 46, p + 46 + nameLen)),
      flags: flags & 0x0800,
      time: zip.readUInt16LE(p + 12),
      date: zip.readUInt16LE(p + 14),
      data: method === 0 ? Buffer.from(comp) : zlib.inflateRawSync(comp),
    });
    p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  return out;
}

function writeZip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const comp = zlib.deflateRawSync(e.data);
    const crc = zlib.crc32(e.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(e.flags, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(e.time, 10);
    head.writeUInt16LE(e.date, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(comp.length, 18);
    head.writeUInt32LE(e.data.length, 22);
    head.writeUInt16LE(e.name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(e.flags, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(e.time, 12);
    dir.writeUInt16LE(e.date, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(comp.length, 20);
    dir.writeUInt32LE(e.data.length, 24);
    dir.writeUInt16LE(e.name.length, 28);
    dir.writeUInt32LE(offset, 42);
    locals.push(head, e.name, comp);
    central.push(dir, e.name);
    offset += head.length + e.name.length + comp.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dirBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dirBuf, end]);
}

/** trace.zip から values を消して書き直す。値が無ければ触らない */
export function scrubTrace(file: string, values: string[]): ScrubOutcome {
  const used = values.filter(Boolean);
  if (used.length === 0 || !fs.existsSync(file)) return 'kept';
  if (used.some((v) => v.length < TRACE_SCRUB_MIN)) {
    fs.rmSync(file, { force: true });
    return 'short';
  }
  try {
    const forms = secretForms(used);
    const bytes = forms.map((f) => Buffer.from(f));
    const entries = readZipEntries(fs.readFileSync(file)).map((e) => {
      const name = e.name.toString('utf8');
      if (IMAGE.test(name)) return e;
      if (JSON_LINES.test(name)) return { ...e, data: scrubJsonLines(e.data, forms) };
      return { ...e, data: bytes.reduce((d, f) => replaceBytes(d, f, MASK), e.data) };
    });
    fs.writeFileSync(file, writeZip(entries));
    return 'scrubbed';
  } catch {
    fs.rmSync(file, { force: true });
    return 'unreadable';
  }
}

