import { useEffect, useRef, useState } from 'react';
import type { CatchUpView } from '@gnosis-echo/core';
import './catch-up-notice.css';
import { t } from './lib/i18n';

/**
 * タイトルバーに出す、echo が追うブランチとの差（#989）。どの画面にいても見えるように、git タブではなくここに置く。
 * 追うブランチの名前はいつも出す（今どのブランチを見ているかを 1 か所で分かるように）。出すのは状態と操作だけ（説明文は置かない）。
 *
 * - 手元が追うブランチと別のブランチ: 追うブランチの名前と「追うブランチと違うブランチです」。切り替えも追いつきもしない
 * - 遅れていて早送りできる: 「↓N テスト +M」。追いつくのはアプリ本体が自動で行う（#1468。実行中・組み立て中は終わってから）
 * - 早送りできない: 「↓N」と理由。押すと重なるファイルの一覧
 * - 取得できなかった: 控えめな印。押すと理由・最後に取得できた時刻・「もう一度」
 *
 * 開いた中身はページ（native の view）より上に出ないので、開いている間は data-over-page でページを隠す（更新のお知らせと同じ）
 */
/** 理由は機械が読む値で届くので、言葉は画面の側で決める（画面の言語に合わせる） */
export const BLOCK_WORD: Record<string, () => string> = {
  'in-progress': () => t('マージ・rebase の途中です'),
  detached: () => t('ブランチに乗っていません'),
  diverged: () => t('手元にも新しいコミットがあります'),
  overlap: () => t('手元の変更と重なります'),
  'no-commits': () => t('まだコミットがありません'),
  'other-branch': () => t('追うブランチと違うブランチです'),
};
const FETCH_WORD: Record<string, () => string> = {
  auth: () => t('認証で取得できませんでした'),
  network: () => t('つながらず取得できませんでした'),
  'not-found': () => t('リモートが見つかりませんでした'),
  timeout: () => t('時間内に取得できませんでした'),
  'no-remote': () => t('リモートがありません'),
  other: () => t('取得できませんでした'),
};

export function CatchUpNotice(p: { state: CatchUpView | null; onChanged: () => void }) {
  const { state } = p;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!state) return null;
  const failed = state.fetchFailure;
  // リモートが無いだけなら何も出さない。リモートはあるが一度も取得できていない（比べる相手がまだ無い）ときは失敗を出す
  if (!state.target && (!failed || failed.kind === 'no-remote')) return null;

  const retry = async () => {
    try {
      await window.echo.gitFetch();
    } catch {
      /* 失敗は状態（fetchFailure）として出る */
    } finally {
      p.onChanged();
    }
  };

  const other = state.block === 'other-branch';
  // 別のブランチにいるときの遅れの数は、そのブランチとの差なので出さない
  const behind = state.behind > 0 && !other;
  const blockCode = state.block;
  const blockMessage = blockCode ? (BLOCK_WORD[blockCode]?.() ?? state.blockMessage) : null;
  const failedText = failed ? (FETCH_WORD[failed.kind]?.() ?? failed.message) : '';
  const overlaps = state.overlaps;
  const canFf = state.canFastForward;
  const added = state.tests.added.length;

  return (
    <div className="cu-wrap" ref={wrapRef}>
      <button
        className={`cu-pill ${behind || other ? 'on' : 'quiet'}`}
        aria-expanded={open}
        title={behind ? t('{target} より {n} コミット遅れ', { target: state.target ?? '', n: state.behind.toLocaleString() }) : failed ? failedText : (state.target ?? '')}
        onClick={() => setOpen((o) => !o)}
      >
        {state.target && <span className="cu-track">{state.target}</span>}
        {other ? (
          <span className="cu-block">{t('追うブランチと違うブランチです')}</span>
        ) : behind ? (
          <>
            <span className="cu-num">↓{state.behind.toLocaleString()}</span>
            {added > 0 && <span className="cu-tests">{t('テスト +{n}', { n: added })}</span>}
            {!canFf && <span className="cu-block">{t('早送りできません')}</span>}
          </>
        ) : failed ? (
          <span className="cu-fail">{t('取得できませんでした')}</span>
        ) : null}
        {state.fetching && <span className="cu-spin" aria-label={t('取得中')} />}
      </button>
      {open && (
        <div className="cu" role="status" data-over-page="">
          <dl className="cu-rows">
            <dt>{t('追うブランチ')}</dt>
            <dd>
              <code>{state.target ?? '—'}</code>
            </dd>
            <dt>{t('いまのブランチ')}</dt>
            <dd>
              <code>{state.branch ?? '—'}</code>
            </dd>
            {behind && (
              <>
                <dt>{t('遅れ')}</dt>
                <dd>{t('{n} コミット', { n: state.behind.toLocaleString() })}</dd>
                <dt>{t('テスト')}</dt>
                <dd>{t('追加 {a}・変更 {c}・削除 {d}', { a: added, c: state.tests.changed.length, d: state.tests.removed.length })}</dd>
                {state.projectYamlChanged && (
                  <>
                    <dt>project.yaml</dt>
                    <dd>{t('変わる')}</dd>
                  </>
                )}
              </>
            )}
            <dt>{t('最後の取得')}</dt>
            <dd>{state.fetchedAt ? new Date(state.fetchedAt).toLocaleString() : '—'}</dd>
          </dl>
          {failed && <div className="cu-ng">{failedText}{failed.detail ? `: ${failed.detail}` : ''}</div>}
          {(behind || other) && blockMessage && !canFf && <div className="cu-ng">{blockMessage}</div>}
          {behind && !canFf && overlaps.length > 0 && (
            <ul className="cu-files">
              {overlaps.slice(0, 50).map((f) => (
                <li key={f}>
                  <code>{f}</code>
                </li>
              ))}
              {overlaps.length > 50 && <li className="cu-more">{t('ほか {n} 件', { n: overlaps.length - 50 })}</li>}
            </ul>
          )}
          <div className="cu-btns">
            <button disabled={state.fetching} onClick={() => void retry()}>
              {t('もう一度取得')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
