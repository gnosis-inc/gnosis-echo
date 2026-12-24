/**
 * 画面の文言の英語化。文言は日本語のまま書き、t('ぜんぶ実行') で包む。英語のときは辞書（i18n/en/）を引く。
 * 差し込みは {名前}: t('{n} 件', { n })。英語は日本語に従うだけのものなので、日本語を変えたら辞書の見出しも変える
 * （test/i18n.test.mjs が、辞書に無い日本語・使われていない見出し・包まれていない日本語を落とす）。
 * 言語は描画の始めに 1 度決まる（設定で変えると画面を読み直す）。
 */
import { EN } from '../i18n/en/index.js';

export type Lang = 'ja' | 'en';

let lang: Lang = (globalThis as { echo?: { lang?: unknown } }).echo?.lang === 'en' ? 'en' : 'ja';

export const currentLang = (): Lang => lang;

/** テストだけが使う */
export function setLang(next: Lang): void {
  lang = next;
}

const fill = (s: string, vars?: Record<string, string | number>) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;

export function t(ja: string, vars?: Record<string, string | number>): string {
  return fill(lang === 'en' ? (EN[ja] ?? ja) : ja, vars);
}

/**
 * 同じ日本語でも場所で英語が変わるとき（「中止」がボタンなら Stop、状態なら Stopped）。辞書の見出しは '中止#status'
 */
export function tc(context: string, ja: string, vars?: Record<string, string | number>): string {
  return fill(lang === 'en' ? (EN[`${ja}#${context}`] ?? EN[ja] ?? ja) : ja, vars);
}

/** 日付・時刻・数の書式に使うロケール */
export const locale = (): string => (lang === 'en' ? 'en-US' : 'ja-JP');

/** テストが辞書を確かめるため */
export { PARTS } from '../i18n/en/index.js';
