import { NO_MOBILE_YET, DEFAULT_ACCOUNT, notesForAgents, notesToText, dangerInsightsText, loadModel, readHistory, historyForAiText, listTestGraphs, tagsOf, type Project } from '@gnosis-echo/core';
import type { ReviewRange } from '../review/types';
import { describeStart, referencesText } from '../ai/ai';
import { runAgentJob, type AgentJobDeps } from '../jobs/agent-job';
import { ExploreSession } from '../browser/explore-session';
import { parseAttachments } from '@gnosis-echo/ai';
import { GoogleSendBlocked, guardedProvider } from '../ai/ai-send-guard';
import { runChatAgent, type ChatAgentDeps, type ChatBrowser, type ChatPage, type ChatSink } from './chat-agent';
import { waitingHandsOff, type RunEchoCli } from './echo-cli';
import { screenHandsOff, type EchoScreen } from './echo-screen';
import { busyText, type ChatBusy } from './chat-busy';
import { seeingMaterial, type ChatSeeing } from './chat-seeing';
import { checkCards, finishCheck, openCheck, putCheckResult, saveError, startCheck } from './agent-check';
import type { RunRecorder } from '../run/run-controller';
import { accountToLogin, buildStart, chatStartAccount } from './build-account';
import { NO_AI_CONNECTION } from '@gnosis-echo/ai';
import type { AiProvider } from '@gnosis-echo/ai';
import type { PlanResult, TurnTranscriptEntry } from './ai-plan';
import {
  appendMessage,
  deleteChat,
  interruptedChats,
  latestPlan,
  listChats,
  loadChat,
  mergeAttachments,
  newChat,
  pendingQuestion,
  saveChat,
  selectedItems,
  setPhase,
  titleFrom,
  toView,
  type Chat,
} from './chat-store';
import type { ChatAnswer, ChatCard, ChatSummary, ChatView, NeedLogin, PlanItem } from './chat-types';
import type { JobContext, JobRunner, DesignOutcome } from '../jobs/job-runner';
import { loadKnowledge, newJob, updateKnowledge } from '../jobs/job-store';
import { ANSWERED_CHOICE, isActive, type Job } from '../jobs/job-types';
import { t } from '../i18n.ts';

/**
 * 会話（AI と話しながら確認項目を作る）。
 *
 * 1 本の会話は「依頼 → 項目に分ける（聞く・直す）→ 払い出す」まで。払い出した項目は仕事（JobRunner）が
 * 項目ごとに裏のブラウザでエージェントのループ（agent-job.ts）を回し、困ったら相談を出してその仕事だけが答えを待つ。
 * 会話は仕事の id を持つだけで、進み具合・相談は仕事の一覧（renderer が別に受け取る）から描く。
 *
 * - 利用者の発言への応答は chat-agent.runChatAgent（エージェントのループ）。画面を読む・ログインを頼む・git・計画・質問は
 *   全部 AI が道具として呼ぶ。ここは前もって画面を読んだりログインを求めたりしない
 * - 質問への答えはボタン（answer）でも入力欄の文（send）でもよい。文で答えると、開いている質問カードに答えとして記す
 * - 利用者のチェック操作は AI を呼ばずにカードを書き換える
 * - 仕事 1 件の中身は agent-job.ts（ここは会話から材料を渡すだけ）。ランナー（順番・席・相談の待ち受け）は job-runner
 * - 返事は考え始めたときに開いていたテスト先に対して続く（考えている間に別のテスト先へ切り替えてよい。
 *   別のテスト先の会話も同時に考えられる）。1 つの会話が同時に考えるのは 1 つだけ
 * - 会話のファイルは会話の往復だけが書く。作っている最中の「補足」は knowledge（job-store）に書き、走っている仕事が
 *   ターンの区切りで読む
 *   （並列の仕事と会話が同じファイルを取り合わないため）
 */

