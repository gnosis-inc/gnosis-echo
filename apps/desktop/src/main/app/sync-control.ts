/**
 * CLI・MCP（app sync / app authenticators）へ返すものの決まり。画面の IPC には使わない。
 * - 同期の状態から、いま作った CI の鍵（サーバーの読み取りの資格と復号の鍵）を除く（画面で 1 回だけ見せるもの）
 * - 人が画面のダイアログで確かめる操作は、CLI・MCP を待たせず、確かめを待っている理由を返して先に答える
 */

/** 同期の状態から CI の鍵を除く（ほかはそのまま）。null・undefined は null */
export function syncStatusForControl<T>(status: T | null | undefined): T | null {
  if (!status || typeof status !== 'object') return status ?? null;
  const vault = (status as { vault?: unknown }).vault;
  if (!vault || typeof vault !== 'object' || !('ciKey' in vault)) return status;
  const { ciKey: _ciKey, ...rest } = vault as Record<string, unknown>;
  return { ...status, vault: rest };
}

/** 画面では二度押しで確かめる秘密の共有の操作（端末を外す・共有を作り直す）。CLI・MCP からはダイアログで人が確かめる */
export const VAULT_STEPS_NEED_PERSON: readonly string[] = ['revoke', 'rebuild'];

export type Confirm = (message: string, detail: string, ok: string) => Promise<boolean>;

/**
 * run が人に確かめを頼んだら、その時点で { waiting: 確かめの文 } で答える（ダイアログはそのまま残り、押されたら run が続ける）。
 * 頼まずに済んだら { result }。確かめの前に投げたエラーはそのまま投げる
 */
export function answerBeforePerson<T>(confirm: Confirm, run: (confirm: Confirm) => Promise<T>): Promise<{ result: T } | { waiting: string }> {
  return new Promise((resolve, reject) => {
    let asked = false;
    run((message, detail, ok) => {
      asked = true;
      resolve({ waiting: message });
      return confirm(message, detail, ok);
    }).then(
      (result) => resolve({ result }),
      (e) => {
        // 答えた後のエラーは返す先が無い（画面の処理の中のこと）
        if (!asked) reject(e);
      },
    );
  });
}
