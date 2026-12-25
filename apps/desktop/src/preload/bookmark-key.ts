/**
 * ページが使わなかったときだけ echo が受けるキー。⌘D（Windows・Linux は Ctrl+D）でお気に入りに、⇧⌘S（Ctrl+Shift+S）で Issue を書く（#1664）。ページ自身がこのキーを使う（スプレッドシートの「下へコピー」・デザインツールの「複製」等）
 * ことがあるのでページが先: 配り終えたあとで preventDefault されていなければ知らせる（Chrome と同じ）。
 * 受けるのは window の捕捉段階（ページが stopPropagation だけを呼んでも届く）。ページの処理はこのあとなので、配り終えてから見る。
 * ページのスクリプトが作ったキー（isTrusted でない）では知らせない（開いたページが自分をお気に入りに入れられないように）。
 * 埋め込みの画面（iframe）のキーは親に届かないので、すべてのフレームに入れる（タブの preload がサブフレームでも動く）
 */
export function installPageFirstKey(key: { letter: string; shift: boolean }, notify: () => void): void {
  const isMac = process.platform === 'darwin';
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted || e.repeat || e.shiftKey !== key.shift || e.altKey || (isMac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return;
    if (e.key.toLowerCase() !== key.letter && !(e.code === `Key${key.letter.toUpperCase()}` && !/^[a-z]$/i.test(e.key))) return;
    setTimeout(() => {
      if (!e.defaultPrevented) notify();
    }, 0);
  }, true);
}