export type ChatDeps = {
  /**
   * AI の接続。connectionId があればそれ、無い・消えたなら既定の接続。登録されていなければ null。
   * key は実際に使う接続の id（仕事が払い出したときの接続で続けているかを確かめる）。
   * model は会話で選んだモデル。使えた（接続が替わらなかった）ときだけ返りの model に入る
   */
  ai: (connectionId?: string, model?: string) => { provider: AiProvider; key: string; model?: string; allowsGoogleData: boolean } | null;
  /** 「設定 → Notion・Google Drive」で Google ドライブが繋がっているか（送るたびに確かめる。切断は別プロセスの CLI からも来る） */
  googleDriveConnected: () => Promise<boolean>;
  /** 仕事の「止まったところからの控え」を消す（接続が替わって続きから回せないとき） */
  clearResume?: (project: Project, jobId: string) => void;
  project: () => Project | null;
  /** 仕事を払い出したテスト先を開く（切り替えた後も、仕事はそのテスト先で続く）。無ければ今のテスト先で動く */
  projectAt?: (root: string) => Project;
  /** 会話の保存先（全部のテスト先で共通。会話はその時に開いているテスト先に対して動く） */
  chatsDir: () => string;
  /** 仕事と、仕事に渡す会話のメモ（knowledge）の保存先（テスト先ごと） */
  jobsDir: (project: Project) => string;
  /** 誰として走らせるかと、そのログイン状態の保存先（未保存なら undefined） */
  session: (project: Project, nodeId: string | undefined, account: string | undefined) => { accountId: string; storageState?: string };
  account: (project: Project, accountId: string) => { label: string; note?: string };
  /** テストの中で使えるアカウント（project.yaml）とログインの保存の有無 */
  accounts?: (project: Project) => Array<{ id: string; label: string; note?: string; saved: boolean; password?: boolean }>;
  /**
   * 利用者にログインを頼み、終わるまで待つ（会話の AI が login の道具で呼ぶ）。renderer にログインの画面を出させる。
   * saved = ログイン状態を保存できた
   */
  login: (project: Project, accountId: string, reason: string) => Promise<{ saved: boolean }>;
  /** 人のログインを待っていれば、その中身（会話は読んで答えるだけになる）。待っていなければ null（テストの実行中・変更の確認中も null #1734） */
  otherBusy: () => ChatBusy | null;
  /**
   * 利用者が見ている echo-browser のタブ（会話の AI が読む・操作する）。end = 返事が終わった（AI の欄を外す）。
   * stopped = この返事を止める依頼が来たか。見えているタブが別のテスト先に替わっていたら、読む・操作する口は断る
   */
  page?: (project: Project, stopped: () => boolean, chatId: string) => ChatPage & { end: () => void };
  /** 利用者が見ている、echo に映しているテスト先のアプリ（Electron） */
  appPage?: (project: Project, stopped: () => boolean) => ChatPage & { end: () => void };
  /** 期間の変更を比較範囲にして「変更」の画面に開く（会話の AI の change_range）。無ければ道具を出さない */
  changeRange?: (project: Project, since: string, until: string | undefined, branch: string | undefined) => Promise<ReviewRange>;
  /** 会話の AI の run_code（隔離した箱でコードを動かしてファイルを作る） */
  runCode?: ChatAgentDeps['runCode'];
  /** 会話の AI が echo 自身の機能を使う口（同梱の CLI をこのアプリにつないで走らせる） */
  echoCli?: (project: Project) => RunEchoCli;
  /** 会話の AI が CLI に無い画面の機能を使う口と、人に確かめる窓 */
  echoScreen?: (project: Project) => EchoScreen;
  /** CLI から頼まれた確かめを、実行の記録に書く口。無ければ証拠の置き場だけに残す */
  checks?: {
    begin: RunRecorder['begin'];
    /** 記録を閉じた（証拠の置き場を上限まで片付ける） */
    recorded: (project: Project, runId: string) => void;
    /** 写し（JPEG の base64）に認証アプリの鍵が写っているか。text = そのページの文字。写っていれば残さない */
    secretShown: (shot: string, text: string) => boolean;
  };
  /** 探検で分かった対象の地図（AI に見せる文）。アカウントごと。無ければ null */
  siteMap: (project: Project, accountId: string) => string | null;
  /**
   * Electron のアプリを起動してよいか、まだなら人に確かめる（やめたら throw）。AI がアプリを開く前と、払い出しの前に呼ぶ。
   * 裏の仕事は聞かず、確かめていなければ ExploreSession が止める
   */
  confirmApp?: (project: Project) => Promise<void>;
  /** renderer へ会話の写しを送る */
  emit: (view: ChatView) => void;
  /** 払い出した仕事を回す */
  jobs: JobRunner;
  /** 仕事のループが使う地図・相談の口（プロジェクトごと） */
  agent: (project: Project) => Pick<AgentJobDeps, 'maps' | 'live' | 'publish'>;
  /**
   * できたテストを push する口。canPush: リモートのある git リポジトリか。
   * reserve: まだ使われていないブランチ名に整えて返す（会話の最初の払い出しで 1 回）。無ければ push しない
   */
  git?: {
    canPush: (project: Project) => Promise<boolean>;
    reserve: (project: Project, wanted: string) => Promise<string>;
  };
};

/** 止まった返事を考え直すときに会話に出す文（AI にも会話の記録として届く） */
const RESUMED_TEXT = t('echo が止まって返事が途切れたので、続きから考え直します。');

export class ChatController {
  private readonly deps: ChatDeps;
  private current: Chat | null = null;
  /** 考えている最中の会話（id → 会話の本体と、考えているテスト先）。テスト先ごとに並べて考えられる */
  private thinking = new Map<string, { chat: Chat; root: string }>();
  /**
   * AI が自分で頼んだ長い手（テストの実行・探検など）の終わりを待っているだけの会話。タブに触らないので、
   * 実行を始めてよいかの確認では考え中に数えない（数えると、AI の頼んだ実行を AI 自身が止めてしまう）
   */
  private handsOff = new Set<string>();
  /** 考えている返事を止める依頼（会話の id。次の道具の区切りで止まる） */
  private stopping = new Set<string>();
  /** 考えている最中に利用者が書いた発言（会話 id → まだ AI に渡していない文）。ターンの区切りで AI に渡す */
  private interjections = new Map<string, string[]>();

  constructor(deps: ChatDeps) {
    this.deps = deps;
  }

  /** 考えている返事を止める（ブラウザを操作している最中なら、次の手の前で止まる）。id が無ければ全部の会話 */
  stopTurn(id?: string): void {
    for (const k of this.thinking.keys()) if (!id || k === id) this.stopping.add(k);
  }

  /** AI が返事を考えている最中か（どのテスト先でも。実行・記録・ログインを始める前の確認用）。作る段は jobs.busy で見る。 */
  get busy(): boolean {
    return this.thinking.size > 0;
  }

  /** 考えている会話のうち、いま手を動かしうるものがあるか（自分の頼んだ長い手を待っているだけの会話は数えない） */
  get acting(): boolean {
    return [...this.thinking.keys()].some((id) => !this.handsOff.has(id));
  }

  /** 返事を考えている会話のテスト先（フォルダ）。左の欄の「AI が作業中」の印 */
  workingRoots(): string[] {
    return [...new Set([...this.thinking.values()].map((x) => x.root))];
  }

  /** CLI から頼まれたタスク（chat.via = 'cli'）の返事を考えている最中か。同時に動かすのは 1 つだけ */
  get agentBusy(): boolean {
    return [...this.thinking.values()].some((x) => x.chat.via === 'cli');
  }

  /** そのテスト先（フォルダ）で、手を動かしうる会話が考えているか */
  busyIn(root: string): boolean {
    return [...this.thinking].some(([id, x]) => x.root === root && !this.handsOff.has(id));
  }

  private need(): { project: Project; dir: string } {
    const project = this.deps.project();
    if (!project) throw new Error(t('テスト先を開いていません'));
    return { project, dir: this.deps.jobsDir(project) };
  }

  /**
   * この会話で「誰として」動くか。会話はテスト先をまたぐので、覚えているアカウントが今のテスト先に無ければ、そのテスト先の最初のアカウント。
   * 起点のノードから始めた会話は、そのノードのアカウント（起点までの経路がそのアカウントのもの）
   */
  private accountFor(project: Project, chat: Pick<Chat, 'accountId' | 'from'>): string {
    if (chat.from) return this.deps.session(project, chat.from, undefined).accountId;
    return this.startAccount(project, chat.accountId);
  }

