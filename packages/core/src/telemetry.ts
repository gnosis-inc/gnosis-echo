import { randomUUID } from 'node:crypto';
import { z } from 'zod';

// ---- テレメトリ（同意制）----
// echo は顧客の検証環境を扱うので、対象サービスの URL・画面内容・スクショ・
// アカウント情報・テスト内容は絶対に送らない。そのために:
//   1. 送れるイベントは許可リスト（eventSchemas）だけ。全スキーマ .strict() で余分なキーは落とす
//   2. 値は列挙値・段階（バケット）・バージョン・匿名 ID だけ。自由文字列の項目を作らない
//   3. 保険として、送る直前に全文字列を検査し URL・パス・メールらしきものがあれば丸ごと捨てる
// 送信層は差し替え式。配布版は受け口（apps/telemetry）へ、開発起動は no-op（何も外に出ない）。

// ---- 同意 ----

export type TelemetrySettings = {
  /** true=協力する / false=送らない / 未設定=未回答（送らない）。 */
  optedIn?: boolean | null;
  /** 協力に同意したときの同意の版。TELEMETRY_CONSENT_VERSION と違えば聞き直す */
  consentVersion?: number;
  /** 匿名 ID（ランダム UUID）。端末を特定できる情報は含まない。 */
  installId?: string;
  /** 配布版のアプリが最後に書いた版。CLI はこれを名乗り、無ければ送らない（開発起動は書かない） */
  appVersion?: string;
  /**
   * クラッシュの要約を送るか（公開の Issue になる。利用状況とは別に聞く、既定は送らない）。
   * 送るのは、これを on にしていた間に記録したものだけ（crash-report.ts）
   */
  crashReports?: boolean;
  /** 同意の切り替えごとに変える端末内だけの識別子。過去の記録が時計の巻き戻りで復活しないようにする。送信しない */
  crashConsentId?: string;
  /** ここまでの時刻のクラッシュは送った（か、捨てた）。止めたときもその時刻にして、送っていない分を捨てる */
  crashReportedUpTo?: string;
};

export type ConsentDisabledReason = 'do_not_track' | 'env_disabled' | 'ci' | 'user_opt_out';

export type ConsentState =
  | { effective: 'enabled' }
  | { effective: 'disabled'; reason: ConsentDisabledReason }
  /** 未回答。同意を取るまで送らない。 */
  | { effective: 'pending' };

/**
 * 同意の版。送る内容や送信先を変えたら上げる（協力していた人にもう一度聞く）。
 * 版 1 は送信を始めた版。それより前の「協力する」は何も送らない間の答えなので引き継がない。
 * 版 2 でブラウザ・会話・CLI の回数を足した。
 * 版 3 で使った日・実行の始め方・AI の仕事の始まりと終わり方・ブラウザを人が開いたかを足した（#1743）
 */
export const TELEMETRY_CONSENT_VERSION = 3;

/** 利用状況の受け口（apps/telemetry） */
export const TELEMETRY_URL = 'https://telemetry-843997489977.asia-northeast1.run.app';

const CI_ENV_VARS = [
  'CI',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'CIRCLECI',
  'TRAVIS',
  'BUILDKITE',
  'JENKINS_URL',
  'TEAMCITY_VERSION',
] as const;

function envTruthy(env: NodeJS.ProcessEnv, name: string): boolean {
  const v = env[name]?.trim().toLowerCase();
  return v === '1' || v === 'true';
}

/**
 * 実効的な同意状態。判定順は DO_NOT_TRACK → GNOSIS_ECHO_TELEMETRY_DISABLED → CI → 設定。
 * 環境変数は保存値を書き換えない（外せば次回起動で保存値に戻る）。
 */
