import type { Page } from 'playwright';
import { accountEnvName, clerkSignInTicket, clerkTestingFromEnv, envLoginFor } from '@gnosis-echo/core';
import { t } from './i18n';

/** Clerk が読み込まれる・サインインが済むのを待つ上限 */
const WAIT_MS = 60_000;

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** このアカウントを Clerk の sign-in ticket でサインインさせるか（CLI の --clerk と、アカウントのメールアドレスがあるとき） */
export function clerkSignInFor(account: string): { email: string; origins: string[] } | null {
  const clerk = clerkTestingFromEnv();
  if (!clerk || clerk.signIn === false) return null;
  const login = envLoginFor(account);
  return login?.username ? { email: login.username, origins: login.origins } : null;
}

/**
 * アカウントのブラウザを開いた直後に、その場で Clerk にサインインする（#1073。@clerk/testing の clerk.signIn({ emailAddress }) と同じ）。
 * dev インスタンスは外で作った storageState を戻してもセッションが戻らないことがあるので、保存に頼らず毎回サインインする。
 * ticket はページの origin がアカウントの _ORIGIN に入っているときだけ渡す（転送先・別のサイトに渡さない）。
 * 通らなければ理由つきで投げる（値はエラーに出さない）
 */
export async function clerkSignIn(page: Page, account: string, timeoutMs: number): Promise<void> {
  const who = clerkSignInFor(account);
  if (!who) return;
  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: Math.max(timeoutMs, 30_000) });
  const loaded = await page
    .waitForFunction(() => Boolean((globalThis as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded), undefined, { timeout: WAIT_MS })
    .then(() => true)
    .catch(() => false);
  if (!loaded) throw new Error(t('Clerk が読み込まれません（{account}。対象のページが Clerk を使っているか確かめる）', { account }));
  const origin = originOf(page.url());
  if (!origin || !who.origins.includes(origin)) {
    throw new Error(t('「{account}」の値を入れてよいページではありません（{origin}）。{name} に書く', { account, origin: origin ?? page.url(), name: accountEnvName(account, 'ORIGIN') }));
  }
  // 保存から戻ったユーザーが指定のメールの人ならそのまま。別の人ならサインアウトしてから入る（取り違えない）
  const current = await page
    .evaluate(() => {
      const user = (globalThis as unknown as { Clerk?: { user?: { emailAddresses?: Array<{ emailAddress?: string }> } | null } }).Clerk?.user;
      return user ? (user.emailAddresses ?? []).map((e) => (e.emailAddress ?? '').toLowerCase()) : null;
    })
    .catch(() => null);
  if (current?.includes(who.email.toLowerCase())) return;
  if (current) {
    const out = await page
      .evaluate(async () => {
        const clerk = (globalThis as unknown as { Clerk?: { signOut: () => Promise<void>; user?: unknown } }).Clerk;
        await clerk?.signOut();
        return !clerk?.user;
      })
      .catch(() => false);
    if (!out) throw new Error(t('Clerk にサインインできませんでした（{account}）: {reason}', { account, reason: 'signed in as another user' }));
  }
  const ticket = await clerkSignInTicket(who.email);
  // ticket を作るのを待つ間にページが移っていることがある。渡す直前に、同じページの中で origin を確かめてから Clerk に触れる
  const result = await page.evaluate(async ({ ticket, origins }) => {
    const here = (globalThis as unknown as { location: { origin: string } }).location.origin;
    if (!origins.includes(here)) return `origin:${here}`;
    const clerk = (globalThis as unknown as { Clerk?: ClerkLike }).Clerk;
    if (!clerk?.client) return 'no-client';
    try {
      const r = await clerk.client.signIn.create({ strategy: 'ticket', ticket });
      if (r.status !== 'complete') return `status:${r.status}`;
      await clerk.setActive({ session: r.createdSessionId });
      return 'ok';
    } catch (e) {
      return `error:${e instanceof Error ? e.message : String(e)}`;
    }
  }, { ticket, origins: who.origins });
  if (result !== 'ok') throw new Error(t('Clerk にサインインできませんでした（{account}）: {reason}', { account, reason: result }));
  const done = await page
    .waitForFunction(() => Boolean((globalThis as unknown as { Clerk?: { user?: unknown } }).Clerk?.user), undefined, { timeout: WAIT_MS })
    .then(() => true)
    .catch(() => false);
  if (!done) throw new Error(t('Clerk にサインインできませんでした（{account}）: {reason}', { account, reason: 'no user' }));
}

type ClerkLike = {
  client?: { signIn: { create: (p: { strategy: 'ticket'; ticket: string }) => Promise<{ status: string; createdSessionId: string }> } };
  setActive: (p: { session: string }) => Promise<void>;
};
