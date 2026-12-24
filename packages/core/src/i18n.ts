/**
 * main・core・ランナー・CLI が出す文の英語化（描画は apps/desktop/src/renderer/src/lib/i18n.ts）。
 * 文は日本語のまま書き、t('…') で包む。英語のときは辞書（パッケージごとの i18n/en/）を引く。差し込みは {名前}。
 * 同じ日本語で場所により英語が変わるときは tc('場所', '…')（辞書の見出しは '…#場所'）。
 *
 * 言語はプロセスの始めに 1 度決まる: 環境変数 GNOSIS_ECHO_LANG（'en' なら英語、それ以外は日本語。描画では window.echo.lang）。
 * アプリは起動の最初に設定から決めて環境変数に書き（子のランナー・CLI も同じ言語になる）、言語を変えたら再起動する。
 * だからモジュールの始めに t() で定数を作ってよい。
 */
import { CORE_PARTS } from './i18n/en/index';

export type Lang = 'ja' | 'en';

// 描画（renderer）は環境変数を持たないので、preload が出す window.echo.lang を見る（core の一部は描画にも束ねられる）
const fromEnv = (): Lang => {
  const fromWindow = (globalThis as { echo?: { lang?: unknown } }).echo?.lang;
  if (fromWindow === 'en' || fromWindow === 'ja') return fromWindow;
  return typeof process !== 'undefined' && process.env?.GNOSIS_ECHO_LANG === 'en' ? 'en' : 'ja';
};

let lang: Lang = fromEnv();

export const currentLang = (): Lang => lang;

/** テストだけが使う（実行中は環境変数で決まった言語のまま） */
export function setLang(next: Lang): void {
  lang = next;
}

/** 日付・時刻・数の書式に使うロケール */
export const localeOf = (l: Lang = lang): string => (l === 'en' ? 'en-US' : 'ja-JP');

type Vars = Record<string, string | number>;

const fill = (s: string, vars?: Vars) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;

/** 辞書（見出しは日本語）から、そのパッケージの t と tc を作る */
export function makeT(parts: Record<string, Record<string, string>>) {
  const en: Record<string, string> = Object.assign({}, ...Object.values(parts));
  return {
    t: (ja: string, vars?: Vars): string => fill(lang === 'en' ? (en[ja] ?? ja) : ja, vars),
    tc: (context: string, ja: string, vars?: Vars): string =>
      fill(lang === 'en' ? (en[`${ja}#${context}`] ?? en[ja] ?? ja) : ja, vars),
  };
}

/** core の中で使う t / tc（index からは出さない。ほかのパッケージは自分の辞書で makeT する） */
export const { t, tc } = makeT(CORE_PARTS);

export { CORE_PARTS };
