import { useEffect, useMemo, useState } from 'react';
import './download-viewer.css';
import { t } from './lib/i18n.js';

/** main の result:download-view が返すもの。 */
export type DownloadView = {
  name: string;
  bytes: number;
  /** 形式の名前（Excel・PDF など）。読めなかったら無い。 */
  kindLabel?: string;
  /** 取り出した中身（確認 expectDownload が比べるのと同じもの）。 */
  text?: string;
  /** 長すぎて途中で切った。 */
  truncated?: boolean;
  /** 読めなかった理由。 */
  error?: string;
  /** 画像なら data URL。 */
  image?: string;
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

/** 強調するのは先頭のこの数まで（巨大なファイルで画面が固まらないように）。 */
const MAX_MARKS = 500;

/**
 * テストがダウンロードしたファイルの中身を echo の中で見る。
 * 見せるのは「確認（expectDownload）が比べる文字」そのもの。探す欄に文字を入れると、
 * その確認が通るかどうか（含まれているか）がその場で分かる。
 */
export function DownloadViewer(props: {
  view: DownloadView | null;
  loadError: string | null;
  onReveal: () => void;
  onClose: () => void;
}) {
  const { view } = props;
  const [query, setQuery] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.onClose]);

  const text = view?.text?.normalize('NFC') ?? '';
  const q = query.normalize('NFC');
  const pieces = useMemo(() => {
    if (!q || !text) return null;
    const out: Array<{ s: string; mark: boolean }> = [];
    let at = 0;
    let marks = 0;
    for (;;) {
      const i = text.indexOf(q, at);
      if (i < 0 || marks >= MAX_MARKS) break;
      if (i > at) out.push({ s: text.slice(at, i), mark: false });
      out.push({ s: q, mark: true });
      marks++;
      at = i + q.length;
    }
    out.push({ s: text.slice(at), mark: false });
    return { out, marks };
  }, [text, q]);

  // 最初に見つかった所まで送る（scrollIntoView だと後ろの画面まで動くので、枠の中だけを動かす）
  useEffect(() => {
    const pre = document.querySelector<HTMLElement>('.dv-text');
    const mark = pre?.querySelector<HTMLElement>('mark');
    if (pre && mark) {
      pre.scrollTop = Math.max(0, mark.offsetTop - pre.clientHeight / 2);
      pre.scrollLeft = Math.max(0, mark.offsetLeft - 40);
    }
  }, [pieces]);

  return (
    <div className="modal-back" onClick={props.onClose}>
      <div className="modal dv" onClick={(e) => e.stopPropagation()}>
        <div className="dv-head">
          <h3>
            📄 {view?.name ?? t('受け取ったファイル')}
            {view && (
              <span className="dv-meta">
                {view.kindLabel ?? t('形式不明')} · {formatBytes(view.bytes)}
              </span>
            )}
          </h3>
          <button className="link" onClick={props.onReveal} title={t('ファイルが置いてあるフォルダを開く')}>
            {t('フォルダで見る')}
          </button>
          <button onClick={props.onClose}>{t('閉じる')}</button>
        </div>

        {props.loadError && <div className="uierror">{props.loadError}</div>}
        {!view && !props.loadError && <div className="dv-empty">{t('読み込んでいます…')}</div>}

        {view?.image && <img className="dv-image" src={view.image} alt={view.name} />}

        {view && view.text !== undefined && (
          <>
            <div className="dv-find">
              <input
                type="text"
                value={query}
                autoFocus
                placeholder={t('確かめたい文字（例: 渋谷店,1200）')}
                onChange={(e) => setQuery(e.target.value)}
              />
              {q && pieces && (
                <span className={pieces.marks > 0 ? 'dv-hit ok' : 'dv-hit ng'}>
                  {pieces.marks > 0
                    ? pieces.marks >= MAX_MARKS
                      ? t('✓ 含まれています（{n} か所以上）', { n: MAX_MARKS })
                      : t('✓ 含まれています（{n} か所）', { n: pieces.marks })
                    : t('✗ 含まれていません')}
                </span>
              )}
            </div>
            {view.truncated && <p className="dv-hint">{t('途中までを表示しています')}</p>}
            <pre className="dv-text">
              {pieces
                ? pieces.out.map((p, i) => (p.mark ? <mark key={i}>{p.s}</mark> : <span key={i}>{p.s}</span>))
                : text || t('（文字がありません）')}
            </pre>
          </>
        )}

        {view && view.text === undefined && !view.image && (
          <div className="dv-empty">
            {t('中身は表示できません')}{view.error ? `: ${view.error}` : ''}
          </div>
        )}
      </div>
    </div>
  );
}