  private startAccount(project: Project, picked: string | undefined): string {
    const known = (this.deps.accounts?.(project) ?? []).map((a) => a.id);
    return chatStartAccount({ picked, known, defaultSaved: Boolean(this.deps.session(project, undefined, DEFAULT_ACCOUNT).storageState) });
  }

  private load(id: string): Chat {
    // 考えている最中の会話は、考えている本体を使う（ファイルを読み直すと、返事の書き込みと食い違う）
    const live = this.thinking.get(id)?.chat;
    if (live) {
      this.current = live;
      return live;
    }
    if (this.current?.id === id) return this.current;
    const chat = loadChat(this.deps.chatsDir(), id);
    if (!chat) throw new Error(t('この会話は見つかりません'));
    this.current = chat;
    return chat;
  }

  private persist(chat: Chat): ChatView {
    saveChat(this.deps.chatsDir(), chat);
    const view = toView(chat);
    this.deps.emit(view);
    return view;
  }

  list(): ChatSummary[] {
    return listChats(this.deps.chatsDir());
  }

  open(id: string): ChatView {
    return toView(this.load(id));
  }

  /** 返事を考え始められなかった理由を会話に残す（CLI のタスク。画面のエラーを見る人がいないので） */
  note(id: string, text: string): ChatView {
    const chat = this.load(id);
    appendMessage(chat, { role: 'ai', text });
    chat.lastEnd = 'error';
    return this.persist(chat);
  }

  /** このプロセスでいま返事を考えているか（保存した会話が thinking のままでも、止まった前のプロセスのものなら false） */
  isThinking(id: string): boolean {
    return this.thinking.has(id);
  }

  create(input: { from?: string; account?: string; connection?: string; model?: string; via?: 'cli' }): ChatView {
    const { project } = this.need();
    const { accountId } = this.deps.session(project, input.from, this.startAccount(project, input.account));
    const chat = newChat({ from: input.from, accountId, connectionId: input.connection, model: input.model, via: input.via });
    this.current = chat;
    return this.persist(chat);
  }

  /** この会話で使う AI を替える（次の返事から。払い出し済みの仕事は払い出したときの接続のまま） */
  setConnection(id: string, connectionId: string, model?: string): ChatView {
    const chat = this.load(id);
    chat.connectionId = connectionId || undefined;
    chat.model = (connectionId && model?.trim()) || undefined;
    return this.persist(chat);
  }

  delete(id: string): void {
    if (this.thinking.has(id)) throw new Error(t('AI が考えている最中の会話は消せません'));
    // 仕事も消す（設計中があれば止めてから、と言われる）
    this.deps.jobs.removeChat(id);
    deleteChat(this.deps.chatsDir(), id);
    if (this.current?.id === id) this.current = null;
  }

  /** プロジェクトを閉じる・切り替える時。考えている会話はそのまま続く */
  reset(): void {
    this.current = null;
  }

  /**
   * 前のプロセスで AI が返事を考えている最中だった会話（更新・終了で止まった）を、続きから考え直す。
   * 途中で使った道具の結果は会話に残っているので、AI はそこから続ける。プロジェクトを開いたときに呼ぶ。
   * 考えていたテスト先が分かる会話は、そのテスト先を開いたときにだけ考え直す（別のテスト先で続けない）
   */
  async resumeInterrupted(): Promise<void> {
    const project = this.deps.project();
    if (!project) return;
    for (const id of interruptedChats(this.deps.chatsDir())) {
      if (this.deps.project()?.root !== project.root) return;
      // このプロセスで考えている最中（切り替えて戻ってきた）なら、そのまま
      if (this.thinking.has(id)) continue;
      const saved = loadChat(this.deps.chatsDir(), id);
      if (!saved || (saved.workingOn && saved.workingOn.root !== project.root)) continue;
      let chat: Chat;
      try {
        chat = this.load(id);
      } catch {
        continue;
      }
      appendMessage(chat, { role: 'ai', text: RESUMED_TEXT });
      this.persist(chat);
      try {
        await this.turn(chat);
      } catch (e) {
        // 実行中など、いまは考え直せない。返事が途切れたことだけ残す（話しかければ続く）
        appendMessage(chat, { role: 'ai', text: t('続きを考えられませんでした: {error}。もう一度話しかけてください。', { error: e instanceof Error ? e.message : String(e) }) });
        this.persist(chat);
      }
    }
  }

  // ---- 発言 ----

  /**
   * 利用者の発言。計画の段なら AI に往復を頼み、仕事が走っている最中なら補足として受け取る。
   * consult があれば、この発言はその相談への返事（文が無くても、操作して見せた分だけで返せる）。
   */
  /**
   * seeing = 発言したときにアプリの真ん中に出ていたもの（描画側から。CLI からの依頼には無い）。
   * その番の材料にだけ載せ、会話の記録には残さない（次の番は、そのとき見ているものを送り直す）
   */
  async send(id: string, text: string, rawAttachments: unknown, consult?: { jobId: string; consultationId: string }, via?: 'cli', title?: string, seeing?: ChatSeeing | null): Promise<ChatView> {
    const chat = this.load(id);
    const by = via ? { via } : {};
    const attachments = parseAttachments(rawAttachments);
    const body = text.trim();
    if (consult) return this.reply(chat, consult, body);
    if (!body && attachments.length === 0) return toView(chat);

    // 開いている質問への答えは、仕事が走っていても AI の番に回す（ボタンで答えたときと同じ）
    if (this.deps.jobs.activeFor(chat.id) > 0 && !pendingQuestion(chat)) {
      // 払い出した仕事が走っている。発言は補足にして、走っている仕事にも次の区切りで伝える
      appendMessage(chat, { role: 'user', text: body, ...by });
      for (const dir of this.jobDirs(chat.id)) updateKnowledge(dir, chat.id, (k) => k.notes.push(body));
      appendMessage(chat, { role: 'ai', text: t('分かりました。組み立てている途中の項目にも、次の区切りで伝えます。') });
      chat.lastEnd = 'done';
      return this.persist(chat);
    }
    if (this.thinking.has(chat.id)) return this.interject(chat, body, attachments, by);
    if (chat.phase === 'thinking') throw new Error(t('AI が返事を考えています。少し待ってください'));

    mergeAttachments(chat, attachments);
    // 質問が開いていれば、この発言はその答え（カードに記して、ボタンを閉じる）。AI には会話の記録として届く
    const open = pendingQuestion(chat);
    if (open) open.answered = body || attachments.map((a) => a.name).join(t('、'));
    appendMessage(chat, { role: 'user', text: body || undefined, attachmentNames: attachments.map((a) => a.name), ...by });
    if (chat.messages.filter((m) => m.role === 'user').length === 1) {
      // title = 題にする文（CLI のタスクは依頼の文だけ。添えた開発中の変更は題に出さない）
      chat.title = titleFrom(title ?? body, attachments.map((a) => a.name));
    }
    this.persist(chat);
    return this.turn(chat, seeing ?? null);
  }

