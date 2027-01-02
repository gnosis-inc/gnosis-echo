import { randomUUID } from 'node:crypto';
import { BrowserWindow, app, net, powerMonitor } from 'electron';
import {
  TELEMETRY_CONSENT_VERSION,
  TELEMETRY_URL,
  advanceCrashUpTo,
  commonPlatform,
  createBatchTransport,
  createTelemetry,
  newInstallId,
  noopTransport,
  resolveConsent,
  resolveCrashConsent,
  type ConsentState,
  type TelemetryCommonProps,
  type TelemetryClient,
  type TelemetryEvent,
  type TelemetryEventName,
  type TelemetryEventProps,
  type TelemetrySettings,
  type TelemetryTransport,
} from '@gnosis-echo/core';
import { UsedDay } from './usage.ts';

// ---- テレメトリ（同意制）の desktop 側 ----
// 判定・イベント定義・検証は core。ここは設定の読み書きと IPC 向けの状態だけを持つ。
// 送信先は apps/telemetry の受け口（Cloud Run）。開発起動は no-op（本番の表に試しを混ぜない。
// 手元の受け口 apps/telemetry/scripts/local-intake.mjs に向けるときは ECHO_TELEMETRY_URL）。

const FLUSH_MS = 60_000;
/** 使った日を見る間隔 */
const USED_CHECK_MS = 60_000;
/** この秒数より長く PC に触っていなければ、窓が前に出ていても使っていない（開いたまま席を外した日を数えない） */
const USED_IDLE_SEC = 5 * 60;

function makeTransport(): TelemetryTransport {
  const url = process.env.ECHO_TELEMETRY_URL || (app.isPackaged ? TELEMETRY_URL : null);
  if (!url) return noopTransport;
  const transport = createBatchTransport(async (events) => {
    // 会社のプロキシ（PAC）を通すため Electron の net を使う
    const res = await net.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`telemetry: ${res.status}`);
  });
  setInterval(() => void transport.flush(), FLUSH_MS).unref();
  app.on('before-quit', () => void transport.flush());
  return transport;
}

type Store = {
  read: () => TelemetrySettings | undefined;
  write: (next: TelemetrySettings) => void;
};

let client: TelemetryClient | null = null;
let store: Store | null = null;
let common: TelemetryCommonProps | null = null;
let crashAbort = new AbortController();

export function initTelemetry(s: Store): void {
  store = s;
  let settings = s.read() ?? {};
  if (!settings.installId) {
    settings = { ...settings, installId: newInstallId() };
    s.write(settings);
  }
  // 古い記録には同意の識別子が無いので送らない。新しい記録からこの同意に結び付ける。
  if (settings.crashReports && !settings.crashConsentId) {
    settings = { ...settings, crashConsentId: randomUUID() };
    s.write(settings);
  }
  // CLI はこの版を名乗る。開発起動は書かない（書かなければ CLI も送らない）
  if (app.isPackaged && settings.appVersion !== app.getVersion()) {
    settings = { ...settings, appVersion: app.getVersion() };
    s.write(settings);
  }
  common = {
    // 開発ビルドの版（0.0.1）もそのまま。形式外なら core 側で初期化を止める
    appVersion: app.getVersion(),
    ...commonPlatform(),
    surface: 'desktop',
    installId: settings.installId!,
  };
  client = createTelemetry({
    consent: resolveConsent(settings),
    transport: makeTransport(),
    common,
    onDrop: (reason) => {
      if (!app.isPackaged) console.warn(`[telemetry] dropped: ${reason}`);
    },
  });
}

export function track<N extends TelemetryEventName>(name: N, props: TelemetryEventProps<N>): void {
  client?.track(name, props);
}

const usedDay = new UsedDay({
  enabled: () => client?.consent().effective === 'enabled',
  active: () => BrowserWindow.getFocusedWindow() !== null && powerMonitor.getSystemIdleTime() < USED_IDLE_SEC,
  track,
});

