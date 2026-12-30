import { sameLoginUser, type LoginCredential } from '@gnosis-echo/core';

/**
 * ブラウザ（Cookie の入れ物）と、そこで使うログイン情報（アカウントの保存したログイン）を分けて扱う決まり（#1705）。
 * 名前の無いブラウザは、どのアカウントのログイン情報でも選んで使える。Cookie は写さず、ブラウザごとにログインし直す。
 * electron に依存しない。
 */

/** 使うログイン情報。storagePath はそのアカウントの保存ファイル（隣に保存したログインがある）。ブラウザの Cookie はここへ書かない */
export type LoginRef = { account: string; storagePath: string };

/** 人が操作してからログイン画面に出るまでがこれより短ければ、人がログアウトしたと見る */
const LOGOUT_MS = 10_000;

/** ログインできた後に、人の操作でログイン画面へ戻った（同じ情報で勝手に入り直さず、もう一度選べるようにする） */
export function humanLoggedOut(at: { loggedInAt: number; humanAt: number }, now = Date.now()): boolean {
  return at.loggedInAt > 0 && at.humanAt > at.loggedInAt && now - at.humanAt < LOGOUT_MS;
}

/**
 * ログイン情報を選んだブラウザで、人が手でログインした。その ID・パスワードをどこに保存するか:
 * account = 選んだアカウント（同じ人。パスワードが変わった等）/ own = 別の人なので結びつきを外してこのブラウザに /
 * unknown = 誰か分からないので、保存せずに結びつきだけ外す / none = 別のサイトのログイン（誰として使っているかは変わらない）
 */
export function typedLoginGoesTo(cred: Pick<LoginCredential, 'origin' | 'username'>, saved: { origin?: string; username?: string }): 'account' | 'own' | 'unknown' | 'none' {
  // 選んだアカウントのログインはもう無い（「ログインを忘れる」・消した）: 借りるものが無いので、このブラウザのものとして保存する
  if (!saved.origin) return 'own';
  if (cred.origin !== saved.origin) return 'none';
  if (!cred.username?.trim() || !saved.username?.trim()) return 'unknown';
  return sameLoginUser(cred.username, saved.username) ? 'account' : 'own';
}

/**
 * テスト先の URL と違うホストで送ったログインを、ログインできたと見てよいサイトの URL。
 * テスト先が別のホストへ転送する・人が別のホストを直接開いたときは、テスト先宛ての Cookie がいつまでもできない。
 * 送ったサイトにそのまま居るときだけ、そのサイト宛ての状態で見る（別のサイトのログインから戻る途中では見ない）。
 * 別のサイトのログインをもう保存しているアカウントでは見ない（そのログインを置き換えない）
 */
export function otherHostLoginUrl(at: { loginUrl?: string; pageUrl: string; savedOrigin?: string }): string | null {
  const origin = webOrigin(at.loginUrl);
  if (!at.loginUrl || !origin || origin !== webOrigin(at.pageUrl)) return null;
  return at.savedOrigin && at.savedOrigin !== origin ? null : at.loginUrl;
}

function webOrigin(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? '');
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}

/** 開いたブラウザのいまの様子。loggedIn = 選んだログイン情報でログインできた */
export type LoginProgress = { loggedIn: boolean; autoLogin: 'running' | 'handed' | 'failed' | null; loading: boolean };

/**
 * 裏で開いたブラウザが、選んだログイン情報で入り終わるまで待つ。入れたら true。
 * ログイン画面へ送られないサイト（最初のページは誰でも見られる）では、しばらく動きが無ければ 1 度だけ goLogin でログイン画面を開く。
 * コードを人が入れる・弾かれた・閉じられた・動きが無いままなら false（呼ぶ側はアカウントのブラウザを使う）
 */
export async function waitLoggedIn(
  read: () => LoginProgress | null,
  goLogin: () => void,
  opts: { timeoutMs?: number; idleMs?: number; stepMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const { timeoutMs = 90_000, idleMs = 5_000, stepMs = 250, sleep = (ms) => new Promise<void>((r) => setTimeout(r, ms)) } = opts;
  let idle = 0;
  let asked = false;
  for (let waited = 0; waited < timeoutMs; waited += stepMs) {
    const now = read();
    if (!now) return false;
    if (now.loggedIn) return true;
    if (now.autoLogin === 'failed' || now.autoLogin === 'handed') return false;
    idle = now.loading || now.autoLogin === 'running' ? 0 : idle + stepMs;
    if (idle >= idleMs) {
      if (asked) return false;
      asked = true;
      idle = 0;
      goLogin();
    }
    await sleep(stepMs);
  }
  return false;
}

/** 入れなかったアカウントをもう一度試すまで（通信の失敗など、パスワードのせいでないこともある） */
const RETRY_MS = 30 * 60_000;

/**
 * ログイン情報を借りて新しいブラウザを開く順番と、入れなかったアカウントの覚え。
 * 同じアカウントのログインは 1 つずつ（同じ認証コードを取り合わない）。1 度入れなかったアカウントは、人がログインし直して
 * 保存が新しくなるか RETRY_MS たつまで試さない（古いパスワードやコードの送信を、テストや変更の数だけ繰り返さない）
 */
export class LoginTurns {
  private chain = new Map<string, Promise<unknown>>();
  private failed = new Map<string, { savedAt: string; at: number }>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** key = アカウントの保存ファイル、savedAt = そのログインを保存した時刻。入れなければ null */
  run<T>(key: string, savedAt: string, open: () => Promise<T | null>): Promise<T | null> {
    const turn = async () => {
      const last = this.failed.get(key);
      if (last?.savedAt === savedAt && this.now() - last.at < RETRY_MS) return null;
      const opened = await open();
      if (opened === null) this.failed.set(key, { savedAt, at: this.now() });
      else this.failed.delete(key);
      return opened;
    };
    const p = (this.chain.get(key) ?? Promise.resolve()).then(turn, turn);
    this.chain.set(key, p);
    return p;
  }
}
