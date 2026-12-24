/**
 * 本文に何を出すか（#1544）。結果・git の差分・テストは、見ていた画面（back）の上に detail として開き、
 * どれも閉じたら back に戻る。遷移図は人が開いたときだけ出し、閉じたあとの下地にはしない。
 */
export type BodyMode = 'map' | 'browser' | 'review' | 'change' | 'tasks';
export type BodyState = { at: BodyMode | 'detail'; back: BodyMode };

export const bodyAt = (m: BodyMode): BodyState => ({ at: m, back: m });

/** 結果・差分・テストを開く。続けて別のものを開いても、戻り先は最初に見ていた画面のまま */
export const openDetailFrom = (s: BodyState): BodyState => (s.at === 'detail' ? s : { at: 'detail', back: s.at });

/** いま出すモード。detail なのに何も開いていなければ、閉じたということなので戻り先を出す */
export const shownMode = (s: BodyState, anyOpen: boolean): BodyMode | 'detail' => (s.at === 'detail' && !anyOpen ? s.back : s.at);

/** main の browser:mode の合図で本文に出すもの。browser = ブラウザを出す、tests = 人が枠の ⋯ でブラウザを閉じた */
export type BrowserSignal = 'browser' | 'tests';
export const onBrowserSignal = (m: BrowserSignal, go: { browser: () => void; tests: () => void }): void => (m === 'browser' ? go.browser() : go.tests());
