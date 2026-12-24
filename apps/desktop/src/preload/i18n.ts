/**
 * preload（対象のページに入れる道具）の文の英語化。書き方は main と同じ t('…')、辞書は main の i18n/en/app.ts。
 * preload は core を束ねないので makeT は使わず、ここで小さく持つ。言語は main が起動の最初に書いた環境変数で決まる。
 */
import APP from '../main/i18n/en/app.ts';

const EN: Record<string, string> = APP;
const en = typeof process !== 'undefined' && process.env?.GNOSIS_ECHO_LANG === 'en';

export function t(ja: string, vars?: Record<string, string | number>): string {
  const s = en ? (EN[ja] ?? ja) : ja;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}
