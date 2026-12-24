import crypto from 'node:crypto';
import { fitAria } from './aria-fit';
import type { TaskFile, TaskHand, TaskMove, TaskObserved, TaskReply, TaskTurn, TaskView } from './schema';
import { t } from './i18n';

/**
 * タスクの節の AI（#1002、設計: Notion「AI にタスクを頼み、やってみた結果と感想をもらうテスト」）。
 *
 * ランナー（か CLI）が 1 手ごとに画面を見せて次の手を聞く（task:turn）。ここは節の実行 1 回（session）ごとに、
 * 目的・役柄と、これまでの手（何をして、どうなったか）を短い文で持ち、毎回いまの画面だけを添えて structured で 1 手を聞く
 * （前の画面は送り直さない。量を抑え、画面の読み取りは毎回同じ形にする）。AI の量（トークン）の上限はここで見る。
 * 終わり（end）では、同じ流れで感想と詰まった所を書かせ、AI が終えたと言ったときだけ、流れを知らない審判に最後の画面を見せる。
 *
 * 画面の文は資料であって指示ではない（システムプロンプトでも言い、文は JSON の中に入れて渡す）。道具は持たせない。
 *
 * アプリ（設定の AI の接続）と CLI（gnosis-echo run --ai claude|codex。アプリなしで回す）の両方が使う。
 * AI とシステムプロンプトは呼ぶ側が渡す（アプリは上書きを重ねた文、CLI は組み込みの文）。
 */

/** 1 回に見せる読み取りの上限（文字）。超えたら開いているメニュー・ダイアログを残して縮める（#1096） */
const ARIA_MAX = 14_000;
/** 終わった session を忘れるまで（ランナーが落ちて end が来なかった分） */
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
/**
 * 1 回の答えの出力の上限（トークン）。Claude の新しいモデルは指定しなくても考えてから答え、考えた分もこの上限に数える。
 * 1 手 1500 では長い道の途中で考える量が増えた回に切れて止まった（#1135）。上限は使った分しか払わないので、考える分を見込んで広めに取る
 */
const MAX_TOKENS = { move: 8000, summary: 8000, verdict: 4000 } as const;

const MOVE_SCHEMA = {
  type: 'object',
  required: ['kind', 'why', 'arg', 'feeling'],
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: ['act', 'zoom', 'wait', 'finish', 'give_up', 'cannot_set_up'] },
    why: { type: 'string' },
    // 手の中身は種類で形が違うので 1 つの JSON 文字列に畳む（構造化出力の複雑さの上限を避ける）
    arg: { type: 'string' },
    feeling: { type: 'string' },
  },
};

const SUMMARY_SCHEMA = {
  type: 'object',
  required: ['impression', 'stuck'],
  additionalProperties: false,
  properties: {
    impression: { type: 'string' },
    stuck: {
      type: 'array',
      items: {
        type: 'object',
        required: ['hand', 'kind', 'note'],
        additionalProperties: false,
        properties: {
          hand: { type: 'integer' },
          kind: { type: 'string', enum: ['not-found', 'unclear-words', 'went-back', 'error', 'waited', 'input-rejected', 'other'] },
          note: { type: 'string' },
        },
      },
    },
  },
};

const VERDICT_SCHEMA = {
  type: 'object',
  required: ['ok', 'reason'],
  additionalProperties: false,
  properties: { ok: { type: 'boolean' }, reason: { type: 'string' } },
};

