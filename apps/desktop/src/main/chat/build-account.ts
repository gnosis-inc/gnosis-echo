/**
 * 計画の項目を組み立てる仕事を、どのアカウントで始めるか。
 * 計画で「使うアカウント」（使う順）が決まっていれば、その最初のアカウントで始める。
 * 会話のアカウントで始めてから切り替えると、使わないアカウントのブラウザがもう 1 つ開いたまま残る（#1494）。
 * 起点のノード（from）から作るときは、その経路が会話のアカウントのものなので会話のアカウントのまま。
 */
export function buildStartAccount(input: { chatAccount: string; from?: string; itemAccounts?: string[]; known: string[] }): string {
  if (input.from) return input.chatAccount;
  const first = (input.itemAccounts ?? []).find((a) => input.known.includes(a));
  return first ?? input.chatAccount;
}
