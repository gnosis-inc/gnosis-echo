import { useEffect, useState } from 'react';
import { ipcErrorMessage } from './lib/attachments.js';
import { t, tc } from './lib/i18n.js';

/**
 * GitHub・GitLab・Notion・Google Drive の接続の行（private な中身を読む・Issue や PR を書くための認証）。
 * 設定の「GitHub・GitLab」と「Notion・Google Drive」・初回起動・リポジトリを選ぶ画面が、要るサービスだけを出す。行の形は「AI の接続」（AiConnections）と同じ。トークンの欄は押したときだけ開く。
 * GitHub と Google Drive は、使える版なら既定のブラウザでログインできる（GitHub は出たコードを GitHub の画面に入れる）。
 */

type Service = 'github' | 'gitlab' | 'notion' | 'gdrive';
/** 接続の状態（main の connections:status と同形。トークンの値は来ない）。 */
export type ConnectionStatus = {
  service: Service;
  google?: { available: boolean; signedIn: boolean; email?: string; serviceAccount: boolean };
  github?: { available: boolean; signedIn: boolean };
  connected: boolean;
  via: 'keychain' | 'gh-cli' | 'glab-cli' | 'env' | null;
  broken?: boolean;
  /** この PC の gh・glab でログイン済みだが、まだ使うと選んでいない */
  cliLogin?: 'gh' | 'glab';
  hint: string;
};

const LABEL: Record<Service, string> = { github: 'GitHub', gitlab: 'GitLab', notion: 'Notion', gdrive: 'Google Drive' };
/** 形は simple-icons（CC0）。商標はそれぞれの持ち主のもの（NOTICE） */
const LOGO: Record<Service, string> = {
  github: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
  gitlab: 'm23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z',
  notion: 'M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z',
  gdrive: 'M12.01 1.485c-2.082 0-3.754.02-3.743.047.01.02 1.708 3.001 3.774 6.62l3.76 6.574h3.76c2.081 0 3.753-.02 3.742-.047-.005-.02-1.708-3.001-3.775-6.62l-3.76-6.574zm-4.76 1.73a789.828 789.861 0 0 0-3.63 6.319L0 15.868l1.89 3.298 1.885 3.297 3.62-6.335 3.618-6.33-1.88-3.287C8.1 4.704 7.255 3.22 7.25 3.214zm2.259 12.653-.203.348c-.114.198-.96 1.672-1.88 3.287a423.93 423.948 0 0 1-1.698 2.97c-.01.026 3.24.042 7.222.042h7.244l1.796-3.157c.992-1.734 1.85-3.23 1.906-3.323l.104-.167h-7.249z',
};
const COLOR: Partial<Record<Service, string>> = { gitlab: '#FC6D26', gdrive: '#4285F4' };

