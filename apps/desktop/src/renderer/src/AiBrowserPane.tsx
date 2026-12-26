import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { AiBrowserKind, AiBrowserView } from '../../main/browser/ai-browsers';
import { ExploreUsage } from './ExploreUsage.js';
import { t } from './lib/i18n.js';

/** 種類の名前（左の欄の行と頭に添える） */
export const AI_KIND_LABEL: Record<AiBrowserKind, string> = {
  explore: t('探検'),
  job: t('仕事'),
  check: t('確かめ'),
  look: t('画面を読む'),
  import: t('移し替え'),
  run: t('実行'),
};

/**
 * echo-browser の左の欄「AI」で選んだ、AI が裏で動かしているブラウザ（探検・仕事・確かめ・画面読み・移し替え・実行）を映す。
 *
 * - ページは AI のもの。人は見るだけで、ここからは操作しない（相談中の仕事は App が相談の画面に替える）
 * - 映すのはこれを出している間だけ（ai:watch）。操作の列はずっと届いている。終わったら最後のコマのまま
 * - 右に AI がした操作（読んだ・押した・入れたと、その結果）を起きた順に。いちばん下が今
 */
export function AiBrowserPane({
  view,
  accountLabel,
  onStop,
  onClear,
}: {
  view: AiBrowserView;
  accountLabel: string | null;
  /** 止められるもの（探検・移し替え・仕事・実行）だけ */
  onStop: (() => void) | null;
  onClear: () => void;
}) {
  const [frame, setFrame] = useState<{ src: string; width: number; height: number } | null>(null);

  useEffect(() => setFrame(null), [view.id]);
  useEffect(() => {
    if (!view.running || !view.canWatch) return;
    const off = window.echo.onAiFrame((f) => {
      if (f.id === view.id) setFrame({ src: `data:image/jpeg;base64,${f.data}`, width: f.width, height: f.height });
    });
    void window.echo.aiWatch(view.id, true);
    return () => {
      off();
      void window.echo.aiWatch(view.id, false);
    };
  }, [view.id, view.running, view.canWatch]);

  const ar = frame ? frame.width / frame.height : 16 / 10;
  const blank = !view.canWatch ? t('画面は映せません') : view.running ? t('画面を映しています…') : t('終わりました');
  return (
    <section className="aix" aria-label={t('AI の{kind}', { kind: AI_KIND_LABEL[view.kind] })}>
      <div className="bf-bar aix-bar">
        <i className={`sdot ${view.waiting ? 'wait' : view.running ? 'run' : 'ok'}`} />
        <span className="aix-title">
          {AI_KIND_LABEL[view.kind]}
          {view.title !== AI_KIND_LABEL[view.kind] && (
            <>
              <span className="bside-sep">·</span>
              {view.title}
            </>
          )}
          {accountLabel && (
            <>
              <span className="bside-sep">·</span>
              {accountLabel}
            </>
          )}
        </span>
        <span className="aix-count">
          {(view.limit || view.count) && (
            <>
              {view.limit ? <ExploreUsage usage={{ count: view.count, startedAt: view.limit.startedAt, limitMs: view.limit.ms, endedAt: view.endedAt }} /> : view.count}
              <span className="bside-sep">·</span>
            </>
          )}
          {t('{n} 操作', { n: view.ops.length })}
        </span>
        <span className="sp" />
        {view.running ? (
          onStop && (
            <button type="button" className="link" onClick={onStop}>
              {t('止める')}
            </button>
          )
        ) : (
          <button type="button" className="link" onClick={onClear}>
            {t('閉じる')}
          </button>
        )}
      </div>
      <div className="aix-body">
        <div className="aix-stage">
          <div className="aix-screen" style={{ '--ar': ar } as React.CSSProperties}>
            {frame ? <img src={frame.src} alt={t('AI が見ている画面')} draggable={false} /> : <div className="live-blank">{blank}</div>}
          </div>
        </div>
        <AiOpsList view={view} />
      </div>
    </section>
  );
}

/**
 * AI がした操作の列（読んだ・押した・入れたと、その結果）を起きた順に。いちばん下が今。
 * 写しの横（AiBrowserPane）と、テストの実行のタブの上（RunOpsLayer。ボタンで開く）に出す
 */
export function AiOpsList({ view }: { view: AiBrowserView }) {
  const list = useRef<HTMLOListElement>(null);
  // 下に着いているときだけ新しい行に付いていく（読み返している間は動かさない）
  const atBottom = useRef(true);
  const last = view.ops[view.ops.length - 1];
  useEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [view.id, view.ops.length, last?.result]);
  return (
    <ol
      className="aix-ops"
      ref={list}
      aria-label={t('AI がした操作')}
      onScroll={(e) => {
        const el = e.currentTarget;
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {view.ops.map((o, i) => (
        <li key={i} className={`aix-op ${o.kind ?? (o.result ? '' : 'now')}`}>
          {o.at && <span className="aix-op-at">{o.at}</span>}
          <span className="aix-op-label">{o.label}</span>
          <span className="aix-op-result">{o.result ?? '…'}</span>
        </li>
      ))}
    </ol>
  );
}
