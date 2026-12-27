import { DEFAULT_ACCOUNT } from '@gnosis-echo/core';

/**
 * 計画の項目を組み立てる仕事を、どのアカウントで、どこから始めるか。
 * 計画で「使うアカウント」（使う順）が決まっていれば、その最初のアカウントで始める。
 * 会話のアカウントで始めてから切り替えると、使わないアカウントのブラウザがもう 1 つ開いたまま残る（#1494）。
 * 起点のノード（from）までの経路は会話のアカウントのものなので、会話のアカウントを使う項目だけが引き継ぐ。
 * 使わない項目は、起点を渡さずに項目のアカウントで始める（#1674）。
 */
export function buildStart(input: { chatAccount: string; from?: string; itemAccounts?: string[]; known: string[] }): { accountId: string; from?: string } {
  const items = input.itemAccounts ?? [];
  const first = items.find((a) => input.known.includes(a));
  if (input.from && (!first || items.includes(input.chatAccount))) return { accountId: input.chatAccount, from: input.from };
  return { accountId: first ?? input.chatAccount };
}

/**
 * 会話を誰として進めるか。選んだアカウントが今のテスト先にあればそれ、無ければテスト先の最初のアカウント。
 * アカウントのあるテスト先で既定（default）にするのは、既定のログインが保存されているときだけ
 */
export function chatStartAccount(input: { picked?: string; known: string[]; defaultSaved: boolean }): string {
  if (input.picked && input.known.includes(input.picked)) return input.picked;
  if (input.picked === DEFAULT_ACCOUNT && input.defaultSaved) return DEFAULT_ACCOUNT;
  return input.known[0] ?? DEFAULT_ACCOUNT;
}

/**
 * 仕事を始める前にログインを頼むアカウント（まだ頼んでいない最初の 1 つ）。無ければ undefined。
 * 既定のアカウントは、ログインの要らないテスト先かもしれないので頼まない
 */
export function accountToLogin(starts: string[], saved: (account: string) => boolean, asked: ReadonlySet<string>): string | undefined {
  return starts.find((a) => a !== DEFAULT_ACCOUNT && !asked.has(a) && !saved(a));
}
