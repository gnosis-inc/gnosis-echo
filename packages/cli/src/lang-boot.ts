/**
 * CLI の言語を、ほかの import より先に決める（bin.ts の最初の import）。core を読まないこと。
 * GNOSIS_ECHO_LANG が決まっていれば（アプリから呼ばれたとき・人が決めたとき）それ、無ければ端末のロケール
 * （LC_ALL → LC_MESSAGES → LANG）が日本語なら日本語、それ以外は英語。
 */
if (process.env.GNOSIS_ECHO_LANG !== 'ja' && process.env.GNOSIS_ECHO_LANG !== 'en') {
  const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '';
  process.env.GNOSIS_ECHO_LANG = /^ja/i.test(locale) ? 'ja' : 'en';
}

export {};