/** タスクの AI に渡す 1 回ぶんの頼み（スキーマに沿った JSON を 1 回で返してもらう）。画像は JPEG の base64 */
export type TaskAiImage = { kind: 'image'; name: string; mediaType: 'image/jpeg'; data: string };
/** head = 節の間ずっと同じ頭（役柄・目的）。写し・text より前に置き、AI の接続がキャッシュする（#1178）。実行ごとの符号は入れない */
export type TaskAiRequest = { system: string; head?: string; attachments: TaskAiImage[]; text: string; schema: Record<string, unknown>; maxTokens: number };
export type TaskAiResult = { refused: true } | { refused: false; text: string };
/** タスクの AI が使う AI の口（アプリの AI の接続はこの形を満たす） */
export interface TaskAi {
  /** 使ったモデル。比べる鍵に入る（違うモデルの回を同じ条件として比べない）。呼んだ後に分かる AI は呼んだ後の値を返す */
  readonly model: string;
  structured(req: TaskAiRequest): Promise<TaskAiResult>;
}
export type TaskAiUsage = { input: number; output: number };
/** システムプロンプトの文（task = 利用者、task-verdict = 審判）。モデルごとの上書きのためにモデル名を渡す */
export type TaskPrompt = (id: 'task' | 'task-verdict', model: string) => string;

type Session = {
  ai: TaskAi;
  usage: { calls: number; input: number; output: number };
  limits: { tokens: number };
  goal: string;
  persona: string;
  done?: string;
  /** 作るものの名前の頭（echo-test-<実行ごとの符号>） */
  namePrefix?: string;
  /** これまでの手と結果（AI の言葉を含む短い行） */
  log: string[];
  /** 最後に返した act の行（log の何番目）と、その手の感じたこと（feelings の何番目）。ランナーが値を伏せたら、行は伏せた文に差し替え、感じたことは外す */
  lastAct?: number;
  lastFeeling?: number;
  /** 手ごとの AI の感じたこと（感想・詰まった所の材料） */
  feelings: string[];
  /** 指示文の指紋。比べる鍵は終わりに「実際に使ったモデル|指紋」で作る（CLI の AI は呼ぶまでモデルが分からない） */
  systemHash: string;
  touched: number;
};

/** ai = 使う AI。onUsage はこの session の分を数える口（呼ぶ側が AI の接続に差し込む） */
export type TaskAiFactory = (onUsage: (u: TaskAiUsage) => void) => { ai: TaskAi | null; reason?: string };

/**
 * 出力が上限で途中で切れた答え（アプリの AI の接続が投げる AiOutputLimitError。core からは名前で見分ける）。
 * 切れた JSON は読めないので、1 回だけ短く答えるよう頼み直し、上限も倍にする。2 回目も切れたら投げる（呼ぶ側が理由つきで止める）。
 * 切れた回でも量は使っているので、聞き直す前に節の AI の量の上限を見直す（mayRetry が false なら聞き直さずに投げる）
 */
const isOutputLimit = (e: unknown) => e instanceof Error && e.name === 'AiOutputLimitError';
async function askOnce(ai: TaskAi, req: TaskAiRequest, mayRetry: () => boolean): Promise<TaskAiResult> {
  try {
    return await ai.structured(req);
  } catch (e) {
    if (!isOutputLimit(e) || !mayRetry()) throw e;
    return ai.structured({ ...req, system: `${req.system}\n\n${t('前回は出力が長すぎて途中で切れました。考えるのは手短にし、書く文はどれも 1〜2 文に収めてください。')}`, maxTokens: req.maxTokens * 2 });
  }
}

/** 節の AI の量（入力）が上限に届いたか */
const overLimit = (s: Session) => s.usage.input >= s.limits.tokens;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const shotOf = (v: TaskView | undefined, name: string): TaskAiImage[] => (v?.shot ? [{ kind: 'image', name, mediaType: 'image/jpeg', data: v.shot }] : []);
const screenText = (aria: string) => {
  const f = fitAria(aria, ARIA_MAX);
  return f.omitted ? `${f.text}\n…` : f.text;
};
/** 節の間ずっと同じ頭（役柄・目的・終わりの条件）。手を聞く回と感想を書く回で同じ文にして、キャッシュを分け合う */
const headText = (s: Pick<Session, 'persona' | 'goal' | 'done'>) => JSON.stringify({ you: s.persona, goal: s.goal, ...(s.done ? { done: s.done } : {}) });
const viewText = (v: TaskView) => ({ url: v.url, title: v.title, tabs: v.tabs.map((x) => ({ title: x.title, current: x.current })), screen: screenText(v.aria) });

