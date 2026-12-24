import { fitAria, popupRefs, type ExploreBox, type ExploreView, type SiteMapControl } from '@gnosis-echo/core';
import { t, tc } from '../i18n.ts';

/**
 * 画面の読み取り（Playwright の AI 向けの ariaSnapshot。要素に [ref=e12] と [box=x,y,w,h] が付く）を、
 * AI と人に見せる形にする。Claude in Chrome の read_page（filter: interactive）・find と同じ役目。
 * electron に依存しない。
 */

export type ScreenElement = {
  ref: string;
  role: string;
  name: string;
  box?: ExploreBox;
  /** [checked] [disabled] [expanded] などの状態と、入力欄の値 */
  extra: string;
  /** 字下げの深さ（行の順に並べたときの入れ子） */
  depth: number;
};

const INTERACTIVE = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'slider',
  'spinbutton',
  'treeitem',
]);
/** 押せないが、どこにいるかの目印になるもの */
const LANDMARK = new Set(['heading', 'dialog', 'alertdialog', 'alert', 'status', 'navigation', 'tabpanel', 'menu', 'table', 'row', 'img']);

const LINE = /^(\s*)- ([a-z]+)(?: "((?:[^"\\]|\\.)*)")?(.*)$/;

function unquote(s: string): string {
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return s;
  }
}

/** 読み取りの 1 行を要素にする（ref の無い行は null） */
export function parseLine(line: string): ScreenElement | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const ref = /\[ref=([a-z0-9]+)\]/i.exec(m[4])?.[1];
  if (!ref) return null;
  const b = /\[box=(-?\d+),(-?\d+),(\d+),(\d+)\]/.exec(m[4]);
  const extra = m[4]
    .replace(/\s*\[(?:ref|box|cursor)=[^\]]*\]/g, '')
    .replace(/\s*\[active\]/g, '')
    .replace(/:$/, '')
    .trim();
  return {
    ref,
    role: m[2],
    name: m[3] !== undefined ? unquote(m[3]) : '',
    box: b ? { x: Number(b[1]), y: Number(b[2]), w: Number(b[3]), h: Number(b[4]) } : undefined,
    extra,
    depth: m[1].length / 2,
  };
}

export function elementsOf(aria: string): ScreenElement[] {
  const out: ScreenElement[] = [];
  for (const l of aria.split('\n')) {
    const e = parseLine(l);
    if (e) out.push(e);
  }
  return out;
}

function inView(e: ScreenElement, vp: { width: number; height: number }): boolean {
  if (!e.box) return true;
  return e.box.w > 0 && e.box.h > 0 && e.box.x + e.box.w > 0 && e.box.y + e.box.h > 0 && e.box.x < vp.width && e.box.y < vp.height;
}

export function elementLine(e: ScreenElement, vp?: { width: number; height: number }): string {
  const where = e.box ? ` @${e.box.x},${e.box.y} ${e.box.w}x${e.box.h}` : '';
  const out = vp && !inView(e, vp) ? t('（画面の外。スクロールが要るかも）') : '';
  return `${e.ref} ${e.role}${e.name ? tc('element', '「{name}」', { name: e.name }) : t('（名前なし）')}${e.extra ? ` ${e.extra}` : ''}${where}${out}`;
}

/** look の文: URL・タブ・地図のどの画面か・押せる要素の一覧（上限つき）・目印 */
export function describeView(view: ExploreView, opts: { mapLine?: string; limit?: number } = {}): string {
  const limit = opts.limit ?? 150;
  const els = elementsOf(view.aria);
  const all = els.filter((e) => INTERACTIVE.has(e.role) && !(e.box && (e.box.w === 0 || e.box.h === 0)));
  // 上限を超えるときは、開いているメニュー・ダイアログの中を先に（ページの末尾に描かれ、先頭から数えると落ちる。#1096）
  const front = all.length > limit ? popupRefs(view.aria) : new Set<string>();
  const interactive = front.size > 0 ? [...all.filter((e) => front.has(e.ref)), ...all.filter((e) => !front.has(e.ref))] : all;
  const marks = els.filter((e) => LANDMARK.has(e.role) && (e.name || e.role === 'dialog' || e.role === 'alertdialog'));
  const lines: string[] = [];
  lines.push(`URL: ${view.url}${view.title ? t('（{title}）', { title: view.title }) : ''}`);
  if (view.tabs.length > 1) {
    lines.push(t('タブ: {tabs}', { tabs: view.tabs.map((tb, i) => `${i + 1}. ${tb.title || tb.url}${tb.current ? t('（いま操作している）') : ''}`).join(' / ') }));
    // 別窓で開いた画面を見終えて元のタブで続けるには、閉じる手が要る（テストの再生でも同じに戻れるように。#1406）
    lines.push(t('別窓を見終えて元のタブで続けるなら、closeTab の手（いまのタブを閉じて元のタブへ戻る）を積む'));
  }
  if (opts.mapLine) lines.push(t('地図: {line}', { line: opts.mapLine }));
  if (view.login) lines.push(t('⚠ ログイン画面に見えます。ログインを手にしないこと。ask_human で利用者にログインし直してもらうか相談する'));
  lines.push(t('画面の大きさ: {w}x{h}（位置 @x,y は写しの上の px）', { w: view.viewport.width, h: view.viewport.height }));
  if (marks.length > 0) {
    lines.push('', t('# 目印（見出し・ダイアログなど）'));
    for (const e of marks.slice(0, 40)) lines.push(elementLine(e, view.viewport));
  }
  lines.push('', interactive.length > limit ? t('# 押せる要素（{n} 件。先頭 {limit} 件だけ。ほかは find か read で）', { n: interactive.length, limit }) : t('# 押せる要素（{n} 件）', { n: interactive.length }));
  for (const e of interactive.slice(0, limit)) lines.push(elementLine(e, view.viewport));
  if (interactive.length === 0) lines.push(t('（見つかりません。読み込み中かもしれない。少し待つなら expectVisible、全体は read で）'));
  return lines.join('\n');
}