export function resolveConsent(
  settings: TelemetrySettings | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ConsentState {
  if (envTruthy(env, 'DO_NOT_TRACK')) return { effective: 'disabled', reason: 'do_not_track' };
  if (envTruthy(env, 'GNOSIS_ECHO_TELEMETRY_DISABLED')) {
    return { effective: 'disabled', reason: 'env_disabled' };
  }
  // CI は値の中身を問わず、設定されていれば人の意思ではないとみなす
  if (CI_ENV_VARS.some((v) => env[v] !== undefined && env[v] !== '')) {
    return { effective: 'disabled', reason: 'ci' };
  }
  if (settings?.optedIn === true) {
    return settings.consentVersion === TELEMETRY_CONSENT_VERSION ? { effective: 'enabled' } : { effective: 'pending' };
  }
  if (settings?.optedIn === false) return { effective: 'disabled', reason: 'user_opt_out' };
  return { effective: 'pending' };
}

/** クラッシュの要約の送信。環境変数（DO_NOT_TRACK・CI など）は利用状況と同じに効く。答えていなければ送らない */
export function resolveCrashConsent(settings: TelemetrySettings | undefined, env: NodeJS.ProcessEnv = process.env): ConsentState {
  const base = resolveConsent({ optedIn: true, consentVersion: TELEMETRY_CONSENT_VERSION }, env);
  if (base.effective === 'disabled') return base;
  return settings?.crashReports === true ? { effective: 'enabled' } : { effective: 'disabled', reason: 'user_opt_out' };
}

export function newInstallId(): string {
  return randomUUID();
}

// ---- イベント定義（許可リスト）----

/** 件数は段階でしか送らない（プロジェクトの規模を推測されにくくする）。 */
export const countBucket = z.enum(['0', '1', '2-5', '6-20', '21-100', '101+']);
export type CountBucket = z.infer<typeof countBucket>;

export function toCountBucket(n: number): CountBucket {
  if (n <= 0) return '0';
  if (n === 1) return '1';
  if (n <= 5) return '2-5';
  if (n <= 20) return '6-20';
  if (n <= 100) return '21-100';
  return '101+';
}

export const durationBucket = z.enum(['<10s', '10-60s', '1-5m', '5-30m', '30m+']);
export type DurationBucket = z.infer<typeof durationBucket>;

export function toDurationBucket(ms: number): DurationBucket {
  if (ms < 10_000) return '<10s';
  if (ms < 60_000) return '10-60s';
  if (ms < 300_000) return '1-5m';
  if (ms < 1_800_000) return '5-30m';
  return '30m+';
}

/** 使った日の区切り。端末の時差は送らないので、アプリも集計（bigquery/*.sql）も日本時間の日付にそろえる */
export function usageDay(at: Date): string {
  return new Date(at.getTime() + 9 * 60 * 60_000).toISOString().slice(0, 10);
}

const outcome = z.enum(['ok', 'error', 'cancelled']);

/** 実行の始め方。person = 画面、resume = アプリが止まって途中だった実行の続き、review = 変更の確認、background = 開いていないテスト先を裏で */
const runBy = z.enum(['person', 'cli', 'schedule', 'resume', 'review', 'background']);

export const cliCommand = z.enum([
  'help', 'schema', 'agent-context', 'browser', 'app', 'accept-terms', 'init', 'secret', 'connect', 'list', 'test', 'model',
  'run', 'runs', 'show', 'diagnose', 'accounts', 'inbox', 'files', 'ref', 'notes', 'look', 'login', 'git', 'checks', 'changes',
]);
/**
 * browser と app のサブコマンドだけ見る。ほかは引数に利用者の文字列が来うるので none。
 * app telemetry は入れない（送らないと答える操作そのものを送らない）
 */
export const cliSub = z.enum([
  'none', 'status', 'read', 'act', 'apps', 'tabs', 'tab', 'open', 'close', 'net', 'shot', 'history', 'console', 'storage', 'rule',
  'conditions', 'bookmark', 'run', 'continue', 'input', 'cancel', 'explore', 'branches', 'branch', 'schedule',
  'start', 'list', 'stop', 'takeover', 'rm', 'auto', 'track', 'hook',
]);

/**
 * by が optional なのは、前の版のアプリ（by を送らない）の分も受け口が捨てないため。今のアプリは必ず付ける。
 * by の有無で、付け方が変わる前と後の記録を見分ける（#1743）
 */
export const eventSchemas = {
  /** その日に使った（窓を前に出して操作している）。日ごとの台数はこれで数える。起動し直すと同じ日に重なる */
  app_used: z.object({}).strict(),
  /** 起動した回数。使った日の台数には使わない（開いたままの日・同意した最初の起動では付かない） */
  app_opened: z.object({}).strict(),
  /** プロジェクトを開いた「方法」だけ。名前・URL・パスは送らない。 */
  project_opened: z.object({ how: z.enum(['recent', 'dialog', 'repo', 'create', 'init', 'startup', 'import', 'try']) }).strict(),
  /** 実行が実際に始まった。断られた実行では付けない。run_finished と 1 対 1（途中でアプリが終わった回だけ、終わりが無い） */
  run_started: z
    .object({ mode: z.enum(['all', 'one']), tests: countBucket, by: runBy.optional() })
    .strict(),
  run_finished: z
    .object({
      result: z.enum(['passed', 'failed', 'cancelled', 'error']),
      tests: countBucket,
      failed: countBucket,
      duration: durationBucket,
      by: runBy.optional(),
    })
    .strict(),
  /** AI の仕事 1 件（build = 作るテスト 1 件、fix = 直す 1 件）を頼んだ */
  ai_job_started: z.object({ kind: z.enum(['build', 'fix']) }).strict(),
  /** その終わり方。held = 確かめ切れず下書きのまま保留、cancelled = 止めた */
  ai_job_finished: z.object({ kind: z.enum(['build', 'fix']), outcome: z.enum(['ok', 'held', 'error', 'cancelled']) }).strict(),
  /** 前の版のアプリからだけ届く（ai_generate の ok は「作り始めた」、ai_fix の error は止めた分も含む）。新しく使わない */
  ai_generate: z.object({ outcome }).strict(),
  ai_fix: z.object({ outcome }).strict(),
  /** ブラウザの利用。回数だけで、URL・ページの中身・タブの題名は送らない。auto = テスト先を開いたときなどに画面が自動で開いた */
  browser_opened: z.object({ by: z.enum(['person', 'auto']).optional() }).strict(),
  browser_tab_opened: z.object({ how: z.enum(['new', 'session', 'bookmark']) }).strict(),
  /** アドレス欄からの移動（ページ内のリンクやリダイレクトは数えない）。 */
  browser_navigated: z.object({}).strict(),
  /** 会話の利用。発言の文・添付の名前や中身・AI の返事は送らない。 */
  chat_created: z.object({}).strict(),
  chat_message_sent: z.object({ duration: durationBucket, attachments: z.boolean() }).strict(),
  /** CLI のコマンドの種類だけ。引数・フラグの値は送らない。 */
  cli_command: z.object({ command: cliCommand, sub: cliSub }).strict(),
  /** 同意 UI が機能しているかを集計で見るため。 */
  telemetry_consent_changed: z.object({ optedIn: z.boolean(), via: z.enum(['onboarding', 'settings', 'cli']) }).strict(),
} as const;

export type TelemetryEventName = keyof typeof eventSchemas;
export type TelemetryEventProps<N extends TelemetryEventName> = z.infer<(typeof eventSchemas)[N]>;

export const commonPropsSchema = z
  .object({
    appVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/),
    platform: z.enum(['darwin', 'win32', 'linux', 'other']),
    arch: z.enum(['arm64', 'x64', 'other']),
    surface: z.enum(['desktop', 'cli']),
    installId: z.string().uuid(),
  })
  .strict();