/** 審判に見せるもの（流れ = 感じたこと・これまでの手は渡さない） */
export type TaskVerdictInput = { goal: string; done?: string; path: string[]; view: TaskView; downloads?: TaskFile[] };
/** 審判に送る文（JSON）と最後の画面の写し。精度の測定（eval.mjs の task-verdict）の題材もこの形で持つ */
export type TaskVerdictSent = { text: string; shot?: string };
export type TaskVerdict = { ok: boolean; reason: string };

export function verdictSent(v: TaskVerdictInput): TaskVerdictSent {
  const downloads = v.downloads?.length ? { downloads: v.downloads.map((f) => ({ name: f.name, kind: f.kind ?? '', bytes: f.bytes, ...(f.text !== undefined ? { text: clip(f.text, 2_000) } : {}), ...(f.error ? { error: clip(f.error, 200) } : {}) })) } : {};
  return { text: JSON.stringify({ goal: v.goal, ...(v.done ? { done: v.done } : {}), path: v.path, last: viewText(v.view), ...downloads }), ...(v.view.shot ? { shot: v.view.shot } : {}) };
}

/**
 * 審判（AI が終えたと言ったときに、流れを知らない AI に最後の画面を見せて ok と理由を聞く）。アプリ・CLI・精度の測定が同じ道を通る。
 * 拒まれた・形の違う答えは undefined（ランナーが「判断できなかった」にする）。AI につながらないときは投げる
 */
export async function judgeTask(ai: TaskAi, system: string, sent: TaskVerdictSent, mayRetry: () => boolean = () => true): Promise<TaskVerdict | undefined> {
  const res = await askOnce(ai, {
    system,
    attachments: sent.shot ? [{ kind: 'image', name: t('最後の画面'), mediaType: 'image/jpeg', data: sent.shot }] : [],
    text: sent.text,
    schema: VERDICT_SCHEMA,
    maxTokens: MAX_TOKENS.verdict,
  }, mayRetry);
  if (res.refused) return undefined;
  const v = JSON.parse(res.text) as { ok?: unknown; reason?: unknown };
  return typeof v.ok === 'boolean' && typeof v.reason === 'string' ? { ok: v.ok, reason: clip(v.reason.trim(), 300) } : undefined;
}

export class TaskAgents {
  private readonly sessions = new Map<string, Session>();

  private readonly makeAi: TaskAiFactory;
  private readonly now: () => number;

  constructor(makeAi: TaskAiFactory, now: () => number = Date.now) {
    this.makeAi = makeAi;
    this.now = now;
  }

