import { useState } from 'react';
import type { Camera, Size } from './lib/camera';
import type { MapLayout, LayoutSpec } from './lib/map-layout';
import { minimapBounds, centerCamera } from './lib/map-minimap';
import { t } from './lib/i18n';

/** 図全体と視点を同時に出す。押す・ドラッグで移動、矢印キーでも動かせる。 */
export function MapMinimap(p: {
  layout: MapLayout; spec: LayoutSpec; box: Size; camera: Camera; selected: Set<string>; active: string | null;
  onMove: (c: Camera) => void; onFit: () => void;
}) {
  const [drag, setDrag] = useState<{ id: number; bounds: ReturnType<typeof minimapBounds> } | null>(null);
  const bounds = drag?.bounds ?? minimapBounds(p.layout, p.box, p.camera);
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    p.onMove(centerCamera(p.camera, p.box, {
      x: bounds.x + (e.clientX - r.left) / r.width * bounds.w,
      y: bounds.y + (e.clientY - r.top) / r.height * bounds.h,
    }));
  };
  return (
    <svg className="mp-minimap" viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`} preserveAspectRatio="none"
      role="button" tabIndex={0} aria-label={t('全体図から移動')}
      onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => { e.stopPropagation(); p.onFit(); }}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.button !== 0) return;
        setDrag({ id: e.pointerId, bounds });
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => { e.stopPropagation(); if (drag?.id === e.pointerId) move(e); }}
      onPointerUp={(e) => { e.stopPropagation(); setDrag(null); }}
      onPointerCancel={() => { setDrag(null); }}
      onKeyDown={(e) => {
        const delta: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
        const d = delta[e.key];
        if (d) {
          e.preventDefault();
          p.onMove({ ...p.camera, x: p.camera.x + d[0] * p.box.w / 2, y: p.camera.y + d[1] * p.box.h / 2 });
        } else if (['Home', 'Enter', ' '].includes(e.key)) { e.preventDefault(); p.onFit(); }
      }}>
      <title>{t('全体図から移動')}</title>
      {[...p.layout.pos].map(([id, pos]) => <rect key={id} {...pos} width={p.spec.cardW} height={p.spec.cardH} className={`${p.selected.has(id) ? 'selected' : ''} ${p.active === id ? 'active' : ''}`} vectorEffect="non-scaling-stroke" />)}
      <rect className="viewport" x={-p.camera.x / p.camera.k} y={-p.camera.y / p.camera.k}
        width={p.box.w / p.camera.k} height={p.box.h / p.camera.k} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
