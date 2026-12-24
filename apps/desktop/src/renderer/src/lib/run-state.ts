/** 実行状態の語彙（7 つ）。一覧の行・下部バー・小窓・OS 通知で同じ言葉と色を使う。 */
import { t, tc } from './i18n.js';

export type RunState = 'run' | 'wait' | 'queue' | 'ok' | 'ng' | 'stop' | 'no';
export const RUN_STATE_LABEL: Record<RunState, string> = {
  run: t('実行中'),
  wait: t('対応待ち'),
  queue: t('順番待ち'),
  ok: t('成功'),
  ng: t('失敗'),
  stop: tc('status', '中止'),
  no: t('未実行'),
};
/** 一覧の丸印の中の記号。run は CSS の回転リングなので空。 */
export const RUN_STATE_MARK: Record<RunState, string> = {
  run: '',
  wait: '!',
  queue: '',
  ok: '○',
  ng: '×',
  stop: '■',
  no: '',
};
/** 一覧の行の右端に出す状態の文と、「新しく失敗」（まだ結果を開いていない）か */
export type RowState = { state: RunState; text: string; unread: boolean };

/** 行にまとめるときの状態の重さ（前ほど人の目が要る） */
const STATE_ORDER: RunState[] = ['wait', 'run', 'queue', 'ng', 'stop', 'no', 'ok'];

/**
 * 端末ごとに走るテストの行の状態: いちばん手の掛かる端末の状態。どれか 1 つでも「新しく失敗」なら太字
 */
export function worstState(states: RowState[]): RowState {
  const top = [...states].sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state))[0];
  return { ...(top ?? { state: 'no', text: RUN_STATE_LABEL.no, unread: false }), unread: states.some((s) => s.unread) };
}
