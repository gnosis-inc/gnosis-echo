import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { UpdateStatus } from '../../main/app/update-policy';
import './update-notice.css';
import { t } from './lib/i18n';

/**
 * タイトルバーに出す更新のお知らせ。ふだんは小さなボタンだけで、押すと中身が開く。
 *
 * 自動確認の「最新です」「確認できませんでした」は出さない（社内ネットワークで外に出られない
 * 環境だと毎回エラーが出てしまう）。メニューの「アップデートを確認…」から押したときだけ出す。
 *
 * ページ（native の view）の枠を削らないよう、本文の上には常駐しない。開いている間だけ
 * data-over-page でページを隠す（メニューと同じ。App が見ている）。
 * メニューから確認したときだけ、結果を読みたいので最初から開く。
 */
export function UpdateNotice() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  // 「あとで」で閉じた状態+版。状態か版が変わったらまた出す
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    void window.echo.updateStatus().then((s) => s && setStatus(s));
    return window.echo.onUpdateStatus((s) => {
      setStatus(s);
      setActionError(null);
      // 開くのはメニューから確認した知らせが届いた瞬間だけ。userInitiated は確認のあとも残るので、
      // 状態の値から判断すると自動確認で版が変わるたびに開いて、作業中のページが隠れる。
      // disabled は確認し直しても同じ値が来るので、値の変化でなく届いたことを見る
      if (s.userInitiated && (s.state === 'checking' || s.state === 'disabled')) {
        setDismissed(null);
        setOpen(true);
      }
    });
  }, []);

  const state = status?.state;
  // 作っている間は開かない（数分かかる）
  useEffect(() => {
    if (state === 'downloading') setOpen(false);
  }, [state]);

  // 開いている間はページが隠れるので、外を押す・Esc で閉じる
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!status) return null;
  const key = `${status.state}:${status.version ?? ''}:${status.userInitiated ? 'u' : ''}`;
  // 手元でビルドした版。配信先からではなく、ビルド元の main をこの PC でビルドして入れ替える
  const source = status.mode === 'source';
  if (dismissed === key) return null;

  const important = ['available', 'downloading', 'downloaded'].includes(status.state);
  if (!important && !status.userInitiated) return null;
  if (status.state === 'idle') return null;

  // 更新があるならボタンは残す（場所を取らないので、いつでも開き直せる）
  const close = () => {
    setOpen(false);
    if (!important) setDismissed(key);
  };
  closeRef.current = close;
  const act = (fn: () => Promise<unknown>) => () => {
    fn().catch((e: unknown) => setActionError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)));
  };

  let body: ReactNode;
  let buttons: ReactNode = null;
  switch (status.state) {
    case 'checking':
      body = t('アップデートを確認しています…');
      break;
    case 'not-available':
      body = source ? (
        <>
          {t('最新の版です（{commit}）', { commit: status.currentCommit ?? '' })}
          {status.localOnly && <span className="upd-detail">{t('main に入っていない変更を含む版です')}</span>}
        </>
      ) : (
        t('最新の版です（v{version}）', { version: status.currentVersion })
      );
      break;
    case 'disabled':
      body = t('この版は自動更新に対応していません（配信先が設定されていないビルドです）');
      break;
    case 'error':
      body = (
        <>
          {status.hasLog ? t('アップデートを作れませんでした') : t('アップデートを確認できませんでした')}
          {status.message && <span className="upd-detail">{status.message}</span>}
        </>
      );
      if (source) {
        buttons = (
          <>
            {status.hasLog && <button onClick={act(() => window.echo.openUpdateLog())}>{t('ログを開く')}</button>}
            <button className="primary" onClick={act(() => window.echo.checkForUpdate())}>
              {t('もう一度確認')}
            </button>
          </>
        );
      }
      break;
    case 'available':
      if (source) {
        body = (
          <>
            {status.behind ? t('main に新しい変更が {n} 件あります', { n: status.behind }) : t('main に新しい変更があります')}
            {t('（')}
            <b>{status.version}</b>
            {t('）')}
            {status.changes && status.changes.length > 0 && (
              <ul className="upd-changes">
                {status.changes.map((title, i) => (
                  <li key={i}>{title}</li>
                ))}
                {status.behind !== undefined && status.behind > status.changes.length && (
                  <li className="upd-more">{t('ほか {n} 件', { n: status.behind - status.changes.length })}</li>
                )}
              </ul>
            )}
            {status.localOnly && (
              <span className="upd-detail upd-warn">
                {t('今の版には main に入っていない変更が含まれています。更新すると main の内容に置き換わります')}
              </span>
            )}
            <span className="upd-detail">{t('この PC でビルドします（1〜数分）。その間もアプリは使えます。できたら再起動します')}</span>
          </>
        );
        buttons = (
          <button className="primary" onClick={act(() => window.echo.downloadUpdate())}>
            {t('更新する')}
          </button>
        );
        break;
      }
      body =
        status.mode === 'auto' ? (
          <>
            {t('新しい版')} <b>v{status.version}</b> {t('があります')}
          </>
        ) : (
          <>
            {t('新しい版')} <b>v{status.version}</b> {t('があります。ダウンロードページから入れ直してください')}
          </>
        );
      buttons = (
        <button className="primary" onClick={act(() => window.echo.downloadUpdate())}>
          {status.mode === 'auto' ? t('更新する') : t('ダウンロードページを開く')}
        </button>
      );
      break;
    case 'downloading':
      if (source) {
        body = (
          <>
            <b>{status.version}</b> {t('を作っています…')}
            {status.step && <span className="upd-detail">{status.step}</span>}
            <span className="upd-bar upd-busy">
              <i />
            </span>
          </>
        );
        buttons = <button onClick={act(() => window.echo.cancelUpdate())}>{t('中止')}</button>;
        break;
      }
      body = (
        <>
          {t('v{version} をダウンロード中… {percent}%', { version: status.version ?? '', percent: status.percent ?? 0 })}
          <span className="upd-bar">
            <i style={{ width: `${status.percent ?? 0}%` }} />
          </span>
        </>
      );
      break;
    case 'downloaded':
      if (source) {
        body = (
          <>
            <b>{status.version}</b> {t('の準備ができました。再起動すると更新されます')}
          </>
        );
        buttons = (
          <button className="primary" onClick={act(() => window.echo.installUpdate())}>
            {t('再起動して更新')}
          </button>
        );
        break;
      }
      body = (
        <>
          <b>v{status.version}</b> {t('の準備ができました。再起動すると更新されます')}
          <span className="upd-detail">{t('次にアプリを終了したときにも更新されます')}</span>
        </>
      );
      buttons = (
        <button className="primary" onClick={act(() => window.echo.installUpdate())}>
          {t('再起動して更新')}
        </button>
      );
      break;
  }

  const label =
    status.state === 'available'
      ? t('更新があります')
      : status.state === 'downloading'
        ? // 済むとそのまま再起動するので、ボタンだけでも分かるように書く
          `${t('更新中（済むと再起動）')}${!source && status.percent !== undefined ? ` ${status.percent}%` : ''}`
        : status.state === 'downloaded'
          ? t('更新の準備ができました')
          : status.state === 'error'
            ? status.hasLog
              ? t('アップデートを作れませんでした')
              : t('アップデートを確認できませんでした')
            : t('アップデート');

  return (
    <div className="upd-wrap" ref={wrapRef}>
      <button className={`upd-pill ${important ? 'on' : ''}`} aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        {label}
      </button>
      {open && (
        <div className="upd" role="status" data-over-page="">
          <div className="upd-body">
            {body}
            {actionError && <span className="upd-detail upd-ng">{actionError}</span>}
          </div>
          <div className="upd-btns">
            {buttons}
            {status.state !== 'downloading' && status.state !== 'checking' && (
              <button onClick={close}>{buttons && status.state !== 'error' ? t('あとで') : t('閉じる')}</button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
