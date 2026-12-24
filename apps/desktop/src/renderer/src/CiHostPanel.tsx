import { useEffect, useState } from 'react';
import { t } from './lib/i18n.js';
import type { CiHostStatus } from '../../preload/index.ts';

/**
 * 設定（アプリ）の「手元の CI」: この PC で CI のジョブを回す様子と、止める・再開する。
 * 中身は `gnosis-echo ci status / pause / resume` と同じ（main/ci/ci-host.ts が同梱の CLI を呼ぶ）。
 * 本数を変える定期の `ci tick` は launchd が回すので、ここで止めても反映は次の tick（1 分ほど）
 */

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

const REASON: Record<string, () => string> = {
  handoff: () => t('スリープの前にジョブを手放している'),
  unreachable: () => t('CI に届かない'),
  'low-battery': () => t('電池の残りが少ない'),
  busy: () => t('人が使っている'),
  idle: () => t('離席中'),
  paused: () => t('止めている'),
};

export function CiHostPanel({ flash }: { flash: (id: string, base: string) => Record<string, string> }) {
  const [status, setStatus] = useState<CiHostStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (f: () => Promise<CiHostStatus>) => {
    setBusy(true);
    try {
      setStatus(await f());
      setError(null);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void act(() => window.echo.ciHostStatus());
    // 電源・無操作・runner は動くので、開いている間は 30 秒ごとに読み直す
    const id = setInterval(() => void window.echo.ciHostStatus().then(setStatus, () => {}), 30_000);
    return () => clearInterval(id);
  }, []);

  return (
    <section>
      <h3 className="set-h">{t('手元の CI')}</h3>
      {error && <p className="conn-result ng">{error}</p>}
      {!status && <p className="set-v">{t('読み込み中…')}</p>}
      {status && !status.configured && (
        <p className="set-v">{t('設定がありません（ci-host.yaml。書き方は gnosis-echo help の ci）')}</p>
      )}
      {status && status.configured && 'error' in status && <p className="conn-result ng">{status.error}</p>}
      {status && status.configured && 'code' in status && (
        <div className="set-rows">
          <div {...flash('ciHost.status', 'set-row')}>
            <span className="set-k">{t('いまの拾い方')}</span>
            <span className="set-v">
              {t('{jobs} 本まで: {why}', { jobs: status.jobs, why: (REASON[status.code] ?? (() => status.code))() })}
              {' · '}
              {status.host.onAc ? t('電源') : t('電池 {n}%', { n: status.host.battery ?? '?' })}
            </span>
          </div>
          <div className="set-row">
            <span className="set-k">{t('GitLab の runner')}</span>
            <span className="set-v">{status.runnerRunning ? (status.jobsRunning ? t('ジョブを実行中') : t('待機中')) : t('止まっている')}</span>
          </div>
          {status.host.sleepDisabled && (
            <div className="set-row">
              <span className="set-k">{t('スリープ')}</span>
              <span className="set-v">{t('この PC はスリープしない設定なので、蓋を閉じてもジョブは続きます')}</span>
            </div>
          )}
          <div {...flash('ciHost.pause', 'set-row')}>
            <span className="set-k">{t('新しいジョブを拾わない')}</span>
            <span className="conn-form">
              {status.code === 'paused' ? (
                <button disabled={busy} onClick={() => void act(() => window.echo.ciHostResume())}>
                  {t('再開する')}
                </button>
              ) : (
                <button disabled={busy} onClick={() => void act(() => window.echo.ciHostPause(60))}>
                  {t('1 時間止める')}
                </button>
              )}
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
