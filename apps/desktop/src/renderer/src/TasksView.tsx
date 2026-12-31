import { useCallback, useEffect, useState } from 'react';
import type { ProjectBoard } from '@gnosis-echo/core';
import type { TaskAction, TaskItem, TaskList } from '../../main/review/tasks';
import { ipcErrorMessage } from './lib/attachments';
import { matchTask, splitNames, taskBoard, taskMoves, TASK_COLUMNS, type TaskColumn } from './lib/tasks';
import { isSubmitKey } from './lib/shortcuts';
import { t } from './lib/i18n';
import { TaskCardBody } from './TaskCardBody';
import './change-flow.css';

const COLUMN_LABEL: Record<TaskColumn, () => string> = {
  todo: () => t('未着手'),
  doing: () => t('着手中'),
  draft: () => t('下書き'),
  review: () => t('レビュー待ち'),
};
const MOVE_LABEL: Record<TaskColumn, () => string> = {
  todo: () => t('未着手へ戻す'),
  doing: () => t('自分が着手する'),
  draft: () => t('下書きに戻す'),
  review: () => t('レビューに出す'),
};

/**
 * 「タスク」の画面（#1473）。テスト先のリポジトリ（GitHub / GitLab）の開いている Issue と PR / MR を 4 列のボードで並べ、
 * 押すと echo のブラウザのタブで開く。project.yaml の boards に書いた Web のボードは見出しの横に並び、押すとタブで開く。
 * カードは列の間で動かせて、「操作」から担当・ラベル・閉じるを変えられる。Issue も作れる（#1489。書いたら一覧を読み直す）
 */
