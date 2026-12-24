import { Fragment, useEffect, useRef, useState } from 'react';
import type { MailFailure } from '../../preload/index';
import { locale, t } from './lib/i18n';
import { openSettings } from './lib/open-settings.js';
import {
  draftOf,
  inboxOf,
  INBOX_KIND,
  kindOf,
  PAID_KINDS,
  copyEchoMailAddress,
  echoMailShown,
  type EchoMailBox,
  freeKindsFor,
  providerOf,
  destinationWarnings,
  originOf,
  type InboxDraft,
  type InboxKind,
  type InboxRow,
} from './lib/inbox-form';

/**
 * 右タブ「テストの材料」の受信口（project.yaml の inboxes。expectMessage が読む）。
 * 無料（Slack。既にある Mailpit・IMAP を直すときはそれも）と有料（echo-mail・Gmail・Microsoft）を分けて選ぶ。有料はワークスペースを名前で選び、
 * 使えるか（準備中・契約）をサーバーに確かめ、接続は画面の「接続する」→ Gmail・Microsoft は外のブラウザで本人が許可する。
 * echo-mail はサーバーが配るアドレスを行に出してコピーでき、「接続する」で入れてよいサイトを確かめれば読める（#587）。
 * 取り出した値を入れてよいサイトは、接続するときにこの画面で人が確かめる（main が形と #252 を確かめ直す）。
 */

type Tried =
  | {
      ok: true;
      items: Array<{ subject: string; at: string }>;
      more: boolean;
      paid: boolean;
    }
  | { ok: false; text: string }
  | 'loading';
