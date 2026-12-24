import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from './lib/i18n';

/**
 * 画像の拡大表示。クリックか Esc で閉じる。
 * 出現アニメで transform を使う親（会話の欄など）の中でも画面全体に重なるよう body に出す。
 */
export function Lightbox(props: { src: string; caption?: ReactNode; onClose: () => void }) {
  // 出す先は、呼んだ部品がいる窓の body（右の欄を別窓に出しているときは別窓）。ページの上に重ねた会話の窓からは、
  // 小さな窓の中でなく元の窓いっぱいに出す（data-over-page でページを隠す）
  const [body, setBody] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [props.onClose]);

  return (
    <>
      <span hidden ref={(el) => setBody(el ? (el.ownerDocument.body.dataset.over ? document.body : el.ownerDocument.body) : null)} />
      {body &&
        createPortal(
          <div className="sb-lb" data-over-page="" onClick={props.onClose} role="dialog" aria-label={t('画像を拡大表示')}>
            <img src={props.src} alt="" />
            {props.caption && <figcaption>{props.caption}</figcaption>}
          </div>,
          body,
        )}
    </>
  );
}

/** クリックで拡大できる画像。 */
export function ZoomableImage(props: {
  src: string;
  alt: string;
  className?: string;
  caption?: ReactNode;
  zoomed: boolean;
  onZoom: (open: boolean) => void;
}) {
  return (
    <>
      <img
        className={props.className}
        src={props.src}
        alt={props.alt}
        title={t('クリックで拡大')}
        onClick={() => props.onZoom(true)}
      />
      {props.zoomed && <Lightbox src={props.src} caption={props.caption ?? props.alt} onClose={() => props.onZoom(false)} />}
    </>
  );
}
