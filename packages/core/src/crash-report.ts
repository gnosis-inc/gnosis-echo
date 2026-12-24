import { createHash } from 'node:crypto';
import { z } from 'zod';
import { commonPropsSchema } from './telemetry';

// ---- クラッシュの要約（同意制、GitHub の Issue になる）----
// クラッシュの送信に同意した配布版だけが（利用状況の同意とは別）、異常終了の要約を受け口（apps/telemetry の /crash）へ送り、
// 受け口が gnosis-echo の Issue にする。Issue は公開されうるので、送れるものは許可リストだけ:
//   - 種類（renderer は echo 自身の画面だけ。対象ページのタブは送らない）・エラーの名前（決まった名前だけ）・終わり方・終了コード・スタックの行（アプリ内のファイルと行番号）
//   - エラーメッセージ本文は送らない（テストの内容・URL・画面の文が混ざりうる）
//   - スタックの行は、配布物の中のファイル（決まった名前）と行だけ。関数の名前・node: の場所は送らない。それ以外は <external>
// アプリが送る前と受け口の両方で crashReportSchema を通す。

/** 送れるエラーの名前。利用者のコードが名前に自由な文字を入れられるので、ほかは Error に寄せる */
export const CRASH_ERROR_NAMES = [
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'EvalError', 'URIError', 'AggregateError',
  'AbortError', 'TimeoutError', 'DOMException', 'SystemError',
] as const;

export function crashErrorName(name: unknown): (typeof CRASH_ERROR_NAMES)[number] {
  return (CRASH_ERROR_NAMES as readonly unknown[]).includes(name) ? (name as (typeof CRASH_ERROR_NAMES)[number]) : 'Error';
}

/**
 * 送れる行は、配布物に入っているファイルと行・桁だけ（関数の名前は送らない。自由な文字列を公開しない）。
 * 束ねたファイルの名前は決まっていて、分けたファイル（chunks・assets）は名前の後ろの 8 文字の印だけにする
 */
const APP_FILE = String.raw`out\/(?:main\/(?:index|ble-scanner)|preload\/(?:index|browser)|(?:main\/chunks|renderer\/assets)\/[A-Za-z0-9_-]{8})\.js`;
const FRAME = new RegExp(String.raw`^(?:${APP_FILE}:\d{1,7}:\d{1,7}|<external>)$`);

/** Electron の子プロセスの種類（決まった値だけ） */
const CHILD_TYPES = ['Utility', 'Zygote', 'Sandbox helper', 'GPU', 'Pepper Plugin', 'Pepper Plugin Broker', 'Unknown'];
const KIND = new RegExp(`^(?:main-exception|main-rejection|renderer|child:(?:${CHILD_TYPES.join('|')}))$`);

export const crashReportSchema = z
  .object({
    kind: z.string().regex(KIND),
    errorName: z.enum(CRASH_ERROR_NAMES).optional(),
    reason: z.enum(['abnormal-exit', 'crashed', 'oom', 'launch-failed', 'integrity-failure']).optional(),
    exitCode: z.number().int().optional(),
    frames: z.array(z.string().regex(FRAME)).max(12).optional(),
    /** アプリが関数の名前から作った指紋（名前そのものは送らない）。無ければ受け口が種類と行から作る */
    fingerprint: z.string().regex(/^[0-9a-f]{16}$/).optional(),
    // 版の末尾に自由な文字列を載せない（0.1.0・0.1.0-beta.1 の形だけ）。ランダムな ID は送らない（同じ人の記録をつなげない）
    common: commonPropsSchema.omit({ installId: true }).extend({ appVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d{1,4})?$/) }).strict(),
  })
  .strict();
export type CrashReport = z.infer<typeof crashReportSchema>;

/** 自動では上げない終わり方（人や OS が止めた・メモリの都合で捨てた）。 */
export const CRASH_REASONS_NOT_REPORTED = ['clean-exit', 'killed', 'memory-eviction'] as const;

/**
 * "at fn (/…/app.asar/out/main/index.js:1:2)" を "out/main/index.js:1:2" にする。
 * 関数の名前と app.asar の外のパス（利用者のフォルダ・対象のページ・node: の中）は残さない。
 */
