import type { ReleaseFlow, ReleaseFlowChange, ReleaseFlowSelected, ReleaseFlowState } from '@gnosis-echo/core';
import { useState } from 'react';
import { ipcErrorMessage } from './lib/attachments';
import { currentLang, t } from './lib/i18n.js';
import { dayLabel, groupByDay } from './lib/release-flow.js';
import './change-flow.css';
import './change-overview.css';

/**
 * 比較範囲（リリース候補）: 左の「変更」の一覧の範囲の行（RangeRow）と、押すと本文に出る範囲の中身（RangeOverview）。
 * 範囲の中の変更（PR・コミット）を日ごとに並べ、押すとその変更を変更として足して開く（変更を開く画面）。
 * テストがまだ無い間は件数を出さず「テストなし」とする（0 件だと要確認なしに見える）。
 */

const STATE_LABEL: Record<ReleaseFlowState, () => string> = {
  checking: () => t('AI が確認中'),
  attention: () => t('要注意'),
  blocked: () => t('確認できず'),
  partial: () => t('確認漏れあり'),
  done: () => t('済'),
  open: () => t('確認中'),
  unverified: () => t('PR 確認なし'),
};
const short = (sha: string) => sha.slice(0, 7);
const prLabel = (c: ReleaseFlowChange) => (c.pr ? `${c.pr.provider === 'gitlab' ? '!' : '#'}${c.pr.number}` : short(c.id));

/** 変更ごとの「確認 n / m」。PR 確認の対象で数える */
function countOf(c: ReleaseFlowChange): { n: number; m: number } | null {
  return c.targets.total ? { n: c.targets.confirmed, m: c.targets.total } : null;
}

/** 左の「変更」の一覧の範囲の行。選んだ候補が無ければ、候補を選ぶ所だけ */
export function RangeRow({ flow, on, onOpen, onPick, onRange }: {
  flow: ReleaseFlow;
  on: boolean;
  onOpen: () => void;
  /** リリース候補を選び直す（null で外す） */
  onPick: (id: string | null) => void;
  /** 比較範囲を読む（変更を足す画面の比較範囲へ） */
  onRange: () => void;
}) {
  const s = flow.selected;
  return (
    <div className={`cflow-candidate ${on ? 'on' : ''} ${s ? '' : 'none'}`}>
      <button type="button" className="cflow-candidate-main" aria-current={on ? 'page' : undefined} onClick={() => (s ? onOpen() : onRange())}>
        <span className="cflow-kind">{t('比較範囲')}</span>
        {s ? <Candidate s={s} /> : <span className="cflow-muted">{t('比較範囲を読む')}</span>}
      </button>
      {flow.candidates.length > 0 && (
        <span className="cflow-pick">
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 7.5 L9 4.5" /></svg>
          <select aria-label={t('リリース候補を選ぶ')} value={s?.id ?? ''} onChange={(e) => onPick(e.target.value || null)}>
            <option value="">{t('選ばない')}</option>
            {flow.candidates.map((c) => <option key={c.id} value={c.id}>{c.from} → {c.to} · {new Date(c.at).toLocaleDateString(currentLang())}{c.superseded ? ` · ${t('版が進んだ')}` : ''}</option>)}
          </select>
        </span>
      )}
    </div>
  );
}

/** 本文: 選んだ比較範囲の中の変更。押すと変更として足して開く */
export function RangeOverview({ flow, onOpenChange, onRange, onError }: {
  flow: ReleaseFlow | null;
  onOpenChange: (id: string) => void;
  onRange: (rangeId: string) => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const s = flow?.selected ?? null;
  if (!s) return <div className="co-root co-empty">{t('比較範囲を選んでいません')}</div>;
  const open = async (sha?: string) => {
    setBusy(true);
    try { onOpenChange((await window.echo.changeFromRange(s.id, sha)).change.id); }
    catch (e) { onError(ipcErrorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="co-root cflow-overview">
      <header className="co-head">
        <h1 className="co-title" title={`${s.from.input} ${short(s.from.sha)} → ${s.to.input} ${short(s.to.sha)}`}>{s.from.input} → {s.to.input}</h1>
        <span className="co-sub">{t('{n} 件の変更', { n: s.changes.length })}</span>
        <span className="co-spacer" />
        <button type="button" disabled={busy || s.changes.length === 0} onClick={() => void open()}>{t('全体を 1 つの変更として確認')}</button>
        <button type="button" disabled={busy} onClick={() => onRange(s.id)}>{t('比較範囲を見る')}</button>
      </header>
      <div className="co-card cflow-overview-meta"><Candidate s={s} /></div>
      {groupByDay(s.changes).map((group) => (
        <section key={group.date || 'none'} className="cflow-day">
          <h2 className="co-h">{dayLabel(group, { today: t('今日'), yesterday: t('昨日') }, currentLang())}</h2>
          <div className="co-card cflow-overview-list">
            {group.items.map((c) => <ChangeRow key={c.id} c={c} on={false} disabled={busy} onClick={() => void open(c.id)} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

function Candidate({ s }: { s: ReleaseFlowSelected }) {
  const missing = s.screensWithoutRows.length;
  return (
    <>
      <span className="cflow-versions" title={`${s.from.input} ${short(s.from.sha)} → ${s.to.input} ${short(s.to.sha)}`}>{s.from.input} → {s.to.input}</span>
      <span className="cflow-meta">
        {s.rows ? (
          <>
            <span className={s.rows.required ? 'cflow-warn' : 'cflow-muted'}>{t('要確認 {n}', { n: s.rows.required })}</span>
            <span className="cflow-muted">{t('{all} 本中 変更なし {unchanged}', { all: s.rows.rows, unchanged: s.rows.unchanged })}</span>
          </>
        ) : (
          <>
            <span className="cflow-muted">{t('テストなし')}</span>
            <span className={missing ? 'cflow-warn' : 'cflow-muted'}>{t('変わった画面 {n}', { n: s.changedScreens.length })}{missing ? ` · ${t('通るテストなし {n}', { n: missing })}` : ''}</span>
          </>
        )}
        {s.superseded && <span className="cflow-warn">{t('版が進んだ')}</span>}
      </span>
    </>
  );
}

function ChangeRow({ c, on, disabled, onClick }: { c: ReleaseFlowChange; on: boolean; disabled?: boolean; onClick: () => void }) {
  const count = countOf(c);
  return (
    <button type="button" className={`cflow-row st-${c.state} ${on ? 'on' : ''} ${c.cancelled ? 'cancelled' : ''}`} disabled={disabled} aria-pressed={on} onClick={onClick} title={`${prLabel(c)} ${c.subject}`}>
      <span className="cflow-row-title"><span className="cflow-pr">{prLabel(c)}</span><span className="cflow-subject">{c.subject}</span></span>
      <span className="cflow-row-meta">
        <span>{t('{n} 画面', { n: c.screens.length })}{c.unmapped ? ` · ${t('画面不明 {n}', { n: c.unmapped })}` : ''}{c.unmappedFiles ? ` · ${t('未対応ファイル {n}', { n: c.unmappedFiles })}` : ''}</span>
        {count && <span>{t('確認 {n} / {m}', { n: count.n, m: count.m })}</span>}
        {c.tests.failed > 0 && <span className="cflow-warn">{t('テスト失敗 {n}', { n: c.tests.failed })}</span>}
        <span className="cflow-state">{STATE_LABEL[c.state]()}{c.state === 'attention' && c.targets.attention ? ` ${c.targets.attention}` : ''}</span>
      </span>
    </button>
  );
}
