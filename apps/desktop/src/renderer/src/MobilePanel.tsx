import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { t } from './lib/i18n.js';
import type { MobileDevice, MobileStatus } from '../../preload/index.ts';

/**
 * 設定（アプリ）の「スマホ」（#1439）: スマホ版 echo とつなぐ。QR を出してスマホで読む → 来たスマホの名前を見て認める →
 * 認証アプリの鍵がスマホに届く。何台でも足せて、1 台ずつ外せる（#1820。外すとその端末からは何も読めなくなる）。仕組みは main/app/mobile-link.ts
 */

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

export function MobilePanel({ flash }: { flash: (id: string, base: string) => Record<string, string> }) {
  const [status, setStatus] = useState<MobileStatus | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  /** 操作の返事を待っている端末の id（QR を出すのは 'start'）。1 台を待つ間も、ほかの端末は操作できる */
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const act = async (id: string, f: () => Promise<MobileStatus>) => {
    setBusy((b) => new Set(b).add(id));
    setError(null);
    try {
      setStatus(await f());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy((b) => new Set([...b].filter((x) => x !== id)));
    }
  };
  useEffect(() => {
    void act('status', () => window.echo.mobileStatus());
    return window.echo.onMobileChanged(setStatus);
  }, []);

  const joining = status?.devices.find((d) => d.state !== 'linked');
  const link = joining?.link ?? null;
  useEffect(() => {
    if (!link) return setQr(null);
    let live = true;
    void QRCode.toDataURL(link, { errorCorrectionLevel: 'M', margin: 1, width: 240 }).then((d) => live && setQr(d), () => live && setQr(null));
    return () => {
      live = false;
    };
  }, [link]);

  if (!status) return null;
  const linked = status.devices.filter((d) => d.state === 'linked');
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <section>
      <div className="set-rows">
        {!joining && (
          <div {...flash('mobile.link', 'set-row')}>
            <span className="set-k">{t('スマホとつなぐ')}</span>
            <button className="primary" aria-label={t('QR を出す')} disabled={busy.has('start')} onClick={() => void act('start', () => window.echo.mobileStart())}>
              {linked.length > 0 ? t('＋') : t('QR を出す')}
            </button>
          </div>
        )}
        {joining?.state === 'pending' && (
          <>
            <div {...flash('mobile.link', 'set-row')}>
              <span className="set-k">{t('スマホ版 echo で読む')}</span>
              <span className="set-v">{qr && <img src={qr} width={240} height={240} alt={t('スマホで読む QR')} />}</span>
            </div>
            <div className="set-row">
              <span className="set-v">{joining.expiresAt ? t('{time} まで有効', { time: time(joining.expiresAt) }) : ''}</span>
              <button className="link" disabled={busy.has(joining.id)} onClick={() => void act(joining.id, () => window.echo.mobileRemove(joining.id))}>
                {t('やめる')}
              </button>
            </div>
          </>
        )}
        {joining?.state === 'found' && (
          <div className="set-row">
            <span className="set-k">{t('「{name}」がつなごうとしています', { name: joining.phone?.name || t('名前のないスマホ') })}</span>
            <span className="ref-actions">
              <button className="primary" disabled={busy.has(joining.id)} onClick={() => void act(joining.id, () => window.echo.mobileConfirm(joining.id))}>
                {t('このスマホを認める')}
              </button>
              <button className="link" disabled={busy.has(joining.id)} onClick={() => void act(joining.id, () => window.echo.mobileRemove(joining.id))}>
                {t('断る')}
              </button>
            </span>
          </div>
        )}
      </div>
      {joining?.error && <p className="conn-result ng">{joining.error}</p>}
      {status.error && <p className="conn-result ng">{status.error}</p>}
      {error && <p className="conn-result ng">{error}</p>}
      {linked.map((d, i) => (
        <LinkedDevice key={d.id} device={d} busy={busy.has(d.id)} act={(f) => act(d.id, f)} flash={i === 0 ? flash : (_id, base) => ({ className: base })} />
      ))}
    </section>
  );
}

/** つないだ端末 1 台: 名前・つないだ日・外す と、端末ごとの入/切 */
function LinkedDevice({ device: d, busy, act, flash }: { device: MobileDevice; busy: boolean; act: (f: () => Promise<MobileStatus>) => Promise<void>; flash: (id: string, base: string) => Record<string, string> }) {
  const name = d.phone?.name || t('名前のないスマホ');
  return (
    <div className="mobile-device" role="group" aria-label={name}>
      <div className="set-rows">
        <div className="set-row">
          <span className="set-k">{name}</span>
          <span className="set-v">{d.waiting ? t('スマホが受け取るのを待っています') : d.phone ? new Date(d.phone.at).toLocaleDateString() : ''}</span>
          <button className="link" aria-label={t('{name} を外す', { name })} disabled={busy} onClick={() => void act(() => window.echo.mobileRemove(d.id))}>
            {t('外す')}
          </button>
        </div>
        <label {...flash('mobile.totp', 'set-row')}>
          <span className="set-k">{t('認証アプリの鍵をスマホへ送る')}</span>
          {d.totp && d.totpCount !== undefined && <span className="set-v">{t('{n} 件', { n: d.totpCount })}</span>}
          <input
            type="checkbox"
            aria-label={t('認証アプリの鍵をスマホへ送る')}
            checked={d.totp}
            disabled={busy}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              void act(() => window.echo.mobileSetTotp(d.id, on));
            }}
          />
        </label>
        {d.approver && (
          <label {...flash('mobile.approve', 'set-row')}>
            <span className="set-k">{t('CI の承認をスマホで受ける')}</span>
            {d.approverChanged && <span className="set-v">{t('スマホの鍵が替わりました')}</span>}
            <input
              type="checkbox"
              aria-label={t('CI の承認をスマホで受ける')}
              checked={d.approve === true}
              disabled={busy}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                void act(() => window.echo.mobileSetApprove(d.id, on));
              }}
            />
          </label>
        )}
      </div>
      {d.error && <p className="conn-result ng">{d.error}</p>}
    </div>
  );
}
