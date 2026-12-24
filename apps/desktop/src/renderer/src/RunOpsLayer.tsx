import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AiOpsList } from './AiBrowserPane';
import { useOverPage } from './OverPage';
import type { AiBrowserView } from '../../main/browser/ai-browsers';
import { t } from './lib/i18n.js';

const GAP = 8;
/** 右の端との間。ページのスクロールバーを隠さない */
const RIGHT = 24;
const WIDTH = 260;
const HEIGHT = 360;

/**
 * テストの実行のタブで、上の列のボタンを押したときだけ出す操作の一覧。ページの右上に重ねる（右下はペットと実況の小窓の場所）。
 * 前はタブの横に 240px の列をいつも出していたので、テストのタブを見るたびにページの幅が変わって並びが崩れた（#1525）。
 *
 * ページの置き場（BrowserFrame の .bf-stage）の中に置く。overPage = ページ（native の view）が見えているか
 */
export function RunOpsLayer({ view, overPage, onClose }: { view: AiBrowserView; overPage: boolean; onClose: () => void }) {
  const homeRef = useRef<HTMLDivElement>(null);
  const host = useMemo(() => {
    const d = document.createElement('div');
    d.className = 'run-ops-host';
    return d;
  }, []);
  const [area, setArea] = useState({ x: 0, y: 0, width: 0, height: 0 });
  // 左の欄の幅・上の帯の高さが変わると位置だけ動くことがあるので、描くたびにも測る（変わったときだけ直す）
  const measure = () => {
    const r = homeRef.current?.getBoundingClientRect();
    if (r) setArea((a) => (a.x === r.left && a.y === r.top && a.width === r.width && a.height === r.height ? a : { x: r.left, y: r.top, width: r.width, height: r.height }));
  };
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(homeRef.current!);
    return () => ro.disconnect();
  }, []);
  const width = Math.max(0, Math.min(WIDTH, area.width - GAP - RIGHT));
  const height = Math.max(0, Math.min(HEIGHT, area.height - GAP * 2));
  const ready = width > 0 && height > 0;
  const { over, failed } = useOverPage({
    kind: 'ops',
    node: host,
    home: homeRef,
    wanted: overPage && ready,
    rect: ready ? { x: area.x + area.width - RIGHT - width, y: area.y + GAP, width, height } : null,
  });
  return (
    <div ref={homeRef} className="run-ops-home">
      {createPortal(
        <section className="run-ops" aria-label={t('操作の一覧')} data-keep-out={failed ? '' : undefined} style={over ? { inset: 0 } : { top: GAP, right: RIGHT, width, height }}>
          <header className="run-ops-head">
            {t('操作の一覧')}
            <button type="button" className="bf-icon" title={t('閉じる')} aria-label={t('閉じる')} onClick={onClose}>
              <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
            </button>
          </header>
          <AiOpsList view={view} />
        </section>,
        host,
      )}
    </div>
  );
}
