/**
 * プライバシーポリシー改定のお知らせ帯の「読む」。原本を開けたら、この版のお知らせは既読にする（#447）。
 * 開けなかったときは既読にせず、帯を残す（読む機会をなくさない）。帯はお知らせだけで、同意の記録には触れない
 */
export async function readPrivacyNotice(
  open: () => Promise<unknown>,
  markSeen: () => void,
): Promise<void> {
  try {
    await open();
  } catch {
    return;
  }
  markSeen();
}
