import { useEffect, useState } from 'react';
import './onboarding.css';
import { t } from './lib/i18n';

/**
 * 対象の URL ごとの「このサービスを検証する権限があります」。オリジン（scheme + host + port）を
 * 初めて対象にするときだけ聞く。確かめた記録は main（userData/onboarding.json）が持ち、main も確かめていない URL の保存を断る。
 */

/** その URL のオリジンを確かめ済みか。調べている間は null。空・読めない URL は聞かないので true */
export function useOriginConfirmed(url: string, bump = 0): boolean | null {
  // 答えはどの URL・何回目の確かめのものかと一緒に持つ。URL が替わった直後の描画で前の答えを返さない
  const [answer, setAnswer] = useState<{ url: string; bump: number; ok: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    void window.echo
      .originConfirmed(url)
      .then((ok) => {
        if (ok) confirmedUrls.add(url);
        if (alive) setAnswer({ url, bump, ok });
      })
      .catch(() => alive && setAnswer({ url, bump, ok: false }));
    return () => {
      alive = false;
    };
  }, [url, bump]);
  if (answer && answer.url === url && answer.bump === bump) return answer.ok;
  // 前に確かめ済みと分かった URL（テスト先を行き来した）: 調べ直す間も画面を空にしない（確かめは取り消せないので古くならない）
  return confirmedUrls.has(url) ? true : null;
}

/** この起動の間に確かめ済みと分かった URL */
const confirmedUrls = new Set<string>();

/** 確かめる相手をホスト（ポートつき）で名指す。「このサービス」ではどれのことか分からない */
const hostOf = (url: string): string => {
  try {
    return new URL(url.trim()).host || url.trim();
  } catch {
    return url.trim();
  }
};

export function OriginCheck({ url, checked, onChange }: { url: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="origin-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{t('{host} は、自分が管理しているか、テストする許可をもらっているサービスです', { host: hostOf(url) })}</span>
    </label>
  );
}
