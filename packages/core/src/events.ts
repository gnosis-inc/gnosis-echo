import type { Step, StepRecord, TaskObserved, TaskReply, TaskTurn } from './schema';
import type { SiteMapControl, SiteMapEdge, SiteMapState } from './site-map';
import type { ImportSummary } from './model-import';
import type { Device } from './device';

/**
 * ランナー(子プロセス) → 親 の通知。stdout に JSONL で1行ずつ流す。
 * HTTPサーバを立てないのは制約「IPに穴あけできない/受信ポートを開けない」に沿うため。
 */
export type RunnerEvent =
  | { type: 'run:start'; caseId: string; title: string; totalSteps: number }
  | { type: 'step:start'; index: number; describe: string; action: string }
  | { type: 'step:end'; record: StepRecord }
  /** awaitUser。親が user:continue を返すまでランナーは止まる。 */
  | { type: 'await:user'; index: number; message: string }
  /**
   * awaitUserInput。親が user:input を返すまで止まる。
   * 2段階認証コードのように、事前に用意できない値を人から受け取るための待ち。
   */
  | { type: 'await:input'; index: number; prompt: string; timeoutMs: number }
  /**
   * 長い上限を付けた確認の手が時間切れになった（--judge-progress）。親が画面を AI に見せて、処理が進んでいるかを
   * judge:reply（同じ id）で返すまで止まる。進んでいれば同じ手をもう一度、長い上限で待つ。
   * shot は画面の写し（JPEG の base64）、aria は読み取り。親は画面に流さない（AI に渡すだけ）
   */
  | { type: 'judge:progress'; id: string; index: number; describe: string; waitedMs: number; url: string; aria: string; shot?: string }
  /**
   * expectAi（#961）。親が読んだ文字（text）と画面の写し（shot、JPEG の base64）を、points と過去の文字（past、新しい順）と一緒に
   * AI に見せ、judge:checked（同じ id）で返すまで止まる。親は画面に流さない（AI に渡すだけ）
   */
  | { type: 'judge:check'; id: string; index: number; describe: string; points: string[]; text: string; past: string[]; shot?: string }
  /**
   * タスクの節（#1002、--task-agent）。いまの画面と前の手の結果を親に見せ、task:reply（同じ id）で次の 1 手（終わりなら感想と審判）を
   * もらうまで止まる。親は画面に流さない（AI に渡すだけ）
   */
  | { type: 'task:turn'; id: string; turn: TaskTurn }
  | { type: 'run:end'; caseId: string; status: 'passed' | 'failed'; dir: string }
  /**
   * 実行中のブラウザ画面の1コマ（JPEG の base64）。UI のピクチャーインピクチャー用。
   * ヘッドレスでも「裏で何が起きているか」が見えるようにするためのもので、
   * 証拠（録画・スクショ）とは別。落としても実行結果には影響しない。
   * width / height はページの大きさ（CSS px）。手動のステップで、映した画面の上で操作してもらうのに使う。
   */
  | { type: 'frame'; caseId: string; data: string; tMs: number; width?: number; height?: number }
  /** 記録モード: 経路の再生が終わり、ブラウザでの操作を待っている。 */
  | { type: 'record:ready' }
  /** 記録モード: ブラウザでの操作が1ステップとして取れた。 */
  | { type: 'record:step'; step: Step }
  /** 記録モード: 終了（stop 指示かブラウザが閉じられた）。 */
  | { type: 'record:end' }
  /**
   * スナップショットモード: 対象状態のアクセシビリティツリー（AI生成の接地情報）。
   * login は、読んだ画面がログイン画面に見えるか（親が人にログインを頼んでから生成し直す）。
   * shot は画面の写し（JPEG の base64。会話で「止まった時の画面」を人に見せる用。撮れなければ無し）。
   */
  | { type: 'snapshot'; aria: string; url: string; login: boolean; shot?: string }
  /** 試し走りモード: 親の頼み（explore:op）への答え。同じ id で返す。 */
  | { type: 'explore:reply'; id: string; reply: ExploreReply }
  /** 試し走りモード: 画面を映している間の 1 コマ（JPEG の base64）。相談で利用者に見せる。 */
  | { type: 'explore:frame'; data: string; width: number; height: number }
  /** echo のタブにつないでいる間（--attach）: Playwright が送った CDP の言葉 1 通。アプリがそのタブに届ける */
  | { type: 'cdp:out'; data: string; channel?: string }
  /**
   * テストの実行（--test --attach）: このアカウント×端末の echo のタブを頼む。アプリはタブを開いて tab:ready（か tab:failed）を
   * 返し、以後その channel の cdp:out / cdp:in をそのタブに中継する。ブラウザ（アカウント×端末）ごとに channel を分ける
   */
  | { type: 'tab:open'; channel: string; account: string; device: Device }
  /** テストの実行（--attach）: その channel のタブはもう使わない（中継を切る。タブを閉じるかはアプリが決める） */
  | { type: 'tab:close'; channel: string }
  /** テストの実行（--attach）: これからその channel のタブを操作する（アカウントを行き来するテストで、人が見る先を替える） */
  | { type: 'tab:use'; channel: string }
  /** テストの実行（--attach）: テストの途中で人が echo のタブで操作した手（記録に挟んだ。by: 'human'） */
  | { type: 'step:human'; record: StepRecord }
  /** 探検モード: 画面の状態を 1 つ見つけた（開始画面を含む）。 */
  | { type: 'map:state'; state: SiteMapState }
  /** 探検モード: ある状態から別の状態への遷移（押した要素付き）。 */
  | { type: 'map:edge'; edge: SiteMapEdge }
  /** 探検モード: 押さなかった要素とその理由。 */
  | { type: 'map:skipped'; stateId: string; control: SiteMapControl; reason: string }
  /** 探検モード: その状態の押す候補を試し終えた（complete = 上限で途中にならなかった）。通らなかった手に古い印を付ける判断に使う */
  | { type: 'map:expanded'; stateId: string; complete: boolean }
  /** 探検モード: これから押す要素（from = いまの画面）。人がブラウザの AI の欄で見る用 */
  | { type: 'map:act'; stateId: string; control: SiteMapControl }
  /** 探検・移し替えモード: 画面を映している間の 1 コマ（JPEG の base64）。親が map:live で頼んだときだけ */
  | { type: 'map:frame'; data: string; width: number; height: number }
  /** 探検モード: 進み具合。 */
  | { type: 'map:progress'; states: number; edges: number; queued: number; elapsedMs: number }
  /** 移し替えモード: これから走らせる手（その操作の中の 1 手）。人がブラウザの AI の欄で見る用 */
  | { type: 'import:step'; id: string; describe: string }
  /** 移し替えモード: 操作（cases/ のノード）を 1 つ再生し終えた（placed = 遷移図に載せた、unplaced = 再生できず開始画面からの操作として残した） */
  | { type: 'import:node'; id: string; status: 'placed' | 'unplaced'; error?: string }
  /** 移し替えモード: 終わり。loginWall なら開始画面がログイン画面で、何も移していない */
  | { type: 'import:done'; loginWall: boolean; summary: ImportSummary | null }
  /** 探検モード: 終わり。loginWall なら開始画面がログイン画面で、地図は作っていない。 */
  | { type: 'map:done'; partial: boolean; loginWall: boolean; elapsedMs: number }
  /** ログインモード: ブラウザを開いた。利用者が手でログインするのを待っている。 */
  | { type: 'login:ready' }
  /**
   * ログインモード: ログイン用ブラウザの画面の1コマ（JPEG の base64）。
   * ブラウザは裏で動かし、アプリの画面に映して、そこで操作してもらう（login:input）。
   * width / height はページの大きさ（CSS px）。
   */
  | { type: 'login:frame'; data: string; width: number; height: number }
  /** ログインモード: ブラウザ状態を保存した。 */
  | { type: 'login:saved'; url: string }
  /** ログインモード: 保存した状態で開き直したらログイン画面だった。保存せず、ログインを待ち続ける。 */
  | { type: 'login:unconfirmed'; url: string }
  /** ログインモード: 終了（保存済み・キャンセル・ブラウザが閉じられた）。 */
  | { type: 'login:end' }
  /**
   * 通常実行（--ask-login）: 失敗したステップの時点でログイン画面に止まっていた。
   * missing = 保存済みのログイン状態が無い / expired = あったが切れている。
   * 親（デスクトップ）はこれを受けて人にログインを頼み、テストを最初からやり直す。
   */
  | { type: 'login:wall'; reason: 'missing' | 'expired'; url: string; account?: string }
  /** テストの実行（--test）: 節を始めた・終えた。notRun = 前の節が落ちて走らせなかった */
  | { type: 'unit:start'; key: string; title: string; account: string }
  /** task = タスクの節の結果（人向けの札と要約に使う） */
  | { type: 'unit:end'; key: string; status: 'passed' | 'failed' | 'notRun'; error?: string; task?: TaskObserved }
  | { type: 'log'; message: string };