type Check = { ok: true } | MailFailure | 'loading';
type EchoBox = Exclude<EchoMailBox, { ok: false } | undefined> | MailFailure;
type Workspaces = { ok: true; items: Array<{ id: string; name: string; role: string }> } | MailFailure | 'loading';
type Connecting = {
  id: string;
  origin: string;
  phase: 'confirm' | 'waiting';
  error?: string;
  /** 押した時点のテスト先（初期値と注意の比べ先） */
  target: { baseUrl?: string; localBaseUrl?: string };
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(locale(), {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

/** 使えない理由を、次にできることが分かる文にする（通信の失敗を契約なしと見せない） */
export function failureText(f: MailFailure, kind?: InboxKind): string {
  switch (f.reason) {
    case 'signin':
      return t('echo にサインインしていません');
    case 'no_contract':
      return t('このワークスペースには有料メールの契約がありません');
    case 'no_credits':
      return t('クレジットが足りません');
    case 'provider_unavailable':
      return t('{kind} の連携は準備中です', {
        kind: kind ? INBOX_KIND[kind] : t('メール'),
      });
    case 'not_member':
      return t('このワークスペースに入っていません');
    case 'unreachable':
      return t('確かめられませんでした。もう一度試してください');
    case 'cancelled':
      return t('ブラウザでの許可が済みませんでした');
    case 'not_connected':
      return t('まだ接続していません');
    case 'destination':
      return f.message;
    default:
      return t('接続できませんでした');
  }
}

export function InboxesSection({ onError }: { onError: (m: string) => void }) {
  const [inboxes, setInboxes] = useState<InboxRow[] | null>(null);
  const [edit, setEdit] = useState<InboxDraft | null>(null);
  const [tried, setTried] = useState<Record<string, Tried>>({});
  /** 有料の受信口が使えるか（ワークスペース:provider → 照合の結果）。開いたときと直したときだけ確かめる */
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const [workspaces, setWorkspaces] = useState<Workspaces | null>(null);
  const [connecting, setConnecting] = useState<Connecting | null>(null);
  /** echo-mail の受信箱（ワークスペース → アドレス・今月の量、または使えないわけ） */
  const [echoBoxes, setEchoBoxes] = useState<Record<string, EchoBox>>({});
  const [copied, setCopied] = useState<string | null>(null);
  /** 「やめる」を押した受信口（自分でやめたときは失敗として出さない） */
  const stopped = useRef<string | null>(null);

  const load = async () => {
    try {
      setInboxes((await window.echo.inboxesList()) as InboxRow[]);
    } catch (e) {
      onError(errText(e));
    }
  };
  useEffect(() => {
    void load();
    const off = window.echo.onFilesChanged(() => void load());
    const timer = setInterval(() => void load(), 5000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);

  const checkKey = (workspace: string, kind: InboxKind) => `${workspace}:${providerOf(kind)}`;
  const check = (workspace: string, kind: InboxKind, again = false) => {
    const provider = providerOf(kind);
    const key = checkKey(workspace, kind);
    if (!provider || !workspace || (!again && checks[key])) return;
    setChecks((c) => ({ ...c, [key]: 'loading' }));
    void window.echo.mailCheck(workspace, provider).then(
      (r) => setChecks((c) => ({ ...c, [key]: r })),
      (e) =>
        setChecks((c) => ({
          ...c,
          [key]: { ok: false, reason: 'invalid', message: errText(e) },
        })),
    );
  };
  const loadEcho = (workspace: string, again = false) => {
    if (!workspace || (!again && echoBoxes[workspace])) return;
    setEchoBoxes((c) => ({ ...c, [workspace]: 'loading' }));
    void window.echo.echoMailInbox(workspace).then(
      (r) => setEchoBoxes((c) => ({ ...c, [workspace]: r })),
      (e) => setEchoBoxes((c) => ({ ...c, [workspace]: { ok: false, reason: 'invalid', message: errText(e) } })),
    );
  };
  // 有料の行は、開いたときに 1 回だけ使えるかを確かめる（5 秒ごとの読み直しでは確かめない）
  useEffect(() => {
    for (const b of inboxes ?? []) {
      if (b.workspace && providerOf(kindOf(b))) check(b.workspace, kindOf(b));
      if (b.workspace && b.kind === 'echo-mail') loadEcho(b.workspace);
    }
  }, [inboxes?.map((b) => `${b.workspace}:${kindOf(b)}`).join(',')]);

  const loadWorkspaces = () => {
    setWorkspaces('loading');
    void window.echo.mailWorkspaces().then(setWorkspaces, (e) => setWorkspaces({ ok: false, reason: 'invalid', message: errText(e) }));
  };
  const paidDraft = edit && PAID_KINDS.includes(edit.kind);
  // ワークスペースの名前は、有料の行か入力があるときだけ読む
  const anyPaid = Boolean(paidDraft || inboxes?.some((b) => PAID_KINDS.includes(kindOf(b))));
  useEffect(() => {
    if (anyPaid && workspaces === null) loadWorkspaces();
  }, [anyPaid]);
  // ワークスペースが 1 つだけなら選んでおく
  useEffect(() => {
    if (edit && paidDraft && !edit.workspace && workspaces !== null && workspaces !== 'loading' && workspaces.ok && workspaces.items.length === 1)
      setEdit({ ...edit, workspace: workspaces.items[0].id });
  }, [workspaces, paidDraft]);
  useEffect(() => {
    if (edit && paidDraft && edit.workspace) {
      if (edit.kind === 'echo-mail') loadEcho(edit.workspace);
      else check(edit.workspace, edit.kind);
    }
  }, [edit?.workspace, edit?.kind]);

  const save = () => {
    const d = edit;
    if (!d) return;
    void (async () => {
      try {
        await window.echo.inboxesSave(inboxOf(d), d.was);
        setEdit(null);
      } catch (e) {
        onError(errText(e));
      }
      await load();
    })();
  };
  const tryInbox = async (b: InboxRow) => {
    setTried((p) => ({ ...p, [b.id]: 'loading' }));
    let next: Tried;
    try {
      const got = await window.echo.inboxesTry(b.id);
      next = got.ok
        ? {
            ok: true,
            items: got.items,
            more: got.more,
            paid: PAID_KINDS.includes(kindOf(b)),
          }
        : { ok: false, text: failureText(got, kindOf(b)) };
    } catch (e) {
      next = { ok: false, text: errText(e) };
    }
    setTried((p) => ({ ...p, [b.id]: next }));
  };
  // 初期値は手元の上書き（localBaseUrl）を先に、無ければ project.yaml のテスト先。押した時点の設定を読む
  const startConnect = async (b: InboxRow) => {
    const c = ((await window.echo.getConfig().catch(() => null)) ?? {}) as { baseUrl?: string; localBaseUrl?: string | null };
    const target = { baseUrl: c.baseUrl || undefined, localBaseUrl: c.localBaseUrl || undefined };
    setConnecting({ id: b.id, origin: originOf(target.localBaseUrl ?? target.baseUrl), phase: 'confirm', target });
  };
  const connect = async (c: Connecting) => {
    setConnecting({ ...c, phase: 'waiting', error: undefined });
    stopped.current = null;
    try {
      const r = await window.echo.inboxesConnect(c.id, c.origin);
      if (r.ok || (r.reason === 'cancelled' && stopped.current === c.id)) setConnecting(null);
      else
        setConnecting({
          ...c,
          phase: 'confirm',
          error: failureText(r, kindOf(inboxes?.find((b) => b.id === c.id) ?? { id: '', kind: 'gmail' })),
        });
    } catch (e) {
      setConnecting({ ...c, phase: 'confirm', error: errText(e) });
    }
    setTried((p) => {
      const { [c.id]: _gone, ...rest } = p;
      return rest;
    });
    await load();
  };
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      onError(errText(e));
    }
    await load();
  };

  const field = (key: 'id' | 'url' | 'host' | 'port' | 'user' | 'passwordFrom' | 'channel' | 'tokenFrom' | 'label', placeholder: string) =>
    edit && (
      <input
        className="file-rename mono"
        placeholder={placeholder}
        value={edit[key]}
        onChange={(e) => setEdit({ ...edit, [key]: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) save();
          if (e.key === 'Escape') setEdit(null);
        }}
      />
    );
  const availability = (workspace: string, kind: InboxKind) => {
    const c = kind === 'echo-mail' ? echoBoxes[workspace] : checks[checkKey(workspace, kind)];
    if (!c || c === 'loading' || c.ok) return null;
    return (
      <span className="inbox-state">
        <span className="pill failed">{failureText(c, kind)}</span>
        {(c.reason === 'unreachable' || c.reason === 'signin') && (
          <button className="link" onClick={() => void Promise.resolve(c.reason === 'signin' ? window.echo.signIn() : undefined).finally(() => (kind === 'echo-mail' ? loadEcho(workspace, true) : check(workspace, kind, true)))}>
            {c.reason === 'signin' ? t('サインインする') : t('もう一度')}
          </button>
        )}
        {(c.reason === 'no_contract' || c.reason === 'no_credits') && (
          <button className="link" onClick={() => openSettings('plan', c.reason === 'no_credits' ? 'plan.credits' : 'plan.current', workspace)}>
            {t('プランを変える')}
          </button>
        )}
      </span>
    );
  };
  const workspacePicker = () => {
    if (!edit) return null;
    if (workspaces === null || workspaces === 'loading') return <span className="file-meta">{t('読んでいます…')}</span>;
    if (!workspaces.ok)
      return (
        <span className="inbox-state">
          <span className="file-meta">{failureText(workspaces)}</span>
          <button className="link" onClick={() => void Promise.resolve(workspaces.reason === 'signin' ? window.echo.signIn() : undefined).then(loadWorkspaces, loadWorkspaces)}>
            {workspaces.reason === 'signin' ? t('サインインする') : t('もう一度')}
          </button>
        </span>
      );
    if (workspaces.items.length === 0) return <span className="file-meta">{t('入っているワークスペースがありません')}</span>;
    const known = workspaces.items.some((w) => w.id === edit.workspace);
    return (
      <select value={edit.workspace} onChange={(e) => setEdit({ ...edit, workspace: e.target.value })}>
        <option value="" disabled>
          {t('ワークスペース')}
        </option>
        {!known && edit.workspace && <option value={edit.workspace}>{edit.workspace}</option>}
        {workspaces.items.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
    );
  };
  const form = () =>
    edit && (
      <li className="file inbox-form">
        <div className="file-top">
          {field('id', t('名前（dev-mail など）'))}
          <select value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value as InboxKind })}>
            {[
              [t('無料'), freeKindsFor(edit)],
              [t('有料'), PAID_KINDS],
            ].map(([label, kinds]) => (
              <optgroup key={label as string} label={label as string}>
                {(kinds as InboxKind[]).map((k) => (
                  <option key={k} value={k}>
                    {INBOX_KIND[k]}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        {edit.kind === 'mailpit' && <div className="file-top">{field('url', 'http://localhost:8025')}</div>}
        {edit.kind === 'imap' && (
          <>
            <div className="file-top">
              {field('host', 'mail.example.com')}
              {field('port', '993')}
            </div>
            <div className="file-top">
              {field('user', 'qa@example.com')}
              {field('passwordFrom', t('パスワードのシークレット名'))}
            </div>
          </>
        )}
        {paidDraft && (
          <>
            <div className="file-top">{workspacePicker()}</div>
            {edit.workspace && availability(edit.workspace, edit.kind)}
            {edit.kind !== 'echo-mail' && (
              <div className="file-top">
                {field('user', edit.kind === 'gmail' ? 'qa@gmail.com' : 'qa@example.onmicrosoft.com')}
                {edit.kind === 'gmail' && field('label', 'INBOX')}
              </div>
            )}
          </>
        )}
        {edit.kind === 'slack' && (
          <div className="file-top">
            {field('channel', 'C0123456789')}
            {field('tokenFrom', t('トークンのシークレット名'))}
          </div>
        )}
        <div className="file-actions">
          <button className="link" disabled={!edit.id.trim() || Boolean(paidDraft && !edit.workspace)} onClick={save}>
            {edit.was ? t('直す') : t('足す')}
          </button>
          <button className="link" onClick={() => setEdit(null)}>
            {t('やめる')}
          </button>
        </div>
      </li>
    );

  const connectRow = (b: InboxRow, c: Connecting) => {
    const warnings = destinationWarnings(c.origin, c.target);
    if (c.phase === 'waiting')
      return (
        <div className="inbox-connect">
          <span className="file-meta">{t('ブラウザで許可を待っています')}</span>
          <div className="file-actions">
            <button
              className="link"
              onClick={() => {
                stopped.current = b.id;
                void window.echo.inboxesConnectCancel(b.id);
              }}
            >
              {t('やめる')}
            </button>
          </div>
        </div>
      );
    return (
      <div className="inbox-connect">
        <label className="file-meta">{t('取り出した値を入れてよいサイト')}</label>
        <input
          className="file-rename mono"
          autoFocus
          placeholder="https://app.example.com"
          value={c.origin}
          onChange={(e) => setConnecting({ ...c, origin: e.target.value, error: undefined })}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setConnecting(null);
          }}
        />
        {warnings.map((w) => (
          <span key={w} className="pill failed">
            {w === 'differs' ? t('手元のテスト先と違います') : w === 'shared' ? t('project.yaml のテスト先') : t('暗号化されていない通信です')}
          </span>
        ))}
        {c.error && <div className="file-uses">{c.error}</div>}
        <div className="file-actions">
          <button className="link" disabled={!c.origin.trim()} onClick={() => void connect(c)}>
            {b.kind === 'echo-mail' ? t('許可する') : t('ブラウザで許可する')}
          </button>
          <button className="link" onClick={() => setConnecting(null)}>
            {t('やめる')}
          </button>
        </div>
      </div>
    );
  };
  const triedView = (id: string) => {
    const r = tried[id];
    if (r === undefined) return null;
    if (r === 'loading') return <div className="file-uses">{t('読んでいます…')}</div>;
    if (!r.ok) return <div className="file-uses">{r.text}</div>;
    if (r.items.length === 0) return <div className="file-uses">{t('接続できました。この 1 日に届いたものはありません')}</div>;
    // 有料のメールは件名も伏せてあるので、届いた数と時刻だけ
    if (r.paid)
      return (
        <div className="file-uses">
          {t('接続できました。この 1 日に {n} 件届いています', {
            n: r.more ? `${r.items.length}+` : String(r.items.length),
          })}
        </div>
      );
    return (
      <div className="file-uses">
        {r.items.map((m, i) => (
          <div key={i}>
            {when(m.at)} {m.subject}
          </div>
        ))}
      </div>
    );
  };
  const row = (b: InboxRow) => {
    const kind = kindOf(b);
    const paid = PAID_KINDS.includes(kind);
    const c = kind === 'echo-mail' ? echoBoxes[b.workspace ?? ''] : checks[b.workspace ? checkKey(b.workspace, kind) : ''];
    const box = echoMailShown(kind, kind === 'echo-mail' ? echoBoxes[b.workspace ?? ''] : undefined);
    const usable = !paid || (c !== undefined && c !== 'loading' && c.ok);
    const status = b.connection?.status ?? 'none';
    const wsName = workspaces && workspaces !== 'loading' && workspaces.ok ? workspaces.items.find((w) => w.id === b.workspace)?.name : undefined;
    return (
      <li key={b.id} className={`file ${b.secret && !b.secret.source ? 'missing' : ''}`}>
        <div className="file-top">
          <span className="file-name mono">{b.id}</span>
          <span className="file-meta">{INBOX_KIND[kind]}</span>
          {b.secret && !b.secret.source && <span className="pill failed">{t('{name} 未登録', { name: b.secret.name })}</span>}
          {paid && status === 'connected' && <span className="pill passed">{t('接続済み')}</span>}
          {paid && status === 'stale' && <span className="pill failed">{t('つなぎ直しが要ります')}</span>}
        </div>
        <div className="file-uses mono">{paid ? [b.user, wsName ?? b.workspace].filter(Boolean).join(' · ') : summary(b)}</div>
        {paid && b.workspace && availability(b.workspace, kind)}
        {box && (
          <div className="file-top">
            <span className="mono" data-echo-mail-address style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {box.address}
            </span>
            <button
              className="link"
              onClick={() => {
                void copyEchoMailAddress(box, navigator.clipboard).then((ok) => {
                  if (!ok) return;
                  setCopied(b.id);
                  setTimeout(() => setCopied((x) => (x === b.id ? null : x)), 1500);
                });
              }}
            >
              {copied === b.id ? t('コピーしました') : t('コピー')}
            </button>
            <span className="file-meta">
              {t('今月 {n} 通', { n: String(box.messages) })}
              {box.dropped > 0 && ` · ${t('上限で捨てた {n} 通', { n: String(box.dropped) })}`}
            </span>
          </div>
        )}
        {paid && status === 'connected' && b.connection!.origins.length > 0 && (
          <div className="file-uses">
            {t('入れてよいサイト')} <span className="mono">{b.connection!.origins.join(t('、'))}</span>
          </div>
        )}
        {triedView(b.id)}
        {connecting?.id === b.id ? (
          connectRow(b, connecting)
        ) : (
          <div className="file-actions">
            {paid && status !== 'connected' && usable && (
              <button className="link" onClick={() => void startConnect(b)}>
                {status === 'stale' ? t('つなぎ直す') : t('接続する')}
              </button>
            )}
            {(!paid || status === 'connected') && (
              <button className="link" onClick={() => void tryInbox(b)}>
                {t('試す')}
              </button>
            )}
            {paid && status === 'connected' && (
              <button className="link" onClick={() => void act(() => window.echo.inboxesDisconnect(b.id))}>
                {t('接続を解除')}
              </button>
            )}
            <button className="link" onClick={() => setEdit(draftOf(b))}>
              {t('直す')}
            </button>
            <button className="link" onClick={() => void act(() => window.echo.inboxesRemove(b.id))}>
              {t('消す')}
            </button>
          </div>
        )}
      </li>
    );
  };

  return (
    <section className="files-sec" data-inboxes>
      <div className="dock-head">
        <h3 className="files-h">{t('受信口')}</h3>
        <span className="sp" />
        <button className="link" onClick={() => setEdit(draftOf())}>
          {t('＋ 追加')}
        </button>
      </div>
      <ul className="files-list">
        {edit && !edit.was && form()}
        {inboxes !== null && inboxes.length === 0 && !edit && <li className="empty">{t('まだありません')}</li>}
        {inboxes?.map((b) => (edit?.was === b.id ? <Fragment key={b.id}>{form()}</Fragment> : row(b)))}
      </ul>
    </section>
  );
}

const summary = (b: InboxRow) => (b.kind === 'mailpit' ? b.url : b.kind === 'imap' ? `${b.user}@${b.host}${b.port ? `:${b.port}` : ''}` : b.channel) ?? '';

function errText(e: unknown): string {
  return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
}