  /**
   * 返事を考えている最中の発言。会話にはすぐ残し、考えている AI には次の区切り（道具の結果を受け取った後、
   * または返事を書き終えた直後）で渡す。渡す前に返事が終わったら、続けてもう一度考える
   */
  private interject(chat: Chat, body: string, attachments: ReturnType<typeof parseAttachments>, by: { via?: 'cli' }): ChatView {
    mergeAttachments(chat, attachments);
    const names = attachments.map((a) => a.name);
    appendMessage(chat, { role: 'user', text: body || undefined, attachmentNames: names, ...by });
    const text = [body, names.length > 0 ? t('（添付: {names}）', { names: names.join(t('、')) }) : ''].filter(Boolean).join('\n');
    this.interjections.set(chat.id, [...(this.interjections.get(chat.id) ?? []), text]);
    return this.persist(chat);
  }

  /**
   * 相談への返事。発言は会話に残し、仕事には「答えた」と文を渡す（仕事の AI が読んで続ける）。
   * 同じ会話の他の仕事にも、補足として次の区切りで伝える
   */
  private reply(chat: Chat, consult: { jobId: string; consultationId: string }, body: string): ChatView {
    const job = this.deps.jobs.get(consult.jobId);
    if (!job || job.chatId !== chat.id) throw new Error(t('この相談はこの会話のものではありません'));
    const c = job.consultations.find((x) => x.id === consult.consultationId);
    if (!c) throw new Error(t('この相談は見つかりません'));
    if (c.answered) throw new Error(t('この相談にはもう答えています'));
    if (!body && !(c.humanSteps && c.humanSteps.length > 0)) throw new Error(t('返事の文を書くか、画面で操作して見せてください'));
    if (body) appendMessage(chat, { role: 'user', text: body });
    this.deps.jobs.answer(job.id, c.id, ANSWERED_CHOICE, body || undefined);
    if (body) {
      for (const dir of this.jobDirs(chat.id)) updateKnowledge(dir, chat.id, (k) => k.notes.push(t('相談「{title}」への返事: {body}', { title: c.title, body })));
    }
    return this.persist(chat);
  }

  /**
   * 補足を書く置き場: この会話の仕事が動いているテスト先（切り替えた後でも、仕事のテスト先へ届ける）。
   * 分からなければ今のテスト先
   */
  private jobDirs(chatId: string): string[] {
    const dirs = new Set<string>();
    for (const j of this.deps.jobs.forChat(chatId)) {
      if (!isActive(j.status)) continue;
      const d = this.deps.jobs.dirOf(j.id);
      if (d) dirs.add(d);
    }
    if (dirs.size === 0) dirs.add(this.need().dir);
    return [...dirs];
  }

  /** 払い出しの前にログインを頼んだ後の続き。 */
  async continueAfterLogin(id: string): Promise<ChatView | NeedLogin> {
    const chat = this.load(id);
    if (chat.phase === 'idle' && this.pendingBuild?.chatId === chat.id) {
      const { asked } = this.pendingBuild;
      this.pendingBuild = null;
      return this.startBuild(id, { asked });
    }
    return toView(chat);
  }
  /** ログインを待っている払い出し。asked = もうログインを頼んだアカウント（同じものを繰り返し頼まない） */
  private pendingBuild: { chatId: string; asked: ReadonlySet<string> } | null = null;

  /** 質問カードのボタンで答えた。文で答えるときは send（開いている質問の答えになる）。相談への答えは job:answer。 */
  async answer(id: string, a: ChatAnswer): Promise<ChatView> {
    const chat = this.load(id);
    const msg = chat.messages.find((m) => m.id === a.messageId);
    const card = msg?.card;
    if (!card || card.kind !== 'question') throw new Error(t('この答えの宛先が見つかりません'));
    if (card.answered) return toView(chat);
    if (chat.phase !== 'idle') throw new Error(t('いまは答えを受け取れません'));
    card.answered = a.choice;
    this.persist(chat);
    return this.turn(chat);
  }

  /** 計画カードのチェックを変える（AI は呼ばない。作る対象が変わるだけ）。 */
  setPlanItem(id: string, messageId: string, side: 'tests' | 'skipped', index: number, selected: boolean): ChatView {
    const chat = this.load(id);
    if (this.deps.jobs.activeFor(chat.id) > 0) throw new Error(t('作っている最中は計画を変えられません。止めるか、終わるのを待ってください'));
    const card = chat.messages.find((m) => m.id === messageId)?.card;
    if (!card || card.kind !== 'plan') throw new Error(t('計画が見つかりません'));
    if (latestPlan(chat) !== card) throw new Error(t('古い計画です。最新の計画で変えてください'));
    const item = card[side][index];
    if (!item) throw new Error(t('項目が見つかりません'));
    item.selected = selected;
    return this.persist(chat);
  }

  /** 計画カードの「push する」のチェック */
  setPush(id: string, messageId: string, push: boolean): ChatView {
    const chat = this.load(id);
    if (this.deps.jobs.activeFor(chat.id) > 0) throw new Error(t('作っている最中は変えられません。止めるか、終わるのを待ってください'));
    const card = chat.messages.find((m) => m.id === messageId)?.card;
    if (!card || card.kind !== 'plan' || !card.branch) throw new Error(t('計画が見つかりません'));
    if (latestPlan(chat) !== card) throw new Error(t('古い計画です。最新の計画で変えてください'));
    card.push = push;
    return this.persist(chat);
  }