/**
 * アプリの画面に映したログイン用ブラウザへの操作。座標は画面に対する割合（0〜1）。
 * パスワードもここを通るので、値はブラウザに渡すだけで、ログにも記録にも出さない。
 */
export type LoginInput =
  | {
      kind: 'mouse';
      event: 'move' | 'down' | 'up';
      x: number;
      y: number;
      button?: 'left' | 'right' | 'middle';
      /** 続けて押した回数（ダブルクリックは 2）。 */
      clickCount?: number;
    }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  /** key は KeyboardEvent.key（'a'・'Enter'・'Shift' など）。 */
  | { kind: 'key'; event: 'down' | 'up'; key: string }
  /** 貼り付け・かな漢字変換の確定など、まとめて入る文字。 */
  | { kind: 'text'; text: string }
  /**
   * 普通のブラウザの「戻る・進む・再読み込み」。映した画面にはブラウザの枠が無く、
   * Alt+← のようなブラウザ側のショートカットもページには届かないので、操作として送る。
   */
  | { kind: 'nav'; action: 'back' | 'forward' | 'reload' };

/** 親 → ランナー の制御。stdin に JSONL。 */
export type RunnerCommand =
  | { type: 'user:continue' }
  /**
   * 人が「中止」を押した。待ち（awaitUser / awaitUserInput）は中止として失敗させ、
   * 残りのステップは走らせずに結果（録画・trace）を閉じて終わる。
   * シグナルで殺さないのは、Playwright が SIGTERM を横取りしてブラウザだけ閉じ、
   * 入力待ちのランナーが残ってしまうため（録画も壊れる）。
   */
  /** unattended = 時刻のきっかけ・background = 裏の実行で、人の操作が要る手に当たった（理由の文を分ける） */
  | { type: 'run:cancel'; reason?: 'unattended' | 'background' }
  /** 探検・移し替えモード: 画面を映すかどうか（人が AI の欄で見ている間だけ on） */
  | { type: 'map:live'; on: boolean }
  /** awaitUserInput への回答。value は秘密扱い（ログ・記録に出さない）。 */
  | { type: 'user:input'; value: string }
  /** judge:progress への答え。progressing = 処理が進んでいる（延長してよい）。reason は AI の判断の短い理由 */
  | { type: 'judge:reply'; id: string; progressing: boolean; reason: string }
  /**
   * judge:check への答え。points は見ることごとの判断、unusual は過去と比べて性格が違うときの短い説明（同じなら無し）。
   * error は判断できなかった理由（AI の接続が無い等。ランナーは失敗にする）
   */
  | {
      type: 'judge:checked';
      id: string;
      points: Array<{ point: string; ok: boolean; reason: string }>;
      unusual?: string;
      error?: string;
      /** 判断した AI（モデル名） */
      by?: string;
    }
  /** task:turn への答え */
  | { type: 'task:reply'; id: string; reply: TaskReply }
  /**
   * awaitUser で止まっている間の、アプリの画面（実況）での操作。止まっているタブに伝える（--screen の実行）。
   * パスワードもここを通るので、値はブラウザに渡すだけで、ログにも記録にも出さない。
   */
  | { type: 'user:screen'; input: LoginInput }
  /** 記録モード: 確認モード（クリックで expectVisible を作る）の切替。 */
  | { type: 'record:mode'; assert: boolean }
  | { type: 'record:stop' }
  /** ログインモード: いまのブラウザ状態（Cookie / localStorage / IndexedDB）を保存する。 */
  | { type: 'login:save' }
  | { type: 'login:cancel' }
  /** ログインモード: アプリの画面での操作をログイン用ブラウザに伝える。 */
  | { type: 'login:input'; input: LoginInput }
  /**
   * ログインモード: 映す枠の大きさ（CSS px）。ログイン用ブラウザのページの大きさをこれに合わせる。
   * ログインはテストではないので、echo のウィンドウに合わせて広げてよい（相談・実行は設定の大きさのまま）。
   */
  | { type: 'login:viewport'; width: number; height: number }
  /** 試し走りモード: 頼みごと。答えは explore:reply（同じ id）で返る。1 つずつ順に処理する。 */
  | { type: 'explore:op'; id: string; op: ExploreOp }
  /** 試し走りモード: 映している画面への利用者の操作（相談中）。順に伝える。 */
  | { type: 'explore:input'; input: LoginInput }
  /** 試し走りモード: ブラウザを閉じて終わる。 */
  | { type: 'explore:end' }
  /**
   * 試し走りモード: いま流している act をやめる（仕事を止める依頼。対象の重い処理の待ちを切る）。
   * act は済んだ手を添えて ok: false で返る（済んだ手は下書きに残せる）
   */
  | { type: 'explore:cancel' }
  /** echo のタブにつないでいる間（--attach）: タブからの CDP の言葉 1 通（返事・知らせ）。Playwright に渡す */
  | { type: 'cdp:in'; data: string; channel?: string }
  /** テストの実行（--attach）: 頼まれた echo のタブを開いた（tab:open への答え） */
  | { type: 'tab:ready'; channel: string; note?: string }
  | { type: 'tab:failed'; channel: string; error: string }
  /** 頼まれたタブを、新しいブラウザでログインしながら開いている（ランナーは長めに待つ） */
  | { type: 'tab:waiting'; channel: string }
  /** テストの実行（--attach）: その channel のタブで人が操作した手（テストの記録に挟む） */
  | { type: 'human:step'; channel: string; step: { action: string; describe: string } };