export type TelemetryCommonProps = z.infer<typeof commonPropsSchema>;

export function commonPlatform(): Pick<TelemetryCommonProps, 'platform' | 'arch'> {
  const p = process.platform;
  const a = process.arch;
  return {
    platform: p === 'darwin' || p === 'win32' || p === 'linux' ? p : 'other',
    arch: a === 'arm64' || a === 'x64' ? a : 'other',
  };
}

export type TelemetryEvent = {
  /** 1 件ごとのランダムな ID。応答が届かず送り直しても、受け口で 1 件に数える */
  id: string;
  name: TelemetryEventName;
  props: Record<string, unknown>;
  common: TelemetryCommonProps;
  at: string;
};

/**
 * 保険の検査。スキーマ上ありえないはずだが、URL・パス・メール・ホスト名らしき
 * 文字列が 1 つでも混ざっていたら true（= 送らない）。
 */
export function looksSensitive(value: string): boolean {
  // URL・パス（区切り文字）・メール・ドメイン
  return (
    /[a-z][a-z0-9+.-]*:\/\//i.test(value) ||
    /[\\/]/.test(value) ||
    /@/.test(value) ||
    /\b[a-z0-9-]+\.(?:com|net|org|jp|io|dev|app|co)\b/i.test(value)
  );
}