/** 使った日を付け始める。窓が前に来たときと、開いたまま日をまたいだときのために一定の間隔で見る */
export function watchUsedDay(): void {
  app.on('browser-window-focus', () => usedDay.check());
  setInterval(() => usedDay.check(), USED_CHECK_MS).unref();
}

export type TelemetryView = {
  consent: ConsentState;
  /** 送信先が未設定（no-op）か。true の間は何も送信されない。 */
  noop: boolean;
  /** 同意の画面を出すか。送信先が設定されていて未回答のときだけ。 */
  ask: boolean;
  recent: TelemetryEvent[];
  /** クラッシュの要約の送信（公開の Issue になる。利用状況とは別、既定は送らない） */
  crash: ConsentState;
};

export function telemetryView(): TelemetryView {
  const consent = client?.consent() ?? { effective: 'pending' as const };
  const noop = (client?.transportKind() ?? 'noop') === 'noop';
  const preview = process.env.GNOSIS_ECHO_TELEMETRY_PREVIEW === '1';
  return {
    consent,
    noop,
    // 何も送らないのに同意を求めない。確認用に環境変数で表示だけできる
    ask: consent.effective === 'pending' && (!noop || preview),
    recent: client?.recent() ?? [],
    crash: resolveCrashConsent(store?.read()),
  };
}

/** クラッシュの要約の送り先。開発起動は ECHO_TELEMETRY_URL を向けたときだけ（受け口は開発版を受けない） */
export function crashReportUrl(): string | null {
  const base = process.env.ECHO_TELEMETRY_URL || (app.isPackaged ? TELEMETRY_URL : null);
  return base ? `${base.replace(/\/+$/, '')}/crash` : null;
}

/** 今クラッシュの要約を送ってよいときだけ、送るのに使う共通の値 */
export function crashReporting(): { common: Omit<TelemetryCommonProps, 'installId'>; upTo: string; consentId: string; signal: AbortSignal } | null {
  const s = store?.read();
  if (!common || !s?.crashConsentId || resolveCrashConsent(s).effective !== 'enabled') return null;
  // ランダムな ID は送らない（公開の Issue になるので、同じ人の記録をつなげない）
  const { installId: _omit, ...rest } = common;
  return { common: rest, upTo: s.crashReportedUpTo ?? '', consentId: s.crashConsentId, signal: crashAbort.signal };
}

export function markCrashReported(upTo: string, consentId: string): void {
  if (!store) return;
  // 読み直してから進める（送っている間に on/off を切り替えた時刻を巻き戻さない）
  const s = store.read() ?? {};
  if (s.crashConsentId !== consentId) return;
  store.write({ ...s, crashReportedUpTo: advanceCrashUpTo(s.crashReportedUpTo, upTo) });
}

export function setCrashReports(on: boolean): TelemetryView {
  // 止めたときも始めたときも、今より前の記録は送らない（同意していない間・止める前に記録した分）
  if (store) store.write({ ...(store.read() ?? {}), crashReports: on, crashConsentId: randomUUID(), crashReportedUpTo: new Date().toISOString() });
  // 接続待ちも止める。すでに受信された分は取り消せない。
  crashAbort.abort();
  crashAbort = new AbortController();
  return telemetryView();
}

export function setTelemetryOptIn(optedIn: boolean, via: 'onboarding' | 'settings' | 'cli'): TelemetryView {
  if (store) {
    const next = { ...(store.read() ?? {}), optedIn, consentVersion: TELEMETRY_CONSENT_VERSION };
    store.write(next);
    const consent = resolveConsent(next);
    client?.setConsent(consent);
  }
  // オプトアウトの記録は送らない（送らないと言った人の操作を送るのは筋が違う）
  if (optedIn) track('telemetry_consent_changed', { optedIn, via });
  // 同意したその場で使っている日を付ける（最初の起動の app_opened は同意の前なので届かない）
  usedDay.check();
  return telemetryView();
}