export function TasksView({ onOpened, onError }: {
  /** タブを開いた（本文をブラウザへ） */
  onOpened: () => void;
  onError: (message: string) => void;
}) {
  const [list, setList] = useState<{ data: TaskList | null; error?: string; loading: boolean }>({ data: null, loading: true });
  const [boards, setBoards] = useState<ProjectBoard[]>([]);
  const [query, setQuery] = useState('');
  /** 操作の欄を開いているカード（url） */
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<TaskItem | null>(null);
  const [draft, setDraft] = useState<{ title: string; body: string } | null>(null);
  const load = useCallback(() => {
    setList((prev) => ({ ...prev, loading: true, error: undefined }));
    void window.echo.tasksList()
      .then((data) => setList({ data, loading: false }))
      .catch((e) => setList((prev) => ({ ...prev, loading: false, error: ipcErrorMessage(e) })));
    void window.echo.tasksBoards().then(setBoards).catch(() => setBoards([]));
  }, []);
  useEffect(load, [load]);
  const open = (work: Promise<void>) => void work.then(onOpened).catch((e) => onError(ipcErrorMessage(e)));
  const items = (list.data?.items ?? []).filter((item) => matchTask(item, query));
  const columns = taskBoard(items);
  const gitlab = list.data?.repository.provider === 'gitlab';
  /** 書き込んで、済んだら一覧を読み直す。書けなかった理由（権限など）は見出しの下に出す */
  const write = (work: () => Promise<unknown>, done?: () => void) => {
    setBusy(true);
    setWriteError(null);
    void work()
      .then(() => { done?.(); load(); })
      .catch((e) => setWriteError(ipcErrorMessage(e)))
      .finally(() => setBusy(false));
  };
  /** 1 つずつ順に書く（担当とラベルを一度に保存するとき） */
  const act = (item: TaskItem, ...actions: TaskAction[]) => write(async () => { for (const a of actions) await window.echo.tasksAct(item.url, a); });
  const kindName = (item: TaskItem) => (item.kind === 'issue' ? 'Issue' : gitlab ? 'MR' : 'PR');
  return (
    <section className="chs-root tasks-root" aria-label={t('タスク')}>
      <header className="chs-head">
        <h1 className="chs-title">{t('タスク')}</h1>
        {list.data && <span className="tasks-repo">{list.data.repository.repo}</span>}
        <span className="chs-spacer" />
        {boards.map((b, i) => (
          <button key={`${i}:${b.url}`} type="button" data-board={b.url} title={b.url} onClick={() => open(window.echo.tasksOpenBoardUrl(b.url))}>{b.name}</button>
        ))}
        <button type="button" disabled={!list.data || busy} aria-expanded={draft !== null} onClick={() => setDraft(draft ? null : { title: '', body: '' })}>{t('Issue を作る')}</button>
        <button type="button" disabled={list.loading} onClick={load}>{list.loading ? t('読んでいます…') : t('読み直す')}</button>
      </header>
      <input type="search" className="chs-search tasks-search" aria-label={t('タスクを探す')} placeholder={t('題・番号・人・ラベル')} value={query} onChange={(e) => setQuery(e.target.value)} />
      {list.error && <p className="chs-remote-error" role="status">{t('Issue / PR を読めませんでした: {reason}', { reason: list.error })}</p>}
      {writeError && <p className="chs-remote-error" role="status">{t('書き込めませんでした: {reason}', { reason: writeError })}</p>}
      {draft && (
        <form className="tasks-new" aria-label={t('新しい Issue')}
          onKeyDown={(e) => {
            if (!isSubmitKey(e.nativeEvent)) return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat && !busy && draft.title.trim()) e.currentTarget.requestSubmit();
          }}
          onSubmit={(e) => { e.preventDefault(); write(() => window.echo.tasksCreate(draft), () => setDraft(null)); }}>
          <input aria-label={t('Issue の題')} placeholder={t('題')} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} autoFocus />
          <textarea aria-label={t('Issue の本文')} placeholder={t('本文')} rows={4} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          <span className="tasks-actions">
            <button type="submit" disabled={busy || !draft.title.trim()}>{t('作る')}</button>
            <button type="button" onClick={() => setDraft(null)}>{t('やめる')}</button>
          </span>
        </form>
      )}
      {list.data?.more && <p className="tasks-note" role="status">{t('Issue・PR / MR は更新の新しい 100 件ずつを出しています')}</p>}
      <div className="tasks-board">
        {TASK_COLUMNS.map((key) => {
          const droppable = dragging !== null && taskMoves(dragging).includes(key);
          return (
            <div key={key} className={`tasks-col ${key}${droppable ? ' drop-ok' : ''}`} data-column={key} role="region" aria-label={COLUMN_LABEL[key]()}
              onDragOver={(e) => { if (droppable) e.preventDefault(); }}
              onDrop={(e) => { e.preventDefault(); if (dragging && droppable) act(dragging, { kind: 'move', to: key }); setDragging(null); }}>
              <h2 className="tasks-colhead">{COLUMN_LABEL[key]()} <span>{columns[key].length}</span></h2>
              <ul className="tasks-cards">
                {columns[key].map((item) => (
                  <li key={item.url} className="tasks-item" draggable={!busy} onDragStart={() => setDragging(item)} onDragEnd={() => setDragging(null)}>
                    <button type="button" className="tasks-card" title={item.title} onClick={() => open(window.echo.tasksOpen(item.url))}>
                      <TaskCardBody item={item} gitlab={gitlab} />
                    </button>
                    <button type="button" className="tasks-more" aria-label={t('操作: {title}', { title: item.title })} aria-expanded={editing === item.url} onClick={() => setEditing(editing === item.url ? null : item.url)}>⋯</button>
                    {editing === item.url && <TaskEditor item={item} kind={kindName(item)} busy={busy} onAct={(...actions) => act(item, ...actions)} />}
                  </li>
                ))}
              </ul>
              {list.data && columns[key].length === 0 && <p className="tasks-empty">{t('なし')}</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** カードの下に開く操作の欄（モーダルにしない）。移す先・担当・ラベル・閉じる */
function TaskEditor({ item, kind, busy, onAct }: { item: TaskItem; kind: string; busy: boolean; onAct: (...actions: TaskAction[]) => void }) {
  const [assignees, setAssignees] = useState(item.assignees.join(', '));
  const [labels, setLabels] = useState(item.labels.join(', '));
  const save = () => {
    const a = splitNames(assignees), l = splitNames(labels);
    onAct(...[
      ...(a.join('\n') !== item.assignees.join('\n') ? [{ kind: 'assignees', names: a } as const] : []),
      ...(l.join('\n') !== item.labels.join('\n') ? [{ kind: 'labels', names: l } as const] : []),
    ]);
  };
  const changed = splitNames(assignees).join('\n') !== item.assignees.join('\n') || splitNames(labels).join('\n') !== item.labels.join('\n');
  return (
    <div className="tasks-editor" role="group" aria-label={t('{kind} の操作', { kind })}>
      <span className="tasks-actions">
        {taskMoves(item).map((to) => <button key={to} type="button" disabled={busy} onClick={() => onAct({ kind: 'move', to })}>{MOVE_LABEL[to]()}</button>)}
      </span>
      <label>{t('担当')}<input value={assignees} placeholder="alice, bob" onChange={(e) => setAssignees(e.target.value)} /></label>
      <label>{t('ラベル')}<input value={labels} placeholder="bug, ui" onChange={(e) => setLabels(e.target.value)} /></label>
      <span className="tasks-actions">
        <button type="button" disabled={busy || !changed} onClick={save}>{t('保存')}</button>
        <button type="button" className="danger" disabled={busy} onClick={() => onAct({ kind: 'close' })}>{t('{kind} を閉じる', { kind })}</button>
      </span>
    </div>
  );
}
