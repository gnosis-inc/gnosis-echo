import { useEffect, useState } from 'react';
import { t } from './lib/i18n.js';

/**
 * コードの入力待ちの帯で「メールのコードを任せる」を押したときに、帯の中身と入れ替える（#845）。
 * どのサイトの・どのログイン ID のコードを・どの受信口から読むかを並べて見せ、人が選んで「ログインを試す」を押したときだけ結びつける。
 * 受信口が無ければ右タブ「テストの材料」の受信口の追加へ。足したら選べる（開いている間は読み直す）
 */

export type MailCodeChoices = { host: string; user: string; inboxes: Array<{ id: string; kind: string; ok: boolean }> };

export type MailCodeActions = {
  choices: () => Promise<MailCodeChoices | null>;
  onTry: (inbox: string) => Promise<void>;
  onAddInbox: () => void;
};

const KIND: Record<string, string> = { 'echo-mail': 'echo-mail', mailpit: 'Mailpit', imap: 'IMAP', gmail: 'Gmail', microsoft: 'Microsoft' };

export function MailCodeChooser({ actions, onBack }: { actions: MailCodeActions; onBack: () => void }) {
  const [list, setList] = useState<MailCodeChoices | null>(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      void actions.choices().then((c) => {
        if (!alive) return;
        setList(c);
        // 足した受信口（使えるものが 1 つ増えた）を選んだ状態にする
        setPick((p) => (c?.inboxes.some((b) => b.id === p && b.ok) ? p : (c?.inboxes.find((b) => b.ok)?.id ?? '')));
      });
    load();
    // 右タブで受信口を足して戻ってきたら選べるように、開いている間は読み直す
    const timer = setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // actions は描くたびに作り直されるので、開いたときと開いている間だけ読む
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 読み込むまで・選べなくなったときも帯は残し、戻れるようにする（押して何も出ないことが無いように）
  if (!list)
    return (
      <div className="bf-wait bf-wait-mail" role="group" aria-label={t('メールのコードを任せる')}>
        <span className="sp" />
        <button type="button" onClick={onBack}>
          {t('戻る')}
        </button>
      </div>
    );
  return (
    <div className="bf-wait bf-wait-mail" role="group" aria-label={t('メールのコードを任せる')}>
      <span className="bf-mail-who" title={`${list.user} · ${list.host}`}>
        {t('{host} の {user} のコード ←', { host: list.host, user: list.user })}
      </span>
      {list.inboxes.length > 0 ? (
        <select aria-label={t('受信口を選ぶ')} value={pick} disabled={busy} onChange={(e) => setPick(e.target.value)}>
          {list.inboxes.map((b) => (
            <option key={b.id} value={b.id} disabled={!b.ok}>
              {b.ok ? `${b.id} · ${KIND[b.kind] ?? b.kind}` : t('{id} · つなぎ直しが要る', { id: b.id })}
            </option>
          ))}
        </select>
      ) : (
        <span>{t('受信口がありません')}</span>
      )}
      <span className="sp" />
      {list.inboxes.some((b) => b.ok) ? (
        <button
          type="button"
          className="primary"
          disabled={busy || !pick}
          onClick={() => {
            setBusy(true);
            void actions.onTry(pick).finally(() => setBusy(false));
          }}
        >
          {t('ログインを試す')}
        </button>
      ) : (
        <button type="button" onClick={actions.onAddInbox}>
          {t('受信口を足す')}
        </button>
      )}
      <button type="button" disabled={busy} onClick={onBack}>
        {t('戻る')}
      </button>
    </div>
  );
}
