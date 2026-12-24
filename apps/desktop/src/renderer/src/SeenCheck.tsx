import { t } from './lib/i18n';

/** 変わった画面に付けるチェック。文字は出さず印だけ（付くと緑で塗る）。読み上げとカーソルを載せたときの名前は「見た」 */
export function SeenCheck({ seen, busy, onSeen }: { seen: boolean; busy: boolean; onSeen: (seen: boolean) => void }) {
  return (
    <button type="button" className="co-seen" aria-label={t('見た')} title={t('見た')} aria-pressed={seen} disabled={busy} onClick={() => onSeen(!seen)}>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 8.5l3.4 3.4L13 4.8" /></svg>
    </button>
  );
}
