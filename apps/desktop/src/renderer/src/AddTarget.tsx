import { useEffect, useMemo, useState } from 'react';
import type { RepoList, RemoteRepo } from '@gnosis-echo/core';
import { ServiceConnections, type ConnectionStatus } from './ServiceConnections';
import { OriginCheck, useOriginConfirmed } from './OriginCheck';
import { t } from './lib/i18n';
import './onboarding.css';

/**
 * テスト先を足す画面（モーダルにしない。本文をこの画面に替える）。
 * - url: 「＋ 新しいテスト先」。URL を入れるだけ（フォルダはアプリのデータに main が作る）。見ていたタブの URL を最初から入れておく。
 *   Electron のアプリは URL が無いので、この PC のフォルダ（そのアプリのリポジトリ）から作る
 * - repo: 「リポジトリから取り込む」。GitHub・GitLab の接続で一覧して clone（つないでいなければ、この画面でつなぐ）、URL を貼って clone、この PC のフォルダから
 * - Issue の出す先（IssueScreen）: 同じ画面で選ぶだけ（choose。clone しない #1769）
 * - attach: 「リポジトリの紐付け」。同じ画面で選んだリポジトリに echo-test/ があればそれを開き、無ければ URL だけで始めたテスト先を移して作る（#1570 #1600）
 */

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

