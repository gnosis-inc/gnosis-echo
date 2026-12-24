/**
 * 人だけが操作するタブ（Google の同意とファイルの選択のような、人の判断そのものの画面）。
 * 流れの始めに「印」（認可の URL の state）を登録しておき、その印を含む URL を読み込むタブは、読み込みを始める前から
 * AI・CLI に読ませず操作させず、通信も一覧に残さない（戻りの URL の使い捨てのコードを含めて）。
 * 同じ認可の URL を別のタブに開いても（CLI の open）、その印を含むので同じく守られる。印を外すと、そのタブは全部戻る
 */
const markers = new Set<string>();
/** タブ id → 印 */
const held = new Map<string, string>();

/** 印を登録する（流れの始め、タブを開く前）。戻り値で外す（その印で守っていたタブも戻る） */
export function holdForHuman(marker: string): () => void {
  markers.add(marker);
  return () => {
    markers.delete(marker);
    for (const [id, m] of held) if (m === marker) held.delete(id);
  };
}

/** URL に登録中の印が含まれていれば、その印 */
export function humanOnlyMarkerIn(url: string): string | null {
  if (markers.size === 0 || !url) return null;
  for (const m of markers) if (url.includes(m)) return m;
  return null;
}

/** タブが URL を読み込む前に呼ぶ（browser-host の go）。印を含む URL なら、そのタブを人だけのものにする */
export function noteNavigation(tabId: string, url: string): void {
  const m = humanOnlyMarkerIn(url);
  if (m) held.set(tabId, m);
}

export function isHumanOnlyTab(tabId: string | null | undefined): boolean {
  return tabId != null && held.has(tabId);
}
