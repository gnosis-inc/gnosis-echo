/**
 * ショートカットの定義（1 か所）。
 * ⌘/ の一覧・⌘K パレットの右端表示・キー処理・設定の「ショートカット」タブが
 * すべてここを参照する。OS メニューバーの accelerator（⌘, / ⌘N / ⌘O / ⇧⌘W）は
 * main 側が処理するので、ここでは表示用に同じキーを持つだけ（`menu: true`）。
 * キーの変更機能は入れない（利用者が少ない段階では固定で十分）。
 */

import { t } from './i18n.js';

export type Os = 'mac' | 'win';

export type ShortcutId =
  | 'palette'
  | 'shortcuts'
  | 'settings'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'close'
  | 'new-project'
  | 'open-project'
  | 'close-project'
  | 'issue'
  | 'find'
  | 'run-open'
  | 'run-all'
  | 'cancel-run'
  | 'dock-accounts'
  | 'dock-chat'
  | 'dock-notes'
  | 'tab-nth'
  | 'tab-next'
  | 'tab-prev';

export type ShortcutGroup = 'global' | 'project' | 'test' | 'panel' | 'browser';

/** キーの組み合わせ。mod = mac では ⌘、Windows では Ctrl。 */
export type Binding = {
  key: string;
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
};

export type Shortcut = {
  id: ShortcutId;
  /** 一覧・パレットに出す名前 */
  title: string;
  group: ShortcutGroup;
  /** パレットの検索で当たる言いかえ語 */
  keywords: string[];
  binding: Binding;
  /** Windows で別のキーのとき（mac の ⌘⇧] は Windows では Ctrl+PageDown） */
  bindingWin?: Binding;
  /** ブラウザのタブのキー。browserTabKey とページの page-keys.ts が処理する（matchShortcut は返さない） */
  browserTab?: boolean;
  /** main のメニュー accelerator が処理する（renderer のキー処理からは除外） */
  menu?: boolean;
  /** 入力欄にフォーカスがあっても効かせる */
  global?: boolean;
  /** 今回追加したもの（一覧に「新」バッジ） */
  isNew?: boolean;
};