export function NewTargetScreen({ initialUrl, onDone, onCancel, onRepo, onPickFolder }: { initialUrl: string; onDone: () => void; onCancel: () => void; onRepo: () => void; onPickFolder: () => void }) {
  const [url, setUrl] = useState(initialUrl);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^https?:\/\/.+/.test(url.trim());
  const confirmed = useOriginConfirmed(valid ? url.trim() : '');
  const ready = valid && (confirmed === true || checked) && !busy;

  const start = () =>
    void (async () => {
      setBusy(true);
      setError(null);
      try {
        if (confirmed !== true) await window.echo.confirmOrigin(url.trim());
        await window.echo.createTarget(url.trim());
        onDone();
      } catch (e) {
        setError(message(e));
        setBusy(false);
      }
    })();

  return (
    <div className="onb-body add-target">
      <div className="onb-inner">
        <div className="onb-head">
          <h1>{t('新しいテスト先')}</h1>
        </div>
        <div className="onb-q">{t('テストするサービスの URL')}</div>
        <input
          className="add-url"
          autoFocus
          value={url}
          placeholder="https://"
          spellCheck={false}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && ready) start();
          }}
        />
        {valid && confirmed === false && <OriginCheck url={url} checked={checked} onChange={setChecked} />}
        {error && <div className="uierror">{error}</div>}
        <div className="onb-actions">
          <button className="primary" disabled={!ready} onClick={start}>
            {t('始める')}
          </button>
          <button disabled={busy} onClick={onCancel}>
            {t('やめる')}
          </button>
          <span className="onb-grow" />
          <button className="link" disabled={busy} onClick={onRepo}>
            {t('リポジトリから取り込む')}
          </button>
          <button className="link" disabled={busy} onClick={onPickFolder}>
            {t('この PC のフォルダから…')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function RepoImportScreen({
  title = t('リポジトリから取り込む'),
  initialService = 'github',
  onTake,
  onCancel,
  onPickFolder,
  choose = false,
}: {
  title?: string;
  initialService?: 'github' | 'gitlab';
  /** 選んだリポジトリ（clone の URL）を取り込む。投げたら理由をこの画面に出す */
  onTake: (cloneUrl: string) => Promise<void>;
  onCancel: () => void;
  /** 無ければ「この PC のフォルダから…」を出さない */
  onPickFolder?: () => void | Promise<void>;
  /** clone せず、リポジトリを選ぶだけ（Issue の出す先） */
  choose?: boolean;
}) {
  const [service, setService] = useState<'github' | 'gitlab'>(initialService);
  /** 接続の状態。つないでいない・一覧を読めない（期限切れなど）ときに、この画面でつなぐ行を出す */
  const [connections, setConnections] = useState<ConnectionStatus[]>([]);
  const [unread, setUnread] = useState(false);
  const [reload, setReload] = useState(0);
  const [list, setList] = useState<RepoList | null>(null);
  const [query, setQuery] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setList(null);
    setError(null);
    setUnread(false);
    void window.echo.connectionsStatus().then((v) => alive && setConnections(v as ConnectionStatus[]), () => undefined);
    void window.echo
      .listRepos(service)
      .then((l) => alive && setList(l as RepoList))
      .catch((e: unknown) => alive && (setError(message(e)), setUnread(true), setList({ service, connected: true, repos: [] })));
    return () => {
      alive = false;
    };
  }, [service, reload]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list?.repos ?? []).filter((r) => !q || `${r.host}/${r.fullName}`.toLowerCase().includes(q));
  }, [list, query]);
  // 複数のホスト（自前の GitLab がいくつか）から並べたときは、同じ名前を見分けられるようホストも出す
  const manyHosts = new Set((list?.repos ?? []).map((r) => r.host)).size > 1;

  const run = (label: string, fn: () => void | Promise<void>) =>
    void (async () => {
      setBusy(label);
      setError(null);
      try {
        await fn();
      } catch (e) {
        setError(message(e));
      }
      setBusy(null); // フォルダ選びをやめたときも戻す
    })();
  const take = (cloneUrl: string) => run(cloneUrl, () => onTake(cloneUrl));

  return (
    <div className="onb-body add-target">
      <div className="onb-inner">
        <div className="onb-head">
          <h1>{title}</h1>
        </div>
        <div className="onb-tabs" role="tablist">
          {(['github', 'gitlab'] as const).map((s) => (
            <button key={s} role="tab" aria-selected={service === s} className={service === s ? 'on' : ''} onClick={() => setService(s)}>
              {s === 'github' ? 'GitHub' : 'GitLab'}
            </button>
          ))}
        </div>
        {list === null ? (
          <div className="add-wait">{t('読み込み中…')}</div>
        ) : !list.connected || unread ? (
          <ServiceConnections
            key={service}
            only={[service]}
            flash={(_id, base) => ({ className: base })}
            list={connections}
            onChange={(next) => {
              setConnections(next);
              // つながったら、そのまま一覧を読む
              if (next.find((c) => c.service === service)?.connected) setReload((n) => n + 1);
            }}
          />
        ) : (
          <>
            <input className="add-url" value={query} placeholder={t('リポジトリを探す')} spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
            <div className="add-repos">
              {shown.map((r: RemoteRepo) => (
                <button key={r.cloneUrl} className="add-repo" disabled={busy !== null} onClick={() => take(r.cloneUrl)}>
                  <span className="add-repo-name">{r.fullName}</span>
                  {manyHosts && <span className="add-repo-host">{r.host}</span>}
                  {r.private && <span className="pill">{t('非公開')}</span>}
                  {busy === r.cloneUrl && <span className="add-wait">{choose ? t('読み込み中…') : t('取り込み中…')}</span>}
                </button>
              ))}
              {shown.length === 0 && <div className="empty">{t('見つかりません')}</div>}
            </div>
            {list.failedHosts?.length ? <div className="uierror">{t('読めなかった GitLab: {hosts}', { hosts: list.failedHosts.join(', ') })}</div> : null}
          </>
        )}
        <div className="onb-q">{t('URL から')}</div>
        <div className="add-row">
          <input className="add-url" value={url} placeholder="https://github.com/owner/repo.git" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
          <button disabled={busy !== null || !url.trim()} onClick={() => take(url.trim())}>
            {choose ? t('選ぶ') : busy === url.trim() ? t('取り込み中…') : t('取り込む')}
          </button>
        </div>
        {error && <div className="uierror">{error}</div>}
        <div className="onb-actions">
          <button disabled={busy !== null} onClick={onCancel}>
            {t('やめる')}
          </button>
          <span className="onb-grow" />
          {onPickFolder && (
            <button className="link" disabled={busy !== null} onClick={() => run('folder', onPickFolder)}>
              {t('この PC のフォルダから…')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