/** 要素の位置（ビューポート基準の CSS px）。 */
export type ExploreBox = { x: number; y: number; w: number; h: number };

/**
 * 試し走りモード（AI が操作するブラウザ）への頼みごと。
 * - look: いまの画面を読む。AI 向けの読み取り（要素ごとに ref=e12 のような参照と位置が付く）と、shot なら写し。
 *   ref を渡すとその要素の中だけを読む
 * - zoom: 画面の一部を拡大して撮る
 * - act: ステップを順に走らせる。要素は ref でも指定でき、走らせる前に長持ちする指定（完全一致の role+名前・
 *   data-testid・aria-label・位置の selector）に直す。直した手が返る
 * - live: 画面を explore:frame で流し始める / 止める（相談で利用者に見せる）
 * - record: 利用者の操作をステップにして record:step で流し始める / 止める
 */
export type ExploreOp =
  | { op: 'look'; shot?: boolean; ref?: string }
  | { op: 'zoom'; box: ExploreBox }
  | { op: 'act'; steps: ExploreStep[] }
  | { op: 'live'; on: boolean }
  | { op: 'record'; on: boolean };

/** act に渡す手。Step と同じ形で、要素を ref（look の参照）でも指定できる。中身はランナーが確かめる。 */
export type ExploreStep = Record<string, unknown> & { ref?: string };

