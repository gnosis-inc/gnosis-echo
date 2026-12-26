import { useEffect, useState } from 'react';
import { usageText, type Usage } from './lib/explore-usage.js';

/** 探検・移し替えの進み具合（見つけた画面・経過 / 最長・AI の量）。走っている間は 1 秒ごとに進む */
export function ExploreUsage({ usage }: { usage: Usage }) {
  const [now, setNow] = useState(() => Date.now());
  const running = !usage.endedAt;
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [running, usage.startedAt]);
  return <>{usageText(usage, now)}</>;
}
