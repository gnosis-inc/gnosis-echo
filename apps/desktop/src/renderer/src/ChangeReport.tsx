import { useEffect, useMemo, useState } from 'react';
import type { ReviewRun } from '../../main/review/types';
import { ipcErrorMessage } from './lib/attachments';
import { isSubmitKey } from './lib/shortcuts';
import { t } from './lib/i18n';
import { regressionDraft, regressionItems } from './lib/change-overview';

/**
 * デグレの疑いを Issue か PR / MR のコメントにする下書き（#1497）。変更を開いた本文の中に開く（モーダルにしない）。
 * 入れる画面を選ぶと本文を作り直し、人が読み直して直してから送る。PR / MR の変更なら既定はコメント
 */
export function ChangeReport({ change, run, onClose }: {
  change: { id: string; title: string; label: string; head: string; url: string };
  run: ReviewRun;
  onClose: () => void;
}) {
  const items = useMemo(() => regressionItems(run), [run]);
  const pr = /^https:/.test(change.url);
  const [to, setTo] = useState<'comment' | 'issue'>(pr ? 'comment' : 'issue');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(items.map((x) => x.targetId)));
  const picked = items.filter((x) => chosen.has(x.targetId));
  const pickedKey = picked.map((x) => x.targetId).join('\n');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [shots, setShots] = useState(true);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  // 入れる画面を替えたら下書きを作り直す
  useEffect(() => {
    const draft = regressionDraft(change, picked);
    setTitle(draft.title);
    setBody(draft.body);
  }, [pickedKey, change.title, change.label, change.head]);
  const withShot = picked.filter((x) => x.shot);
  const canSend = !sending && picked.length > 0 && body.trim() !== '' && (to !== 'issue' || title.trim() !== '');
  const send = async () => {
    setSending(true);
    setResult(null);
    try {
      const r = await window.echo.changeReport(change.id, { to, title, body, shots: shots ? withShot.map((x) => x.targetId) : [] });
      const masked = r.masked > 0 ? ` ${t('秘密らしい値を {n} 件伏せました', { n: r.masked })}` : '';
      setResult(r.created
        ? { ok: true, text: (to === 'comment' ? t('コメントを付けました') : t('Issue を作りました')) + masked }
        : { ok: false, text: `${r.reason ? `${r.reason} ` : ''}${r.opened ? t('本文をクリップボードに入れて開きました') : t('本文をクリップボードに入れました')}${masked}` });
    } catch (e) {
      setResult({ ok: false, text: ipcErrorMessage(e) });
    } finally {
      setSending(false);
    }
  };
  return (
    <section
      className="co-card co-report"
      aria-label={t('デグレを書き出す')}
      onKeyDown={(e) => {
        if (!isSubmitKey(e.nativeEvent)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat && canSend) void send();
      }}
    >
      <div className="co-screen-head">
        <span className="co-screen-name">{t('デグレを書き出す')}</span>
        <button type="button" className="co-link" onClick={onClose}>{t('閉じる')}</button>
      </div>
      <fieldset className="co-report-items">
        {items.map((x) => (
          <label key={x.targetId}>
            <input type="checkbox" checked={chosen.has(x.targetId)} onChange={(e) => setChosen((s) => { const n = new Set(s); if (e.target.checked) n.add(x.targetId); else n.delete(x.targetId); return n; })} />
            {x.name}
          </label>
        ))}
      </fieldset>
      {pr && (
        <div className="co-report-to" role="radiogroup" aria-label={t('送り先')}>
          <label><input type="radio" name="co-report-to" checked={to === 'comment'} onChange={() => setTo('comment')} />{t('PR / MR にコメント')}</label>
          <label><input type="radio" name="co-report-to" checked={to === 'issue'} onChange={() => setTo('issue')} />Issue</label>
        </div>
      )}
      {to === 'issue' && <input className="co-report-title" aria-label={t('題')} value={title} onChange={(e) => setTitle(e.target.value)} />}
      <textarea className="co-report-body" aria-label={t('本文')} rows={10} value={body} onChange={(e) => setBody(e.target.value)} />
      {withShot.length > 0 && <label className="co-report-shots"><input type="checkbox" checked={shots} onChange={(e) => setShots(e.target.checked)} />{t('画面の写しを添える（{n} 枚）', { n: withShot.length })}</label>}
      <div className="co-screen-actions">
        <button type="button" className="co-primary" disabled={!canSend} onClick={() => void send()}>
          {sending ? t('送っています…') : to === 'comment' ? t('コメントを付ける') : t('Issue を作る')}
        </button>
      </div>
      {result && <div className={`co-note ${result.ok ? 'info' : 'warn'}`} role="status">{result.text}</div>}
    </section>
  );
}
