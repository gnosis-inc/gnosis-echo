import { useEffect } from 'react';
import type { ReviewTarget } from '../../main/review/types';
import { t } from './lib/i18n';
import { SeenCheck } from './SeenCheck';
import { changeNotes, sideImage } from './lib/change-overview';

/**
 * 変わった画面 1 つの写真を大きく見る（カードの写真を押して開く）。期待と AI の気づきを添え、人が付けるのは「見た」だけ（#1496）。
 * 写真だけで分からなければ、カードの「見に行く」で本物のページを開く
 */
export function ChangeFocus({ target, seen, busy, onSeen, onClose }: {
  target: ReviewTarget;
  /** この画面を「見た」にしてあるか */
  seen: boolean;
  busy: boolean;
  /** 「見た」を付ける・外す */
  onSeen: (seen: boolean) => void;
  onClose: () => void;
}) {
  const after = sideImage(target, 'after');
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const { notes } = changeNotes(target, Infinity);
  return (
    <div className="co-compare" role="dialog" aria-modal="true" aria-label={target.name}>
      <header className="co-compare-head">
        <h2>{target.name}</h2>
      </header>
      <div className="co-compare-shots">
        <figure>
          <figcaption>{after ? new Date(after.at).toLocaleString() : ''}</figcaption>
          {after ? <img src={after.image} alt={t('変更後の画面')} /> : <div className="co-noshot">{t('まだ撮っていません')}</div>}
        </figure>
      </div>
      {(target.expected || notes.length > 0) && (
        <div className="co-compare-notes">
          {target.expected && <p><b>{t('期待')}</b> {target.expected}</p>}
          {notes.map((n, i) => <div key={i} className={`co-note ${n.kind}`}><b>{n.label}</b> {n.text}</div>)}
        </div>
      )}
      <footer className="co-compare-foot">
        <SeenCheck seen={seen} busy={busy} onSeen={onSeen} />
        <button type="button" onClick={onClose}>{t('閉じる')}</button>
      </footer>
    </div>
  );
}
