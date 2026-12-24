import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react';

/** 浮かせた窓（会話・道具）とペットで共通の、置き場まわりの部品 */

export function readJson<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
    return v && typeof v === 'object' ? { ...fallback, ...v } : fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // 覚えられなくても動かせる
  }
}

/** React が portal で描く置き場。元の窓とページの上の view の間を、置き場ごと動かす（作り直さない） */
export function useHost(): HTMLDivElement {
  return useMemo(() => {
    const d = document.createElement('div');
    d.className = 'echo-pet-host';
    return d;
  }, []);
}

/** 住んでいる場所（本文）の大きさと、窓の中の位置（重ねる view の場所の計算に使う） */
export function useHomeArea(ref: RefObject<HTMLElement | null>): { home: { width: number; height: number }; origin: { x: number; y: number } } {
  const [home, setHome] = useState({ width: 0, height: 0 });
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHome({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 左の欄の幅・上の帯の高さが変わると位置だけ動くことがあるので、描くたびに測る（変わったときだけ直す）
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r && (r.left !== origin.x || r.top !== origin.y)) setOrigin({ x: r.left, y: r.top });
  });
  return { home, origin };
}