  // ---- 計画の往復 ----

  private async turn(chat: Chat, seeing: ChatSeeing | null = null): Promise<ChatView> {
    const { project } = this.need();
    // 返事を作れずに終わる道は failed（考え始めたら、終わり方で上書きする）
    chat.lastEnd = 'error';
    delete chat.waitingLogin;
    const targetKind = project.readConfig().target?.kind;
    if (targetKind === 'mobile') {
      appendMessage(chat, { role: 'ai', text: NO_MOBILE_YET });
      return this.persist(chat);
    }
    // Electron のアプリ: 画面は試し走りで本体の窓を読む。ブラウザのタブ・ログイン・遷移図は無い
    const desktopApp = targetKind === 'electron';
    let ai: AiProvider | undefined;
    try {
      const using = this.deps.ai(chat.connectionId, chat.model);
      if (using) ai = guardedProvider(using.provider, chat.hasGoogleData === true, using.allowsGoogleData, this.deps.googleDriveConnected);
    } catch (e) {
      // API キーを読めないなど。発言は残っているので、未設定と同じく会話の中で知らせる（画面のエラーにすると再送で発言が重なる）
      appendMessage(chat, { role: 'ai', text: e instanceof Error ? e.message : String(e) });
      return this.persist(chat);
    }
    if (!ai) {
      appendMessage(chat, { role: 'ai', text: t('{message}。追加してから、もう一度話しかけてください。', { message: NO_AI_CONNECTION }) });
      return this.persist(chat);
    }
    const other = this.deps.otherBusy();
    // CLI のタスクは操作の依頼なので断る。人の質問には、読む道具だけで答える（#1725）
    if (other && chat.via === 'cli') throw new Error(other.reason);
    if (this.thinking.has(chat.id)) throw new Error(t('AI が返事を考えています。少し待ってください'));
    // CLI からのタスクは同時に 1 つ（画面から答えて再開しても、人の見ているタブを取り合わせない）
    if (chat.via === 'cli' && this.agentBusy) {
      throw new Error(t('別のタスクを考えています。agent get で終わるのを待ってから頼む'));
    }

    const config0 = project.readConfig();
    setPhase(chat, 'thinking');
    chat.workingOn = { root: project.root, name: config0.name };
    this.thinking.set(chat.id, { chat, root: project.root });
    // 答えるだけの番は画面に触らないので、実行やログインを始める前の確認で考え中に数えない
    if (other) this.handsOff.add(chat.id);
    this.stopping.delete(chat.id);
    this.persist(chat);
    const stopped = () => this.stopping.has(chat.id);
    const say = (m: Parameters<typeof appendMessage>[1]) => {
      appendMessage(chat, m);
      this.persist(chat);
    };
    let page: ReturnType<NonNullable<ChatDeps['page']>> | undefined;
    const sink: ChatSink = {
      say: (text) => say({ role: 'ai', text }),
      did: (text, ok, url, excerpt) => say({ role: 'ai', card: { kind: 'tool', text, ok, ...(url ? { url } : {}), ...(excerpt ? { excerpt } : {}) } }),
      plan: (result) => this.putPlan(project, chat, result),
      question: (text, choices) => say({ role: 'ai', card: { kind: 'question', text, choices } }),
    };
    try {
      const config = config0;
      const plan = latestPlan(chat);
      const accounts = this.deps.accounts?.(project) ?? [];
      const accountId = this.accountFor(project, chat);
      page = desktopApp ? this.deps.appPage?.(project, stopped) : this.deps.page?.(project, stopped, chat.id);
      // 見ている画面（テストの結果なら中身も）を読み、読んだことを会話に 1 行残す
      const seen = seeingMaterial(project, seeing);
      if (seen?.label) sink.did(seen.label, true);
      const result = await runChatAgent(
        {
          name: config.name,
          baseUrl: config.baseUrl,
          ...(desktopApp ? { desktopApp } : {}),
          startDescription: describeStart(chat.from ? project.flattenTest(chat.from) : null),
          account: this.deps.account(project, accountId),
          accounts,
          siteMap: (desktopApp ? null : this.deps.siteMap(project, accountId)) ?? undefined,
          notes: [notesToText(notesForAgents(project.root, { account: accountId })), dangerInsightsText(loadModel(project).model)].filter(Boolean).join('\n\n') || undefined,
          existingTags: existingTagsOf(project),
          references: referencesText(project) || undefined,
          attachments: seen?.attachments.length ? [...chat.attachments, ...seen.attachments] : chat.attachments,
          ...(seen ? { seeing: seen.text } : {}),
          transcript: transcriptOf(chat, this.deps.jobs.forChat(chat.id)),
          ...(chat.via === 'cli' ? { fromAgent: true } : {}),
          ...(other ? { busy: busyText(other) } : {}),
          currentPlan: plan
            ? {
                tests: plan.tests.map((t) => ({ no: t.no, title: t.title, selected: t.selected })),
                skipped: plan.skipped.map((t) => ({ no: t.no, title: t.title, reason: t.reason, selected: t.selected })),
              }
            : null,
        },
        {
          ai,
          projectRoot: project.root,
          defaultAccount: accountId,
          accounts: () => (accounts.length > 0 ? accounts : [{ id: accountId, label: this.deps.account(project, accountId).label, saved: true }]),
          openBrowser: (accountId) => (desktopApp ? this.openApp(project, chat) : this.openBrowser(project, chat, accountId)),
          login: async (accountId, reason) => {
            // 待っている間は CLI のタスクに auth-required と理由を返す（頼んだ側が人へ引き継げるように）
            chat.waitingLogin = { account: accountId, reason };
            this.persist(chat);
            try {
              return await this.deps.login(project, accountId, reason);
            } finally {
              delete chat.waitingLogin;
              this.persist(chat);
            }
          },
          history: () => {
            try {
              return historyForAiText(readHistory(project.root), config.baseUrl);
            } catch {
              return null;
            }
          },
          ...(page ? { page } : {}),
          ...(chat.via === 'cli'
            ? {
                check: {
                  start: (items) => {
                    const card = startCheck(chat, project, items);
                    this.persist(chat);
                    return card.items;
                  },
                  items: () => openCheck(chat, project.root)?.items ?? [],
                  put: (no, r) => {
                    putCheckResult(chat, project, openCheck(chat, project.root)!, no, r);
                    this.persist(chat);
                  },
                },
              }
            : {}),
          ...(this.deps.changeRange ? { changeRange: (since: string, until: string | undefined, branch: string | undefined) => this.deps.changeRange!(project, since, until, branch) } : {}),
          ...(this.deps.runCode ? { runCode: this.deps.runCode } : {}),
          ...(this.deps.echoCli ? { echoCli: waitingHandsOff(this.deps.echoCli(project), this.handsOff, chat.id) } : {}),
          ...(this.deps.echoScreen ? { echoScreen: screenHandsOff(this.deps.echoScreen(project), this.handsOff, chat.id) } : {}),
          stopped,
          interjections: () => {
            const q = this.interjections.get(chat.id) ?? [];
            this.interjections.delete(chat.id);
            return q;
          },
          sink,
        },
      );
      const end = result.end.kind;
      chat.lastEnd = end === 'stopped' ? 'stopped' : end === 'refused' ? 'error' : end === 'turns' || end === 'time' ? 'limit' : 'done';
      if (end === 'stopped') say({ role: 'ai', text: t('止めました。') });
      else if (end === 'refused') say({ role: 'ai', text: t('AI がこの依頼への応答を拒否しました。言い方を変えて試してください。') });
      else if (end === 'turns' || end === 'time') say({ role: 'ai', text: t('長くなったので、ここで一度止めます。続けるなら話しかけてください。') });
    } catch (e) {
      if (e instanceof GoogleSendBlocked) say({ role: 'ai', text: e.message });
      else say({ role: 'ai', text: t('うまくいきませんでした: {error}。もう一度話しかけるか、言い方を変えてみてください。', { error: e instanceof Error ? e.message : String(e) }) });
    } finally {
      // 答えるだけの番は帯を出していない。出ているのは動いている別の AI のものなので消さない
      if (!other) page?.end();
      this.thinking.delete(chat.id);
      this.handsOff.delete(chat.id);
      this.stopping.delete(chat.id);
      delete chat.workingOn;
      delete chat.waitingLogin;
      setPhase(chat, 'idle');
    }
    // AI に渡しきる前に返事が終わった発言は、続けてもう一度考える（会話には残っているので、次の番の記録で届く）。
    // 止めたときは考え直さない（発言は会話に残るので、次に話しかけたときに届く）
    const left = this.interjections.get(chat.id) ?? [];
    this.interjections.delete(chat.id);
    if (left.length > 0 && chat.lastEnd !== 'stopped') {
      const open = pendingQuestion(chat);
      if (open) open.answered = left[left.length - 1];
      this.persist(chat);
      return this.turn(chat);
    }
    this.closeChecks(chat);
    return this.persist(chat);
  }