/** read の文: 読み取りを上限に収める（開いているメニュー・ダイアログは残す。縮めたら大きさを添える） */
export function clipAria(aria: string, maxChars: number): string {
  const f = fitAria(aria, maxChars);
  if (!f.omitted) return aria;
  return `${f.text}\n…${t('（全体 {total} 字を {max} 字に縮めた。ref を渡すか find で絞る）', { total: aria.length, max: maxChars })}`;
}

/**
 * find: 言葉で要素を探す。役割の言い方（ボタン・入力欄・リンク・タブ・メニュー）と、名前・状態の文字で当てる。
 * 当たった要素を当たりの強い順に（最大 limit 件）
 */
export function findElements(aria: string, query: string, limit = 20): ScreenElement[] {
  const roleWords: Array<[RegExp, string[]]> = [
    [/ボタン|button/i, ['button']],
    [/入力|欄|フォーム|テキスト|textbox|input/i, ['textbox', 'searchbox', 'combobox']],
    [/検索|search/i, ['searchbox', 'textbox', 'combobox']],
    [/リンク|link/i, ['link']],
    [/タブ|tab/i, ['tab']],
    [/メニュー|menu/i, ['menuitem', 'menu', 'menuitemcheckbox', 'menuitemradio']],
    [/チェック|check/i, ['checkbox', 'switch']],
    [/選択|プルダウン|select|combo/i, ['combobox', 'listbox', 'option']],
    [/見出し|heading/i, ['heading']],
    [/ダイアログ|モーダル|dialog/i, ['dialog', 'alertdialog']],
    [/行|row/i, ['row']],
  ];
  const roles = new Set<string>();
  for (const [re, rs] of roleWords) if (re.test(query)) rs.forEach((r) => roles.add(r));
  const stop = /ボタン|入力欄|入力|欄|リンク|タブ|メニュー|チェック|見出し|ダイアログ|モーダル|の|を|が|に|は|する|ある|button|link|input/gi;
  const words = query
    .replace(stop, ' ')
    .toLowerCase()
    .split(/[\s　、,。「」]+/)
    .filter((w) => w.length > 0);
  const scored: Array<{ e: ScreenElement; score: number }> = [];
  for (const e of elementsOf(aria)) {
    const hay = `${e.name} ${e.extra}`.toLowerCase();
    let score = 0;
    for (const w of words) if (hay.includes(w)) score += 3;
    if (roles.has(e.role)) score += words.length > 0 ? 1 : 2;
    if (score > 0) scored.push({ e, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.e);
}

/** 止まった手の手がかり: 同じ役割の要素と、名前の一部が重なる要素 */
export function similarElements(aria: string, target: { role?: string; name?: string; text?: string }, limit = 10): ScreenElement[] {
  const name = (target.name ?? target.text ?? '').toLowerCase();
  const pieces = name
    .split(/[\s　、,。・/]+/)
    .filter((w) => w.length >= 2)
    .concat(name.length >= 2 ? [name.slice(0, 2), name.slice(-2)] : []);
  const scored: Array<{ e: ScreenElement; score: number }> = [];
  for (const e of elementsOf(aria)) {
    const n = e.name.toLowerCase();
    let score = 0;
    if (target.role && e.role === target.role) score += 1;
    if (name && n && (n.includes(name) || name.includes(n))) score += 4;
    else for (const p of pieces) if (n.includes(p)) score += 2;
    if (score >= 2 || (score === 1 && !name)) scored.push({ e, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.e);
}

/** ref の要素の位置（相談の枠に使う） */
export function boxOfRef(aria: string, ref: string): ExploreBox | undefined {
  return elementsOf(aria).find((e) => e.ref === ref)?.box;
}

/** 地図に足すときの要素（ref はその場限りなので持たない。押すときは role+名前で探す） */
export function controlsOf(aria: string): SiteMapControl[] {
  return elementsOf(aria)
    .filter((e) => INTERACTIVE.has(e.role))
    .slice(0, 60)
    .map((e) => ({ role: e.role, name: e.name, selector: '', box: e.box }));
}

/** 画面の名前（見出し → 選ばれているタブ → パス） */
export function screenTitle(view: ExploreView): string {
  const els = elementsOf(view.aria);
  const dialog = els.find((e) => e.role === 'dialog' || e.role === 'alertdialog');
  const heading = els.find((e) => e.role === 'heading' && e.name);
  const tab = els.find((e) => e.role === 'tab' && /\[selected\]/.test(e.extra));
  let pathname = '/';
  try {
    pathname = new URL(view.url).pathname;
  } catch {
    /* about:blank 等 */
  }
  const menu = els.find((e) => e.role === 'menu');
  const base = heading?.name ?? (tab ? t('{name} タブ', { name: tab.name }) : pathname === '/' ? view.title || t('トップ') : pathname);
  if (dialog) return `${dialog.name || t('ダイアログ')}${t('（{title}）', { title: base })}`;
  if (menu) {
    const items = els.filter((e) => e.role.startsWith('menuitem') && e.name).slice(0, 3).map((e) => e.name);
    return `${menu.name || t('メニュー')}${items.length ? tc('element', '「{name}」', { name: items.join(t('・')) }) : ''}${t('（{title}）', { title: base })}`;
  }
  return base;
}
