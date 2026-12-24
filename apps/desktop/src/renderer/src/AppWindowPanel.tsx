import { useEffect, useState } from 'react';
import type React from 'react';
import type { CatchUpView } from '@gnosis-echo/core';
import type { AppFrame, AppWindowState } from '../../main/app/app-windows';
import { BLOCK_WORD } from './CatchUpNotice';
import { catchUpKeyOf, nextRefusal, type CatchUpRefusal } from './lib/catch-up-refusal';
import { LoginScreen, type LoginFrame } from './LoginScreen';
import './consult-screen.css';
import { t } from './lib/i18n';

const ipcMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/**
 * Electron のアプリが対象のテスト先の「アプリ」。アプリを本物のプロセスで起動し、その窓を本文に映して人がそのまま触る。
 * 窓が 2 枚以上あれば頭に並べて選ぶ。日本語入力・メニュー・ファイルのドラッグが要るときは「窓で触る」で本物の窓に切り替える
 *
 * catchUp は共有のブランチとの差（タイトルバーの「追いつく」と同じもの）。準備の手順（target.prepare）が無く、
 * 追いつくと project.yaml が変わるなら、ここにも「追いつく」を出す。古い写しのままだと準備も起動もできず、
 * 「先にビルドしてください」で行き止まりに見えていた（取り込んだリポジトリが古い版のままだった）
 */