  /** 返事が終わったら確かめを閉じる。質問・長くて一度止めたときは続きがあるので、開いたままにする */
  private closeChecks(chat: Chat): void {
    if (chat.lastEnd === 'limit' || pendingQuestion(chat)) return;
    const open = checkCards(chat).filter((c) => !c.finishedAt);
    for (const card of open) {
      try {
        const project = this.deps.projectAt?.(card.root) ?? this.need().project;
        finishCheck(chat, project, card, chat.lastEnd === 'stopped', this.deps.checks?.begin);
        this.deps.checks?.recorded(project, card.runId);
      } catch (e) {
        // テスト先のフォルダが消えたなど。返事は止めず、記録が無いことだけ残す
        card.finishedAt ??= new Date().toISOString();
        card.error = saveError(e);
      }
    }
  }

  /** 試し走りの画面の写真（確かめの記録に残す）。見えているタブの写し（browserHost.screenshot）と同じ守り。鍵の QR を記録に残さない */
  private async sessionShot(session: ExploreSession): Promise<string | null> {
    const guard = this.deps.checks?.secretShown;
    const v = await session.look({ shot: true });
    if (!guard || !v.shot) return null;
    if (guard(v.shot, v.aria)) throw new Error(t('画面に認証アプリの鍵が出ているので、写しを渡しません'));
    return v.shot;
  }

  /** 会話の中で画面を読むブラウザ。会話のアカウントなら起点（from）まで進めた状態から始める */
  private async openBrowser(project: Project, chat: Chat, accountId: string): Promise<ChatBrowser> {
    const fromId = accountId === chat.accountId ? chat.from : undefined;
    const { storageState } = this.deps.session(project, fromId, accountId);
    const { session } = await ExploreSession.start(project, { fromId, storageState }, { key: `look:${chat.id}`, kind: 'look', title: chat.title || t('会話'), account: accountId });
    return {
      view: async (path) => {
        if (path) {
          const r = await session.act([{ action: 'goto', path, describe: t('{path} を開く', { path }) }]);
          if (!r.ok) throw new Error(r.error ?? t('{path} を開けませんでした', { path }));
        }
        const v = await session.look();
        return { url: v.url, title: v.title, aria: v.aria, login: v.login };
      },
      shot: () => this.sessionShot(session),
      close: () => session.close(),
    };
  }

  /** 会話の中で画面を読む Electron のアプリ（起動してよいかは、まだなら先に人に確かめる） */
  private async openApp(project: Project, chat: Chat): Promise<ChatBrowser> {
    await this.deps.confirmApp?.(project);
    const { session } = await ExploreSession.start(project, {}, { key: `look:${chat.id}`, kind: 'look', title: chat.title || t('会話') });
    return {
      view: async () => {
        const v = await session.look({ shot: false });
        return { url: v.url, title: v.title, aria: v.aria, login: false };
      },
      shot: () => this.sessionShot(session),
      close: () => session.close(),
    };
  }

