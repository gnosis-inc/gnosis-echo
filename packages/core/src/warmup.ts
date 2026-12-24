/**
 * 対象サービスのウォームアップ。
 *
 * 検証環境はアクセスが無い間インスタンスが落ちる構成（scale-to-zero）が多く、
 * 最初の1リクエストだけ起動待ちで数十秒かかる。それがテストの最初の goto に
 * 乗ると「サービスの機能の失敗」と「起動が遅いだけ」が混ざるため、
 * run 開始前にここで叩いて起こしておく。起動待ちはテストの計測・成否に含めない。
 *
 * 「起きた」の判定: HTTP の応答が返ればよい。401 / 404 でもアプリが応答した
 * ことに変わりはない。502 / 503 / 504 はゲートウェイが「後ろがまだ居ない」と
 * 言っている状態なので起動待ちとして扱う。
 *
 * 名前が引けないときは長く待たない。寝ている検証環境でも名前は引けるので、引けないのは
 * プロキシや VPN の先にある（この確認の道からは見えない）か、名前が違うかで、待っても変わらない。
 * ブラウザはプロキシを通って届くか、分かる失敗を出す。ただ作りたてのプレビュー環境の名前の登録や、
 * スリープ明けのネットの戻りは少し遅れるので、NAME_GRACE_MS だけは待ち直す。
 */
import { t } from './i18n';


export type WarmupResult = {
  /** 期限内に応答を確認できたか。false でも呼び出し側は実行を続けてよい（テスト側で改めて失敗が出る）。 */
  ok: boolean;
  waitedMs: number;
};

const ATTEMPT_TIMEOUT_MS = 15_000;
const RETRY_INTERVAL_MS = 2_000;
/** これより待ったら「コールドスタートだった」とみなしてログに残す。 */
const NOTEWORTHY_MS = 3_000;
/** 名前が引けないときに待ち直す長さ（作りたての環境の名前の登録・スリープ明けのネットの戻りを待つ分） */
const NAME_GRACE_MS = 20_000;

/** 確認に使う送り方。アプリはタブと同じ道（OS のプロキシ・PAC）を通る Electron の net.fetch を渡す */
export type WarmupFetch = (url: string, init: { signal: AbortSignal; redirect: 'follow' }) => Promise<{ status: number; body?: { cancel(): Promise<void> } | null }>;

/** 名前が引けなかった失敗か。Node の fetch は cause.code、Chromium（net.fetch）は net::ERR_NAME_NOT_RESOLVED */
export function nameNotResolved(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (code === 'ENOTFOUND') return true;
    if (typeof message === 'string' && message.includes('ERR_NAME_NOT_RESOLVED')) return true;
  }
  return false;
}

export async function warmupTarget(
  baseUrl: string,
  opts: {
    /** 起動を待つ上限。既定 120 秒（実測で 60 秒超のコールドスタートがある）。 */
    deadlineMs?: number;
    onLog?: (message: string) => void;
    /** 実行キャンセルに連動して待ちを打ち切る。 */
    signal?: AbortSignal;
    /** 送り方。無ければ Node の fetch（OS のプロキシ・PAC は通らない） */
    fetch?: WarmupFetch;
    /** 名前が引けないときに待ち直す長さ。既定 20 秒 */
    nameGraceMs?: number;
  } = {},
): Promise<WarmupResult> {
  const deadlineMs = opts.deadlineMs ?? 120_000;
  const send: WarmupFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const nameGraceMs = opts.nameGraceMs ?? NAME_GRACE_MS;
  const started = Date.now();
  let announced = false;
  let nameFailedAt: number | undefined;

  while (true) {
    if (opts.signal?.aborted) return { ok: false, waitedMs: Date.now() - started };
    try {
      const attemptSignal = opts.signal
        ? AbortSignal.any([AbortSignal.timeout(ATTEMPT_TIMEOUT_MS), opts.signal])
        : AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
      const res = await send(baseUrl, { signal: attemptSignal, redirect: 'follow' });
      // 中身は要らない。読み捨てて接続を解放する。
      void res.body?.cancel().catch(() => undefined);
      if (res.status !== 502 && res.status !== 503 && res.status !== 504) {
        const waitedMs = Date.now() - started;
        if (waitedMs > NOTEWORTHY_MS) {
          opts.onLog?.(t('対象の起動を確認しました（{s}秒）', { s: Math.round(waitedMs / 1000) }));
        }
        return { ok: true, waitedMs };
      }
      // 名前は引けた（ゲートウェイが応答した）。この先の名前の失敗は、また一から数える
      nameFailedAt = undefined;
    } catch (error) {
      if (nameNotResolved(error)) {
        nameFailedAt ??= Date.now();
        if (Date.now() - nameFailedAt + RETRY_INTERVAL_MS >= nameGraceMs) {
          opts.onLog?.(t('対象（{url}）の名前を引けないので、起動を待たずに実行します', { url: baseUrl }));
          return { ok: false, waitedMs: Date.now() - started };
        }
      } else {
        nameFailedAt = undefined;
      }
      /* 接続拒否・タイムアウト・名前の登録待ち = まだ起きていない。下で待って再試行 */
    }

    if (Date.now() - started + RETRY_INTERVAL_MS >= deadlineMs) {
      const waitedMs = Date.now() - started;
      opts.onLog?.(
        t('⚠ 対象（{url}）が {s} 秒待っても応答しません。そのまま実行します', { url: baseUrl, s: Math.round(waitedMs / 1000) }),
      );
      return { ok: false, waitedMs };
    }
    if (!announced) {
      announced = true;
      opts.onLog?.(t('対象（{url}）の起動を待っています…（コールドスタート）', { url: baseUrl }));
    }
    await new Promise((r) => setTimeout(r, RETRY_INTERVAL_MS));
  }
}
