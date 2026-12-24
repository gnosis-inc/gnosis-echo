import type { ReactNode } from 'react';
import { t } from './lib/i18n';
import type { RunState } from './lib/run-state';
import './run-bar.css';

/**
 * テストの実行の帯。echo のタブで走るテストは、本物のタブを中央の画面にそのまま見せるので、
 * 写しの小窓は出さず、進み具合・対応待ち・終わった結果だけをこの帯に出す（#1420）。
 * ブラウザを見ている間はページの上に浮かせ、ほかの画面では上端に行として置く（置き場は NoticeLayer #1547）
 */
export function RunBar(props: {
  state: RunState;
  head: string;
  /** 今のケースの名前と手（終わったら空） */
  text: string;
  progress: { done: number; total: number } | null;
  /** テストのタブを見ていないとき、そのタブへ移る（見ていれば null） */
  onShowTab: (() => void) | null;
  /** 終わったら結果へ（失敗があれば失敗したものへ） */
  result: { label: string; open: () => void } | null;
  onClose: (() => void) | null;
  /** 対応待ちの案内と入力欄（無ければ null） */
  awaitBox: ReactNode;
}) {
  return (
    <div className={`run-bar ${props.state}`} data-testid="run-bar">
      <div className="run-bar-row">
        <i className={`sdot ${props.state}`} />
        <span className="run-bar-head">{props.head}</span>
        {props.text && (
          <span className="run-bar-text" title={props.text}>
            {props.text}
          </span>
        )}
        {props.progress && props.progress.total > 0 && (
          <span className="run-bar-prog">
            {props.progress.done}/{props.progress.total}
          </span>
        )}
        <span className="sp" />
        {props.onShowTab && (
          <button className="link" onClick={props.onShowTab}>
            {t('テストのタブを見る')}
          </button>
        )}
        {props.result && (
          <button className="link" onClick={props.result.open}>
            {props.result.label}
          </button>
        )}
        {props.onClose && (
          <button className="link" onClick={props.onClose}>
            {t('閉じる')}
          </button>
        )}
      </div>
      {props.awaitBox}
    </div>
  );
}
