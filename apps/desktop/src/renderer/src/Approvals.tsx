import { useEffect, useState } from 'react';
import type { ApprovalBoardView, ApprovalLaunch } from '../../main/review/approval-board';
import type { Approval } from '../../main/review/approvals';
import { ipcErrorMessage } from './lib/attachments';
import { ago } from './lib/change-list';
import { actionLabel, jobStatus, orderedChanges, planCounts } from './lib/approvals';
import { t } from './lib/i18n';

/** 本文に承認待ちを開いているときの changeShown の頭 */
export const APPROVAL_SHOWN = 'approval:';

function Counts({ a }: { a: Approval }) {
  const counts = planCounts(a.counts);
  if (counts.length === 0) return <span className="apv-count">{t('差分なし')}</span>;
  return <>{counts.map((c) => <span key={c.key} className={`apv-count ${c.danger ? 'danger' : ''}`}>{c.label} {c.n}</span>)}</>;
}

/**
 * 「変更」の一覧の上の「承認待ち」（CI の手動承認 #1332）。テスト先が GitLab で、承認待ちか、この間に承認したものがあるときだけ出す。
 * 行を押すと本文にその承認待ち（ApprovalOverview）
 */
export function ApprovalBox({ view, onOpen }: { view: ApprovalBoardView | null; onOpen: (id: number) => void }) {
  if (!view?.supported || (view.items.length === 0 && view.launched.length === 0 && !view.error)) return null;
  return (
    <div className={`chs-box apv-box ${view.items.length > 0 ? 'chs-notice' : ''}`} role="group" aria-label={t('承認待ち')}>
      <div className="chs-boxhead"><span>{t('承認待ち')}</span>{view.items.length > 0 && <span className="chs-notice-count">{view.items.length}</span>}</div>
      <ul className="chs-list">
        {view.items.map((a) => (
          <li key={a.id} className="chs-row">
            <div className="chs-body">
              <button type="button" className="chs-rowtitle" onClick={() => onOpen(a.id)}>{a.env}</button>
              <div className="chs-meta">
                <span>{a.ref}</span>
                <span>{a.approveJob}</span>
                {a.commit && <code>{a.commit.slice(0, 7)}</code>}
                {a.createdAt && <span>{ago(a.createdAt)}</span>}
                {a.older > 0 && <span>{t('前の承認待ち {n}', { n: a.older })}</span>}
              </div>
            </div>
            <div className="chs-side"><Counts a={a} /><button type="button" className="chs-notice-act" onClick={() => onOpen(a.id)}>{t('内容を見て承認')}</button></div>
          </li>
        ))}
        {view.launched.map((l) => {
          const s = jobStatus(l.job.status);
          return (
            <li key={`l${l.approval.id}`} className="chs-row">
              <div className="chs-body">
                <button type="button" className="chs-rowtitle" onClick={() => onOpen(l.approval.id)}>{l.approval.env}</button>
                <div className="chs-meta">
                  <span>{l.approval.approveJob}</span>
                  {l.approval.commit && <code>{l.approval.commit.slice(0, 7)}</code>}
                  <span>{ago(l.at)}</span>
                </div>
              </div>
              <div className="chs-side"><span className={`apv-status ${s.tone}`}>{s.label}</span></div>
            </li>
          );
        })}
      </ul>
      {view.error && <div className="chs-remote-error" role="status">{t('承認待ちを読めませんでした: {reason}', { reason: view.error })}</div>}
    </div>
  );
}

/**
 * 承認待ち 1 件: 件数・変わる output・対象のアドレス（削除・作り直しが先頭）・ジョブへのリンク・承認。
 * 削除を含むときは印を付けるまで承認できない。承認した後は 5 秒ごとにジョブの状態を読み、終わったら結果（止まったら理由とログの最後）
 */
