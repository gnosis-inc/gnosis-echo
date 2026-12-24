import { useState } from 'react';
import type { RunStats, StatRow } from '@gnosis-echo/core';
import { t } from './lib/i18n';

/**
 * テストの一覧の上の 1 行: 期間（30 日）の成功率・件数・落ちた理由の札（#985）。押すとテスト別・端末別の表が開く。
 * 数字と分類の名前だけを出す（説明文は置かない）。理由の札は多い順に 3 つまで、残りは「+N」。
 * 表は件数の少ない率で誤解しないよう、成功・失敗の件数を並べる。記録が無ければ何も出さない。
 */
const CHIPS = 3;

const pct = (rate: number | null) => (rate === null ? '—' : `${Math.round(rate * 100)}%`);

function Reasons({ row, limit }: { row: StatRow; limit: number }) {
  const shown = row.reasons.slice(0, limit);
  const rest = row.reasons.length - shown.length;
  return (
    <span className="rs-reasons">
      {shown.map((r) => (
        <span key={r.reason} className={`rs-chip r-${r.reason}`}>
          {r.label} {r.count}
        </span>
      ))}
      {rest > 0 && (
        <span className="rs-chip more" title={row.reasons.slice(limit).map((r) => `${r.label} ${r.count}`).join('\n')}>
          +{rest}
        </span>
      )}
    </span>
  );
}

function Table({ head, rows }: { head: string; rows: StatRow[] }) {
  return (
    <table className="rs-table">
      <thead>
        <tr>
          <th>{head}</th>
          <th className="num">{t('成功率')}</th>
          <th className="num">{t('成功')}</th>
          <th className="num">{t('失敗')}</th>
          <th className="num">{t('止めた')}</th>
          <th>{t('落ちた理由')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <td className="name" title={r.label}>{r.label}</td>
            <td className="num">{pct(r.rate)}</td>
            <td className="num">{r.passed}</td>
            <td className="num">{r.failed}</td>
            <td className="num">{r.stopped || ''}</td>
            <td>
              <Reasons row={r} limit={1} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RunStatsBar({ stats }: { stats: RunStats | null }) {
  const [open, setOpen] = useState(false);
  if (!stats || stats.runs === 0) return null;
  const total = stats.total;
  return (
    <div className={`rs ${open ? 'open' : ''}`}>
      <button className="rs-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="rs-days">{t('{n} 日', { n: stats.days })}</span>
        <span className="rs-rate">{pct(total.rate)}</span>
        <span className="rs-count">
          {t('成功 {passed} / 失敗 {failed}', { passed: total.passed, failed: total.failed })}
          {total.stopped > 0 && ` · ${t('止めた {n}', { n: total.stopped })}`}
        </span>
        <Reasons row={total} limit={CHIPS} />
        <span className="rs-caret">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="rs-tables">
          <Table head={t('テスト')} rows={stats.byTest} />
          {stats.byDevice.length > 1 && <Table head={t('端末')} rows={stats.byDevice} />}
        </div>
      )}
    </div>
  );
}
