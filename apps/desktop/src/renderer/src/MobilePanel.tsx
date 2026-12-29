import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { t } from './lib/i18n.js';
import type { MobileStatus } from '../../preload/index.ts';

/**
 * 設定（アプリ）の「スマホ」（#1439）: スマホ版 echo とつなぐ。QR を出してスマホで読む → 来たスマホの名前を見て認める →
 * 認証アプリの鍵がスマホに届く。外すとスマホからは何も読めなくなる。仕組みは main/app/mobile-link.ts
 */

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

export function MobilePanel({ flash }: { flash: (id: string, base: string) => Record<string, string> }) {
  const [status, setStatus] = useState<MobileStatus | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (f: () => Promise<MobileStatus>) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await f());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void act(() => window.echo.mobileStatus());
    return window.echo.onMobileChanged(setStatus);
  }, []);

  const link = status?.state === 'pending' ? (status.link ?? null) : null;
  useEffect(() => {
    if (!link) return setQr(null);
    let live = true;
    void QRCode.toDataURL(link, { errorCorrectionLevel: 'M', margin: 1, width: 240 }).then((d) => live && setQr(d), () => live && setQr(null));
    return () => {
      live = false;
    };
  }, [link]);

  if (!status) return null;
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <section>
      <div className="set-rows">
        {status.state === 'none' && (
          <div {...flash('mobile.link', 'set-row')}>
            <span className="set-k">{t('スマホとつなぐ')}</span>
            <button className="primary" disabled={busy} onClick={() => void act(() => window.echo.mobileStart())}>
              {t('QR を出す')}
            </button>
          </div>
        )}
        {status.state === 'pending' && (
          <>
            <div {...flash('mobile.link', 'set-row')}>
              <span className="set-k">{t('スマホ版 echo で読む')}</span>
              <span className="set-v">{qr && <img src={qr} width={240} height={240} alt={t('スマホで読む QR')} />}</span>
            </div>
            <div className="set-row">
              <span className="set-v">{status.expiresAt ? t('{time} まで有効', { time: time(status.expiresAt) }) : ''}</span>
              <button className="link" disabled={busy} onClick={() => void act(() => window.echo.mobileRemove())}>
                {t('やめる')}
              </button>
            </div>
          </>
        )}
        {status.state === 'found' && (
          <div className="set-row">
            <span className="set-k">{t('「{name}」がつなごうとしています', { name: status.phone?.name || t('名前のないスマホ') })}</span>
            <span className="ref-actions">
              <button className="primary" disabled={busy} onClick={() => void act(() => window.echo.mobileConfirm())}>
                {t('このスマホを認める')}
              </button>
              <button className="link" disabled={busy} onClick={() => void act(() => window.echo.mobileRemove())}>
                {t('断る')}
              </button>
            </span>
          </div>
        )}
        {status.state === 'linked' && (
          <>
            <div className="set-row">
              <span className="set-k">{status.phone?.name || t('名前のないスマホ')}</span>
              {status.waiting && <span className="set-v">{t('スマホが受け取るのを待っています')}</span>}
              <button className="link" disabled={busy} onClick={() => void act(() => window.echo.mobileRemove())}>
                {t('外す')}
              </button>
            </div>
            <label {...flash('mobile.totp', 'set-row')}>
              <span className="set-k">{t('認証アプリの鍵をスマホへ送る')}</span>
              <span className="set-v">{status.totp && status.totpCount !== undefined ? t('{n} 件', { n: status.totpCount }) : ''}</span>
              <input
                type="checkbox"
                aria-label={t('認証アプリの鍵をスマホへ送る')}
                checked={status.totp}
                disabled={busy}
                onChange={(e) => void act(() => window.echo.mobileSetTotp(e.currentTarget.checked))}
              />
            </label>
            {status.approver && (
              <label {...flash('mobile.approve', 'set-row')}>
                <span className="set-k">{t('CI の承認をスマホで受ける')}</span>
                {status.approverChanged && <span className="set-v">{t('スマホの鍵が替わりました')}</span>}
                <input
                  type="checkbox"
                  aria-label={t('CI の承認をスマホで受ける')}
                  checked={status.approve === true}
                  disabled={busy}
                  onChange={(e) => void act(() => window.echo.mobileSetApprove(e.currentTarget.checked))}
                />
              </label>
            )}
          </>
        )}
      </div>
      {status.error && <p className="conn-result ng">{status.error}</p>}
      {error && <p className="conn-result ng">{error}</p>}
    </section>
  );
}
