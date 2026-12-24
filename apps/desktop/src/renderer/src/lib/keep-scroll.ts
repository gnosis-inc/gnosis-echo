/** 部品を別の文書へ動かすと、中のスクロールの位置が先頭に戻る。動かす前の位置を覚え、動かした後に戻す関数を返す */
export function keepScroll(root: Element): () => void {
  const at: Array<[Element, number, number]> = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (el.scrollTop || el.scrollLeft) at.push([el, el.scrollTop, el.scrollLeft]);
  }
  return () => {
    for (const [el, top, left] of at) {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
  };
}
