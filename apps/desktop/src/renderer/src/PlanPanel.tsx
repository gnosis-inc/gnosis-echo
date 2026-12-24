import { useCallback, useEffect, useRef, useState } from 'react';
import type { BillingView } from '../../main/app/billing';
import { locale, t } from './lib/i18n.js';

/**
 * 設定 → プラン（#1191）。今のワークスペースのプランと、支払いの画面を開くボタン。
 * 支払い・解約は Stripe の画面（既定のブラウザ）で行い、ここは状態とボタンだけ。戻ってきたら（ウィンドウが前に来たら）読み直す。
 * 管理者でない人は見るだけ（サーバーも断る）。
 * クレジットの残りと内訳（gnosis-echo-server#51）は、サーバーが credits を申告しているときだけ出す。「クレジット」とだけ見せ、円に換えない。
 */

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

const FEATURE: Record<string, string> = { storage: t('結果の置き場'), mail: t('メール'), vpn: t('専用の VPN') };

/** クレジットの束の出どころ（知らないものはそのまま） */
const SOURCE: Record<string, string> = { plan: t('プランの分'), purchase: t('買い足し'), campaign: t('キャンペーン'), compensation: t('補填'), trial: t('お試し') };
/** 使った機能の名前（知らないものはそのまま） */
const USED_BY: Record<string, string> = { ai: 'AI', vpn: t('専用の VPN'), sms: 'SMS', mail: t('メール'), run: t('サーバーでの実行') };

/** クレジットの量の数。端数は切り捨てて、持っている分より多く見せない */
const creditNumber = (n: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(Math.max(0, Math.floor(n)));
/** クレジットの量（「1,200 クレジット」） */
export const creditText = (n: number) => t('{n} クレジット', { n: creditNumber(n) });

const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { year: 'numeric', month: 'numeric', day: 'numeric' });

/** 値段。amount は最小の単位（円なら円、ドルならセント） */
export function priceText(p: { amount: number; currency: string; interval?: string }): string {
  let text: string;
  try {
    const f = new Intl.NumberFormat(locale(), { style: 'currency', currency: p.currency.toUpperCase() });
    text = f.format(p.amount / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 0));
  } catch {
    text = `${p.amount} ${p.currency.toUpperCase()}`;
  }
  if (p.interval === 'month') return t('{price} / 月', { price: text });
  if (p.interval === 'year') return t('{price} / 年', { price: text });
  return text;
}

/** 今の状態の一言（状態だけ。説明は書かない） */
function stateText(b: NonNullable<BillingView['billing']>): { text: string; bad?: boolean } | null {
  const failed = b.status === 'past_due' || b.status === 'unpaid';
  if (b.active && failed) return { text: b.until ? t('支払いに失敗しました（{date} まで使えます）', { date: day(b.until) }) : t('支払いに失敗しました'), bad: true };
  if (b.active && b.cancelAt) return { text: t('{date} に解約します', { date: day(b.cancelAt) }) };
  if (b.active) return { text: t('使えます') };
  if (failed) return { text: t('支払いに失敗したため止まっています'), bad: true };
  if (b.status === 'canceled') return { text: t('解約しました') };
  return null;
}

/** 支払いの画面を開いたあと、通知が届くまで読み直す間隔と長さ */
const POLL_MS = 5_000;
const POLL_FOR_MS = 3 * 60_000;

