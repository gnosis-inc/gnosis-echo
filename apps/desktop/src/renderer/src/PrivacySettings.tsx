import type { ReactNode } from 'react';
import { t } from './lib/i18n';
import { formatAt } from './lib/schedule-text';
import { CrashDisclosure, TelemetryDisclosure } from './TelemetryDisclosure';

type Consent =
  | { effective: 'enabled' }
  | { effective: 'pending' }
  | { effective: 'disabled'; reason: 'do_not_track' | 'env_disabled' | 'ci' | 'user_opt_out' };

/** 利用状況の送信（同意制）の状態。main の telemetryView() と同じ形。 */
export type TelemetryView = {
  consent: Consent;
  noop: boolean;
  ask: boolean;
  recent: Array<{ name: string; props: Record<string, unknown>; at: string }>;
  crash: Consent;
};

const DISABLED_REASON: Record<string, string> = {
  do_not_track: t('環境変数 DO_NOT_TRACK=1 が設定されているため送りません'),
  env_disabled: t('環境変数 GNOSIS_ECHO_TELEMETRY_DISABLED=1 が設定されているため送りません'),
  ci: t('CI 環境のため送りません'),
};

/** 送るかどうかの 1 行。環境変数などで止まっているときは、触れない形にして理由を添える */
function ConsentRow({ title, consent, onChange }: { title: string; consent?: Consent; onChange: (on: boolean) => void }) {
  const forced = consent?.effective === 'disabled' && consent.reason !== 'user_opt_out' ? DISABLED_REASON[consent.reason] : null;
  return (
    <div className="privacy-consent">
      <label>
        <input
          type="checkbox"
          checked={consent?.effective === 'enabled'}
          disabled={!consent || forced !== null}
          onChange={(e) => onChange(e.target.checked)}
        />
        {title}
      </label>
      {forced && <span className="pill">{forced}</span>}
      {consent?.effective === 'pending' && <span className="pill">{t('未回答（送りません）')}</span>}
    </div>
  );
}

/** 設定 → プライバシー。送るものごとに 1 枚にまとめ、選ぶ所を先頭に置く */
export function PrivacySettings({ telemetry, flashProps, onTelemetry, onCrash }: {
  telemetry: TelemetryView | null;
  flashProps: (id: string, base: string) => { 'data-setting': string; className: string };
  onTelemetry: (on: boolean) => void;
  onCrash: (on: boolean) => void;
}): ReactNode {
  const recent = (telemetry?.recent ?? []).slice(-20).reverse();
  return (
    <section className="privacy">
      <h3 className="set-h">{t('プライバシー')}</h3>
      <div {...flashProps('privacy.telemetry', 'privacy-card')}>
        <ConsentRow title={t('匿名の利用状況を送る')} consent={telemetry?.consent} onChange={onTelemetry} />
        {telemetry?.noop && (
          <p className="s-hint">{t('送信先がまだ設定されていないため、現在は協力を選んでも何も送信されません。')}</p>
        )}
        <TelemetryDisclosure />
        <details className="privacy-recent">
          <summary>{t('送る内容（直近）')}</summary>
          {recent.length === 0 ? (
            <p className="empty">{t('まだありません')}</p>
          ) : (
            <ul>
              {recent.map((ev, i) => (
                <li key={`${ev.at}-${i}`}>
                  <time dateTime={ev.at}>{formatAt(ev.at)}</time>
                  <code>{ev.name}</code>
                  <code className="privacy-props">{Object.keys(ev.props).length > 0 ? JSON.stringify(ev.props) : ''}</code>
                </li>
              ))}
            </ul>
          )}
        </details>
      </div>
      <div {...flashProps('privacy.crash', 'privacy-card')}>
        <ConsentRow title={t('クラッシュの要約を送る')} consent={telemetry?.crash} onChange={onCrash} />
        <CrashDisclosure />
      </div>
      <div {...flashProps('privacy.diagnostics', 'privacy-card')}>
        <h4>{t('クラッシュ・診断情報')}</h4>
        <span className="s-btns">
          <button onClick={() => void window.echo.exportDiagnostics()}>{t('診断情報を書き出す…')}</button>
          <button onClick={() => void window.echo.revealCrashDumps()}>{t('クラッシュ記録のフォルダを開く')}</button>
        </span>
      </div>
    </section>
  );
}