  /** AI の計画を計画カードにする（push 先はこの会話で決まっていればそれ、無ければ AI の案か前の計画の案） */
  private async putPlan(project: Project, chat: Chat, result: PlanResult): Promise<void> {
    const prev = latestPlan(chat);
    const tests: PlanItem[] = result.tests.map((t) => ({ ...t, reason: '', selected: true }));
    const skipped: PlanItem[] = result.skipped.map((t) => ({ ...t, request: '', selected: false }));
    const canPush = (await this.deps.git?.canPush(project).catch(() => false)) ?? false;
    const branch = chat.pushBranch ?? (result.branch || prev?.branch || 'echo/tests');
    appendMessage(chat, {
      role: 'ai',
      card: {
        kind: 'plan',
        tests,
        skipped,
        summary: planSummary(prev, tests, skipped),
        ...(canPush ? { branch, push: prev?.push ?? true } : {}),
      },
    });
    this.persist(chat);
  }

  // ---- 払い出し ----

  /**
   * 計画でチェックが付いている項目を、全部いちどに仕事として払い出す。すぐ戻り、仕事は裏で進む。
   * すでに仕事になっている項目（作れなかった・止めたもの以外）は払い出さない。
   */
  async startBuild(id: string, opts: { asked?: ReadonlySet<string> } = {}): Promise<ChatView | NeedLogin> {
    const chat = this.load(id);
    const { project } = this.need();
    if (chat.phase !== 'idle') throw new Error(t('いまは作り始められません'));
    const using = this.deps.ai(chat.connectionId, chat.model);
    if (!using) throw new Error(NO_AI_CONNECTION);
    const plan = latestPlan(chat);
    const selected = plan ? selectedItems(plan) : [];
    if (selected.length === 0) throw new Error(t('作る項目にチェックが付いていません'));
    const existing = this.deps.jobs.forChat(chat.id);
    const key = (t: { no: string; title: string }) => (t.no ? t.no : t.title);
    const taken = new Set(existing.filter((j) => j.status !== 'failed' && j.status !== 'stopped').map((j) => key(j.item)));
    const items = selected.filter((t) => !taken.has(key(t)));
    if (items.length === 0) throw new Error(t('チェックの付いた項目は全部もう作ってあります'));

    // アプリにはログインの保存もアカウントも無い。起動してよいかは、裏の仕事では聞けないので払い出す前に確かめる
    const desktopApp = project.readConfig().target.kind === 'electron';
    if (desktopApp) await this.deps.confirmApp?.(project);

    // 仕事ごとに、始めるアカウントと起点を決める。ログインの保存が無ければ、使うアカウントを 1 つずつ先に頼む
    const known = (this.deps.accounts?.(project) ?? []).map((a) => a.id);
    const chatAccount = this.accountFor(project, chat);
    const starts = items.map((t) => desktopApp ? { accountId: DEFAULT_ACCOUNT, from: undefined } : buildStart({ chatAccount, from: chat.from, itemAccounts: t.accounts, known: known.length ? known : [DEFAULT_ACCOUNT] }));
    const asked = opts.asked ?? new Set<string>();
    const missing = desktopApp ? null : accountToLogin(starts.map((x) => x.accountId), (a) => Boolean(this.deps.session(project, undefined, a).storageState), asked);
    if (missing) {
      this.pendingBuild = { chatId: chat.id, asked: new Set([...asked, missing]) };
      return { needLogin: { accountId: missing, label: this.deps.account(project, missing).label, reason: 'missing' } };
    }

    // できたテストを積むブランチ。最初の払い出しで、使われていない名前に決めて会話に覚える
    let publishBranch: string | undefined;
    if (plan?.push && plan.branch && this.deps.git) {
      publishBranch = chat.pushBranch ?? (await this.deps.git.reserve(project, plan.branch));
      chat.pushBranch = publishBranch;
    }

    const jobs: Job[] = items.map((t, i) =>
      newJob({
        chatId: chat.id,
        chatTitle: chat.title,
        item: { no: t.no, title: t.title, request: t.request, purpose: t.purpose, features: t.features, accounts: t.accounts, ...(t.tags?.length ? { tags: t.tags } : {}), outline: t.outline },
        from: starts[i].from,
        accountId: starts[i].accountId,
        exclusive: t.exclusive === true,
        publishBranch,
        connectionId: using.key,
        model: using.model,
      }),
    );
    this.deps.jobs.enqueue(jobs);
    appendMessage(chat, {
      role: 'ai',
      text:
        t('{n} 件を払い出しました。項目ごとに裏で組み立てます（1 件 2〜4 分、同時に数件）。', { n: jobs.length }) +
        t('途中で止まったり足りないものがあれば、ここに相談が出るので返事してください。ここに書いたことは、これから組み立てる項目に添えます。') +
        (publishBranch ? t('できたテストは 1 件ずつ {branch} に積んで push します。', { branch: publishBranch }) : ''),
    });
    appendMessage(chat, { role: 'ai', card: { kind: 'jobs', jobIds: jobs.map((j) => j.id), startedAt: new Date().toISOString() } });
    return this.persist(chat);
  }

