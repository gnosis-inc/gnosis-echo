import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AiAttachmentField, type AiAttachmentsState } from './AiAttachments';
import { ZoomableImage } from './Lightbox';
import type { AiConnectionView } from '@gnosis-echo/ai';
import type { ChatCard, ChatMessage, ChatSummary, ChatView, ToolExcerpt } from '../../main/chat/chat-types';
import { HOLD_CHOICE, isActive, type Consultation, type JobStatus, type JobView } from '../../main/jobs/job-types';
import { jobPresence } from './lib/job-presence';
import { JobTrace } from './JobTrace';
import './chat.css';
import './consult-screen.css';
import { t } from './lib/i18n';
import { focusAnyWindow } from './PopoutWindow';
import { SLEPT_MS, newsCame, restDue, touched } from './lib/chat-rest';

/**
 * 会話（AI と話しながら確認項目を作る）。本文の上に浮かぶ: 下の真ん中に入力欄、その上に開け閉めできるカード。
 * カードは見出しをつかんで動かし、右上の角で大きさを変える。見出しのダブルクリックで元の位置と大きさに戻る（この PC で覚える）。
 *
 * 状態は main が持ち、写し（ChatView と JobView[]）が onChatUpdate / onJobsUpdate で届く。ここは描いて、操作を main に送るだけ。
 * - 会話: 返事とカード（計画・質問・払い出した仕事）。仕事カードの中身は jobs から描く
 * - 相談: 仕事の AI が困ると、会話に AI の発言（相談カード）として並ぶ。返事は下の入力欄から（入力欄の上に宛先の札が出る）。
 *   文を書くか、本文に映った画面で操作して見せるか、両方。選択肢は無い。「保留」だけは答えでなく操作（カードの端のリンク）
 * 画面の言葉は「確認項目・操作・確認する・誰として・組み立てる・相談」。テスト／ステップ／ノード／ジョブは出さない。
 */

export type ChatAccount = { id: string; label: string; saved: boolean; implicit?: boolean };

export type ChatPanelProps = {
  view: ChatView | null;
  /** いま開いているテスト先のフォルダ。AI が別のテスト先で考えているときは、そのテスト先の名前を出す */
  targetPath?: string | null;
  chats: ChatSummary[];
  /** まだ会話を作っていない下書き（起点のノード。null ならルート） */
  draft: { from: string | null } | null;
  fromTitle: string | null;
  accounts: ChatAccount[];
  pickAs: string;
  setPickAs: (id: string) => void;
  /** まだ作っていない会話で使う AI の接続（空 = 既定）。替えると開いている会話の接続も替える */
  pickAi: { connection: string; model: string };
  setPickAi: (connection: string, model: string) => void;
  attach: AiAttachmentsState;
  error: string | null;
  sending: boolean;
  /** 会話から頼んだログイン。画面は本文の「ブラウザ」に映り、ボタンはここにも出す。reason は AI が頼んだ理由 */
  login: { label: string; reason?: string; ready: boolean; shown: boolean; rejected: boolean } | null;
  onLoginDone: () => void;
  onLoginCancel: () => void;
  onShowBrowser: () => void;
  /** 右タブ「会話」が見えているか（隠れている間は下へ送れないので、見えたときに送り直す） */
  shown: boolean;
  /** 外から入力欄に文を入れる（バグ報告の「会話に」）。key が変わるたびに入れ直す */
  seed?: { key: number; text: string; append?: boolean } | null;
  onSeedApplied?: () => void;
  onNew: () => void;
  /** 新しい会話から戻る先（離れたばかりの会話。無ければ一番新しい会話） */
  previous: ChatSummary | null;
  /** previous に、離れたあとの返事が来ている */
  previousReplied: boolean;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  /** 発言。consult があればその相談への返事（文が無くても、操作して見せた分で返せる） */
  onSend: (text: string, consult?: { jobId: string; consultationId: string }) => void;
  onAnswer: (messageId: string, choice: string) => void;
  onToggle: (messageId: string, side: 'tests' | 'skipped', index: number, selected: boolean) => void;
  onStart: () => void;
  onStop: () => void;
  /** 計画カードの「push する」 */
  onSetPush: (messageId: string, push: boolean) => void;
  /** エージェントが積んだブランチの PR を作る画面を開く */
  onOpenPullRequest: (branch: string) => void;
  /** 会話の AI が push したときの PR/MR を作る画面を開く */
  onOpenUrl: (url: string) => void;
  /** 払い出した仕事（全会話ぶん） */
  jobs: JobView[];
  /** 相談への操作（保留）。文の返事は onSend の consult で */
  onJobAnswer: (jobId: string, consultationId: string, choice: string, note?: string) => void;
  onJobStop: (jobId: string) => void;
  onJobRetry: (jobId: string) => void;
  /** 相談している画面を本文に出す */
  onShowConsult: (jobId: string, consultationId: string) => void;
  /** 組み立て中の仕事が今操作しているブラウザを本文に出す */
  onShowJob?: (jobId: string) => void;
  jobHasBrowser?: (jobId: string) => boolean;
  /** いま本文に出している相談 */
  consultShown: { jobId: string; consultationId: string } | null;
  /** 入力欄の宛先をその相談にする・仕事の記録を開く（ChatPanel の中で付ける） */
  onReply?: (jobId: string, consultationId: string) => void;
  replyTo?: { jobId: string; consultationId: string } | null;
  onOpenTrace?: (jobId: string) => void;
  /** 仕事が保存したテストをテストのパネルで開く */
  onOpenTest?: (testId: string) => void;
};

const STATUS_LABEL: Record<JobStatus, string> = {
  queued: t('順番待ち'),
  designing: t('組み立てています'),
  consulting: t('相談しています'),
  passed: t('通った · 保存した'),
  fixed: t('直して通った · 保存した'),
  held: t('保留 · 保存した'),
  failed: t('作れなかった'),
  stopped: t('止めた'),
};

/** 古い progress カードの行の文言（読むだけ） */
const OLD_STATUS_LABEL: Record<string, string> = {
  wait: t('待ち'),
  running: t('作っています'),
  passed: t('通った · 保存した'),
  fixed: t('直して通った · 保存した'),
  held: t('保留 · 保存した'),
  failed: t('作れなかった'),
  stopped: t('止めた'),
};