export function PlanPanel({ flash, workspace }: { flash: (id: string, base: string) => Record<string, string>; workspace?: string }) {
  const [view, setView] = useState<BillingView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<number | null>(null);
  /** どのワークスペースの契約を見ているか（メールの受信口から来たらそのワークスペース。省けば今のワークスペース） */
  const [target, setTarget] = useState<string | undefined>(workspace);
  useEffect(() => setTarget(workspace), [workspace]);

  // 切り替えのあとに古い応答が届いても、表示を上書きしない（最後に頼んだものだけを使う）
  const asked = useRef(0);
  const reload = useCallback(() => {
    const n = ++asked.current;
    void window.echo.billingStatus(target).then(
      (v) => n === asked.current && setView(v),
      (e: unknown) => n === asked.current && setError(message(e)),
    );
  }, [target]);

  useEffect(() => {
    reload();
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

  // ブラウザで払ったあと、通知がサーバーに届くまで少しかかる。しばらく読み直す
  useEffect(() => {
    if (opened === null) return;
    const id = window.setInterval(() => (Date.now() - opened > POLL_FOR_MS ? window.clearInterval(id) : reload()), POLL_MS);
    return () => window.clearInterval(id);
  }, [opened, reload]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setOpened(Date.now());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const b = view?.billing ?? null;
  const ws = view?.workspace ?? null;
  // 売っていない古いプランでも「無料」と出さない
  const planName = b?.plan ? (b.plans.find((p) => p.id === b.plan)?.name ?? b.plan) : t('無料');
  const state = b ? stateText(b) : null;
  const c = view?.credits ?? null;
  return (
    <section>
      <h3 className="set-h">{t('プラン')}</h3>
      <div className="set-rows">
        {view && ws && (
          <div {...flash('plan.workspace', 'set-row')}>
            <span className="set-k">{t('ワークスペース')}</span>
            <span className="set-v">
              {view.workspaces.length > 1 ? (
                <select aria-label={t('ワークスペース')} value={ws} disabled={busy} onChange={(e) => setTarget(e.target.value)}>
                  {view.workspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span>{view.workspaces.find((w) => w.id === ws)?.name ?? ws}</span>
              )}
            </span>
          </div>
        )}
        <div {...flash('plan.current', 'set-row')}>
          <span className="set-k">{t('今のプラン')}</span>
          <span className="set-v signin-who">
            {!view ? (
              t('読んでいます…')
            ) : !view.signedIn ? (
              t('サインインしていません')
            ) : !view.workspace ? (
              t('ワークスペースに入っていません')
            ) : view.error ? (
              <span className="pill">{view.error}</span>
            ) : !b ? (
              <span className="pill">{t('このサーバーは支払いに対応していません')}</span>
            ) : (
              <>
                <span>{planName}</span>
                {state && <span className={`pill ${state.bad ? 'failed' : ''}`.trim()}>{state.text}</span>}
                {!b.canManage && <span className="signin-email">{t('見るだけ')}</span>}
              </>
            )}
          </span>
          <span className="ai-conn-actions">
            {view && !view.signedIn && (
              <button className="primary" disabled={busy} onClick={() => void window.echo.signIn().then(reload, reload)}>
                {t('サインイン')}
              </button>
            )}
            {b?.canManage && b.customer && (
              <button disabled={busy} onClick={() => void run(() => window.echo.billingPortal(ws!))}>
                {t('支払いの管理')}
              </button>
            )}
            <button disabled={busy} onClick={reload}>
              {t('読み直す')}
            </button>
          </span>
        </div>
        {view?.workspace && (c || view.creditsError) && (
          <div {...flash('plan.credits', 'set-row')}>
            <span className="set-k">{t('クレジット')}</span>
            <span className="set-v signin-who">
              {!c ? (
                <span className="pill">{view.creditsError}</span>
              ) : (
                <>
                  <span>{creditText(c.available)}</span>
                  {c.available <= 0 && <span className="pill failed">{t('クレジットが足りません')}</span>}
                  {c.overdraft > 0 && <span className="signin-email">{t('借り越し {credits}', { credits: creditText(Math.ceil(c.overdraft)) })}</span>}
                </>
              )}
            </span>
          </div>
        )}
        {c?.grants.map((g, i) => (
          <div key={`${g.source}-${g.grantedAt}-${i}`} className="set-row">
            <span className="set-k">{SOURCE[g.source] ?? g.source}</span>
            <span className="set-v signin-who">
              <span>{t('残り {remaining} / {amount}', { remaining: creditNumber(g.remaining), amount: creditText(g.amount) })}</span>
              {g.expiresAt && <span className="signin-email">{t('{date} まで', { date: day(g.expiresAt) })}</span>}
            </span>
          </div>
        ))}
        {c && (
          <div className="set-row">
            <span className="set-k">{t('今月使った分')}</span>
            <span className="set-v signin-who">
              <span className="signin-email">
                {Object.keys(c.usage.features).length
                  ? Object.entries(c.usage.features)
                      .sort(([, x], [, y]) => y - x)
                      .map(([f, n]) => `${USED_BY[f] ?? f} ${creditText(Math.ceil(n))}`)
                      .join(' · ')
                  : t('まだありません')}
              </span>
            </span>
          </div>
        )}
        {b?.plans.map((p) => (
          <div key={p.id} {...flash(`plan.${p.id}`, 'set-row')}>
            <span className="set-k">{p.name}</span>
            <span className="set-v signin-who">
              {p.price && <span>{priceText(p.price)}</span>}
              <span className="signin-email">{p.features.map((f) => FEATURE[f] ?? f).join(' · ')}</span>
            </span>
            <span className="ai-conn-actions">
              {b.active && b.plan === p.id ? (
                <span className="pill passed">{t('今のプラン')}</span>
              ) : (
                b.canManage && (
                  <button className={b.active ? '' : 'primary'} disabled={busy} onClick={() => void run(() => window.echo.billingCheckout(ws!, p.id))}>
                    {t('プランを変える')}
                  </button>
                )
              )}
            </span>
          </div>
        ))}
        {opened !== null && !error && <div className="conn-result">{t('ブラウザで支払いの画面を開きました')}</div>}
        {error && <div className="conn-result ng">{error}</div>}
      </div>
    </section>
  );
}
