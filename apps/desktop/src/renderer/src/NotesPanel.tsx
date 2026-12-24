import { useEffect, useState } from 'react';
import { locale, t } from './lib/i18n';

/**
 * note（AI が覚えていること）の左ドックのパネル。
 * 全エージェント共通のメモリを一覧し、確かめる・チームに共有する・消す・人が書き足す、をここでできる。
 * 未確認（AI が書いた「許可」の note）と要確認を先頭に出す。
 */

export type NoteRow = {
  id: string;
  kind: 'danger' | 'map' | 'design' | 'run';
  effect: 'restrict' | 'allow' | 'info';
  status: 'active' | 'unconfirmed' | 'stale';
  title: string;
  body: string;
  layer: 'local' | 'shared';
  source: { by: 'ai' | 'human'; from?: string };
  account?: string;
  evidence?: { screen?: string; code?: string; commit?: string };
  createdAt: string;
};

const KIND: Record<NoteRow['kind'], string> = { danger: t('危険操作'), map: t('地図'), design: t('作るときの気づき'), run: t('実行時の注意') };
const EFFECT: Record<NoteRow['effect'], string> = { restrict: t('制限'), allow: t('許可'), info: t('情報') };

export function NotesPanel({ onError }: { onError: (m: string) => void }) {
  const [notes, setNotes] = useState<NoteRow[] | null>(null);
  const [filter, setFilter] = useState<'all' | NoteRow['kind']>('all');
  const [draft, setDraft] = useState<{ kind: NoteRow['kind']; body: string } | null>(null);

  const load = async () => {
    try {
      setNotes((await window.echo.notesList()) as NoteRow[]);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    void load();
    // 仕事が裏で書き足すので、開いている間は時々読み直す
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, []);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
    }
  };

  // evidence.screen は根拠であり付け先ではない。未移行の note を隠さない。
  const globalNotes = notes ?? [];
  const rank = (n: NoteRow) => (n.status === 'unconfirmed' ? 0 : n.status === 'stale' ? 1 : n.kind === 'danger' ? 2 : 3);
  const shown = globalNotes
    .filter((n) => filter === 'all' || n.kind === filter)
    .sort((a, b) => rank(a) - rank(b) || (a.createdAt < b.createdAt ? 1 : -1));

  return (
    <div className="dock-inner notes-panel">
      <div className="notes-filter">
        {(['all', 'danger', 'design', 'run', 'map'] as const).map((k) => (
          <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
            {k === 'all' ? t('すべて {n}', { n: globalNotes.length }) : KIND[k]}
          </button>
        ))}
      </div>

      {draft ? (
        <div className="notes-draft">
          <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as NoteRow['kind'] })}>
            <option value="design">{t('作るときの気づき')}</option>
            <option value="danger">{t('危険操作')}</option>
            <option value="run">{t('実行時の注意')}</option>
          </select>
          <textarea
            autoFocus
            rows={3}
            value={draft.body}
            placeholder={t('対象サービス全体の決まり。例: テスト用データの名前は echo-test- で始める')}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          />
          <div className="notes-actions">
            <button
              className="primary"
              disabled={!draft.body.trim()}
              onClick={() =>
                void act(async () => {
                  await window.echo.notesAdd({ kind: draft.kind, body: draft.body.trim() });
                  setDraft(null);
                })
              }
            >
              {t('書く')}
            </button>
            <button onClick={() => setDraft(null)}>{t('やめる')}</button>
          </div>
        </div>
      ) : (
        <button className="notes-add" onClick={() => setDraft({ kind: 'design', body: '' })}>
          {t('＋ 自分で書き足す')}
        </button>
      )}

      <ul className="notes-list">
        {notes === null && <li className="empty">{t('読み込んでいます…')}</li>}
        {notes !== null && shown.length === 0 && (
          <li className="empty">{t('まだありません')}</li>
        )}
        {shown.map((n) => (
          <li key={n.id} className={`note ${n.status} ${n.kind}`}>
            <div className="note-tags">
              <span className={`pill note-kind ${n.kind}`}>{KIND[n.kind]}</span>
              <span className="pill">{EFFECT[n.effect]}</span>
              <span className="pill">{n.layer === 'shared' ? t('共有') : t('手元')}</span>
              {n.status === 'unconfirmed' && <span className="pill failed">{t('未確認（まだ効きません）')}</span>}
              {n.status === 'stale' && <span className="pill failed">{t('要確認')}</span>}
              {n.account && <span className="pill">{n.account}</span>}
            </div>
            <div className="note-body">{n.body}</div>
            <div className="note-meta">
              {n.source.by === 'human' ? t('人が書いた') : t('AIが書いた')} · {new Date(n.createdAt).toLocaleString(locale())}
            </div>
            <div className="notes-actions">
              {n.status !== 'active' && (
                <button className="link" onClick={() => void act(() => window.echo.notesConfirm(n.id))}>
                  {t('確かめた')}
                </button>
              )}
              {n.layer === 'local' && n.kind !== 'map' && (
                <button
                  className="link"
                  title={t('git 管理の notes/ に移します。コミットするとチームの AI も読みます')}
                  onClick={() => void act(() => window.echo.notesShare(n.id))}
                >
                  {t('チームに共有')}
                </button>
              )}
              <button className="link" onClick={() => void act(() => window.echo.notesDelete(n.id))}>
                {t('消す')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
