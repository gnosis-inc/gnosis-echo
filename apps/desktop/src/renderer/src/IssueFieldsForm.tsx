/**
 * Issue を書く画面の、担当者・ラベル・マイルストーン・種類の欄（#1548）。候補は出す先のリポジトリから読んだもの。
 * 選びそうなもの（自分・最近よく付いているもの）を札で並べ、押すと付け外しする。残りは「ほか n」でその場に開く（上に重ねない）。
 * 選んだ札は塗る（ラベルはその色で）。候補の無い項目は出さない
 */
import { useState } from 'react';
import type { IssueFields, IssueOptions } from '@gnosis-echo/core';
import { t } from './lib/i18n';
import { targetInitials } from './lib/initials';
import { ISSUE_FIELDS, issueChoices, pickedOf, quickChoices, textOn, togglePick, type IssueChoice, type IssueFieldKey } from './lib/issue-choices';

/** これより多ければ、開いたときに絞り込みの欄を出す */
const FILTER_FROM = 8;

export function IssueFieldsForm(p: { options: IssueOptions; fields: IssueFields; onChange: (f: IssueFields) => void }) {
  const [open, setOpen] = useState<IssueFieldKey | null>(null);
  const [filter, setFilter] = useState('');
  const labels: Record<IssueFieldKey, string> = { assignees: t('担当者'), labels: t('ラベル'), milestone: t('マイルストーン'), type: t('種類') };
  const show = (key: IssueFieldKey | null) => {
    setOpen(key);
    setFilter('');
  };
  return (
    <div className="is-fields" data-testid="issue-fields">
      {ISSUE_FIELDS.map((key) => {
        const all = issueChoices(p.options, key);
        if (all.length === 0) return null;
        const picked = pickedOf(p.fields, key);
        const opened = open === key;
        const quick = quickChoices(all, picked, key);
        const rest = all.length - quick.length;
        const q = filter.trim().toLowerCase();
        const shown = !opened ? quick : q ? all.filter((c) => `${c.value} ${c.name ?? ''}`.toLowerCase().includes(q)) : all;
        return (
          <div
            key={key}
            className="is-field"
            role="group"
            aria-label={labels[key]}
            data-testid={`issue-field-${key}`}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || !opened || e.nativeEvent.isComposing) return;
              e.stopPropagation();
              show(null);
            }}
          >
            <div className="is-field-head">
              <span>{labels[key]}</span>
              {(opened || rest > 0) && (
                <button className="link is-more" aria-expanded={opened} onClick={() => show(opened ? null : key)}>
                  {opened ? t('閉じる') : t('ほか {n}', { n: rest })}
                </button>
              )}
            </div>
            {opened && all.length > FILTER_FROM && (
              <input className="is-input" autoFocus placeholder={t('絞り込む')} aria-label={t('絞り込む')} value={filter} onChange={(e) => setFilter(e.target.value)} />
            )}
            <div className={`is-chips${opened ? ' all' : ''}${key === 'assignees' ? ' people' : ''}`}>
              {shown.map((c) => (
                <Chip key={c.value} choice={c} person={key === 'assignees'} on={picked.includes(c.value)} onClick={() => p.onChange(togglePick(p.fields, key, c.value))} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Chip(p: { choice: IssueChoice; person: boolean; on: boolean; onClick: () => void }) {
  const { value, name, color, avatar, me } = p.choice;
  return (
    <button
      className={`is-chip${p.on ? ' on' : ''}${p.person ? ' person' : ''}`}
      aria-pressed={p.on}
      title={name ? `${name} ${value}` : value}
      style={p.on && color ? { background: color, borderColor: color, color: textOn(color) } : undefined}
      onClick={p.onClick}
    >
      {p.person && (avatar ? <img className="is-face" src={avatar} alt="" /> : <span className="is-face" aria-hidden>{targetInitials(name ?? value)}</span>)}
      {!p.person && color && !p.on && <span className="is-dot" style={{ background: color }} aria-hidden />}
      <span className="is-chip-name">{name ?? value}</span>
      {name && <span className="is-chip-sub">{value}</span>}
      {me && <span className="is-me">{t('自分')}</span>}
      {p.on && (
        <svg className="is-tick" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M5 12l5 5L19 7" />
        </svg>
      )}
    </button>
  );
}
