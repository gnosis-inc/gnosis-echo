/**
 * 手元の PC が今、CI のジョブを同時に何本まで拾うか。GitLab・GitHub で共通。
 *
 * - 使い手の CI に届かない（VPN が切れた・回線が変わった直後など）: 0 本。届かないまま拾うと clone や
 *   image の取得で数秒で落ち、次々にジョブを吸い込んで失敗させる
 * - スリープに入る直前（handoff の後しばらく）: 0 本。ジョブを手放している最中に拾い直さない
 * - 電池の残りが下限未満: 0 本。それ以外は電池でも電源と同じに拾う（蓋を閉じたら handoff で手放す）
 * - 人が使っている（最後の入力から idleSeconds 未満）: busyJobs 本
 * - 離席中: maxJobs 本
 *
 * 0 本は「新しいジョブを拾わない」で、走っているジョブは最後まで走らせる。
 */

export interface Policy {
  /** 人が使っていないとみなすまでの秒数 */
  idleSeconds: number;
  /** 人が使っている間の本数 */
  busyJobs: number;
  /** 離席中の本数（同時に走らせる上限） */
  maxJobs: number;
  /** 電池の残りがこの % 未満なら拾わない */
  minBattery: number;
}

export const DEFAULT_POLICY: Policy = { idleSeconds: 600, busyJobs: 1, maxJobs: 3, minBattery: 10 };

export interface HostState {
  onAc: boolean;
  /** 電池の残り %。電池の無い機械は null */
  battery: number | null;
  /** 最後のキーボード・マウスの入力からの秒数 */
  idleSeconds: number;
  /** 使い手の CI（と、ジョブが最初に触る場所）に届くか */
  reachable: boolean;
  /** スリープ直前にジョブを手放している最中か */
  handingOff: boolean;
}

export type DecisionCode = 'handoff' | 'unreachable' | 'low-battery' | 'busy' | 'idle';

export interface Decision {
  jobs: number;
  /** 理由の種類（画面・CLI はこれで文を選び、英語にもする） */
  code: DecisionCode;
  /** 人が読む理由（日本語。ログ用） */
  reason: string;
}

export function decide(state: HostState, policy: Policy = DEFAULT_POLICY): Decision {
  if (state.handingOff) return { jobs: 0, code: 'handoff', reason: 'スリープの前にジョブを手放している' };
  if (!state.reachable) return { jobs: 0, code: 'unreachable', reason: 'CI に届かない' };
  if (!state.onAc && state.battery !== null && state.battery < policy.minBattery) {
    return { jobs: 0, code: 'low-battery', reason: `電池の残りが ${policy.minBattery}% 未満` };
  }
  const most = Math.max(0, policy.maxJobs);
  if (state.idleSeconds < policy.idleSeconds) {
    return { jobs: Math.max(0, Math.min(policy.busyJobs, most)), code: 'busy', reason: '人が使っている' };
  }
  return { jobs: most, code: 'idle', reason: '離席中' };
}

/** handoff の後、この秒数は拾い直さない（手放し終える前にランナーを起こすと、ジョブの失敗が CI に届かない） */
export const HANDOFF_HOLD_SECONDS = 120;

/** handoff の印の時刻（ミリ秒）から、まだ手放している最中とみなすか。起きた後まで残らないよう古い印は無視する */
export function stillHandingOff(markedAtMs: number | null, nowMs: number): boolean {
  if (markedAtMs === null) return false;
  const age = (nowMs - markedAtMs) / 1000;
  return age >= 0 && age < HANDOFF_HOLD_SECONDS;
}

/** 設定の誤り。not-object: policy が項目の組でない / unknown: 知らない項目 / invalid: 0 以上の整数でない */
export interface PolicyProblem {
  kind: 'not-object' | 'unknown' | 'invalid';
  key?: string;
}

/** 設定ファイルの値を Policy にする。知らない値・おかしな値は既定に戻し、何を戻したかを返す */
export function policyFrom(raw: unknown): { policy: Policy; problems: PolicyProblem[] } {
  const policy: Policy = { ...DEFAULT_POLICY };
  const problems: PolicyProblem[] = [];
  if (raw === undefined || raw === null) return { policy, problems };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { policy, problems: [{ kind: 'not-object' }] };
  for (const [key, value] of Object.entries(raw)) {
    if (!(key in DEFAULT_POLICY)) {
      problems.push({ kind: 'unknown', key });
      continue;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      problems.push({ kind: 'invalid', key });
      continue;
    }
    policy[key as keyof Policy] = value;
  }
  return { policy, problems };
}