export function AppWindowPanel({ name, catchUp = null, onCaughtUp }: { name: string; catchUp?: CatchUpView | null; onCaughtUp?: () => void }) {
  const [state, setState] = useState<AppWindowState | null>(null);
  const [frame, setFrame] = useState<LoginFrame | null>(null);
  /** 本体の上に重ねる埋め込みのページ（echo の中の echo なら、そのブラウザのページ）。場所は本体の中の CSS px */
  const [layers, setLayers] = useState<Record<string, { src: string; bounds: NonNullable<AppFrame['bounds']> }>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catching, setCatching] = useState(false);
  /**
   * 本文の「追いつく」が断られたこと。理由はここに出し、ボタンは引っ込める（タイトルバーに詳しい理由）。
   * 断られた後に一度でも追いつけない状態を見てから追いつけるに戻った（重なりを解いたなど）、
   * または取り直して状態が変わったら、ボタンを戻して理由も消す
   */
  const [refusal, setRefusal] = useState<CatchUpRefusal | null>(null);
  const [staleError, setStaleError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void window.echo.appWindowState().then((s) => alive && s && setState(s));
    const offState = window.echo.onAppWindow((s) => setState(s));
    let shownWindow = '';
    const offFrame = window.echo.onAppFrame((f) => {
      const src = `data:${f.mime ?? 'image/jpeg'};base64,${f.data}`;
      // 窓を替えたら前の窓の重ねものを捨てる
      if (f.window !== shownWindow) {
        shownWindow = f.window;
        setLayers({});
      }
      if (f.bounds === null) setFrame({ src, width: f.width, height: f.height });
      else setLayers((cur) => ({ ...cur, [f.layer]: { src, bounds: f.bounds! } }));
    });
    return () => {
      alive = false;
      offState();
      offFrame();
    };
  }, []);
  const status = state?.status ?? 'closed';
  // 映しているのはこの画面を出している間だけ
  useEffect(() => {
    if (status !== 'open') return;
    window.echo.appWatch(true);
    return () => window.echo.appWatch(false);
  }, [status]);
  useEffect(() => {
    if (status !== 'open') {
      setFrame(null);
      setLayers({});
    }
  }, [status]);
  // 消えた・隠れた埋め込みのページは重ねない（届かなくなったものは状態の並びに無い）
  const visible = Object.entries(layers).filter(([id]) => state?.layers?.includes(id));
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void fn()
      .catch((e: unknown) => setError(ipcMessage(e)))
      .finally(() => setBusy(false));
  };
  const catchUpKey = catchUpKeyOf(catchUp);
  const canFastForward = catchUp?.canFastForward === true;
  useEffect(() => {
    setRefusal((cur) => nextRefusal(cur, canFastForward, catchUpKey));
  }, [canFastForward, catchUpKey]);
  // 追いつく前の起動の失敗（「先にビルドしてください」）は、追いついたら古い。次に開くまで出さない
  const shown = error ?? refusal?.message ?? (state?.error && state.error !== staleError ? state.error : null);
  const catchUpFirst = state !== null && !state.canPrepare && catchUp?.canFastForward === true && catchUp.projectYamlChanged && !refusal;
  const catchUpNow = () => {
    setCatching(true);
    run(async () => {
      try {
        const before = state?.error ?? null;
        const key = catchUpKey;
        const r = await window.echo.gitCatchUp();
        if (!r.ok) setRefusal({ message: BLOCK_WORD[r.reason]?.() ?? r.message, key, blockedSince: false });
        onCaughtUp?.();
        if (!r.ok) return;
        setStaleError(before);
        // 追いつくと project.yaml の準備の手順が入るので、「準備する」を出し直す
        setState(await window.echo.appWindowState());
      } finally {
        setCatching(false);
      }
    });
  };

  if (status === 'closed') {
    return (
      <div className="welcome app-window" data-app-window="closed">
        <div className="w-inner">
          <h1>{name}</h1>
          {shown && !state?.preparing && <div className="uierror app-window-error">{shown}</div>}
          {state?.preparing && <pre className="app-window-log" aria-live="polite">{(state.log ?? []).join('\n')}</pre>}
          <div className="w-actions">
            {state?.preparing ? (
              <button type="button" onClick={() => run(() => window.echo.appWindowPrepareStop())}>
                {t('準備をやめる')}
              </button>
            ) : (
              <>
                {catchUpFirst && (
                  <button type="button" className="primary" disabled={busy} onClick={catchUpNow}>
                    {t('追いつく')} ↓{catchUp?.behind.toLocaleString()}
                  </button>
                )}
                <button type="button" className={catchUpFirst ? undefined : 'primary'} disabled={busy || state === null} onClick={() => { setStaleError(null); run(() => window.echo.appWindowOpen().then(setState)); }}>
                  {busy && !catching ? t('起動中') : t('アプリを開く')}
                </button>
                {state?.canPrepare && (
                  <button type="button" disabled={busy} onClick={() => { setStaleError(null); run(() => window.echo.appWindowPrepare().then(setState)); }}>
                    {t('準備する')}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  const pages = state?.pages ?? [];
  const aspect = frame ? frame.width / frame.height : 1.6;
  return (
    <section className="cframe app-window" data-app-window={state?.shown ? 'shown' : status} aria-label={name} style={{ '--ar': aspect } as React.CSSProperties}>
      <div className="cframe-head app-window-head">
        {pages.length > 1
          ? pages.map((p) => (
              <button key={p.id} type="button" className={`app-window-tab ${p.id === state?.page ? 'on' : ''}`} aria-pressed={p.id === state?.page} onClick={() => window.echo.appWatch(true, p.id)}>
                {p.title || t('窓')}
              </button>
            ))
          : <span className="cframe-text">{pages[0]?.title || name}</span>}
        <span className="sp" />
        {state?.shown ? (
          <button type="button" className="link" onClick={() => run(() => window.echo.appWindowShown(false))}>
            {t('echo に戻す')}
          </button>
        ) : state?.canShow === false ? null : (
          <button type="button" className="link" disabled={status !== 'open'} onClick={() => run(() => window.echo.appWindowShown(true))}>
            {t('窓で触る')}
          </button>
        )}
        <button type="button" className="link" onClick={() => run(() => window.echo.appWindowClose())}>
          {t('アプリを閉じる')}
        </button>
      </div>
      {(shown || state?.note) && <div className={shown ? 'uierror' : 'notice'}>{shown ?? state?.note}</div>}
      <div className="cframe-body">
        <div className="cframe-screen">
          {state?.shown ? (
            <div className="app-window-away">{t('窓で触っています')}</div>
          ) : (
            <LoginScreen frame={frame} aspect={aspect} blankText={status === 'starting' ? t('起動中') : t('画面を映しています…')} label={name} onInput={(i) => window.echo.appInput(i)}>
              {frame &&
                visible.map(([id, l]) => (
                  <img
                    key={id}
                    className="app-window-layer"
                    src={l.src}
                    alt=""
                    draggable={false}
                    style={{ left: `${(l.bounds.x / frame.width) * 100}%`, top: `${(l.bounds.y / frame.height) * 100}%`, width: `${(l.bounds.width / frame.width) * 100}%`, height: `${(l.bounds.height / frame.height) * 100}%` }}
                  />
                ))}
            </LoginScreen>
          )}
        </div>
      </div>
    </section>
  );
}
