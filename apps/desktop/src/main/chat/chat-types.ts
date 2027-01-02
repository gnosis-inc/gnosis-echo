/**
 * 会話（AI と話しながら確認項目を作る空間）のデータの形。
 *
 * main（chat-controller）が持ち、renderer には ChatView（添付の中身・画面の読み取りを除いた写し）を送る。
 * 1 本の会話 = 1 回の依頼（「この表の項目をテストにしたい」）とその往復・成果物。
 * 保存はアプリ設定領域の JSON（プロジェクトの共有資産には入れない）。
 *
 * 会話の役目は項目を払い出すところまで。払い出した後の「作る」は仕事（job-types / job-runner）が持ち、
 * 会話は仕事の id（jobs カード）だけを持つ。仕事は会話のファイルに書かない。
 */

import type { TargetLook } from '../app/target-look';

/** 計画の 1 項目（作る候補）。selected は利用者がチェックで変えられる。 */
export type PlanItem = {
  /** 資料の番号など（無ければ空） */
  no: string;
  title: string;
  /** その項目だけを作るための自己完結した依頼文 */
  request: string;
  /** 保留の理由（作る側の項目では空） */
  reason: string;
  selected: boolean;
  /** 共有の状態（設定・権限・グループなど）を変える項目。並列で他とぶつかるので 1 件ずつ走らせる */
  exclusive?: boolean;
  /** テストの設計（2026-10-15〜）。確かめたいこと・確かめる機能・使うアカウント・流れ */
  purpose?: string;
  features?: string[];
  accounts?: string[];
  /** テストのタグ（グループ。計画の段が出す） */
  tags?: string[];
  outline?: string;
};

export type ChatCard =
  /** 項目の分け方。tests = 作る、skipped = 保留。利用者がチェックを変えると selected が変わる */
  | {
      kind: 'plan';
      tests: PlanItem[];
      skipped: PlanItem[];
      summary: string;
      /** できたテストを push するブランチ（AI の案）。リモートの無いリポジトリ・git 管理外では無い */
      branch?: string;
      /** push するか（利用者がチェックで変える）。branch があるときだけ意味を持つ */
      push?: boolean;
    }
  /**
   * AI からの質問。choices はボタンの候補（文でしか答えられない質問なら空）。
   * answered は利用者の答え（ボタンならその候補、入力欄に書いた文ならその文）。質問の往復では計画カードは出ない（答えを待つ）
   */
  | { kind: 'question'; text: string; choices: string[]; answered?: string }
  /** 会話の AI が道具でしたこと（画面を読んだ・ログインした・コミットした 等）の 1 行。url は開ける先（PR/MR か、それを作る画面） */
  /** excerpt = 参照（ソース・設計書）を読んだときの中身。行を開くと見える（AI が何を根拠にしたかを人が確かめられるように） */
  | { kind: 'tool'; text: string; ok: boolean; url?: string; excerpt?: ToolExcerpt }
  /**
   * CLI から頼まれた確かめの項目と結果（agent-check.ts）。result が無い項目はまだ確かめていない。
   * runId・caseId = 実行の記録の番号と置き場、root = 確かめたテスト先、error = 記録を書けなかった理由
   */
  | {
      kind: 'check';
      runId: string;
      caseId: string;
      root: string;
      startedAt: string;
      finishedAt?: string;
      cancelled?: true;
      error?: string;
      items: Array<{ title: string; expected: string; result?: 'passed' | 'failed' | 'unverified'; observed?: string; url?: string; shot?: string; noShot?: string; common?: true; at?: string }>;
    }
  /** 払い出した仕事。中身（状態・相談）は仕事の一覧から描く */
  | { kind: 'jobs'; jobIds: string[]; startedAt: string }
  /** 〜2026-10-08 の会話に残っている古いカード（読むだけ） */
  | { kind: 'progress'; items: BuildItem[]; stage: string; startedAt: string; finishedAt?: string; stopped?: boolean }
  | {
      kind: 'failure';
      itemTitle: string;
      steps: Array<{ describe: string; status: 'passed' | 'failed' | 'todo' }>;
      error: string;
      shot?: string;
      text: string;
      choices: string[];
      answered?: string;
    }
  | { kind: 'summary'; created: number; passed: number; fixed: number; held: number; skipped: number; notes: string[] };

/** 古い progress カードの行（読むだけ） */
export type BuildStatus = 'wait' | 'running' | 'passed' | 'fixed' | 'held' | 'failed' | 'stopped';
export type BuildItem = { title: string; status: BuildStatus; nodeId?: string; note?: string };

