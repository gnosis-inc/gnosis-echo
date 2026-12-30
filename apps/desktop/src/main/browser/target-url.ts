/**
 * テスト先の URL（project.yaml の baseUrl）を変えたとき、開いているタブを新しい URL へ移すか。
 * 前のテスト先のサイトを開いているタブだけを移す。サイト（origin）が同じなら動かさない（開くページだけを変えた）。
 */
export function movesWithTarget(tabUrl: string, from: string, to: string): boolean {
  const before = webOrigin(from);
  const after = webOrigin(to);
  return before !== null && after !== null && before !== after && webOrigin(tabUrl) === before;
}

function webOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}
