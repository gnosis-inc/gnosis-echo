import { useEffect, useState } from 'react';
import type { AuthStatus } from '../../main/app/auth';
import { t } from './lib/i18n.js';
import { accountInitials } from './lib/initials.js';

/**
 * 左の欄の一番下: gnosis-echo へのサインインの丸（Discord・Slack の左下の位置）。押すと設定を開く。
 * サインインしていれば名前の頭文字、していなければ人の形。顔写真は出さない（画面の CSP が外の画像を読ませない）。
 * 対象サービスの「アカウント」とは別物なので、画面の言葉に「アカウント」を使わない。
 * サインインの発行元が無い作り（自分でビルドした版など）でも消さず、設定の入口として残す
 */
export function AccountMark({ onOpen }: { onOpen: (tab: 'account' | null) => void }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  useEffect(() => {
    void window.echo.authStatus().then(setStatus);
    return window.echo.onAuthChanged(setStatus);
  }, []);
  const user = status?.user ?? null;
  const initials = accountInitials(user);
  const signin = status?.configured !== false;
  const label = user ? (user.name ?? user.email ?? t('サインイン')) : signin ? t('サインイン') : t('設定');
  return (
    <button
      type="button"
      className={`trail-account ${user ? 'in' : ''}`}
      title={label}
      aria-label={label}
      onClick={() => onOpen(signin ? 'account' : null)}
    >
      {initials ?? (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="5.5" r="2.8" />
          <path d="M2.8 14c0-2.9 2.3-4.8 5.2-4.8s5.2 1.9 5.2 4.8" />
        </svg>
      )}
    </button>
  );
}