export type ChatMessage = {
  id: string;
  at: string;
  role: 'user' | 'ai';
  /** cli = CLI から依頼したエージェントの発言（gnosis-echo agent send）。無ければ人が画面で書いた */
  via?: 'cli';
  text?: string;
  /** 利用者が添えた資料の名前（中身は Chat.attachments に別で持つ） */
  attachmentNames?: string[];
  card?: ChatCard;
};

/** 会話の状態。thinking = AI が返事を考えている。作る段は仕事の状態で表すので会話には無い */
export type ChatPhase = 'idle' | 'thinking';

/** renderer に送る写し。添付の中身と画面の読み取りは含めない */
export type ChatView = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** 起点のノード（枝として作る場合）。無ければルート */
  from?: string;
  accountId: string;
  /** この会話で使う AI の接続（設定 → AI の接続 の id）。無い・消えたなら既定の接続 */
  connectionId?: string;
  /** この会話で使うモデル（接続の中で選んだもの）。無ければ接続に登録したモデル */
  model?: string;
  /** できたテストを積んでいるブランチ（最初に払い出したときに決まり、以降の払い出しも同じブランチに積む） */
  pushBranch?: string;
  /**
   * 依頼の出どころ。cli = CLI から別の AI エージェント（Claude Code など）がタスクとして頼んだ会話（gnosis-echo agent send）。
   * 利用者の発言はそのエージェントの依頼文で、人も画面で見て答えられる
   */
  via?: 'cli';
  /** 最後の返事の終わり方（done = 返事をした、stopped = 止めた、limit = 長くなって一度止めた、error = 返事を作れなかった）。CLI のタスクの状態に使う */
  lastEnd?: 'done' | 'stopped' | 'limit' | 'error';
  /** 考えている最中に、人のログインを待っている（会話の AI の login の道具）。CLI のタスクは auth-required で返す */
  waitingLogin?: { account: string; reason: string };
  phase: ChatPhase;
  /**
   * AI が考えている最中の、考えているテスト先（考え始めたときに開いていたもの）。別のテスト先に切り替えても、
   * 返事はこのテスト先に対して続く。考え終わったら消える
   */
  workingOn?: { root: string; name: string };
  messages: ChatMessage[];
};

export type ChatSummary = Pick<ChatView, 'id' | 'title' | 'createdAt' | 'updatedAt' | 'phase'> & {
  messageCount: number;
  /** AI の質問が答えを待っている */
  asking: boolean;
};

/** 左の欄の木の 1 行: テスト先。path はブランチ（worktree）を開いていればその場所 */
export type SessionTreeTarget = {
  path: string;
  name: string;
  current: boolean;
  icon?: string;
  /** 人が決めたアイコンの見た目（差し替えた画像・色・文字の帯 #1470）。icon の上に重ねて描く */
  look?: TargetLook;
  /** ブラウザでなくアプリ（Electron・スマホ）のテスト先。見出しのボタンを「アプリ」にし、「変更」を出さない */
  appTarget?: boolean;
  /** URL だけで始めたテスト先で、まだリポジトリが無い（設定の「対象サービス」と「git」の欄に、つけるボタンを出す） */
  canAttachRepo?: boolean;
  /** AI がこのテスト先で動いている（返事を考えている・確認項目を組み立てている）。切り替えても裏で続く */
  working?: boolean;
  /** 何をしているか（「探検」「テストの実行」など。アイコンの説明に出す）。会話だけなら空 */
  doing?: string[];
  /** 人の手を待っている（相談・ログイン待ち）。点を止めて色を変える */
  waiting?: boolean;
  /** 開いていない間に AI の確認が終わり、まだ「変更」の一覧で見ていない変更の数（#1750）。無ければ出さない */
  newChanges?: number;
  /** git の変更を追いかけているか（左上の「git の追跡」）。git でない・アプリのテスト先には無い */
  track?: boolean;
};

/** renderer から main への、質問カードのボタンの答え。文で答えるときは普通の発言（chat:send）で送り、main が開いている質問の答えにする */
export type ChatAnswer = { messageId: string; choice: string };

/** 払い出しの前にログインが要ると分かった時に main が返す合図（renderer はログインを頼んでから続ける） */
export type NeedLogin = { needLogin: { accountId: string; label: string; reason: 'missing' | 'expired' } };

/** 会話の画面に見せる、参照を読んだ中身（file は from 行目から。長いものは切る） */
export type ToolExcerpt =
  | { kind: 'file'; path: string; from: number; total: number; text: string; cut?: boolean }
  | { kind: 'search'; text: string; cut?: boolean }
  | { kind: 'dir'; path: string; text: string; cut?: boolean };
