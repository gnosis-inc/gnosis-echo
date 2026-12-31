/**
 * 「Issue を書く」で、複製を送る先（Slack・Discord・Notion）の選び方。人が選んだとおりを、リポジトリごとにこの PC で覚える。
 * 覚えが無ければどこにも送らない（足した送り先へ、選んでいないのに送らない）。
 */
const keyOf = (repo: string | null) => `echo.issueCopyTo.${repo ?? ''}`;

export function loadCopyTo(repo: string | null, store: Pick<Storage, 'getItem'> = localStorage): string[] {
  try {
    const v: unknown = JSON.parse(store.getItem(keyOf(repo)) ?? '[]');
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  } catch {
    // 読めなければ最初の形
  }
  return [];
}

export function saveCopyTo(repo: string | null, to: string[], store: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    store.setItem(keyOf(repo), JSON.stringify(to));
  } catch {
    // 覚えられなくても送れる
  }
}

/** まだ届いていない送り先 */
export function unsentCopies(to: string[], sent: { id: string; ok: boolean }[] = []): string[] {
  const done = new Set(sent.filter((s) => s.ok).map((s) => s.id));
  return to.filter((id) => !done.has(id));
}
