import { useEffect, useState } from 'react';

/** 大きいアイコンの画像（中身の目印 → data URL）。同じサイトのタブをいくつ開いても取りに行くのは 1 度 */
const fetched = new Map<string, string>();

/**
 * 左の欄のタブのサイトのアイコン。小さい画像はタブの状態に載って来る。大きい画像は目印（iconKey）だけ来るので、ここで取りに行く。
 * アイコンの無いサイト・取れなかったサイトは地球の印（題の頭をそろえる。空けたままだと表示が欠けて見える）
 */
export function TabIcon({ tab }: { tab: { id: string; icon?: string; iconKey?: string } }) {
  const { id, iconKey } = tab;
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (!iconKey || fetched.has(iconKey)) return;
    let gone = false;
    void window.echo.browserTabIcon(id).then((url) => {
      if (!url) return;
      fetched.set(iconKey, url);
      if (!gone) redraw((n) => n + 1);
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [id, iconKey]);
  const src = tab.icon ?? (iconKey ? fetched.get(iconKey) : undefined);
  if (src && src !== failed) return <img className="bside-tab-icon" src={src} alt="" draggable={false} onError={() => setFailed(src)} />;
  return (
    <svg className="bside-tab-icon none" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="7" cy="7" r="5.5" />
      <path d="M1.5 7 H12.5 M7 1.5 C4.5 4.5 4.5 9.5 7 12.5 M7 1.5 C9.5 4.5 9.5 9.5 7 12.5" />
    </svg>
  );
}
