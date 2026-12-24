import { AUTH_SCHEME } from './auth.ts';

/**
 * サインイン以外のディープリンク（gnosis-echo://…）。サイトのページからアプリを開くときに使う。
 *
 * - `gnosis-echo://workspaces`: 設定 → アカウントのワークスペースの行を開く。
 *   招待を受け入れたあとに着くサイトの /joined/ の「echo を開く」から来る（#1405）
 *
 * 引数は受けない（外から誰でも開けるリンクなので、開く場所を選ぶだけにする）
 */
export type AppLink = 'workspaces';

export function parseAppLink(url: string): AppLink | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${AUTH_SCHEME}:`) return null;
  const where = `${u.host}${u.pathname}`.replace(/\/+$/, '');
  return where === 'workspaces' ? 'workspaces' : null;
}

/**
 * 届いたリンクを画面へ渡す。画面がまだ読めていない（起動の途中に届いた）ときは取っておき、画面が take で取りに来る
 */
export class AppLinkInbox {
  private pending: AppLink | null = null;

  private send: (link: AppLink) => boolean;

  constructor(send: (link: AppLink) => boolean) {
    this.send = send;
  }

  /** 届いた。画面に渡せなければ取っておく */
  push(link: AppLink): void {
    if (!this.send(link)) this.pending = link;
  }

  /** 画面が起動したときに 1 回取りに来る。渡したら消す */
  take(): AppLink | null {
    const link = this.pending;
    this.pending = null;
    return link;
  }
}