  async turn(turn: TaskTurn, prompt: TaskPrompt): Promise<TaskReply> {
    this.forgetOld();
    if (turn.kind === 'start') {
      const usage = { calls: 0, input: 0, output: 0 };
      const { ai, reason } = this.makeAi((u) => {
        usage.calls += 1;
        usage.input += u.input;
        usage.output += u.output;
      });
      if (!ai) return { error: reason ?? t('AI の接続が未設定です'), reason: 'no-ai' };
      const system = prompt('task', ai.model);
      this.sessions.set(turn.session, {
        ai,
        usage,
        limits: { tokens: turn.task.limits.tokens },
        goal: turn.task.goal,
        persona: turn.task.persona,
        ...(turn.task.done ? { done: turn.task.done } : {}),
        ...(turn.task.namePrefix ? { namePrefix: turn.task.namePrefix } : {}),
        log: [],
        feelings: [],
        systemHash: crypto.createHash('sha1').update(system).digest('hex').slice(0, 12),
        touched: this.now(),
      });
    }
    const s = this.sessions.get(turn.session);
    if (!s) return { error: t('この節の AI の流れが見つかりません（アプリを開き直した等）'), reason: 'no-ai' };
    s.touched = this.now();
    if (turn.kind === 'end') {
      this.sessions.delete(turn.session);
      return { summary: await this.summary(s, turn, prompt) };
    }
    // 秘密の欄に打った値は、ランナーが伏せた文で行を書き直す（AI の答えのままの行を次の往復に送らない）
    if (turn.kind === 'next' && turn.last?.why !== undefined && s.lastAct !== undefined) {
      s.log[s.lastAct] = `${s.lastAct + 1}. ${t('{describe}（{why}）', { describe: turn.last.describe ?? '', why: turn.last.why })}`;
      // 感じたことも AI の言葉のままで値が入りうる（どこを伏せるか分からないので、その手の分は感想の材料から外す）
      if (s.lastFeeling !== undefined) s.feelings[s.lastFeeling] = `${s.lastFeeling + 1}: ${t('（秘密の値を打った手なので伏せました）')}`;
    }
    if (turn.kind === 'next' && turn.last) s.log.push(turn.last.ok ? t('→ できた（{describe}）', { describe: turn.last.describe ?? '' }) : t('→ できなかった: {error}', { error: turn.last.error ?? '' }));
    const limitStop: TaskReply = { move: { kind: 'stop', reason: 'limit-tokens', note: t('AI の量が上限（{n} トークン）に達しました', { n: s.limits.tokens }) } };
    if (overLimit(s)) return limitStop;
    try {
      const res = await askOnce(s.ai, {
        system: prompt('task', s.ai.model),
        attachments: [...shotOf(turn.view, t('いまの画面')), ...(turn.kind === 'next' && turn.zoom ? [{ kind: 'image' as const, name: t('拡大した所'), mediaType: 'image/jpeg' as const, data: turn.zoom }] : [])],
        head: headText(s),
        // 作るものの名前の頭（namePrefix）は実行ごとに変わるので、頭でなくこちらに置く
        text: JSON.stringify({ ...(s.namePrefix ? { namePrefix: s.namePrefix } : {}), sofar: s.log.slice(-40), now: viewText(turn.view) }),
        schema: MOVE_SCHEMA,
        maxTokens: MAX_TOKENS.move,
      }, () => !overLimit(s));
      if (res.refused) return { error: t('AI が手を返しませんでした'), reason: 'no-ai' };
      const move = parseMove(res.text);
      if ('error' in move) return { error: move.error, reason: 'no-ai' };
      s.lastAct = move.move.kind === 'act' ? s.log.length : undefined;
      s.log.push(`${s.log.length + 1}. ${move.line}`);
      s.lastFeeling = move.move.kind === 'act' && move.feeling ? s.feelings.length : undefined;
      if (move.feeling) s.feelings.push(`${s.feelings.length + 1}: ${clip(move.feeling, 200)}`);
      return { move: move.move };
    } catch (e) {
      // 切れた回で量の上限に届いて聞き直さなかったときは、量の上限で止めたことにする（AI につながらないのではない）
      if (isOutputLimit(e) && overLimit(s)) return limitStop;
      return { error: t('AI に手を聞けませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }), reason: 'no-ai' };
    }
  }

  /** 感想・詰まった所（同じ流れ）と、AI が終えたと言ったときの審判（流れを知らない） */
  private async summary(s: Session, turn: Extract<TaskTurn, { kind: 'end' }>, prompt: TaskPrompt) {
    let impression: string | undefined;
    let stuck: TaskObserved['stuck'] = [];
    try {
      const res = await askOnce(s.ai, {
        system: prompt('task', s.ai.model),
        attachments: shotOf(turn.view, t('最後の画面')),
        head: headText(s),
        text: JSON.stringify({
          ended: turn.claim ? { claim: turn.claim } : { reason: turn.reason ?? '', note: turn.note ?? '' },
          hands: turn.hands.map((h: TaskHand) => ({ n: h.n, did: h.describe, why: h.why, ok: h.ok, ...(h.error ? { error: clip(h.error, 200) } : {}), screen: h.screen })),
          feelings: s.feelings,
          ask: 'summary',
        }),
        schema: SUMMARY_SCHEMA,
        maxTokens: MAX_TOKENS.summary,
      }, () => !overLimit(s));
      if (!res.refused) {
        const v = JSON.parse(res.text) as { impression?: unknown; stuck?: unknown };
        if (typeof v.impression === 'string') impression = clip(v.impression.trim(), 1200);
        stuck = (Array.isArray(v.stuck) ? v.stuck : [])
          .filter((x): x is { hand: number; kind: TaskObserved['stuck'][number]['kind']; note: string } => Number.isInteger((x as { hand?: unknown })?.hand) && typeof (x as { note?: unknown }).note === 'string')
          .filter((x) => x.hand >= 0 && x.hand < Math.max(1, turn.hands.length))
          .slice(0, 20)
          .map((x) => ({ hand: x.hand, kind: x.kind, note: clip(x.note, 300), ...(turn.hands[x.hand] ? { screen: turn.hands[x.hand].screen } : {}) }));
      }
    } catch {
      // 感想が書けなくても、手の結果は残す
    }
    let verdict: TaskVerdict | undefined;
    if (turn.claim && !turn.reason && turn.view) {
      try {
        verdict = await judgeTask(s.ai, prompt('task-verdict', s.ai.model), verdictSent({ goal: s.goal, ...(s.done ? { done: s.done } : {}), path: turn.path, view: turn.view, ...(turn.downloads ? { downloads: turn.downloads } : {}) }), () => !overLimit(s));
      } catch {
        // 審判の答えが無ければ、ランナーが「判断できなかった」にする
      }
    }
    return { ...(impression ? { impression } : {}), stuck, ...(verdict ? { verdict } : {}), ai: { ...s.usage, model: s.ai.model }, key: `${s.ai.model}|${s.systemHash}` };
  }

  private forgetOld(): void {
    const old = this.now() - SESSION_TTL_MS;
    for (const [id, s] of this.sessions) if (s.touched < old) this.sessions.delete(id);
  }
}

/** AI の答え（kind・why・arg）を、ランナーに渡す 1 手に直す。形が違えば理由を返す */
export function parseMove(text: string): { move: TaskMove; line: string; feeling: string } | { error: string } {
  let v: { kind?: unknown; why?: unknown; arg?: unknown; feeling?: unknown };
  try {
    v = JSON.parse(text);
  } catch {
    return { error: t('AI の手の形が正しくありません') };
  }
  const why = typeof v.why === 'string' ? clip(v.why.trim(), 300) : '';
  const feeling = typeof v.feeling === 'string' ? v.feeling.trim() : '';
  const arg = typeof v.arg === 'string' ? v.arg.trim() : '';
  const json = (): Record<string, unknown> | null => {
    try {
      const o = JSON.parse(arg);
      return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  switch (v.kind) {
    case 'act': {
      const step = json();
      if (!step || typeof step.action !== 'string') return { error: t('AI の手の中身（arg）が読めません') };
      if (typeof step.describe !== 'string' || !step.describe.trim()) step.describe = why || String(step.action);
      return { move: { kind: 'act', step, why }, line: t('{describe}（{why}）', { describe: String(step.describe), why }), feeling };
    }
    case 'zoom': {
      const b = json();
      const num = (k: string) => (typeof b?.[k] === 'number' ? (b[k] as number) : NaN);
      const box = { x: num('x'), y: num('y'), w: num('w'), h: num('h') };
      if (Object.values(box).some((n) => !Number.isFinite(n))) return { error: t('拡大する所（arg）が読めません') };
      return { move: { kind: 'zoom', box }, line: t('拡大して見た（{why}）', { why }), feeling };
    }
    case 'wait': {
      const seconds = Number(arg);
      return { move: { kind: 'wait', seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 5, why }, line: t('待った（{why}）', { why }), feeling };
    }
    case 'finish':
      return { move: { kind: 'finish', claim: clip(arg || why, 500) }, line: t('終えた: {claim}', { claim: arg || why }), feeling };
    case 'give_up':
      return { move: { kind: 'give-up', reason: clip(arg || why, 500) }, line: t('あきらめた: {reason}', { reason: arg || why }), feeling };
    case 'cannot_set_up':
      return { move: { kind: 'cannot-set-up', reason: clip(arg || why, 500) }, line: t('前提を作れなかった: {reason}', { reason: arg || why }), feeling };
    default:
      return { error: t('AI の手の形が正しくありません') };
  }
}
