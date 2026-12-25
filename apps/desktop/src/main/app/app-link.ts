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
 * 届いたリンクを画面へ渡す。いつもの画面がまだ出ていない（起動の途中・初回の規約の画面の間に届いた）ときは取っておき、
 * 画面が take で取りに来る。窓が読み終わっていても規約の画面は受け取らないので、最初の take までは送らない（#1655）
 */
export class AppLinkInbox {
  private pending: AppLink | null = null;

  /** いつもの画面が出て、受け取れるようになったか */
  private listening = false;

  private send: (link: AppLink) => boolean;

  constructor(send: (link: AppLink) => boolean) {
    this.send = send;
  }

  /** 届いた。画面に渡せなければ取っておく */
  push(link: AppLink): void {
    if (!this.listening || !this.send(link)) this.pending = link;
  }

  /** いつもの画面が出たときに取りに来る。渡したら消し、次からは直接送る */
  take(): AppLink | null {
    this.listening = true;
    const link = this.pending;
    this.pending = null;
    return link;
  }
}