  /** 会話の AI が出した PR/MR（か、それを作る画面）。会話に出した URL だけを開かせる（renderer から任意の URL を開かない） */
  pullRequestUrl(id: string, url: string): string {
    const chat = this.load(id);
    const ok = chat.messages.some((m) => m.card?.kind === 'tool' && m.card.url === url);
    if (!ok || !/^https:\/\//i.test(url)) throw new Error(t('この会話で出した画面ではありません'));
    return url;
  }

  /** この会話の仕事を全部止める。 */
  stopBuild(id: string): ChatView {
    const chat = this.load(id);
    this.deps.jobs.stopChat(chat.id);
    return toView(chat);
  }

  // ---- 仕事 1 件の中身（JobRunner から呼ばれる）----

  /** 項目 1 件を組み立てる。中身はエージェントのループ（agent-job.ts）。会話からは元の発言・添付・補足を渡す */
  async designJob(job: Job, ctx: JobContext): Promise<DesignOutcome> {
    // 払い出したテスト先で組み立てる（いま開いているテスト先が替わっていても）
    const project = ctx.root && this.deps.projectAt ? this.deps.projectAt(ctx.root) : this.need().project;
    const dir = this.deps.jobsDir(project);
    const using = this.deps.ai(job.connectionId, job.model);
    if (!using) throw new Error(NO_AI_CONNECTION);
    // 払い出したときの接続が消えていたら、既定の接続で最初から（別の AI に前の AI の生の応答は渡せない）。モデルも既定の接続のものに戻す
    if (job.connectionId && using.key !== job.connectionId) {
      this.deps.clearResume?.(project, job.id);
      job.connectionId = using.key;
      delete job.model;
    }
    const chat = loadChat(this.deps.chatsDir(), job.chatId);
    if (!chat) throw new Error(t('この仕事の会話が見つかりません（消されたかもしれません）'));
    // 接続を確定した後で包む（上で既定の接続に替わることがある）
    const ai = guardedProvider(using.provider, chat.hasGoogleData === true, using.allowsGoogleData, this.deps.googleDriveConnected);
    return runAgentJob(
      job,
      ctx,
      {
        ai,
        project,
        dir,
        session: (nodeId, account) => this.deps.session(project, nodeId, account),
        account: (accountId) => this.deps.account(project, accountId),
        ...this.deps.agent(project),
      },
      {
        userMessages: chat.messages.filter((m) => m.role === 'user' && m.text).map((m) => m.text!),
        attachments: chat.attachments,
        steering: () => loadKnowledge(dir, job.chatId).notes,
        ack: (text) => this.sayInChat(job.chatId, text),
      },
    );
  }

  /** 仕事の AI の一言を会話に出す（相談の返事をどう受け取ったか）。開いている会話ならその写しに足す */
  private sayInChat(chatId: string, text: string): void {
    const dir = this.deps.chatsDir();
    const chat = this.current?.id === chatId ? this.current : loadChat(dir, chatId);
    if (!chat) return;
    appendMessage(chat, { role: 'ai', text });
    saveChat(dir, chat);
    this.deps.emit(toView(chat));
  }
}

/** 会話の記録を AI に見せる形にする（カードは一言に畳む）。 */
export function transcriptOf(chat: Chat, jobs: Job[]): TurnTranscriptEntry[] {
  const out: TurnTranscriptEntry[] = [];
  for (const [i, m] of chat.messages.entries()) {
    if (m.role === 'user') {
      out.push({ role: 'user', text: m.text ?? t('（添付だけ）'), attachmentNames: m.attachmentNames, ...(m.via ? { by: 'agent' as const } : {}) });
      continue;
    }
    if (m.text) out.push({ role: 'ai', text: m.text });
    const c = m.card;
    if (!c) continue;
    if (c.kind === 'question') {
      out.push({ role: 'ai', text: `${t('（質問）')}${c.text}` });
      // 文で答えた場合は次の利用者の発言そのものが答え（二重に出さない）。ボタンの答えはカードにしか無いのでここで出す
      const next = chat.messages[i + 1];
      const inThread = next?.role === 'user' && (next.text === c.answered || (!next.text && next.attachmentNames?.join(t('、')) === c.answered));
      if (c.answered && !inThread) out.push({ role: 'user', text: `${t('（質問への答え）')}${c.answered}` });
    } else if (c.kind === 'jobs') {
      const mine = jobs.filter((j) => c.jobIds.includes(j.id));
      const n = (s: Job['status']) => mine.filter((j) => j.status === s).length;
      const active = mine.filter((j) => isActive(j.status)).length;
      out.push({
        role: 'ai',
        text: t('（{n} 件を払い出した: 通った {passed}、直して通った {fixed}、保留 {held}、作れなかった {failed}、止めた {stopped}{active}）', {
          n: mine.length,
          passed: n('passed'),
          fixed: n('fixed'),
          held: n('held'),
          failed: n('failed'),
          stopped: n('stopped'),
          active: active ? t('、まだ組み立て中 {n}', { n: active }) : '',
        }),
      });
    } else if (c.kind === 'tool') {
      out.push({ role: 'ai', text: `${c.ok ? t('（した）') : t('（できなかった）')}${c.text}${c.url ? ` ${c.url}` : ''}` });
    } else if (c.kind === 'check') {
      const lines = c.items.map((x, n) => `${n + 1}. ${x.title}${t('（期待: {expected}）', { expected: x.expected })}: ${x.result ?? t('まだ')}${x.observed ? ` ${x.observed}` : ''}`);
      out.push({ role: 'ai', text: `${c.finishedAt ? t('（確かめの記録。閉じたもの）') : t('（確かめの記録。開いたまま。続きは check_result で書く）')}\n${lines.join('\n')}` });
    } else if (c.kind === 'plan') {
      out.push({ role: 'ai', text: t('（計画を出した: {summary}）', { summary: c.summary }) });
    } else if (c.kind === 'summary') {
      out.push({ role: 'ai', text: t('（作り終えた: {created} 件。通った {passed}、直して通った {fixed}、保留 {held}）', { created: c.created, passed: c.passed, fixed: c.fixed, held: c.held }) });
    }
  }
  return out;
}

/** 前の計画との差を一言に（カードの見出し用）。 */
/** プロジェクトのテストに今あるタグ（計画で tags を付けるときの候補）。読めないテストは飛ばす */
function existingTagsOf(project: Project): string[] {
  const tags = new Set<string>();
  for (const e of listTestGraphs(project)) if (e.ok) for (const x of tagsOf(e.graph)) tags.add(x);
  return [...tags].sort();
}

function planSummary(prev: Extract<ChatCard, { kind: 'plan' }> | null, tests: PlanItem[], skipped: PlanItem[]): string {
  if (!prev) return t('作る {tests} · 保留 {skipped}', { tests: tests.length, skipped: skipped.length });
  const key = (t: PlanItem) => (t.no ? t.no : t.title);
  const prevTests = new Set(prev.tests.map(key));
  const added = tests.filter((t) => !prevTests.has(key(t))).length;
  const removed = prev.tests.filter((t) => !tests.some((x) => key(x) === key(t))).length;
  const diff = [added ? `+${added}` : '', removed ? `−${removed}` : ''].filter(Boolean).join(' ');
  return t('作る {tests} · 保留 {skipped}', { tests: tests.length, skipped: skipped.length }) + (diff ? ` (${diff})` : '');
}
