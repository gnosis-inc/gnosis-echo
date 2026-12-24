import { useState, type CSSProperties } from 'react';
import type { SessionTreeTarget } from '../../main/chat/chat-types';
import type { TargetLook } from '../../main/app/target-look';
import { targetInitials } from './lib/initials.js';

/** 文字の帯の既定の色（赤）。stg・dev の札として目立つ色 */
export const LOOK_BAND = '#e5484d';

/** 帯の色に読める文字の色（明るい帯なら黒） */
export function bandInk(color: string): string {
  const n = Number.parseInt(color.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#111' : '#fff';
}

/** 色相・白黒を CSS の filter に（変えていなければ無し） */
export function lookFilter(look?: TargetLook): string | undefined {
  const parts = [look?.hue ? `hue-rotate(${look.hue}deg)` : '', look?.gray ? 'grayscale(1)' : ''].filter(Boolean);
  return parts.length ? parts.join(' ') : undefined;
}

/**
 * テスト先のアイコン。差し替えた画像 → サイトの favicon → 名前の頭文字の順に出し、人が決めた色・白黒・文字の帯を重ねる（#1470）
 */
export function TargetIcon({ target }: { target: Pick<SessionTreeTarget, 'name' | 'icon' | 'look'> }) {
  const [failed, setFailed] = useState<string>();
  const look = target.look;
  const src = look?.image ?? target.icon;
  const filter = lookFilter(look);
  const style: CSSProperties | undefined = filter ? { filter } : undefined;
  const base = src && src !== failed
    ? <img className="trail-icon" src={src} alt="" draggable={false} style={style} onError={() => setFailed(src)} />
    // 頭文字は黒い字なので色相を回しても変わらない。色・白黒を決めたときは色の付いた四角に白い字で出す
    : style ? <span className="trail-ini" style={style}>{targetInitials(target.name)}</span> : <>{targetInitials(target.name)}</>;
  if (!look?.text) return base;
  const band = look.band ?? LOOK_BAND;
  return (
    <span className="trail-look">
      {base}
      <span className="trail-band" style={{ background: band, color: bandInk(band) }}>{look.text}</span>
    </span>
  );
}