function collectStrings(v: unknown, out: string[]): void {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectStrings(x, out));
}

export type ValidationResult =
  | { ok: true; event: TelemetryEvent }
  | { ok: false; reason: string };

/** fail-closed: 未知イベント・余分なキー・列挙外の値・怪しい文字列はすべて落とす。 */
export function validateEvent(
  name: string,
  props: unknown,
  common: unknown,
  now: Date = new Date(),
): ValidationResult {
  if (!Object.prototype.hasOwnProperty.call(eventSchemas, name)) {
    return { ok: false, reason: `unknown event: ${name}` };
  }
  const schema = eventSchemas[name as TelemetryEventName];
  const p = schema.safeParse(props ?? {});
  if (!p.success) return { ok: false, reason: `invalid props for ${name}` };
  const c = commonPropsSchema.safeParse(common);
  if (!c.success) return { ok: false, reason: 'invalid common props' };
  const strings: string[] = [];
  collectStrings(p.data, strings);
  if (strings.some(looksSensitive)) return { ok: false, reason: `sensitive-looking value in ${name}` };
  return {
    ok: true,
    event: { id: randomUUID(), name: name as TelemetryEventName, props: p.data, common: c.data, at: now.toISOString() },
  };
}

// ---- 送信層 ----

export interface TelemetryTransport {
  /** no-op かどうか。UI の「現在は送信していません」表示と、同意の画面を出すかの判断に使う。 */
  readonly kind: 'noop' | 'remote';
  send(event: TelemetryEvent): Promise<void>;
  /** まだ送っていないものを捨てる（同意を取り消したとき） */
  discard?(): void;
}

/** 開発起動の既定。何も外に出さない。 */
export const noopTransport: TelemetryTransport = {
  kind: 'noop',
  send: async () => {},
};

export const TELEMETRY_BATCH_MAX = 20;
const TELEMETRY_QUEUE_MAX = 200;

/**
 * ためて少しずつ送る送信層。post は { events } を受け口へ送り、届かなければ投げる。
 * 届かなかった分は次に回す（上限を超えた古いものから捨てる。端末には書かない）。
 */
export function createBatchTransport(post: (events: TelemetryEvent[]) => Promise<void>): TelemetryTransport & { flush(): Promise<void> } {
  let queue: TelemetryEvent[] = [];
  let sending = false;
  const flush = async (): Promise<void> => {
    if (sending || queue.length === 0) return;
    sending = true;
    const batch = queue.slice(0, TELEMETRY_BATCH_MAX);
    try {
      await post(batch);
      queue = queue.filter((e) => !batch.includes(e));
    } catch {
      // 次の機会に送る
    } finally {
      sending = false;
    }
  };
  return {
    kind: 'remote',
    send: async (event) => {
      queue.push(event);
      if (queue.length > TELEMETRY_QUEUE_MAX) queue.shift();
      if (queue.length >= TELEMETRY_BATCH_MAX) await flush();
    },
    discard: () => {
      queue = [];
    },
    flush,
  };
}