export function ServiceConnections({
  flash,
  list,
  onChange,
  only,
  onRepos,
}: {
  flash: (id: string, base: string) => Record<string, string>;
  list: ConnectionStatus[];
  onChange: (list: ConnectionStatus[]) => void;
  /** 出すサービス */
  only: readonly Service[];
  /** つないだ GitHub・GitLab のリポジトリの一覧を開く */
  onRepos?: (service: 'github' | 'gitlab') => void;
}) {
  /** 開いているトークンの欄と、入力中の値（保存・閉じるで消す） */
  const [form, setForm] = useState<{ service: Service; value: string } | null>(null);
  const [busy, setBusy] = useState<{ service: Service; what: 'signin' | 'test' | 'other' } | null>(null);
  const [results, setResults] = useState<Partial<Record<Service, { ok: boolean; text: string }>>>({});
  const [confirmDelete, setConfirmDelete] = useState<Service | null>(null);
  /** GitHub の画面に入れるコード（ログインを待っている間だけ） */
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const off = window.echo.onGithubCode((c) => {
      setCode(c);
      setCopied(false);
    });
    return () => {
      off();
      // コードもキャンセルも見えなくなるので、画面を離れたら待つのをやめる（あとから届いたトークンで上書きしない）
      void window.echo.githubSignInCancel();
    };
  }, []);

  const run = (service: Service, what: 'signin' | 'test' | 'other', fn: () => Promise<string>) =>
    void (async () => {
      setBusy({ service, what });
      setResults((r) => ({ ...r, [service]: undefined }));
      let result: { ok: boolean; text: string };
      try {
        result = { ok: true, text: await fn() };
      } catch (e) {
        result = { ok: false, text: ipcErrorMessage(e) };
        // 失敗でも状態は変わりうる（期限切れでログインが消えた・片側だけログアウトした）
        await window.echo.connectionsStatus().then((v) => onChange(v as ConnectionStatus[]), () => undefined);
      }
      setResults((r) => ({ ...r, [service]: result }));
      setBusy(null);
      setCode(null);
    })();

  const signIn = (service: Service) =>
    run(service, 'signin', async () => {
      onChange((await (service === 'github' ? window.echo.githubSignIn() : window.echo.googleSignIn())) as ConnectionStatus[]);
      return '';
    });
  const useCli = (service: 'github' | 'gitlab', on: boolean) =>
    run(service, 'other', async () => {
      onChange((await window.echo.useCliLogin(service, on)) as ConnectionStatus[]);
      return '';
    });
  const signOut = (service: Service) =>
    run(service, 'other', async () => {
      if (service === 'gdrive') {
        onChange((await window.echo.googleSignOut()) as ConnectionStatus[]);
        return '';
      }
      const next = (await window.echo.removeConnection(service)) as ConnectionStatus[];
      onChange(next);
      const done = t('ログアウトしました。GitHub 側の許可は、GitHub の Settings → Applications で外せます');
      // 保存したものを消すと、gh CLI のログインに戻ることがある
      return next.find((c) => c.service === service)?.via === 'gh-cli' ? `${done}\n${t('gh CLI のログインで引き続き接続しています')}` : done;
    });

  const state = (c: ConnectionStatus) => {
    if (c.broken) return c.hint;
    if (!c.connected) return t('未接続');
    if (c.github?.signedIn || (c.google?.signedIn && !c.google.serviceAccount)) return t('ログイン済み');
    return c.via === 'gh-cli' ? 'gh CLI' : c.via === 'glab-cli' ? 'glab CLI' : c.via === 'env' ? t('環境変数') : t('キーチェーン');
  };

  return (
    <section>
      <ul className="set-list ai-conn-list">
        {list.filter((c) => only.includes(c.service)).map((c) => {
          const s = c.service;
          const oauth = s === 'github' ? c.github : s === 'gdrive' ? c.google : undefined;
          const waiting = busy?.service === s && busy.what === 'signin';
          // ログインで入れたものは「ログアウト」で消す。削除は貼り付けたトークン・鍵だけ
          const deletable = c.broken || (c.via === 'keychain' && !c.github?.signedIn && (!c.google || c.google.serviceAccount));
          return (
            <li key={s} {...flash(`connections.${s}`, 'ai-conn')}>
              <div className="set-row">
                <svg width={18} height={18} viewBox="0 0 24 24" className="ai-logo" aria-hidden focusable={false}>
                  <path d={LOGO[s]} fill={COLOR[s] ?? 'currentColor'} />
                </svg>
                <span className="set-name ai-conn-name">{LABEL[s]}</span>
                <span className={`pill ${c.connected ? 'passed' : ''}`}>{state(c)}</span>
                <span className="set-v ai-conn-meta">{c.google?.email ?? ''}</span>
                <span className="ai-conn-actions">
                  {(s === 'github' || s === 'gitlab') && !waiting && (c.cliLogin || c.via === 'gh-cli' || c.via === 'glab-cli') && (
                    <button disabled={busy !== null} onClick={() => useCli(s, c.cliLogin !== undefined)}>
                      {c.cliLogin ? t('{cli} のログインを使う', { cli: c.cliLogin }) : t('使うのをやめる')}
                    </button>
                  )}
                  {waiting ? (
                    <button onClick={() => void (s === 'github' ? window.echo.githubSignInCancel() : window.echo.googleSignInCancel())}>{t('キャンセル')}</button>
                  ) : oauth?.signedIn ? (
                    <button disabled={busy !== null} onClick={() => signOut(s)}>
                      {t('ログアウト')}
                    </button>
                  ) : oauth?.available ? (
                    <button disabled={busy !== null} onClick={() => signIn(s)}>
                      {s === 'github' ? t('GitHub でログイン') : t('Google でログイン')}
                    </button>
                  ) : null}
                  {c.connected && onRepos && (s === 'github' || s === 'gitlab') && (
                    <button disabled={busy !== null} onClick={() => onRepos(s)}>
                      {t('リポジトリを選ぶ')}
                    </button>
                  )}
                  {c.connected && (
                    <button disabled={busy !== null} onClick={() => run(s, 'test', async () => String(await window.echo.testConnection(s)))}>
                      {busy?.service === s && busy.what === 'test' ? t('試しています…') : t('試す')}
                    </button>
                  )}
                  <button aria-expanded={form?.service === s} onClick={() => setForm(form?.service === s ? null : { service: s, value: '' })}>
                    {s === 'gdrive' ? t('サービスアカウント') : tc('button', 'トークン')}
                  </button>
                  {deletable && (
                    <button
                      className={confirmDelete === s ? 'danger' : ''}
                      disabled={busy !== null}
                      onClick={() => {
                        if (confirmDelete !== s) return setConfirmDelete(s);
                        setConfirmDelete(null);
                        run(s, 'other', async () => {
                          onChange((await window.echo.removeConnection(s)) as ConnectionStatus[]);
                          return '';
                        });
                      }}
                      onBlur={() => setConfirmDelete((x) => (x === s ? null : x))}
                    >
                      {confirmDelete === s ? t('もう一度押すと削除') : t('削除')}
                    </button>
                  )}
                </span>
              </div>
              {waiting && s === 'github' && code && (
                <div className="conn-code" role="status">
                  <span>{t('GitHub の画面に入れるコード')}</span>
                  <b>{code}</b>
                  <button onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true))}>{copied ? t('コピーしました') : t('コピー')}</button>
                </div>
              )}
              {form?.service === s && (
                <form
                  className="conn-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const value = form.value.trim();
                    if (!value || busy) return;
                    run(s, 'other', async () => {
                      onChange((await window.echo.setConnection(s, value)) as ConnectionStatus[]);
                      setForm(null);
                      return t('保存しました。「試す」で確認できます');
                    });
                  }}
                >
                  <input
                    className="set-input"
                    type="password"
                    autoComplete="new-password"
                    autoFocus
                    value={form.value}
                    onChange={(e) => setForm({ service: s, value: e.target.value })}
                    aria-label={s === 'gdrive' ? t('サービスアカウント') : tc('button', 'トークン')}
                    placeholder={
                      s === 'gdrive' ? t('サービスアカウントの JSON キーを貼り付け') : s === 'notion' ? t('Integration トークン（ntn_… / secret_…）') : 'Personal Access Token'
                    }
                    spellCheck={false}
                  />
                  <button type="submit" disabled={!form.value.trim() || busy !== null}>
                    {t('保存')}
                  </button>
                </form>
              )}
              {results[s]?.text && <div className={`conn-result ${results[s]!.ok ? '' : 'ng'}`}>{results[s]!.text}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
