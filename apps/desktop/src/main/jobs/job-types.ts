import type { ExploreBox, Step } from '@gnosis-echo/core';

/**
 * 設計の仕事（job）= 計画で「作る」になった確認項目 1 件を、AI が独立に組み立てる単位。
 *
 * 会話（chat）は項目を払い出すところまで。以降は仕事ごとに裏のブラウザで
 * 生成 → 試し走り → 直す を進め、困ったら「相談」を出してその仕事だけが答えを待つ。
 * 他の仕事は止まらない。
 *
 * 置き場所はアプリ設定領域（会話と同じ、プロジェクトごと）。プロジェクトの共有資産には入れない
 * （作りかけのノードが git に混ざって他の人の checkout を汚さないため）。ノードのファイルは
 * 今までどおり設計が終わった時に作る（保留でも残す）。
 */

/**
 * 仕事の状態。
 * queued = 順番待ち、designing = 設計中（ブラウザを開いている）、consulting = 相談の答え待ち（ブラウザは閉じている）、
 * passed / fixed / held = 終わってノードを保存した、failed = 作れなかった、stopped = 止めた
 */
export type JobStatus = 'queued' | 'designing' | 'consulting' | 'passed' | 'fixed' | 'held' | 'failed' | 'stopped';

/** 相談の種類。stuck = 止まった手、missing = 足りないもの（アカウント・ファイルなど）、decision = 判断（変えてよいか・しきい値など） */
export type ConsultationKind = 'stuck' | 'missing' | 'decision';

export type Consultation = {
  id: string;
  kind: ConsultationKind;
  /** 見出し（「〜で止まりました」「〜のログインが要ります」） */
  title: string;
  /** 本文（何が分からないか・人に何をしてほしいか） */
  text: string;
  /** 〜2026-10-26 の相談に残っている選択肢（読むだけ。新しい相談は空で、返事は文と操作） */
  choices: string[];
  /** 止まった手の相談: 手順の進み具合 */
  steps?: Array<{ describe: string; status: 'passed' | 'failed' | 'todo' }>;
  error?: string;
  /** 止まった時の画面の写し（JPEG の base64） */
  shot?: string;
  /**
   * 仕事のブラウザを開いたまま待っている（echo の中に映して、その場で操作できる）。
   * 開いたまま待つブラウザが多すぎる・答えが長く来ないときは閉じられて false になる（答えの後に開き直す）
   */
  live?: boolean;
  /** AI が気にしている要素の位置（写し・映した画面の上に枠を描く。ビューポート基準の CSS px） */
  focus?: ExploreBox[];
  /** 写し・映した画面の大きさ（focus の座標系） */
  viewport?: { width: number; height: number };
  /** 地図のどの画面で相談しているか（呼び名と題） */
  screen?: string;
  /** 相談している間に利用者がした操作（答えと一緒に AI に返し、下書きに積む） */
  humanSteps?: Step[];
  askedAt: string;
  /** 返事。choice は 答えた / 保留 / 止めた（古い相談では選択肢の文言）、note は利用者の文 */
  answered?: { choice: string; note?: string; at: string };
};

export type JobItem = {
  /** 資料の番号など（無ければ空） */
  no: string;
  title: string;
  /** この項目だけを作るための自己完結した依頼文 */
  request: string;
  /** テストの設計（計画の段が出す）。あればテスト（操作と確認の DAG）として組み立てる */
  purpose?: string;
  features?: string[];
  accounts?: string[];
  /** テストのタグ（できたテストの tags に書く） */
  tags?: string[];
  outline?: string;
};

/**
 * 動いている間の様子（画面で「いま何をしているか」を見せる用。詳しくは記録（トレース）にある）。
 * said = AI が道具の合間に書いた一言、tool = 呼んだ道具と、返った結果の 1 行目
 */
export type JobActivity = { at: string; kind: 'said' | 'tool'; text: string; result?: string; ok?: boolean; ms?: number };

/** いまの動き。since から経過を数えて見せる */
export type JobNow = { kind: 'think' | 'tool'; text: string; since: string };

/** 直す仕事（実行結果の「AI に直させる」）の材料 */
export type FixSeed = {
  runId: string;
  caseId: string;
  /** 直す遷移図の手（テストの実行から）。古い形の操作なら nodeId */
  handId?: string;
  nodeId?: string;
  nodeTitle: string;
  /** 開始画面を開いた後、直す手の直前まで走らせる手（同じアカウントの前の節と行き方） */
  prefix?: Step[];
  /** 手の元のステップと後始末（値は埋めた形） */
  oldSteps: Step[];
  oldFinally: Step[];
  /** 手の中で止まった手の位置（0 始まり） */
  failedIndex: number;
  error: string;
  /** 本物の実行記録（時刻つき） */
  records: Array<{ describe: string; status: string; tStartMs: number; tEndMs: number }>;
  /** 利用者の見立て */
  note?: string;
};