export type ExploreView = {
  url: string;
  title: string;
  /** 開いているタブ（current = いま操作しているタブ） */
  tabs: Array<{ url: string; title: string; current: boolean }>;
  /** AI 向けの読み取り（ref と位置つき） */
  aria: string;
  /** 画面の写し（JPEG の base64） */
  shot?: string;
  viewport: { width: number; height: number };
  /** ログイン画面に見えるか */
  login: boolean;
};

export type ExploreActResult = {
  ok: boolean;
  /** 止まった手の位置（渡した配列の中） */
  index?: number;
  error?: string;
  /** 通った手（ref は長持ちする指定に直したもの）。止まった手は含まない */
  steps: Step[];
  /** take で取り出した値（後ろの手は {{名前}} で使う） */
  took?: Record<string, string>;
};

export type ExploreReply =
  | { ok: false; error: string }
  | { ok: true; view?: ExploreView; image?: string; act?: ExploreActResult };

export function encodeLine(value: unknown): string {
  return JSON.stringify(value) + '\n';
}

/** JSONL の断片を行単位に組み立てるバッファ。 */
export function createLineSplitter(onLine: (line: string) => void) {
  let buf = '';
  return (chunk: string | Buffer) => {
    buf += chunk.toString();
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onLine(line);
    }
  };
}

/** ログイン用ブラウザを枠に合わせるときの大きさの範囲（CSS px）。狭すぎ・広すぎる枠はこの中に収める。 */
export const LOGIN_VIEWPORT_MIN = { width: 480, height: 360 } as const;
export const LOGIN_VIEWPORT_MAX = { width: 2560, height: 1600 } as const;

/** 枠の大きさを、ログイン用ブラウザに渡せる大きさ（整数・範囲内）にする。 */
export function clampLoginViewport(width: number, height: number): { width: number; height: number } {
  const fit = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(v) ? v : lo)));
  return {
    width: fit(width, LOGIN_VIEWPORT_MIN.width, LOGIN_VIEWPORT_MAX.width),
    height: fit(height, LOGIN_VIEWPORT_MIN.height, LOGIN_VIEWPORT_MAX.height),
  };
}
