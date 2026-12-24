import { useState } from 'react';
import { t } from './lib/i18n';

/**
 * 「タスクで作る」。目的と役柄だけを書いて、タスクの節 1 つのテストを足す（保存・検査は main の addTaskTest）。
 * 入力はモーダルにせず、テストの画面の中の専用の面に出す。保存できたら onCreated に id を渡す（一覧の先頭で開く）
 */
export function TaskCreateForm(p: { onCreated: (id: string) => void; onClose: () => void }) {
  const [goal, setGoal] = useState('');
  const [persona, setPersona] = useState('');
  const [start, setStart] = useState('');
  const [title, setTitle] = useState('');
  const [minutes, setMinutes] = useState('');
  const [actions, setActions] = useState('');
  const [tokens, setTokens] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await window.echo.testsAddTask({
        goal,
        persona,
        ...(start.trim() ? { start } : {}),
        ...(title.trim() ? { title } : {}),
        limits: { minutes: num(minutes), actions: num(actions), tokens: num(tokens) },
      });
      p.onCreated(r.id);
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="tp-taskform"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          p.onClose();
        }
      }}
    >
      <b>{t('タスクで作る')}</b>
      <label>
        {t('目的')}
        <textarea autoFocus value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={t('例: 新しいメンバーを 1 人招待できている')} rows={2} />
      </label>
      <label>
        {t('役柄')}
        <textarea value={persona} onChange={(e) => setPersona(e.target.value)} placeholder={t('例: 初めて使う管理者。メンバーの招待は知らない')} rows={2} />
      </label>
      <label>
        {t('始める画面')}
        <input value={start} onChange={(e) => setStart(e.target.value)} placeholder="/" />
      </label>
      <label>
        {t('題')}
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="tp-taskform-limits">
        <span>{t('上限')}</span>
        <label>
          <input type="number" min={1} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          {t('分')}
        </label>
        <label>
          <input type="number" min={1} value={actions} onChange={(e) => setActions(e.target.value)} />
          {t('手')}
        </label>
        <label>
          <input type="number" min={1} value={tokens} onChange={(e) => setTokens(e.target.value)} />
          {t('トークン')}
        </label>
      </div>
      {error && <pre className="tp-error">{error}</pre>}
      <div className="tp-taskform-acts">
        <button type="submit" className="primary" disabled={busy || !goal.trim() || !persona.trim()}>
          {t('作る')}
        </button>
        <button type="button" onClick={p.onClose}>
          {t('やめる')}
        </button>
      </div>
    </form>
  );
}
