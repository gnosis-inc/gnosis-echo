import { t } from './i18n.ts';

/** ページを開けなかった理由を、Chromium のエラー名から人の言葉に。知らないものはエラー名のまま */
export function loadErrorReason(code: string): string {
  if (code === 'ERR_NAME_NOT_RESOLVED') return t('この URL のサイトが見つかりません');
  if (code === 'ERR_INTERNET_DISCONNECTED') return t('インターネットにつながっていません');
  if (code === 'ERR_CONNECTION_REFUSED') return t('サーバーが動いていません');
  if (code === 'ERR_CONNECTION_TIMED_OUT' || code === 'ERR_TIMED_OUT') return t('サーバーから返事がありません');
  if (code.startsWith('ERR_CERT_')) return t('サイトの証明書に問題があります');
  return code;
}
