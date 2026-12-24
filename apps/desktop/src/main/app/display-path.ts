/**
 * 画面やメニューに出すパスの見せ方。
 * ホーム配下は `~/` に縮める。ユーザー名や Documents 以下の構成を、スクショや画面共有で
 * そのまま晒さないため（絶対パスは開く・コピーの操作にだけ使い、表示には出さない）。
 */
export function shortenHome(p: string, home: string): string {
  if (!home) return p;
  const h = home.replace(/[\\/]+$/, '');
  if (p === h) return '~';
  if (p.startsWith(h + '/') || p.startsWith(h + '\\')) return '~' + p.slice(h.length);
  return p;
}

/**
 * mac が読む前に確認を出すフォルダ（書類・デスクトップ・ダウンロード）の中か。
 * 人が開いていないテスト先の一覧を作るためだけに、ここを読んで確認を出さない。
 */
export function inPromptedFolder(p: string, home: string, platform: string = process.platform): boolean {
  if (platform !== 'darwin' || !home) return false;
  const h = home.replace(/\/+$/, '');
  return ['Documents', 'Desktop', 'Downloads'].some((d) => p === `${h}/${d}` || p.startsWith(`${h}/${d}/`));
}