export const SHORTCUTS: Shortcut[] = [
  {
    id: 'palette',
    title: t('探す・操作（パレット）'),
    group: 'global',
    keywords: ['palette', 'search', 'command', '検索', 'コマンド'],
    binding: { key: 'k', mod: true },
    global: true,
    isNew: true,
  },
  {
    id: 'shortcuts',
    title: t('ショートカット一覧'),
    group: 'global',
    keywords: ['shortcut', 'keyboard', 'help', 'キー', 'ヘルプ'],
    binding: { key: '/', mod: true },
    global: true,
    isNew: true,
  },
  {
    id: 'settings',
    title: t('設定'),
    group: 'global',
    keywords: ['settings', 'preferences', 'config', '環境設定', 'プロジェクト設定'],
    binding: { key: ',', mod: true },
    menu: true,
  },
  {
    id: 'zoom-in',
    title: t('echo の画面を拡大'),
    group: 'global',
    keywords: ['zoom', 'in', 'ズーム', '拡大'],
    binding: { key: '+', mod: true, alt: true },
    menu: true,
  },
  {
    id: 'zoom-out',
    title: t('echo の画面を縮小'),
    group: 'global',
    keywords: ['zoom', 'out', 'ズーム', '縮小', '小さい画面'],
    binding: { key: '-', mod: true, alt: true },
    menu: true,
  },
  {
    id: 'zoom-reset',
    title: t('echo の画面を元の大きさに'),
    group: 'global',
    keywords: ['zoom', 'reset', 'ズーム', '100%'],
    binding: { key: '0', mod: true, alt: true },
    menu: true,
  },
  {
    id: 'close',
    title: t('閉じる（ドロワー・パネル）'),
    group: 'global',
    keywords: ['close', 'escape', 'とじる'],
    binding: { key: 'Escape' },
  },
  {
    id: 'new-project',
    title: t('新しいテスト先'),
    group: 'project',
    keywords: ['new', 'project', '作成', '新規'],
    binding: { key: 'n', mod: true },
    menu: true,
  },
  {
    id: 'open-project',
    title: t('テスト先のフォルダを開く'),
    group: 'project',
    keywords: ['open', 'folder', 'フォルダ', '開く'],
    binding: { key: 'o', mod: true },
    menu: true,
  },
  {
    id: 'close-project',
    title: t('テスト先を閉じる'),
    group: 'project',
    keywords: ['close', 'project', 'ウェルカム'],
    binding: { key: 'w', mod: true, shift: true },
    menu: true,
  },
  {
    id: 'issue',
    title: t('Issue を書く'),
    group: 'browser',
    keywords: ['issue', 'bug', 'report', 'screenshot', '不具合', '報告', '写し'],
    binding: { key: 's', mod: true, shift: true },
    global: true,
    isNew: true,
  },
  {
    id: 'find',
    title: t('一覧の検索欄へ'),
    group: 'test',
    keywords: ['find', 'filter', 'search', '検索', '絞り込み'],
    binding: { key: 'f', mod: true },
    isNew: true,
  },
  {
    id: 'run-open',
    title: t('開いているテストを実行'),
    group: 'test',
    keywords: ['run', 'execute', '実行', 'このテスト'],
    binding: { key: 'Enter', mod: true },
    isNew: true,
  },
  {
    id: 'run-all',
    title: t('ぜんぶ実行'),
    group: 'test',
    keywords: ['run', 'all', '全部', '実行', 'すべて'],
    binding: { key: 'Enter', mod: true, shift: true },
    isNew: true,
  },
  {
    id: 'cancel-run',
    title: t('実行を中止'),
    group: 'test',
    keywords: ['cancel', 'stop', 'abort', '停止', '中断', 'キャンセル'],
    binding: { key: '.', mod: true },
    isNew: true,
  },
  {
    id: 'dock-accounts',
    title: t('アカウント'),
    group: 'panel',
    keywords: ['account', 'login', 'session', 'ログイン', '誰として'],
    binding: { key: '1', mod: true },
    isNew: true,
  },

  {
    id: 'dock-chat',
    title: t('会話（AI と話して作る）'),
    group: 'panel',
    keywords: ['chat', 'ai', '会話', 'チャット', '作る', '生成'],
    binding: { key: '3', mod: true },
    isNew: true,
  },
  {
    id: 'dock-notes',
    title: t('note（AI が覚えていること）'),
    group: 'panel',
    keywords: ['note', 'notes', 'memory', 'メモ', '覚え', '学び', '危険操作'],
    binding: { key: '4', mod: true },
    isNew: true,
  },
  {
    id: 'tab-nth',
    title: t('タブを番号で選ぶ'),
    group: 'browser',
    keywords: ['tab', 'browser', 'タブ', 'ブラウザ', '切り替え'],
    binding: { key: '1–9', mod: true },
    browserTab: true,
    isNew: true,
  },
  {
    id: 'tab-next',
    title: t('次のタブ'),
    group: 'browser',
    keywords: ['tab', 'next', 'browser', 'タブ', 'ブラウザ', '切り替え'],
    binding: { key: 'ArrowDown', mod: true, alt: true },
    bindingWin: { key: 'PageDown', mod: true },
    browserTab: true,
    isNew: true,
  },
  {
    id: 'tab-prev',
    title: t('前のタブ'),
    group: 'browser',
    keywords: ['tab', 'previous', 'browser', 'タブ', 'ブラウザ', '切り替え'],
    binding: { key: 'ArrowUp', mod: true, alt: true },
    bindingWin: { key: 'PageUp', mod: true },
    browserTab: true,
    isNew: true,
  },
];

export const SHORTCUT_GROUPS: ShortcutGroup[] = ['global', 'project', 'test', 'panel', 'browser'];

/** 一覧に出すグループの名前 */
export const SHORTCUT_GROUP_LABEL: Record<ShortcutGroup, string> = {
  global: t('全体'),
  project: t('テスト先'),
  test: t('テスト'),
  panel: t('パネル'),
  browser: t('ブラウザ'),
};