/** 打たれたコマンドをイベントの値にする。一覧に無いもの（打ち間違いなど）は null で、送らない */
export function cliCommandProps(command: string | undefined, sub: string | undefined): TelemetryEventProps<'cli_command'> | null {
  const c = cliCommand.safeParse(command || 'help');
  if (!c.success) return null;
  if (c.data !== 'browser' && c.data !== 'app') return { command: c.data, sub: 'none' };
  // 省略したときは本体と同じ既定（browser は read、app は status）
  const s = cliSub.safeParse(sub ?? (c.data === 'browser' ? 'read' : 'status'));
  if (!s.success || s.data === 'none') return null;
  return { command: c.data, sub: s.data };
}

/**
 * CLI の 1 回ぶんのイベント。同意が有効で、配布版のアプリが版と ID を残しているときだけ作る。
 * アプリから起動された CLI（GNOSIS_ECHO_VERSION あり）は人の操作ではないので数えない
 */
export function cliCommandEvent(
  settings: TelemetrySettings | undefined,
  command: string | undefined,
  sub: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): TelemetryEvent | null {
  if (env.GNOSIS_ECHO_VERSION !== undefined) return null;
  if (resolveConsent(settings, env).effective !== 'enabled') return null;
  if (!settings?.appVersion || !settings.installId) return null;
  const props = cliCommandProps(command, sub);
  if (!props) return null;
  const r = validateEvent('cli_command', props, {
    appVersion: settings.appVersion,
    ...commonPlatform(),
    surface: 'cli',
    installId: settings.installId,
  });
  return r.ok ? r.event : null;
}

export type TelemetryClient = {
  track<N extends TelemetryEventName>(name: N, props: TelemetryEventProps<N>): void;
  /** 同意状態が変わったら呼ぶ（設定変更時）。 */
  setConsent(consent: ConsentState): void;
  consent(): ConsentState;
  transportKind(): TelemetryTransport['kind'];
  /** 送った（no-op なら「送るはずだった」）直近のイベント。端末内のメモリだけ。 */
  recent(): TelemetryEvent[];
};

const RECENT_MAX = 50;

export function createTelemetry(opts: {
  consent: ConsentState;
  common: TelemetryCommonProps;
  transport?: TelemetryTransport;
  onDrop?: (reason: string) => void;
}): TelemetryClient {
  let consent = opts.consent;
  const transport = opts.transport ?? noopTransport;
  const recent: TelemetryEvent[] = [];
  // 共通プロパティが不正なら初期化しない（全イベントを落とす）
  const commonOk = commonPropsSchema.safeParse(opts.common).success;
  if (!commonOk) opts.onDrop?.('invalid common props; telemetry disabled');
  return {
    track(name, props) {
      if (consent.effective !== 'enabled' || !commonOk) return;
      const r = validateEvent(name, props, opts.common);
      if (!r.ok) {
        opts.onDrop?.(r.reason);
        return;
      }
      recent.push(r.event);
      if (recent.length > RECENT_MAX) recent.shift();
      // 送信失敗でアプリを止めない
      transport.send(r.event).catch(() => {});
    },
    setConsent(next) {
      consent = next;
      if (next.effective !== 'enabled') transport.discard?.();
    },
    consent: () => consent,
    transportKind: () => transport.kind,
    recent: () => [...recent],
  };
}

// ---- 診断情報の伏せ字 ----

/**
 * 利用者が書き出す診断情報から、対象サービスや利用者を特定できる文字列を伏せる。
 * URL・メール・ホームディレクトリ配下のパスを置き換える。
 */
export function redactDiagnosticText(text: string, opts: { home?: string } = {}): string {
  let out = text;
  if (opts.home) {
    const escaped = opts.home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'g'), '~');
  }
  out = out
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>)]+/gi, '<url>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>');
  return out;
}
