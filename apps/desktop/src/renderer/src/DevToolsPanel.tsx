import { useEffect, useLayoutEffect, useRef } from 'react';
import { t } from './lib/i18n.js';
import { useToolOffset } from './ToolWindow';

type Rect = { x: number; y: number; width: number; height: number };

/** 頭に出すページの名前: 題、無ければホスト名 */
function targetLabel(target: { title: string; url: string }): string {
  let host = '';
  try {
    host = new URL(target.url).host;
  } catch {
    // about:blank など
  }
  return target.title.trim() || host || target.url;
}

/**
 * 道具の窓の「開発者ツール」: 見えているページの Chrome の DevTools（Elements・Console・Network・Sources…全部）。
 * DevTools は main が native の view で出すので、ここは場所を測って伝えるだけ（ページの枠と同じ作り）。
 * 頭の 1 行は調べているページ（2 つ並べているときにどちらか分かるように）。
 * shown が false（ダイアログ・ページに重なるメニューが上にある）の間は隠させ、何も出さない。
 */
export function DevToolsPanel({ shown, target, report }: { shown: boolean; target: { title: string; url: string } | null; report: (rect: Rect | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // 道具の窓はページの上の view の中に描かれ、動かせる。その view の場所を足して、元の窓の中の場所にする
  const offset = useToolOffset();
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const remeasure = useRef<(() => void) | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !shown) {
      report(null);
      return;
    }
    // 見張りは今いる窓（道具の窓がページの上に重なっていれば、その view）のもので作る。元の窓のものだと、元の窓が描き直すまで届かない
    const w = (el.ownerDocument.defaultView ?? window) as Window & typeof globalThis;
    let last = '';
    let frame = 0;
    const measure = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      const next = { x: r.left + offsetRef.current.x, y: r.top + offsetRef.current.y, width: r.width, height: r.height };
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key;
      report(next.width > 0 && next.height > 0 ? next : null);
    };
    const schedule = () => {
      if (!frame) frame = w.requestAnimationFrame(measure);
    };
    measure();
    remeasure.current = measure;
    const ro = new w.ResizeObserver(schedule);
    ro.observe(el);
    w.addEventListener('resize', schedule);
    // 窓の中の上の部品（ここにあるテスト等）が出る・消えると、大きさが同じまま場所だけずれる
    const mo = new w.MutationObserver(schedule);
    const side = el.closest('aside') ?? el.ownerDocument.body;
    mo.observe(side, { childList: true, subtree: true, attributeFilter: ['class', 'style'] });
    return () => {
      remeasure.current = null;
      w.cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      w.removeEventListener('resize', schedule);
      report(null);
    };
  }, [shown, report, offset.over]);
  // 窓を動かしただけでは大きさが変わらないので、場所が変わったら測り直す
  useLayoutEffect(() => remeasure.current?.(), [offset.x, offset.y]);
  return (
    <div className="side-devtools">
      {target && (
        <div className="side-devtools-head" title={target.url}>
          {targetLabel(target)}
        </div>
      )}
      <div ref={ref} className="side-devtools-body">
        {shown && !target && <div className="empty side-empty">{t('開いているページがありません')}</div>}
      </div>
    </div>
  );
}
