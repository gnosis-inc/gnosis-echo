/**
 * テストデータ投入: フォームの入力欄に、正常な値・境界の値・壊れた値を一発で入れる（FakerFill / Bug Magnet の考え）。
 * 入力欄の種類は type 属性と、name / id / placeholder / label の語から見分ける。値は日本語の業務アプリ向け。
 * ここは値を決めるだけ（純粋）。ページに入れるのはアプリの中のブラウザの preload（data-script）。
 */
export type DataFlavor = 'normal' | 'edge' | 'broken';

export type FieldInfo = {
  tag: 'input' | 'textarea' | 'select';
  type: string;
  name?: string;
  id?: string;
  placeholder?: string;
  label?: string;
  maxLength?: number;
  min?: string;
  max?: string;
  /** select の選択肢（表示の文字） */
  options?: string[];
};

export type FieldKind =
  | 'email' | 'tel' | 'url' | 'number' | 'date' | 'time' | 'datetime' | 'month' | 'password'
  | 'postal' | 'name' | 'kana' | 'address' | 'company' | 'text' | 'textarea' | 'select' | 'color' | 'range' | 'search';

const WORDS: Array<[RegExp, FieldKind]> = [
  [/mail|メール/i, 'email'],
  [/tel|phone|電話|携帯/i, 'tel'],
  [/zip|postal|郵便/i, 'postal'],
  [/kana|カナ|かな|ふりがな|フリガナ/i, 'kana'],
  [/company|org|会社|企業|法人|組織/i, 'company'],
  [/address|住所|所在地/i, 'address'],
  [/name|氏名|名前|担当者/i, 'name'],
  [/url|サイト|link/i, 'url'],
  [/price|amount|金額|数量|count|qty|個数|人数/i, 'number'],
  [/date|日付|年月日/i, 'date'],
];

export function fieldKind(f: FieldInfo): FieldKind {
  if (f.tag === 'select') return 'select';
  const t = (f.type || 'text').toLowerCase();
  if (['email', 'tel', 'url', 'number', 'date', 'time', 'month', 'password', 'color', 'range', 'search'].includes(t)) return t as FieldKind;
  if (t === 'datetime-local') return 'datetime';
  const hay = `${f.name ?? ''} ${f.id ?? ''} ${f.placeholder ?? ''} ${f.label ?? ''}`;
  for (const [re, kind] of WORDS) if (re.test(hay)) return kind;
  return f.tag === 'textarea' ? 'textarea' : 'text';
}

const NAMES = ['山田 太郎', '佐藤 花子', '鈴木 一郎', '高橋 美咲', '田中 健太'];
const KANAS = ['ヤマダ タロウ', 'サトウ ハナコ', 'スズキ イチロウ', 'タカハシ ミサキ', 'タナカ ケンタ'];
const COMPANIES = ['株式会社サンプル', '合同会社テスト商事', '有限会社ダミー工業'];
const ADDRESSES = ['東京都千代田区丸の内1-1-1 サンプルビル 3F', '大阪府大阪市北区梅田2-2-2', '北海道札幌市中央区北1条西3-3'];
const SENTENCES = ['テスト用の入力です。', '確認のための文です。特別な意味はありません。', 'サンプルの説明文。'];

const pick = <T,>(arr: readonly T[], seq: number): T => arr[Math.abs(seq) % arr.length];
const repeat = (s: string, n: number): string => s.repeat(Math.ceil(n / s.length)).slice(0, n);

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function dateStr(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 入力欄に入れる値。seq は同じ画面の何番目か（名前などを変える）。now は日付の基準（テストで固定する） */
export function valueFor(f: FieldInfo, flavor: DataFlavor, seq = 0, now: Date = new Date()): string {
  const kind = fieldKind(f);
  const max = f.maxLength && f.maxLength > 0 ? f.maxLength : undefined;
  const clip = (s: string) => (max ? s.slice(0, max) : s);
  if (flavor === 'broken') return clip(brokenFor(kind, seq));
  if (flavor === 'edge') return edgeFor(kind, f, seq, now);
  switch (kind) {
    case 'email': return `test+${seq + 1}@example.test`;
    case 'tel': return seq % 2 === 0 ? '03-1234-5678' : '090-1234-5678';
    case 'url': return 'https://example.test/sample';
    case 'number': return String(10 * (seq + 1));
    case 'date': return dateStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
    case 'time': return '10:30';
    case 'datetime': return `${dateStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7))}T10:30`;
    case 'month': return `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
    case 'password': return 'Test-Pass-1234!';
    case 'postal': return '100-0005';
    case 'name': return clip(pick(NAMES, seq));
    case 'kana': return clip(pick(KANAS, seq));
    case 'address': return clip(pick(ADDRESSES, seq));
    case 'company': return clip(pick(COMPANIES, seq));
    case 'textarea': return clip(pick(SENTENCES, seq));
    case 'color': return '#3451d1';
    case 'range': return f.min ?? '0';
    case 'select': return f.options?.find((o) => o.trim()) ?? '';
    case 'search':
    case 'text':
    default: return clip(`サンプル${seq + 1}`);
  }
}

function edgeFor(kind: FieldKind, f: FieldInfo, seq: number, now: Date): string {
  const max = f.maxLength && f.maxLength > 0 ? f.maxLength : 255;
  switch (kind) {
    case 'email': return `${repeat('a', Math.max(1, Math.min(64, max - 13)))}@example.test`.slice(0, max);
    case 'tel': return '0000000000';
    case 'url': return `https://example.test/${repeat('p', Math.max(1, max - 22))}`.slice(0, max);
    case 'number': return f.max ?? (f.min ? f.min : '0');
    case 'date': return dateStr(new Date(now.getFullYear() + 10, 11, 31));
    case 'time': return '23:59';
    case 'datetime': return `${dateStr(new Date(now.getFullYear() + 10, 11, 31))}T23:59`;
    case 'month': return `${now.getFullYear() + 10}-12`;
    case 'password': return repeat('P@ss', max);
    case 'postal': return '000-0000';
    case 'range': return f.max ?? '100';
    case 'color': return '#000000';
    case 'select': return f.options?.filter((o) => o.trim()).at(-1) ?? '';
    case 'name': case 'kana': case 'address': case 'company': case 'text': case 'search': case 'textarea':
    default: return repeat(kind === 'kana' ? 'ア' : '境', max);
  }
}

function brokenFor(kind: FieldKind, seq: number): string {
  const nasty = ["' OR 1=1 --", '<script>alert(1)</script>', '​﻿​', '🧪🚀日本語 Ⅷ ｱｲｳ', repeat('長', 1000)];
  switch (kind) {
    case 'email': return 'not-an-email@';
    case 'tel': return 'abc-defg';
    case 'url': return 'javascript:alert(1)';
    case 'number': return '-1';
    case 'date': return '2026-02-30';
    case 'time': return '25:61';
    case 'datetime': return '2026-02-30T25:61';
    case 'month': return '2026-13';
    case 'postal': return '１２３−４５６７';
    case 'password': return '   ';
    case 'color': return 'red';
    case 'range': return '-1';
    case 'select': return '';
    default: return pick(nasty, seq);
  }
}