export function normalizeFrame(line: string): string {
  const s = line.trim().replace(/^at\s+/, '');
  const loc = (/\(([^()]*)\)$/.exec(s)?.[1] ?? s).replace(/\\/g, '/');
  // 配布版の本体は app.asar の中だけ。その手前（インストール先のパス）は残さない
  const m = /app\.asar\/(out\/.+)\.js:(\d{1,7}):(\d{1,7})$/.exec(loc);
  if (!m) return '<external>';
  // 分けたファイルは「名前-印」の印だけにする（名前は束ねる道具が付ける）
  const file = m[1]!.replace(/^(out\/(?:main\/chunks|renderer\/assets)\/)[\w.-]*?-?([A-Za-z0-9_-]{8})$/, '$1$2');
  const f = `${file}.js:${m[2]}:${m[3]}`;
  return FRAME.test(f) ? f : '<external>';
}

/** スタックから送れる行だけを作る（先頭から 12 行まで） */
export function crashFrames(stack: string | undefined): string[] {
  return (stack ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('at '))
    .slice(0, 12)
    .map(normalizeFrame)
    .filter((f) => FRAME.test(f));
}

/** 同じ不具合を 1 つの Issue にまとめる印。版・OS は入れない（版をまたいで同じ不具合を数える） */
export function crashFingerprint(r: Pick<CrashReport, 'kind' | 'errorName' | 'reason' | 'exitCode' | 'frames' | 'fingerprint'>): string {
  if (r.fingerprint) return r.fingerprint;
  // 関数の名前が無いので行番号まで入れる（版が変わると別の指紋になる。アプリが指紋を送らないときだけ）
  const top = (r.frames ?? []).filter((f) => f.startsWith('out/')).slice(0, 5);
  // 終了コードは原因の手がかりなので入れる（スタックの無い renderer・子プロセスを 1 つに潰さない）
  return hash([r.kind, r.errorName ?? '', r.reason ?? '', r.exitCode ?? '', ...top]);
}

/**
 * アプリの側で、スタックの関数の名前と配布物の中のファイルから作る指紋。行番号は版で動くので入れない。
 * 名前は端末の中で使うだけで、送るのはこの印だけ
 */
export function stackFingerprint(kind: string, errorName: string | undefined, stack: string | undefined): string | undefined {
  const top = (stack ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('at ') && /app\.asar[\\/]out[\\/]/.test(l))
    .slice(0, 5)
    .map((l) => {
      const fn = /^at\s+(.*?) \(/.exec(l)?.[1] ?? '';
      return `${fn} ${normalizeFrame(l).replace(/:\d+:\d+$/, '')}`;
    });
  return top.length > 0 ? hash([kind, crashErrorName(errorName), ...top]) : undefined;
}

function hash(parts: Array<string | number>): string {
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

/** 自動で上げる種類。renderer は echo 自身の画面だけ（対象ページのタブは端末に記録するだけ） */
export function crashKindReported(kind: string, reason?: string): boolean {
  if (reason && (CRASH_REASONS_NOT_REPORTED as readonly string[]).includes(reason)) return false;
  return /^(?:main-exception|main-rejection|renderer|child:[A-Za-z ]{1,30})$/.test(kind);
}

/** 記録の時点の値から送る要約を作る。許可リストに合わなければ null（送らない） */
export function buildCrashReport(
  e: { kind: string; errorName?: string; reason?: string; exitCode?: number; frames?: string[]; fingerprint?: string },
  common: CrashReport['common'],
): CrashReport | null {
  if (!crashKindReported(e.kind, e.reason)) return null;
  const r = crashReportSchema.safeParse({
    kind: e.kind,
    ...(e.errorName !== undefined ? { errorName: crashErrorName(e.errorName) } : {}),
    ...(e.reason !== undefined ? { reason: e.reason } : {}),
    ...(e.exitCode !== undefined ? { exitCode: e.exitCode } : {}),
    ...(e.frames?.length ? { frames: e.frames } : {}),
    ...(e.fingerprint ? { fingerprint: e.fingerprint } : {}),
    common,
  });
  return r.success ? r.data : null;
}

/**
 * 「ここまで送った」の時刻を進める。後ろには戻さない（送っている間に止めて・また on にした時刻を、送り終えた記録の時刻で巻き戻さない）
 */
export function advanceCrashUpTo(stored: string | undefined, sent: string): string {
  return stored && stored > sent ? stored : sent;
}

/**
 * まだ送っていない、送ってよい記録。送るのは「記録した時点で送ってよかった」もの（share）だけ。
 * 止めていた間・DO_NOT_TRACK や CI で送らない間に記録したものは、後で on になっても送らない。
 * 同意の識別子も一致させ、時計を戻して切り替えても過去の同意の記録を復活させない
 */
export function pendingCrashEntries<T extends { at: string; share?: boolean; version?: string; consentId?: string }>(entries: T[], upTo: string, consentId: string): T[] {
  return entries.filter((e) => e.at > upTo && e.share === true && !!e.version && !!consentId && e.consentId === consentId);
}