/** 直す仕事が出す案（ノードは書き換えず、利用者が採るかを決める） */
export type FixProposal = { steps: Step[]; finallySteps: Step[]; reason: string };

export type Job = {
  id: string;
  /** 払い出したときの AI の接続。続きもこの接続で回す（止まったところからの再開は AI の生の応答を送り直すので、途中で替えられない） */
  connectionId?: string;
  /** 払い出したときのモデル（会話で選んだもの）。無ければ接続に登録したモデル */
  model?: string;
  /** build = 会話から払い出した「作る」仕事、fix = 実行結果から「直す」仕事（無ければ build） */
  kind?: 'build' | 'fix';
  fix?: FixSeed;
  proposal?: FixProposal;
  /** 下書きの手のうち、相談中に人がした手の位置（steps の中、0 始まり） */
  humanSteps?: number[];
  /** finish で書いた、確認の手とそれが確かめること */
  checks?: Array<{ step: number; confirms: string }>;
  /** AI と往復した回数 */
  turns?: number;
  /** 直近の動き（古いものから。上限 ACTIVITY_MAX 件） */
  activity?: JobActivity[];
  /** いまの動き（AI の返事待ち・道具を走らせている）。止まっている間は無い */
  now?: JobNow;
  /** 地図の上で通った画面（呼び名） */
  screens?: string[];
  /** 払い出した順（並びと順番待ちの順。同じ時刻に作った仕事でも順が崩れないように） */
  seq: number;
  chatId: string;
  /** 会話の名前（別の会話の相談を知らせるときに「どの会話の仕事か」を見せる用。会話を開かずに済むように写しを持つ） */
  chatTitle: string;
  item: JobItem;
  /** 起点のノード（枝として作る）。無ければルート */
  from?: string;
  accountId: string;
  /** 作るものの名前に付ける短い符号（並列で名前がぶつからないように echo-test-<符号>- で始める） */
  token: string;
  /** 共有の状態（設定・権限・グループなど）を変える仕事。他が何も走っていない時に 1 件ずつ走らせる */
  exclusive: boolean;
  status: JobStatus;
  /** いまの段（「AI が操作を組み立てています…」など）。終わると空 */
  stage: string;
  /** 段の履歴（短く。見通し用） */
  log: string[];
  /** 直した回数 */
  attempts: number;
  /** 組み立て中（または組み立てた）手順と、必ず実行 */
  steps: Step[];
  finallySteps: Step[];
  consultations: Consultation[];
  /** 保存したノードの id（終わった仕事だけ） */
  nodeId?: string;
  /** 保存したテスト（tests/）の id */
  testId?: string;
  /** できたテストを積んで push するブランチ（会話の計画で「push する」なら付く） */
  publishBranch?: string;
  /** push した結果（commit は積んだコミットの短い SHA。積むものが無ければ null）。失敗したら error */
  published?: { branch: string; commit: string | null; at: string; error?: string; skipped?: string[] };
  /** 利用者に見せる補足（止まった手・残っているかもしれないもの） */
  note?: string;
  /** 利用者が止めた時刻。止め終わる前にアプリを閉じても、開き直したら再開せずに止める */
  stopRequested?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
};

/** renderer に送る写し（いまは全部。写しは大きくなり得るので shot は相談の中だけ） */
export type JobView = Job;

/** renderer から main への答え方（文で答えるときは会話の発言として送り、main が choice=答えた にする） */
export type JobAnswer = { jobId: string; consultationId: string; choice: string; note?: string };

/** 相談への返事の種類。答えた = 文か操作で返した、保留 = この項目をやめる（操作であって答えではない） */
export const ANSWERED_CHOICE = '答えた';
export const HOLD_CHOICE = 'この項目は保留にする';
/** 止めたので閉じた相談の答え（人の答えではない） */
export const STOPPED_CHOICE = '止めた';

export const ACTIVITY_MAX = 40;

export function isActive(status: JobStatus): boolean {
  return status === 'queued' || status === 'designing' || status === 'consulting';
}

export function isFinished(status: JobStatus): boolean {
  return !isActive(status);
}