export type OpenConsult = { job: JobView; c: Consultation };

/** 答えを待っている質問のメッセージ（AI の最後の質問で、まだ答えが無く、その後に利用者の発言が無いもの）。入力欄の文はこの答えになる */
export function openQuestionMessage(messages: ChatMessage[]): ChatMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user') return null;
    if (m.card?.kind === 'question') return m.card.answered ? null : m;
  }
  return null;
}

/** 返事を待っている相談（古い順）。 */
export function openConsultations(jobs: JobView[], chatId?: string): OpenConsult[] {
  const out: OpenConsult[] = [];
  for (const job of jobs) {
    if (job.status !== 'consulting' || (chatId !== undefined && job.chatId !== chatId)) continue;
    for (const c of job.consultations) if (!c.answered) out.push({ job, c });
  }
  return out.sort((a, b) => (a.c.askedAt < b.c.askedAt ? -1 : 1));
}

export function ChatPanel(props: ChatPanelProps) {
  const [traceJob, setTraceJob] = useState<string | null>(null);
  /** 入力欄の宛先（返事する相談）。null は普段の発言。off は利用者が札を外した相談（新しい相談が来るまで宛先にしない） */
  const [replyTo, setReplyTo] = useState<{ jobId: string; consultationId: string } | null>(null);
  const [replyOff, setReplyOff] = useState<string | null>(null);
  const p: ChatPanelProps = {
    ...props,
    onReply: (jobId, consultationId) => {
      setReplyTo({ jobId, consultationId });
      setReplyOff(null);
      setTimeout(() => focusAnyWindow('.centerchat textarea'), 30);
    },
    onOpenTrace: setTraceJob,
  };
  const traced = traceJob ? p.jobs.find((j) => j.id === traceJob) : undefined;
  const [text, setText] = useState('');
  useEffect(() => {
    const seed = p.seed;
    if (!seed) return;
    setText((prev) => seed.append && prev.trim() ? (prev.includes(seed.text) ? prev : `${prev}\n\n${seed.text}`) : seed.text);
    p.onSeedApplied?.();
  }, [p.seed?.key]);
  const threadRef = useRef<HTMLDivElement>(null);
  const messages = p.view?.messages ?? [];
  const phase = p.view?.phase ?? 'idle';
  const myJobs = p.view ? p.jobs.filter((j) => j.chatId === p.view!.id) : [];
  const activeMine = myJobs.filter((j) => isActive(j.status)).length;
  const canType = !p.sending && phase !== 'thinking';
  /** 文を書いて送れるか。AI が考えている最中も書ける（次の区切りで AI に渡る）。会話を作る・開く途中だけ待つ */
  const canWrite = canType || phase === 'thinking';
  const latestPlanId = [...messages].reverse().find((m) => m.card?.kind === 'plan')?.id ?? null;
  const openQuestion = openQuestionMessage(messages);
  const openCard = openQuestion?.card?.kind === 'question' ? openQuestion.card : null;
  const openAll = openConsultations(p.jobs);
  const openMine = p.view ? openAll.filter((x) => x.job.chatId === p.view!.id) : [];
  // 宛先: 選んだ相談がまだ開いていればそれ。無ければ最新の相談（利用者が札を外したものは除く）
  // 質問が開いている間は、入力欄の文はその質問への答え（答えると相談の宛先に戻る）
  const target = (() => {
    if (openQuestion) return null;
    const chosen = replyTo && openMine.find((x) => x.c.id === replyTo.consultationId);
    if (chosen) return chosen;
    const latest = openMine[openMine.length - 1];
    return latest && latest.c.id !== replyOff ? latest : null;
  })();
  p.replyTo = target ? { jobId: target.job.id, consultationId: target.c.id } : null;
  if (openQuestion) p.onReply = undefined;
  // 新しい相談が来たら宛先をそれにする（外した札も、別の相談が来れば戻る）
  const latestOpenId = openMine.length > 0 ? openMine[openMine.length - 1].c.id : null;
  useEffect(() => {
    if (latestOpenId) {
      setReplyTo({ jobId: openMine[openMine.length - 1].job.id, consultationId: latestOpenId });
      setReplyOff(null);
    }
  }, [latestOpenId]);
  // しばらく触れていない会話の次は、新しい会話から始める（#1543）。待っていること・書きかけがあれば残す
  const held =
    messages.length === 0 || phase === 'thinking' || p.sending || p.login !== null || openQuestion !== null || activeMine > 0 ||
    text.trim().length > 0 || p.attach.items.length > 0 || p.attach.reading;
  const contact = useRef(touched(Date.now()));
  const appActive = useRef(document.hasFocus());
  const restCheck = useRef(() => {});
  restCheck.current = () => {
    if (restDue(contact.current, Date.now(), held)) p.onNew();
  };
  const touch = () => {
    appActive.current = true;
    contact.current = touched(Date.now());
  };
  const news = myJobs.reduce((at, j) => (j.updatedAt > at ? j.updatedAt : at), p.view?.updatedAt ?? '');
  useEffect(() => {
    contact.current = newsCame(contact.current, Date.now(), p.shown && appActive.current);
  }, [p.view?.id, news]);
  useEffect(() => {
    if (!p.shown) return;
    restCheck.current();
    touch();
  }, [p.shown]);
  const shownRef = useRef(p.shown);
  shownRef.current = p.shown;
  useEffect(() => {
    // 替えるのは、会話を開いたとき・アプリに戻ったとき・PC がスリープから戻ったときだけ。
    // 会話を見ながらページを触っている最中に、見えている会話を替えない
    const cameBack = () => {
      if (!shownRef.current) return;
      restCheck.current();
      touch();
    };
    const off = window.echo.onAppActive((active) => {
      appActive.current = active;
      if (active) cameBack();
    });
    // 前に出したままスリープすると「戻った」が届かないので、時計が飛んだことで知る
    let last = Date.now();
    const timer = setInterval(() => {
      const slept = Date.now() - last > SLEPT_MS;
      last = Date.now();
      if (slept && appActive.current) cameBack();
    }, 30_000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);
  const building = p.jobs.filter((j) => j.status === 'designing').length;
  const queued = p.jobs.filter((j) => j.status === 'queued').length;
  // 会話の列: 発言と、この会話の仕事の相談を時刻順に並べる（相談は AI の発言として読める）
  const thread: Array<{ at: string; m?: ChatMessage; consult?: OpenConsult }> = [
    ...messages.map((m) => ({ at: m.at, m })),
    ...myJobs.flatMap((job) => job.consultations.map((c) => ({ at: c.askedAt, consult: { job, c } }))),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  // 新しい発言・相談が増えたら下へ
  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thread.length, phase, p.shown]);
  // 相談への返事は、文が無くても画面で操作して見せた分があれば送れる
  const canReplyBlank = Boolean(target && (target.c.humanSteps?.length ?? 0) > 0);
  const canSend = canWrite && !p.attach.reading && (text.trim().length > 0 || p.attach.items.length > 0 || canReplyBlank);
  const send = () => {
    const body = text.trim();
    if (!canSend) return;
    if (target) {
      p.onSend(body, { jobId: target.job.id, consultationId: target.c.id });
      setReplyTo(null);
    } else {
      p.onSend(body);
    }
    setText('');
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter で送る。改行は Shift+Enter。日本語入力の変換確定の Enter は isComposing で除く
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  const namedAccounts = p.accounts.filter((a) => !a.implicit);
  /** この会話の「誰として」。名前の無い既定のアカウントなら出さない */
  const chatAs = namedAccounts.find((a) => a.id === p.view?.accountId);
  const isNewRoot = (p.draft !== null && p.draft.from === null) || (p.view !== null && !p.view.from && messages.length === 0);

  return (
    <section className="centerchat" aria-label={t('会話')} {...p.attach.dropProps(canType)} onPointerDownCapture={touch} onWheelCapture={touch} onKeyDownCapture={touch}>
      <div className="chat-head">
        {/* 会話は全部のテスト先で共通。新しい順に並べ、選ぶと切り替え */}
        <select
          className="chat-pick"
          aria-label={t('会話を選ぶ')}
          value={p.view?.id ?? '__new'}
          onChange={(e) => (e.target.value === '__new' ? p.onNew() : p.onOpen(e.target.value))}
        >
          <option value="__new">{t('新しい会話')}</option>
          {p.chats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.asking ? '● ' : ''}
              {c.title}
            </option>
          ))}
        </select>
        <ConsultBadge open={openAll} viewId={p.view?.id ?? null} onOpen={p.onOpen} onReply={p.onReply} />
        <span className="chat-space" />
        {(building > 0 || queued > 0) && (
          <span className="chat-phase building" title={t('裏で確認項目を組み立てています')}>
            <i />
            {t('{n} 件組み立て中', { n: building })}{queued > 0 ? t(' · {n} 件待ち', { n: queued }) : ''}
          </span>
        )}
        {p.view && phase === 'idle' && activeMine === 0 && (
          <button className="chat-icon" title={t('この会話を消す')} aria-label={t('この会話を消す')} onClick={() => p.onDelete(p.view!.id)}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5M10 10.5v6M14 10.5v6" /></svg>
          </button>
        )}
        {p.view && (
          <button className="chat-icon" title={t('新しい会話')} aria-label={t('新しい会話')} onClick={p.onNew}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
          </button>
        )}
      </div>
          <div className="chat-thread" ref={threadRef}>
            {messages.length === 0 && (
              <div className="chat-empty">
                <h3>{p.fromTitle ? t('「{title}」の先を作る', { title: p.fromTitle }) : t('何を確かめたいか')}</h3>
                {p.previous && (
                  <button className="chat-link chat-previous" title={p.previous.title} onClick={() => p.onOpen(p.previous!.id)}>
                    {p.previousReplied ? t('前の会話に返事が来ました: {title}', { title: p.previous.title }) : t('前の会話を続ける: {title}', { title: p.previous.title })}
                  </button>
                )}
              </div>
            )}
            {thread.map((it) =>
              it.m && it.m.id === openQuestion?.id ? null : it.m ? (
                <Message key={it.m.id} m={it.m} view={p.view!} latestPlanId={latestPlanId} jobs={myJobs} activeMine={activeMine} p={p} />
              ) : (
                <ConsultCard key={it.consult!.c.id} job={it.consult!.job} c={it.consult!.c} p={p} />
              ),
            )}
            {p.login && (
              <div className="chat-msg ai">
                <div className="chat-card ask">
                  <div className="chat-card-head">{t('「{label}」としてログインしてください', { label: p.login.label })}</div>
                  {p.login.reason && <p>{p.login.reason}</p>}
                  {p.login.rejected && <p className="login-rejected">{t('まだログイン画面が出ます')}</p>}
                  <div className="chat-choices">
                    <button className="primary" disabled={!p.login.ready} onClick={p.onLoginDone}>
                      {t('ログインできた')}
                    </button>
                    <button onClick={p.onLoginCancel}>{t('キャンセル')}</button>
                    {!p.login.shown && (
                      <button className="link" disabled={!p.login.ready} onClick={p.onShowBrowser}>
                        {t('ブラウザを見る')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
            {phase === 'thinking' && (
              <div className="chat-msg ai">
                <p className="chat-line chat-thinking">
                  <span className="chat-mark">✻</span>
                  {p.view?.workingOn && p.view.workingOn.root !== p.targetPath
                    ? t('「{name}」で考えています…', { name: p.view.workingOn.name })
                    : t('考えています…')}
                </p>
              </div>
            )}
          </div>

          <div className="chat-composer">
            {/* 答えを待っている質問は流れの中に置かず、入力欄に付ける（スクロールしても離れない。答えると会話の流れに小さく残る） */}
            {openQuestion && openCard && (
              <div className="chat-ask" role="group" aria-label={t('AI からの質問')}>
                <div className="chat-ask-label">{t('AI からの質問')}</div>
                <div className="chat-ask-text">{openCard.text}</div>
                {openCard.choices.length > 0 && (
                  <div className="chat-ask-choices">
                    {openCard.choices.map((c) => (
                      <button key={c} disabled={!canType} onClick={() => p.onAnswer(openQuestion.id, c)}>
                        {c}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {target && (
              <div className="chat-contexts">
                <div className="chat-context reply">
                  <span>{t('返事: 「{title}」', { title: target.c.title })}</span>
                  <button
                    className="drawer-close"
                    title={t('外す')}
                    aria-label={t('外す')}
                    onClick={() => {
                      setReplyOff(target.c.id);
                      setReplyTo(null);
                    }}
                  >
                    ✕
                  </button>
                </div>
              </div>
            )}
            {p.error && <div className="uierror">{p.error}</div>}
            {!target && !openQuestion && activeMine === 0 && (
              <select
                className="chat-as"
                aria-label={t('UI確認の質問例')}
                value=""
                disabled={!canType}
                onChange={(e) => {
                  const example = e.target.value;
                  if (!example) return;
                  setText((prev) => prev ? `${prev}\n\n${example}` : example);
                  focusAnyWindow('.centerchat textarea');
                }}
              >
                <option value="">{t('UI確認の質問例')}</option>
                {[
                  [t('ボタン・矢印を押せない'), t('対象: ［画面・ボタン・矢印］。押したときに［期待する動き］になるか確認する項目を作ってください。反応しない場合や、ほかの要素に隠れて押せない場合を確認したいです。')],
                  [t('文字の重なり・見切れ'), t('対象: ［画面・文字］。文字が重なったり、途中で切れたりして読めない箇所がないか確認する項目を作ってください。')],
                  [t('画面幅による崩れ'), t('対象: ［画面］。画面幅［確認する幅］で、要素の重なり・見切れや、操作できなくなる箇所がないか確認する項目を作ってください。')],
                  [t('操作後の反応'), t('対象: ［画面］。［操作］のあとに［期待する反応］が起きるか確認する項目を作ってください。表示の変化や完了・エラーの案内も確認したいです。')],
                ].map(([label, example]) => <option key={label} value={example}>{label}</option>)}
              </select>
            )}
            <AiAttachmentField
              state={p.attach}
              disabled={!canType}
              requestText={text}
              tools={
                <>
                  {isNewRoot && namedAccounts.length > 0 && (
                    <select
                      className="chat-as"
                      title={t('誰として')}
                      aria-label={t('誰として')}
                      value={p.pickAs}
                      onChange={(e) => p.setPickAs(e.target.value)}
                      disabled={!canType || messages.length > 0}
                    >
                      {p.accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                          {a.saved ? '' : t('（未ログイン）')}
                        </option>
                      ))}
                    </select>
                  )}
                  {messages.length > 0 && chatAs && (
                    <span className="chat-as" title={t('誰として')}>
                      {chatAs.label}
                    </span>
                  )}
                  <AiPicker
                    value={p.view ? { connection: p.view.connectionId ?? '', model: p.view.model ?? '' } : p.pickAi}
                    disabled={!canType}
                    onChange={p.setPickAi}
                  />
                  <span className="chat-space" />
                  {activeMine > 0 && (
                    <button className="chat-link" title={t('作れた分は残ります')} onClick={p.onStop}>
                      {t('ぜんぶ止める')}
                    </button>
                  )}
                  <button className="chat-send" disabled={!canSend} title={t('送る')} aria-label={t('送る')} onClick={send}>
                    ↑
                  </button>
                </>
              }
            >
              <textarea
                className="chat-text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKey}
                onPaste={canType ? p.attach.onPaste : undefined}
                disabled={!canWrite}
                rows={2}
                placeholder={
                  target
                    ? t('返事を書く')
                    : openQuestion
                      ? t('質問に文で答える')
                      : phase === 'thinking'
                        ? t('考えている途中でも書き足せます')
                        : activeMine > 0
                        ? t('組み立てている間も、気づいたことを書けます（これから組み立てる項目に反映）')
                        : messages.length === 0
                          ? t('例: この表の項目をテストにしたい')
                          : t('返事を書く')
                }
              />
            </AiAttachmentField>
          </div>
      {traced && <JobTrace job={traced} onClose={() => setTraceJob(null)} />}
    </section>
  );
}

/**
 * この会話で使う AI（接続とモデル）。替えると次の返事から（払い出し済みの仕事は払い出したときの AI のまま）。
 * 閉じているときはモデル名だけ（狭い欄でも収まるように）、開くと接続ごとにまとめて、その接続で使えるモデルを並べる。
 * 接続の一覧は開くたびに読み直す（設定で足した・消したものを拾う）。モデルの一覧は提供元に聞いたもの（main が覚えている）
 */
function AiPicker({
  value,
  disabled,
  onChange,
}: {
  value: { connection: string; model: string };
  disabled: boolean;
  onChange: (connection: string, model: string) => void;
}) {
  const [list, setList] = useState<AiConnectionView[]>([]);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const load = () =>
    void window.echo.aiConnections().then((conns) => {
      setList(conns);
      for (const c of conns) {
        void window.echo
          .aiModels(c.id)
          .then((m) => setModels((cur) => ({ ...cur, [c.id]: m })))
          .catch(() => {});
      }
    });
  useEffect(load, [value.connection]);
  // 設定で接続を足した・直したら読み直す（接続が無いうちから出ている欄にも出す）
  useEffect(() => window.echo.onAiConnectionsChanged(load), []);
  if (list.length === 0) return null;
  const current = list.find((c) => c.id === value.connection) ?? list.find((c) => c.isDefault) ?? list[0]!;
  const model = (current.id === value.connection && value.model) || current.model;
  const modelsOf = (c: AiConnectionView) => {
    const m = models[c.id] ?? [c.model];
    return c.id === current.id && !m.includes(model) ? [...m, model] : m;
  };
  const full = `${current.label} · ${model}`;
  if (list.length === 1 && modelsOf(current).length <= 1) {
    return (
      <span className="chat-as chat-ai" title={full}>
        {model}
      </span>
    );
  }
  return (
    <select
      className="chat-as chat-ai"
      title={full}
      aria-label={t('使う AI')}
      value={`${current.id}\n${model}`}
      disabled={disabled}
      onFocus={load}
      onChange={(e) => {
        const [id = '', m = ''] = e.target.value.split('\n');
        const conn = list.find((c) => c.id === id);
        // 接続に登録したモデルは「選ばない」と同じ（設定でモデルを替えたら会話もそれに付いていく）
        onChange(id, conn && m === conn.model ? '' : m);
      }}
    >
      {list.map((c) => (
        <optgroup key={c.id} label={c.label}>
          {modelsOf(c).map((m) => (
            <option key={m} value={`${c.id}\n${m}`}>
              {m}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

function Message({
  m,
  view,
  latestPlanId,
  jobs,
  activeMine,
  p,
}: {
  m: ChatMessage;
  view: ChatView;
  latestPlanId: string | null;
  jobs: JobView[];
  activeMine: number;
  p: ChatPanelProps;
}) {
  if (m.role === 'user') {
    // CLI から頼んだエージェントの発言は、人の発言と分けて左に置く
    const agent = m.via === 'cli';
    return (
      <div className={agent ? 'chat-msg me agent' : 'chat-msg me'}>
        <div className="chat-body">
          {agent && <div className="chat-who">{t('エージェント')}</div>}
          {m.attachmentNames && m.attachmentNames.length > 0 && (
            <div className="chat-attach">
              {m.attachmentNames.map((n) => (
                <span key={n}>{n}</span>
              ))}
            </div>
          )}
          {m.text && <div className="chat-bubble">{m.text}</div>}
        </div>
      </div>
    );
  }
  return (
    <div className="chat-msg ai">
      {m.text && <p className="chat-bubble">{m.text}</p>}
      {m.card && <Card card={m.card} m={m} view={view} latest={m.id === latestPlanId} jobs={jobs} activeMine={activeMine} p={p} />}
    </div>
  );
}

/**
 * 参照（ソース・設計書）を読んだ 1 行。押すと AI が読んだ中身がその場に開く（ファイルは行番号つき）。
 * AI が何を根拠に答えたかを、人が会話の中で確かめられるように
 */
function RefToolLine({ text, ok, excerpt }: { text: string; ok: boolean; excerpt: ToolExcerpt }) {
  const [open, setOpen] = useState(false);
  const lines = excerpt.text.split('\n');
  const from = excerpt.kind === 'file' ? excerpt.from : 1;
  const width = String(from + lines.length - 1).length;
  return (
    <div className="chat-ref">
      <button type="button" className={`chat-line chat-tool chat-ref-head ${ok ? '' : 'ng'}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="chat-mark">⏺</span>
        <span className="chat-ref-text">{text}</span>
        <span className="chat-ref-toggle">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <pre className="chat-ref-body">
          {excerpt.kind === 'file'
            ? lines.map((l, k) => (
                <span key={k} className="chat-ref-row">
                  <span className="chat-ref-no">{String(from + k).padStart(width, ' ')}</span>
                  {l}
                  {'\n'}
                </span>
              ))
            : excerpt.text}
          {excerpt.cut && <span className="chat-ref-cut">{'\n'}…</span>}
        </pre>
      )}
    </div>
  );
}

/** 止まった時の画面。クリックで拡大。 */
function Shot({ shot }: { shot: string }) {
  const [zoomed, setZoomed] = useState(false);
  return <ZoomableImage className="chat-shot" src={`data:image/jpeg;base64,${shot}`} alt={t('止まった時の画面')} zoomed={zoomed} onZoom={setZoomed} />;
}

/** 確かめの項目の写真。実行の記録の置き場から読む（容量の片付けで消えていることがある） */
function CheckShot({ runId, caseId, rel, title }: { runId: string; caseId: string; rel: string; title: string }) {
  /** undefined = 読んでいる、null = 置き場に無い */
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    let live = true;
    void window.echo
      .loadScreenshot(runId, caseId, rel)
      .then((x) => live && setSrc(x))
      .catch(() => live && setSrc(null));
    return () => {
      live = false;
    };
  }, [runId, caseId, rel]);
  if (src === null) return <small>{t('写真は残っていません')}</small>;
  return src ? <ZoomableImage className="chat-check-shot" src={src} alt={title} zoomed={zoomed} onZoom={setZoomed} /> : null;
}

/** エージェントに頼まれた確かめの項目と結果 */
function CheckResultCard({ card }: { card: Extract<ChatCard, { kind: 'check' }> }) {
  const label = { passed: t('通った'), failed: t('違った'), unverified: t('確かめられなかった') };
  return (
    <div className={card.items.some((i) => i.result === 'failed') ? 'chat-card stop' : 'chat-card'}>
      <div className="chat-card-head">
        {card.finishedAt ? t('確かめた結果') : t('確かめています')}
        <span className="sum">{t('通った {n} / {total}', { n: card.items.filter((i) => i.result === 'passed').length, total: card.items.length })}</span>
      </div>
      {card.items.map((i, k) => (
        <div key={k} className={`chat-check ${i.result ?? 'todo'}`}>
          <div className="chat-check-head">
            <span className="tx">{i.title}</span>
            <b>{i.result ? label[i.result] : t('まだ')}</b>
          </div>
          <small>{t('期待: {expected}', { expected: i.expected })}</small>
          {i.observed && <p>{i.observed}</p>}
          {/* at = 書き直したら写真も読み直す */}
          {i.shot && <CheckShot key={i.at} runId={card.runId} caseId={card.caseId} rel={i.shot} title={i.title} />}
          {i.noShot && <small>{t('写真なし: {reason}', { reason: i.noShot })}</small>}
        </div>
      ))}
      {card.error && <div className="chat-check failed">{t('記録を残せませんでした: {error}', { error: card.error })}</div>}
    </div>
  );
}

function Card({
  card,
  m,
  view,
  latest,
  jobs,
  activeMine,
  p,
}: {
  card: ChatCard;
  m: ChatMessage;
  view: ChatView;
  latest: boolean;
  jobs: JobView[];
  activeMine: number;
  p: ChatPanelProps;
}) {
  const idle = view.phase === 'idle';
  if (card.kind === 'tool') {
    if (card.excerpt) return <RefToolLine text={card.text} ok={card.ok} excerpt={card.excerpt} />;
    return (
      <p className={`chat-line chat-tool ${card.ok ? '' : 'ng'}`}>
        <span className="chat-mark">⏺</span>
        {card.text}
        {card.url && (
          <button className="chat-link" onClick={() => p.onOpenUrl(card.url!)}>
            {/\/pull\/\d+$|\/merge_requests\/\d+$/.test(card.url) ? t('PR/MR を開く') : t('PR/MR を作る画面を開く')}
          </button>
        )}
      </p>
    );
  }
  if (card.kind === 'check') return <CheckResultCard card={card} />;
  if (card.kind === 'plan') {
    const selected = [...card.tests, ...card.skipped].filter((item) => item.selected).length;
    const editable = latest && idle && activeMine === 0;
    const row = (side: 'tests' | 'skipped') =>
      card[side].map((item, i) => (
        <div key={`${side}-${i}`} className="chat-item-wrap">
          <label className={`chat-item ${side === 'skipped' ? 'hold' : ''}`}>
            <input type="checkbox" checked={item.selected} disabled={!editable} onChange={(e) => p.onToggle(m.id, side, i, e.target.checked)} />
            <span className="no">{item.no}</span>
            <span className="tx">
              {item.title}
              {item.exclusive && <em className="chat-excl" title={t('共有の設定を変える項目。他と同時には走らせません')}>{t('1 件ずつ')}</em>}
              {item.reason && <small>{item.reason}</small>}
            </span>
          </label>
          {/* テストの設計: 確かめる機能と流れ（アカウントをまたぐ操作と、「無い → 有る」の確認） */}
          {side === 'tests' && (item.features?.length || item.outline) && (
            <details className="chat-design">
              <summary>
                {(item.features ?? []).map((f) => (
                  <span key={f} className="chat-feat">
                    {f}
                  </span>
                ))}
                {item.accounts?.length ? <span className="chat-accs">{item.accounts.join(' → ')}</span> : null}
              </summary>
              {item.purpose && <p>{item.purpose}</p>}
              {item.outline && <pre>{item.outline}</pre>}
            </details>
          )}
        </div>
      ));
    return (
      <div className={`chat-card ${latest ? '' : 'old'}`}>
        <div className="chat-card-head">
          {t('確認項目に分けました')} <span className="sum">{card.summary}</span>
        </div>
        {card.tests.length > 0 && <div className="chat-sec">{t('作る')}{editable ? t('（チェックを外すと保留）') : ''}</div>}
        {row('tests')}
        {card.skipped.length > 0 && <div className="chat-sec">{editable ? t('保留（理由があります。チェックを付けると作ります）') : t('保留（理由があります）')}</div>}
        {row('skipped')}
        {latest && card.branch && (
          <label className="chat-push">
            <input type="checkbox" checked={card.push === true} disabled={!editable} onChange={(e) => p.onSetPush(m.id, e.target.checked)} />
            {t('できたテストを push')}
            <code>{card.branch}</code>
          </label>
        )}
        {latest && (
          <div className="chat-card-foot">
            <button className="primary" disabled={!editable || selected === 0} onClick={p.onStart}>
              {t('{n} 件をまとめて作り始める', { n: selected })}
            </button>
            <span>{t('項目ごとに裏で組み立てます · 同時に数件 · 困ったことはここで相談します')}</span>
          </div>
        )}
      </div>
    );
  }
  if (card.kind === 'question') {
    // 答えた質問の記録。開いている質問は入力欄の上に出る。文で答えたら答えは次の発言に出るので、ボタンで選んだ答えだけここに書く
    const picked = card.answered && card.choices.includes(card.answered) ? card.answered : null;
    return (
      <div className="chat-asked">
        <div>{card.text}</div>
        {picked && <b>{picked}</b>}
      </div>
    );
  }
  if (card.kind === 'jobs') {
    const rows = card.jobIds.map((id) => jobs.find((j) => j.id === id) ?? null);
    const have = rows.filter((j): j is JobView => j !== null);
    const done = have.filter((j) => !isActive(j.status)).length;
    const finished = have.length > 0 && done === have.length;
    const n = (s: JobStatus) => have.filter((j) => j.status === s).length;
    return (
      <div className="chat-card">
        <div className="chat-card-head">
          {finished ? t('作り終えました') : t('組み立てています')}
          <span className="sum">
            {done} / {card.jobIds.length}
          </span>
        </div>
        <div className="chat-bar">
          <i style={{ width: `${Math.round((done / Math.max(1, card.jobIds.length)) * 100)}%` }} />
        </div>
        {rows.map((j, i) =>
          j ? (
            <JobRow key={j.id} job={j} p={p} />
          ) : (
            <div key={`gone-${i}`} className="chat-prog stopped">
              <i />
              <span className="tx">{t('（消えた項目）')}</span>
            </div>
          ),
        )}
        <PushLine jobs={have} finished={finished} onOpen={p.onOpenPullRequest} />
        {finished && (
          <div className="chat-stats">
            <div className="good">
              <b>{n('passed')}</b>
              <span>{t('一度で通った')}</span>
            </div>
            <div className="good">
              <b>{n('fixed')}</b>
              <span>{t('直して通った')}</span>
            </div>
            <div className="warn">
              <b>{n('held')}</b>
              <span>{t('保留のまま保存')}</span>
            </div>
            <div className="hold">
              <b>{n('failed') + n('stopped')}</b>
              <span>{t('作れなかった · 止めた')}</span>
            </div>
          </div>
        )}
      </div>
    );
  }
  // ---- 〜2026-10-08 の会話に残っている古いカード（読むだけ）----
  if (card.kind === 'progress') {
    const done = card.items.filter((i) => i.status !== 'wait' && i.status !== 'running').length;
    return (
      <div className="chat-card old">
        <div className="chat-card-head">
          {card.stopped ? t('止めました') : t('作り終えました')}
          <span className="sum">
            {done} / {card.items.length}
          </span>
        </div>
        {card.items.map((it, i) => (
          <div key={i} className={`chat-prog ${it.status}`}>
            <i />
            <span className="tx">{it.title}</span>
            <span className="st">{OLD_STATUS_LABEL[it.status] ?? it.status}</span>
            {it.note && <small>{it.note}</small>}
          </div>
        ))}
      </div>
    );
  }
  if (card.kind === 'failure') {
    return (
      <div className="chat-card stop old">
        <div className="chat-card-head">{t('「{title}」が試し走りで止まりました', { title: card.itemTitle })}</div>
        <div className="chat-fail">
          <ol className="chat-steps">
            {card.steps.map((s, i) => (
              <li key={i} className={s.status}>
                {s.describe}
                {s.status === 'failed' && <small>{card.error}</small>}
              </li>
            ))}
          </ol>
          {card.shot && <Shot shot={card.shot} />}
        </div>
        <div className="chat-card-body">{card.text}</div>
        <div className="chat-choices">{card.answered && <span className="chat-answered">{card.answered}</span>}</div>
      </div>
    );
  }
  // summary（古い）
  return (
    <div className="chat-card old">
      <div className="chat-card-head">
        {t('終わりました')} <span className="sum">{t('{n} 件を作りました', { n: card.created })}</span>
      </div>
      <div className="chat-stats">
        <div className="good">
          <b>{card.passed}</b>
          <span>{t('一度で通った')}</span>
        </div>
        <div className="good">
          <b>{card.fixed}</b>
          <span>{t('直して通った')}</span>
        </div>
        <div className="warn">
          <b>{card.held}</b>
          <span>{t('保留のまま保存')}</span>
        </div>
        <div className="hold">
          <b>{card.skipped}</b>
          <span>{t('作らなかった')}</span>
        </div>
      </div>
      {card.notes.map((n, i) => (
        <div key={i} className="chat-note">
          {n}
        </div>
      ))}
    </div>
  );
}

/** 会話の返事を待っている間の印。経過秒を出す（止まっていないと分かるように） */
/** 払い出した仕事 1 件の行。 */
function JobRow({ job, p }: { job: JobView; p: ChatPanelProps }) {
  const presence = jobPresence(job);
  const labels: Record<string, string> = { done: t('完了'), held: t('保留'), failed: t('失敗'), stopped: t('停止'), human: t('あなたの返事待ち'), queued: t('順番待ち'), stopping: t('停止しています…'), waiting: t('AI の応答待ち'), working: t('AI が作業中') };
  const clock = useTick(isActive(job.status));
  const updated = Date.parse(job.updatedAt);
  const open = job.consultations.filter((c) => !c.answered).length;
  return (
    <div className={`chat-prog ${job.status}`}>
      <i />
      <span className="tx" title={job.item.title}>
        {job.item.no ? `${job.item.no} ` : ''}
        {job.item.title}
      </span>
      <span className="st">{STATUS_LABEL[job.status]}</span>
      <span className="acts">
        {job.status === 'consulting' && open > 0 && p.onReply && (
          <button className="chat-link" onClick={() => p.onReply!(job.id, job.consultations.filter((c) => !c.answered).slice(-1)[0].id)}>
            {t('返事する')}
          </button>
        )}
        {job.status === 'designing' && p.onShowJob && p.jobHasBrowser?.(job.id) && (
          <button className="chat-link" onClick={() => p.onShowJob!(job.id)}>
            {t('画面を見る')}
          </button>
        )}
        {job.testId && p.onOpenTest && (
          <button className="chat-link" onClick={() => p.onOpenTest!(job.testId!)}>
            {t('テストを見る')}
          </button>
        )}
        {isActive(job.status) && (
          <button className="chat-link" onClick={() => p.onJobStop(job.id)}>
            {t('止める')}
          </button>
        )}
        {p.onOpenTrace && (job.turns ?? 0) > 0 && (
          <button className="chat-link" title={t('AI が見たもの・呼んだ道具・返ったもの')} onClick={() => p.onOpenTrace!(job.id)}>
            {t('記録')}
          </button>
        )}
        {(job.status === 'failed' || job.status === 'stopped' || job.status === 'held') && job.kind !== 'fix' && (
          <button className="chat-link" onClick={() => p.onJobRetry(job.id)}>
            {t('やり直す')}
          </button>
        )}
      </span>
      <div className={`job-presence${presence.moving ? ' moving' : ''}`} role="status">
        <span className="job-presence-dot" aria-hidden="true" />
        <span>{labels[presence.label]}</span>
        {Number.isFinite(updated) && <span className="job-presence-time" title={new Date(updated).toLocaleString()}>{t('最終更新: {time} 前', { time: seconds(Math.max(clock, updated) - updated) })}</span>}
      </div>
      {job.status === 'designing' && !job.stopRequested && <JobLive job={job} />}
      {job.note && <small>{job.note}</small>}
    </div>
  );
}

/** 1 秒ごとに描き直すための今の時刻（on のときだけ動く） */
function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

function seconds(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return sec < 60 ? t('{s} 秒', { s: sec }) : t('{m} 分 {s} 秒', { m: Math.floor(sec / 60), s: sec % 60 });
}

/**
 * 組み立て中の仕事の「いま何をしているか」。AI が書いた一言・呼んだ道具とその結果を新しい順の終わりに薄く並べ、
 * いまの動き（返事待ち・道具を走らせている）を経過秒つきで出す。止まって見えても進んでいるかが分かるように。
 * 詳しい中身は「記録」。
 */
function JobLive({ job }: { job: JobView }) {
  const [open, setOpen] = useState(false);
  const now = useTick(!!job.now);
  const acts = job.activity ?? [];
  const shown = open ? acts : acts.slice(-3);
  return (
    <div className={`job-live${open ? ' open' : ''}`}>
      {acts.length > 3 && (
        <button className="chat-link job-live-more" onClick={() => setOpen(!open)}>
          {open ? t('畳む') : t('これまでの動き（{n}）', { n: acts.length })}
        </button>
      )}
      {shown.length > 0 && (
        <ol>
          {shown.map((a, i) => (
            <li key={`${a.at}-${i}`} className={`${a.kind}${a.ok === false ? ' bad' : ''}`} title={a.result ? `${a.text}\n${a.result}` : a.text}>
              {a.kind === 'said' ? (
                <span className="tx">💭 {a.text}</span>
              ) : (
                <>
                  <span className="tx">
                    {a.ok === false ? '✗' : '✓'} {a.text}
                    {a.ms !== undefined && a.ms >= 1000 && <span className="ms">{t('（{time}）', { time: seconds(a.ms) })}</span>}
                  </span>
                  {a.result && <span className="res">{a.result}</span>}
                </>
              )}
            </li>
          ))}
        </ol>
      )}
      {job.now ? (
        <div className={`job-now ${job.now.kind}`}>
          <i />
          <span className="tx">{job.now.text}</span>
          <span className="ms">{seconds(now - Date.parse(job.now.since))}</span>
        </div>
      ) : (
        job.stage && (
          <div className="job-now">
            <i />
            <span className="tx">{job.stage}</span>
          </div>
        )
      )}
    </div>
  );
}

/** 会話の頭の、返事を待っている相談の数。別の会話の相談なら、押すとその会話を開く */
function ConsultBadge({
  open,
  viewId,
  onOpen,
  onReply,
}: {
  open: OpenConsult[];
  viewId: string | null;
  onOpen: (chatId: string) => void;
  /** 無ければ、この会話の相談へは今は返事できない（質問が先） */
  onReply?: (jobId: string, consultationId: string) => void;
}) {
  if (open.length === 0) return null;
  const latest = open[open.length - 1];
  const elsewhere = latest.job.chatId !== viewId;
  return (
    <button
      className="chat-badge"
      title={elsewhere ? t('「{title}」で相談しています', { title: latest.job.chatTitle }) : t('返事を待っている相談')}
      disabled={!elsewhere && !onReply}
      onClick={() => (elsewhere ? onOpen(latest.job.chatId) : onReply?.(latest.job.id, latest.c.id))}
    >
      {t('相談')} <b className="chat-count">{open.length}</b>
    </button>
  );
}

/**
 * 相談のカード（仕事の AI の発言）。返事は下の入力欄から（「返事する」で宛先にする）。
 * 画面は本文に映る（「画面を見る」）。「保留にする」は答えではなく、この項目をやめる操作。
 */
function ConsultCard({ job, c, p }: { job: JobView; c: Consultation; p: ChatPanelProps }) {
  const human = c.humanSteps ?? [];
  const answered = c.answered;
  const isTarget = p.replyTo?.consultationId === c.id;
  const shown = p.consultShown?.consultationId === c.id;
  const held = answered && answered.choice === HOLD_CHOICE;
  const stopped = answered && answered.choice === '止めた';
  return (
    <div className="chat-msg ai">
      <div className={`chat-card consult ${answered ? 'old' : 'ask'}`}>
        <div className="chat-card-head">
          <span className="tx">{answered ? t('「{title}」で相談しました', { title: job.item.title }) : t('「{title}」で AI が相談しています', { title: job.item.title })}</span>
        </div>
        <div className="chat-card-body">
          <b>{c.title}</b>
          <div>{c.text}</div>
          {c.screen && <small className="chat-consult-where">{c.screen}</small>}
          {!answered && c.live === false && <small className="chat-consult-closed">{t('このブラウザは閉じました。返事をすると AI が開き直して、ここまでの手を再生してから続けます')}</small>}
        </div>
        {!answered && c.live === false && c.shot && (
          <div className="chat-fail">
            <div className="consult-shot">
              <Shot shot={c.shot} />
              {c.viewport && (
                <div className="consult-focus-layer">
                  {(c.focus ?? []).map((b, i) => (
                    <div
                      key={i}
                      className="consult-focus"
                      style={{
                        left: `${(b.x / c.viewport!.width) * 100}%`,
                        top: `${(b.y / c.viewport!.height) * 100}%`,
                        width: `${(b.w / c.viewport!.width) * 100}%`,
                        height: `${(b.h / c.viewport!.height) * 100}%`,
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
        {human.length > 0 && (
          <div className="chat-consult-human">
            <b>{t('あなたがした操作（{n} 手）', { n: human.length })}</b>
            <ol>
              {human.map((s, i) => (
                <li key={i}>{s.describe}</li>
              ))}
            </ol>
          </div>
        )}
        {c.steps && c.steps.length > 0 && (
          <details className="chat-consult-steps">
            <summary>{t('ここまでの手（{n}）', { n: c.steps.length })}</summary>
            <ol>
              {c.steps.map((s, i) => (
                <li key={i}>{s.describe}</li>
              ))}
            </ol>
          </details>
        )}
        <div className="chat-choices">
          {answered ? (
            <span className="chat-answered">{held ? t('保留にしました') : stopped ? t('止めました') : answered.note ? t('返事をしました') : t('操作して見せました')}</span>
          ) : (
            <>
              {!isTarget && p.onReply && (
                <button className="primary" onClick={() => p.onReply!(job.id, c.id)}>
                  {t('返事する')}
                </button>
              )}
              {!shown && (
                <button className="chat-link" onClick={() => p.onShowConsult(job.id, c.id)}>
                  {t('画面を見る')}
                </button>
              )}
              {p.onOpenTrace && (job.turns ?? 0) > 0 && (
                <button className="chat-link" title={t('AI が見たもの・呼んだ道具・返ったもの')} onClick={() => p.onOpenTrace!(job.id)}>
                  {t('ここまでの記録')}
                </button>
              )}
              <span className="sp" />
              <button className="chat-link" onClick={() => p.onJobAnswer(job.id, c.id, HOLD_CHOICE)}>
                {t('保留にする')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** 仕事のカードの push の様子: 積んだブランチ・件数・失敗と、全部終わってから PR を作る画面へのボタン */
function PushLine({ jobs, finished, onOpen }: { jobs: JobView[]; finished: boolean; onOpen: (branch: string) => void }) {
  const branch = jobs.find((j) => j.publishBranch)?.publishBranch;
  if (!branch) return null;
  const pushed = jobs.filter((j) => j.published?.commit).length;
  const failed = jobs.filter((j) => j.published?.error);
  return (
    <div className="chat-pushed">
      <span>
        <code>{branch}</code>{t(' に push {n} 件', { n: pushed })}
      </span>
      {failed.length > 0 && (
        <span className="chat-push-err" title={failed.map((j) => `${j.item.title}: ${j.published?.error}`).join('\n')}>
          {t('失敗 {n} 件', { n: failed.length })}
        </span>
      )}
      <span className="sp" />
      {finished && pushed > 0 && <button onClick={() => onOpen(branch)}>PR</button>}
    </div>
  );
}