export function shortcutById(id: ShortcutId): Shortcut {
  const s = SHORTCUTS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown shortcut: ${id}`);
  return s;
}

/** userAgent / platform 文字列から表示用の OS を決める。判定できなければ win（Ctrl 表記）。 */
export function detectOs(uaOrPlatform: string): Os {
  return /mac|iphone|ipad|darwin/i.test(uaOrPlatform) ? 'mac' : 'win';
}

const KEY_LABEL: Record<string, { mac: string; win: string }> = {
  Enter: { mac: '⏎', win: 'Enter' },
  Escape: { mac: 'Esc', win: 'Esc' },
  ArrowUp: { mac: '↑', win: '↑' },
  ArrowDown: { mac: '↓', win: '↓' },
  ' ': { mac: 'Space', win: 'Space' },
};

/** 表示用の文字列。mac: ⇧⌘⏎ / win: Ctrl+Shift+Enter */
export function formatBinding(b: Binding, os: Os): string {
  const label = KEY_LABEL[b.key]?.[os] ?? (b.key.length === 1 ? b.key.toUpperCase() : b.key);
  if (os === 'mac') {
    return `${b.alt ? '⌥' : ''}${b.shift ? '⇧' : ''}${b.mod ? '⌘' : ''}${label}`;
  }
  const parts: string[] = [];
  if (b.mod) parts.push('Ctrl');
  if (b.alt) parts.push('Alt');
  if (b.shift) parts.push('Shift');
  parts.push(label);
  return parts.join('+');
}

/** その OS でのキー */
export function bindingOf(s: Shortcut, os: Os): Binding {
  return os === 'win' && s.bindingWin ? s.bindingWin : s.binding;
}

export function formatShortcut(id: ShortcutId, os: Os): string {
  return formatBinding(bindingOf(shortcutById(id), os), os);
}

/** KeyboardEvent のうち判定に使う部分だけ（テストで素のオブジェクトを渡せるように）。 */
export type KeyLike = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

function bindingMatches(b: Binding, e: KeyLike, os: Os): boolean {
  const mod = os === 'mac' ? e.metaKey : e.ctrlKey;
  const otherMod = os === 'mac' ? e.ctrlKey : e.metaKey;
  if (otherMod) return false;
  if (Boolean(b.mod) !== mod) return false;
  if (Boolean(b.shift) !== e.shiftKey) return false;
  if (Boolean(b.alt) !== e.altKey) return false;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const want = b.key.length === 1 ? b.key.toLowerCase() : b.key;
  return k === want;
}

/**
 * キーイベントに一致するショートカットを返す。
 * main のメニューが処理するもの（menu）は返さない（二重に効くのを防ぐ）。
 * `inInput` = 入力欄にフォーカスがある時は global なものだけ返す（Esc は各入力欄の処理に任せる）。
 */
export function matchShortcut(e: KeyLike, os: Os, inInput = false): ShortcutId | null {
  for (const s of SHORTCUTS) {
    if (s.menu || s.browserTab) continue;
    if (inInput && !s.global) continue;
    if (bindingMatches(s.binding, e, os)) return s.id;
  }
  return null;
}

/** 書いたものを送るキー（⌘⏎ / Ctrl+Enter。どの OS でもどちらでも効く）。変換の確定では送らない。押しっぱなしの繰り返し（repeat）は、呼ぶ側が受け止めて送らない */
export function isSubmitKey(e: KeyLike & { isComposing?: boolean }): boolean {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && !e.isComposing;
}

/** 文字を打っている最中か（input / textarea / select / contentEditable）。 */
export function isTextInputTarget(el: { tagName?: string; isContentEditable?: boolean } | null): boolean {
  if (!el) return false;
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

/** ブラウザのタブを動かすキー（n 番目・隣）。9 は最後のタブ */
export type BrowserTabKey = { type: 'nth'; n: number } | { type: 'step'; delta: 1 | -1 };

/**
 * 焦点が echo 側（左の欄・URL 欄など）にあるときの、ブラウザのタブを動かすキー。
 * ページに焦点があるときは main の page-keys.ts が同じキーを拾う（ページのキーは renderer に届かないので二重にならない）。
 * ⌃Tab・⌃⇧Tab はメニューの accelerator が拾うのでここでは見ない。
 * ⌘1〜9 も焦点の場所を問わずタブ（普通のブラウザと同じ。右の欄や本文の空いた所に焦点があっても会話などを開かない #1410）。
 * 本文にブラウザが見えていないとき（テスト・変更など）は、呼ぶ側がパネル（⌘1 アカウント ほか）に回す。
 */
export function browserTabKey(e: KeyLike, os: Os): BrowserTabKey | null {
  // Ctrl+PageUp / PageDown（Windows・Linux の普通のブラウザ。mac でも Chrome は効く）
  if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) {
    return { type: 'step', delta: e.key === 'PageUp' ? -1 : 1 };
  }
  const mac = os === 'mac';
  const mod = mac ? e.metaKey : e.ctrlKey;
  const other = mac ? e.ctrlKey : e.metaKey;
  if (!mod || other) return null;
  if (!e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) return { type: 'nth', n: Number(e.key) };
  // ⌘⇧[ / ⌘⇧]（mac の普通のブラウザ）・⌥⌘← / ⌥⌘→（Chrome）。JIS 配列は [ ] の場所が US と違うので文字で見る
  if (mac && e.shiftKey && !e.altKey && ['[', '{', ']', '}'].includes(e.key)) return { type: 'step', delta: e.key === '[' || e.key === '{' ? -1 : 1 };
  // ⌥⌘↑ / ⌥⌘↓（タブは左の欄に縦に並ぶので上下。Arc と同じ）
  if (mac && e.altKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return { type: 'step', delta: e.key === 'ArrowUp' ? -1 : 1 };
  if (mac && e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return { type: 'step', delta: e.key === 'ArrowLeft' ? -1 : 1 };
  return null;
}