export function ApprovalOverview({ id, view, onChanged, onError }: { id: number; view: ApprovalBoardView | null; onChanged: () => void; onError: (message: string) => void }) {
  const pending = view?.items.find((a) => a.id === id) ?? null;
  const [launch, setLaunch] = useState<ApprovalLaunch | null>(() => view?.launched.find((l) => l.approval.id === id) ?? null);
  const [destroyOk, setDestroyOk] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 起動したジョブの状態を読めなかった理由（読めたら消す） */
  const [pollError, setPollError] = useState<string | null>(null);
  const a = launch?.approval ?? pending;
  const done = launch ? jobStatus(launch.job.status).done : false;
  useEffect(() => {
    if (!launch || done) return;
    let alive = true;
    const timer = setInterval(() => {
      void window.echo.approvalJob(id).then((l) => { if (alive) { setLaunch(l); setPollError(null); if (jobStatus(l.job.status).done) onChanged(); } }).catch((e) => { if (alive) setPollError(ipcErrorMessage(e)); });
    }, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [id, launch?.job.status, done]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!a) return <section className="chs-root apv-root"><p className="apv-empty">{view ? t('この承認待ちはもうありません') : t('読んでいます')}</p></section>;
  const approve = async () => {
    setBusy(true);
    try { setLaunch(await window.echo.approvalApprove(id, a.needsAllowDestroy && destroyOk)); onChanged(); }
    catch (e) { onError(ipcErrorMessage(e)); }
    finally { setBusy(false); }
  };
  const open = (which: 'plan' | 'job' | 'pipeline') => void window.echo.approvalOpen(id, which).catch((e) => onError(ipcErrorMessage(e)));
  const status = launch ? jobStatus(launch.job.status) : null;
  const changes = orderedChanges(a.changes);
  return (
    <section className="chs-root apv-root" aria-label={t('承認待ち')}>
      <header className="chs-head">
        <h1 className="chs-title">{a.env}</h1>
        <span className="chs-spacer" />
        <button type="button" onClick={() => open('plan')}>{t('plan のジョブ')}</button>
        <button type="button" onClick={() => open('pipeline')}>{t('パイプライン')}</button>
      </header>
      <div className="chs-meta apv-meta">
        <span>{a.ref}</span>
        <span>{a.approveJob}</span>
        {a.commit && <code>{a.commit.slice(0, 7)}</code>}
        {a.createdAt && <span>{ago(a.createdAt)}</span>}
        <span>{t('全 {n} 件', { n: a.total })}</span>
        {a.persistent > 0 && <span>{t('毎回出る差分 {n}', { n: a.persistent })}</span>}
      </div>
      <div className="apv-counts"><Counts a={a} /></div>
      {a.outputs.length > 0 && (
        <div className="chs-box">
          <div className="chs-boxhead"><span>{t('変わる output {n}', { n: a.outputs.length })}</span></div>
          <ul className="apv-addrs">{a.outputs.map((o) => <li key={o}><code>{o}</code></li>)}</ul>
        </div>
      )}
      {changes.length > 0 && (
        <div className="chs-box">
          <div className="chs-boxhead"><span>{t('対象 {n}', { n: a.total })}</span>{a.truncated && <span>{t('一部だけ')}</span>}</div>
          <ul className="apv-addrs">
            {changes.map((c, i) => <li key={i} className={['delete', 'replace'].includes(c.action) ? 'danger' : ''}><span className="apv-action">{actionLabel(c.action)}</span><code>{c.address}</code></li>)}
          </ul>
        </div>
      )}
      {!launch && a.needsAllowDestroy && (
        <label className="apv-destroy">
          <input type="checkbox" checked={destroyOk} onChange={(e) => setDestroyOk(e.target.checked)} />
          {t('削除を含みます（削除 {d}・作り直し {r}）。削除してよいことを確かめました', { d: a.counts.delete, r: a.counts.replace })}
        </label>
      )}
      {!launch && (
        <div className="apv-actions">
          <button type="button" className="apv-approve" disabled={busy || (a.needsAllowDestroy && !destroyOk)} onClick={() => void approve()}>{busy ? t('起動しています') : t('承認')}</button>
        </div>
      )}
      {launch && status && (
        <div className={`chs-box apv-result ${status.tone}`} role="status">
          <div className="chs-boxhead">
            <span className={`apv-status ${status.tone}`}>{status.label}</span>
            {launch.job.user && <span>{launch.job.user}</span>}
            {launch.job.failureReason && <span>{launch.job.failureReason}</span>}
            <span className="chs-spacer" />
            <button type="button" className="apv-link" onClick={() => open('job')}>{t('ジョブを開く')}</button>
          </div>
          {pollError && <div className="chs-remote-error">{t('ジョブの状態を読めませんでした: {reason}', { reason: pollError })}</div>}
          {launch.job.log && <pre className="apv-log">{launch.job.log}</pre>}
        </div>
      )}
    </section>
  );
}
