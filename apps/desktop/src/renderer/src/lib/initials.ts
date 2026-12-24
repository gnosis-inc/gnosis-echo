/** テスト先の頭文字（帯のアイコン）。英数字の語なら語の頭 2 つ、それ以外は先頭 2 文字 */
export function targetInitials(name: string): string {
  const words = name.split(/[\s\-_.\u30fb/]+/).filter((w) => /^[A-Za-z0-9]/.test(w));
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return [...name.trim()].slice(0, 2).join('') || '?';
}

/** アカウントの丸に出す文字。名前 → メールの @ の前 → なし（人の形を出す） */
export function accountInitials(user: { name?: string; email?: string } | null | undefined): string | null {
  const name = user?.name?.trim() || user?.email?.split('@')[0]?.trim();
  return name ? targetInitials(name) : null;
}
