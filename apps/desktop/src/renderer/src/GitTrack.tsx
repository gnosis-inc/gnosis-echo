import { useEffect, useRef, useState } from 'react';
import type { GitTrackCheck, GitTrackView } from '@gnosis-echo/core';
import type { SessionTreeTarget } from '../../main/chat/chat-types';
import { stateLabel, StateIcon } from './ChangeList';
import { ipcErrorMessage } from './lib/attachments';
import { ago, splitTitle } from './lib/change-list';
import { t } from './lib/i18n';
import { tokens } from './lib/tokens';
import './git-track.css';

/**
 * 左上のテスト先のアイコンの下の「git の追跡」。押すと、テスト先ごとに git の変更を追うか・AI に確かめさせるかの入・切と、
 * 最近 AI が調べた変更（状態・いつ・使ったトークン。押すとその変更の画面へ）が開く。
 * ページは native の view で DOM より上に描かれるので、開いている間は隠す（data-over-page）。外を押す・Esc で閉じる
 */
export function GitTrack(p: { tree: SessionTreeTarget[]; onCheck: (path: string, id: string) => void; onError: (message: string) => void }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [view, setView] = useState<GitTrackView | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = at !== null;
  const { onError } = p;
  useEffect(() => {
    if (!open) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => void window.echo.gitTrack().then((v) => { if (alive) setView(v); }).catch((e) => { if (alive) onError(ipcErrorMessage(e)); });
    load();
    const off = window.echo.onChangeChanged(() => { clearTimeout(timer); timer = setTimeout(load, 300); });
    const close = (e: PointerEvent) => { if (e.target instanceof Node && !panel.current?.contains(e.target) && !button.current?.contains(e.target)) setAt(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setAt(null); button.current?.focus(); } };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key);
    return () => { alive = false; clearTimeout(timer); off(); document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key); };
  }, [open, onError]);
  const targets = p.tree.filter((x) => x.track !== undefined);
  if (targets.length === 0) return null;
  const save = (work: Promise<GitTrackView>) => void work.then(setView).catch((e) => onError(ipcErrorMessage(e)));
  const toggle = () => {
    if (open) return setAt(null);
    const r = button.current!.getBoundingClientRect();
    setAt({ left: r.left, top: r.bottom + 4 });
  };
  return (
    <div className="gt">
      <button ref={button} type="button" className={`gt-open ${open ? 'on' : ''}`} aria-expanded={open} aria-haspopup="dialog" onClick={toggle}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="4" cy="3" r="1.5" /><circle cx="4" cy="11" r="1.5" /><circle cx="10" cy="5" r="1.5" /><path d="M4 4.5 V9.5 M10 6.5 C10 8.5 4 7.5 4 9.5" /></svg>
        <span>{t('git の追跡')}</span>
        <span className="gt-count">{targets.filter((x) => x.track).length}/{targets.length}</span>
      </button>
      {at && (
        <div ref={panel} className="gt-panel" role="dialog" aria-label={t('git の追跡')} data-over-page="" style={{ left: at.left, top: at.top, maxHeight: `calc(100vh - ${at.top + 12}px)` }}>
          {view?.targets.map((x) => (
            <section key={x.path} className="gt-target" aria-label={x.name}>
              <div className="gt-head">
                <b title={x.name}>{x.name}</b>
                <label><input type="checkbox" checked={x.track} aria-label={t('{name}を追跡する', { name: x.name })} onChange={(e) => save(window.echo.gitTrackSet(x.path, { track: e.target.checked }))} />{t('追跡')}</label>
                <label><input type="checkbox" checked={x.track && x.ai} disabled={!x.track} aria-label={t('{name}を AI に確かめさせる', { name: x.name })} onChange={(e) => save(window.echo.gitTrackSet(x.path, { ai: e.target.checked }))} />{t('AI の確認')}</label>
              </div>
              {x.checks.length > 0 && (
                <ul>
                  {x.checks.map((c) => (
                    <li key={c.id}>
                      {/* 置き換わった変更の画面はもう無いので、押せない行にする */}
                      <button type="button" className="gt-check" disabled={c.superseded} title={[c.title, c.message].filter(Boolean).join('\n')} onClick={() => { setAt(null); p.onCheck(x.path, c.id); }}>
                        <StateIcon state={c.state} />
                        <span className="gt-title">{splitTitle(c.title).title}</span>
                        <span className="gt-meta">{meta(c)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
          {view && (
            <footer className="gt-foot">
              <label><input type="checkbox" checked={view.away} onChange={(e) => save(window.echo.gitTrackAway(e.target.checked))} />{t('席を外している間も AI を使う')}</label>
              <span>{t('今日の AI: {n} トークン', { n: tokens(view.today) })}</span>
            </footer>
          )}
        </div>
      )}
    </div>
  );
}

const meta = (c: GitTrackCheck): string =>
  [c.superseded ? t('新しい変更に置き換え') : stateLabel(c.state), ago(c.at), ...(c.tokens ? [t('{n} トークン', { n: tokens(c.tokens) })] : [])].join(' · ');
