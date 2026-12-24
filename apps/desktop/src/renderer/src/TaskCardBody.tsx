import type { CSSProperties } from 'react';
import type { TaskItem } from '../../main/review/tasks';
import { ago } from './lib/change-list';
import { personHue } from './lib/tasks';
import { t } from './lib/i18n';

/** 「タスク」のカードの中身: 種類と番号・題・本文の書き出し・ラベル（サービスで付けた色）・人 */
export function TaskCardBody({ item, gitlab }: { item: TaskItem; gitlab: boolean }) {
  const issue = item.kind === 'issue';
  // 担当のいない Issue は作った人を文字だけで出す（人の印を付けると担当に見える）
  const people = item.assignees.length ? item.assignees : !issue && item.author ? [item.author] : [];
  return (
    <>
      <span className="tasks-meta">
        <span className={`tasks-kind ${issue ? 'issue' : item.draft ? 'draft' : 'change'}`}>
          <KindIcon issue={issue} />
          {issue ? 'Issue' : gitlab ? 'MR' : 'PR'} {gitlab && !issue ? '!' : '#'}{item.number}
        </span>
        <span className="tasks-when" title={new Date(item.updatedAt).toLocaleString()}>{ago(item.updatedAt)}</span>
      </span>
      <span className="tasks-cardtitle">{item.title}</span>
      {item.excerpt && <span className="tasks-excerpt">{item.excerpt}</span>}
      {item.labels.length > 0 && (
        <span className="tasks-labels">
          {item.labels.slice(0, 5).map((l) => (
            <span key={l} className="tasks-label" style={item.labelColors?.[l] ? { '--label': item.labelColors[l] } as CSSProperties : undefined}>{l}</span>
          ))}
          {item.labels.length > 5 && <span className="tasks-over" title={item.labels.slice(5).join(', ')}>+{item.labels.length - 5}</span>}
        </span>
      )}
      {people.length === 0 && item.author && <span className="tasks-over">{t('作成: {name}', { name: item.author })}</span>}
      {people.length > 0 && (
        <span className="tasks-people">
          {people.slice(0, 3).map((who) => (
            <span key={who} className="tasks-person" title={item.assignees.length ? t('担当: {name}', { name: who }) : t('作成: {name}', { name: who })}>
              <span className="tasks-avatar" aria-hidden="true" style={{ '--hue': personHue(who) } as CSSProperties}>{[...who][0]?.toUpperCase()}</span>
              @{who}
            </span>
          ))}
          {people.length > 3 && <span className="tasks-over" title={people.slice(3).join(', ')}>+{people.length - 3}</span>}
        </span>
      )}
    </>
  );
}

function KindIcon({ issue }: { issue: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      {issue
        ? <><circle cx="8" cy="8" r="6" /><circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" /></>
        : <><circle cx="4" cy="3.5" r="1.8" /><circle cx="4" cy="12.5" r="1.8" /><circle cx="12" cy="12.5" r="1.8" /><path d="M4 5.3v5.4M8 3.5h2a2 2 0 0 1 2 2v5.2" /></>}
    </svg>
  );
}
