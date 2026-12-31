import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from './lib/i18n.js';
import { dragPx } from './lib/ui-zoom.js';
import { readJson, useHomeArea, useHost, writeJson } from './FloatHome';
import { useOverPage } from './OverPage';
import { clampPetPlace, petCardRect, type PetPlace, type PetSize } from './lib/pet-place.js';

/**
 * echo のペット（#1436）。AI との会話の入口で、本文の右下に住む。押すと上に会話の窓を開く（もう一度押すと閉じる）。
 * 右のタブの列をやめてブラウザを広げたので、会話はいつもここから。
 *
 * - 顔（実況の小窓と同じペット「echo」）で会話の様子を知らせる: idle まどろみ・busy 考え中・ask 聞きたいことがある（？と点）・reply 閉じている間に返事が来た（はねる）
 * - ドラッグで好きな所へ動かせる（場所は覚える）。ダブルクリックで右下に戻す
 * - 会話の窓は左上（ペットが左にいれば右上）の角で大きさを変えられる（覚える）
 * - ページは native の view で DOM より上に描かれるので、ページが見えている間はペットと窓をページの上の view に重ねる（OverPage.tsx。
 *   ページの大きさは変えない #1525）。重ねられなかったときだけ data-keep-out でページをその分切る
 * - 窓を閉じても中身（書きかけの文・添付・選んだ会話）は消さない。隠すだけ
 */
export type ChatMood = 'idle' | 'busy' | 'ask' | 'reply';

const PLACE_KEY = 'echo.petPlace';
const SIZE_KEY = 'echo.petSize';
const DEFAULT_PLACE: PetPlace = { right: 10, bottom: 2 };
const DEFAULT_SIZE: PetSize = { width: 400, height: 560 };
/** ペットの大きさ（px）。変えたら styles.css の、ペットをよける余白（82px = この大きさ + 右の 10 + すき間 8）も合わせる */
export const PET_PX = 64;

const moodLabel = (mood: ChatMood): string =>
  mood === 'busy' ? t('考えています') : mood === 'ask' ? t('聞きたいことがあります') : mood === 'reply' ? t('返事が来ています') : '';

/**
 * overPage = ページ（native の view）が見えているか（見えている間は上に重ねる）。front = 会話の窓が道具の窓より前か。
 * beside = 同じ場所に浮かべる道具の窓（会話の窓が開いていれば、その場所を渡してよけてもらう）
 */
export function EchoPet({ open, onToggle, mood, face, overPage, front, onFront, beside, children }: { overPage: boolean; front: boolean; onFront: () => void; beside: (chat: { x: number; y: number; width: number; height: number } | null) => ReactNode; open: boolean; onToggle: (open: boolean) => void; mood: ChatMood; face: ReactNode; children: ReactNode }) {
  const homeRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<PetPlace>(() => readJson(PLACE_KEY, DEFAULT_PLACE));
  const [size, setSize] = useState<PetSize>(() => readJson(SIZE_KEY, DEFAULT_SIZE));
  const { home, origin } = useHomeArea(homeRef);
  const at = home.width > 0 ? clampPetPlace(place, home, PET_PX) : place;
  const card = petCardRect(at, size, home, PET_PX);

  const ready = home.width > 0;
  const cardHost = useHost();
  const petHost = useHost();
  const cardOver = useOverPage({
    kind: 'chat',
    node: cardHost,
    home: homeRef,
    wanted: overPage && ready,
    rect: open ? { x: origin.x + card.x, y: origin.y + card.y, width: card.width, height: card.height } : null,
  });
  const petOver = useOverPage({
    kind: 'pet',
    node: petHost,
    home: homeRef,
    wanted: overPage && ready,
    rect: { x: origin.x + home.width - at.right - PET_PX, y: origin.y + home.height - at.bottom - PET_PX, width: PET_PX, height: PET_PX },
  });

  // ドラッグ（4px 動くまでは押しただけ）。重ねた view はドラッグに付いて動くので、動いた量は画面の座標（screenX / Y）で測る
  const drag = useRef<{ x: number; y: number; from: PetPlace; moved: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.screenX, y: e.screenY, from: at, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = dragPx(d.x, e.screenX);
    const dy = dragPx(d.y, e.screenY);
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    setPlace(clampPetPlace({ right: d.from.right - dx, bottom: d.from.bottom - dy }, home, PET_PX));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    drag.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    if (!d) return;
    if (d.moved) writeJson(PLACE_KEY, at);
    else onToggle(!open);
  };

  // 窓の大きさ（ペットから遠い方の上の角で）
  const resize = useRef<{ x: number; y: number; from: PetSize } | null>(null);
  const onResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resize.current = { x: e.screenX, y: e.screenY, from: size };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = resize.current;
    if (!r) return;
    const dx = dragPx(r.x, e.screenX) * (card.side === 'left' ? 1 : -1);
    const dy = dragPx(r.y, e.screenY) * (card.below ? 1 : -1);
    setSize({ width: Math.max(300, r.from.width + dx), height: Math.max(280, r.from.height + dy) });
  };
  const onResizeUp = (e: React.PointerEvent<HTMLDivElement>) => {
    resize.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    writeJson(SIZE_KEY, size);
  };

  const label = moodLabel(mood);
  const name = label ? `${t('echo と話す')} · ${label}` : t('echo と話す');
  return (
    <div ref={homeRef} className="echo-pet-home">
      {createPortal(
        <div
          className={`echo-pet-card ${open ? 'on' : ''} ${front ? 'front' : ''}`}
          data-keep-out={open && cardOver.failed ? '' : undefined}
          role="dialog"
          aria-label={t('会話')}
          aria-hidden={!open}
          style={cardOver.over ? { inset: 0 } : { left: card.x, top: card.y, width: card.width, height: card.height }}
          onPointerDownCapture={onFront}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.defaultPrevented && (e.target as HTMLElement).tagName !== 'SELECT') onToggle(false);
          }}
        >
          <div
            className={`echo-pet-resize ${card.side === 'left' ? 'r' : 'l'} ${card.below ? 'b' : 't'}`}
            role="separator"
            aria-label={t('会話の窓の大きさ')}
            title={t('会話の窓の大きさ')}
            onPointerDown={onResizeDown}
            onPointerMove={onResizeMove}
            onPointerUp={onResizeUp}
            onDoubleClick={() => (setSize(DEFAULT_SIZE), writeJson(SIZE_KEY, DEFAULT_SIZE))}
          />
          {children}
        </div>,
        cardHost,
      )}
      {createPortal(
        <button
          type="button"
          className={`echo-pet mood-${mood} ${open ? 'open' : ''}`}
          data-keep-out={petOver.failed ? '' : undefined}
          data-pet=""
          aria-label={name}
          title={name}
          aria-expanded={open}
          style={{ ...(petOver.over ? { left: 0, top: 0 } : { right: at.right, bottom: at.bottom }), width: PET_PX, height: PET_PX }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onToggle(!open);
            }
          }}
          onDoubleClick={() => (setPlace(DEFAULT_PLACE), writeJson(PLACE_KEY, DEFAULT_PLACE))}
        >
          {face}
          {mood === 'ask' && <i className="sb-dot ask echo-pet-dot" />}
        </button>,
        petHost,
      )}
      {beside(open && home.width > 0 ? { x: card.x, y: card.y, width: card.width, height: card.height } : null)}
    </div>
  );
}
