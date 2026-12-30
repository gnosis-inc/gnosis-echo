import {
  AiError,
  type AgentMessage,
  type AgentPart,
  type AgentToolCall,
  type AgentTurnResult,
  type AgentUsage,
  type AiProvider,
  type AiTool,
} from '@gnosis-echo/ai';
import { t } from '../i18n.ts';

/**
 * エージェントのループ（1 本の履歴で AI と道具を往復する）。
 *
 * AI が道具を選んで呼び、結果（✅ / ❌ の文と、画面なら写し）を同じ履歴に積んで、また呼ぶ。終わるのは道具が
 * 「終わった」と言ったとき（finish / give_up）か、上限・止める依頼のとき。外側のコードは判断しない。
 *
 * - 呼び出しの失敗は、混雑・通信の切れなら同じ呼び出しを 1 回だけやり直す（履歴は捨てない）
 * - 道具の失敗は例外にせず ❌ の文で返す（AI が見て次の手を決める）
 * - 送る前に、古い画面（写し・読み取り）を短い文に置き換える（履歴そのものは残す）。置き換えはまとめて行う（下の pruneScreens）
 * - 利用者の補足（steering）はターンの境目で履歴に足す
 * - 道具を呼ばずに文だけで返したら、1 回だけ「finish か give_up で終える」と返して続けさせる
 *
 * 道具を往復する 1 本のループ・古い出力の置き換え・途中の補足の差し込みという作りを、Claude と OpenAI の両方で
 * 同じに動くよう自前の小さなループにしている（設計: Notion「「AI で作成」をエージェントループにする設計」）。
 * electron に依存しない（node:test で AI と道具を偽物にして走らせられる）。
 */

export type ToolOutput = string | AgentPart[];

export type AgentTool<C> = AiTool & {
  run: (input: Record<string, unknown>, ctx: C) => Promise<ToolOutput>;
};

export type AgentEnd =
  | { kind: 'done' }
  | { kind: 'stopped' }
  | { kind: 'turns' }
  | { kind: 'time' }
  | { kind: 'silent'; text: string }
  | { kind: 'refused' };

export type TraceEntry =
  | { kind: 'start'; system: string; tools: AiTool[]; first: AgentMessage; provider: string; model: string }
  | {
      kind: 'turn';
      n: number;
      text: string;
      calls: AgentToolCall[];
      results: Array<{ callId: string; name: string; parts: AgentPart[]; ms: number }>;
      usage: AgentUsage;
      aiMs: number;
    }
  | { kind: 'steer'; text: string }
  | { kind: 'retry'; error: string }
  | { kind: 'nudge'; text: string }
  | { kind: 'end'; end: AgentEnd; turns: number; activeMs: number };

export type AgentLoopOptions<C> = {
  ai: AiProvider;
  system: string;
  tools: Array<AgentTool<C>>;
  /** 最初の依頼（仕事ごとの材料） */
  first: AgentMessage;
  /** 続きから始めるときの履歴（first の後ろ）。無ければ最初から */
  history?: AgentMessage[];
  ctx: C;
  maxTokens: number;
  maxTurns: number;
  /** 使ってよい時間（人を待っている時間は pausedMs で引く） */
  maxMs: number;
  /** 人を待っていた時間の合計（ms）。時間の上限から引く */
  pausedMs: () => number;
  /** 終わったか（finish が通った・give_up した） */
  finished: () => boolean;
  /** 止める依頼が来ているか */
  stopped: () => boolean;
  /** ターンの境目で足す利用者の補足（無ければ空） */
  steering?: () => string[];
  /** 補足の頭に付ける文（既定は仕事向け「作っている途中に会話で言われたこと」） */
  steeringHeader?: string;
  /** 記録（9 章）。失敗しても仕事は止めない */
  trace?: (entry: TraceEntry) => void;
  /** ターンごとに呼ぶ（進み具合の表示用） */
  onTurn?: (n: number, text: string, calls: AgentToolCall[]) => void;
  /** AI を呼ぶ直前（返事を待っている間を見せる用） */
  onThink?: (n: number) => void;
  /** 道具を走らせる直前と、返った後（進み具合の表示用） */
  onCall?: (call: AgentToolCall) => void;
  onResult?: (call: AgentToolCall, parts: AgentPart[], ms: number) => void;
  /**
   * ターンの区切り（道具の結果を履歴に積んだ後）ごとに呼ぶ。ここまでの履歴（first を先頭に）と何ターン目か。
   * 止まっても（更新・終了）この時点から history / startTurn で続けられるよう、呼ぶ側が書いておく
   */
  onCheckpoint?: (n: number, messages: AgentMessage[]) => void;
  /** 何ターン目から数えるか（続きから始めるとき） */
  startTurn?: number;
  /**
   * 道具を呼ばずに文だけで返したら、それを返事として終える（会話のエージェント。利用者の次の発言を待つ）。
   * 既定（false）は仕事のエージェント向けに、1 回だけ「finish か give_up で終える」と返して続けさせる
   */
  textEnds?: boolean;
};

export type AgentLoopResult = { end: AgentEnd; turns: number; messages: AgentMessage[] };

/** 古い画面を置き換える文 */
export const PRUNED_SCREEN = t('（古い画面なので省きました。いまの画面は look で見る。古い ref は使えません）');

/** 古い画面を一度に置き換える数 */
export const PRUNE_BATCH = 4;

/**
 * 古い「画面を含む道具の結果」の画面の部品を、短い文に置き換えた写しを返す。直近 keep 個は必ず残す。
 *
 * 置き換えは batch 個たまるごとにまとめて行う（直近 keep 個より古いものが batch 個になったら、その batch 個を一度に）。
 * 1 つずつ置き換えると、新しい画面が来るたびに履歴の途中が変わり、そこから後ろのキャッシュが毎ターン壊れて
 * 書き直し（入力の 1.25 倍）になっていた。まとめれば壊れるのは batch 回に 1 回で、間のターンは読み直し（0.1 倍）で済む。
 * 見える画面は最大 keep + batch - 1 個
 */
export function pruneScreens(messages: AgentMessage[], keep = 2, batch = PRUNE_BATCH): AgentMessage[] {
  const withScreen: number[] = [];
  messages.forEach((m, i) => {
    if (m.role === 'tool' && m.results.some((r) => r.parts.some((p) => p.screen))) withScreen.push(i);
  });
  const older = Math.max(0, withScreen.length - keep);
  const old = new Set(withScreen.slice(0, Math.floor(older / Math.max(1, batch)) * Math.max(1, batch)));
  if (old.size === 0) return messages;
  return messages.map((m, i) => {
    if (!old.has(i) || m.role !== 'tool') return m;
    return {
      ...m,
      results: m.results.map((r) => {
        if (!r.parts.some((p) => p.screen)) return r;
        const parts: AgentPart[] = r.parts.filter((p) => !p.screen);
        parts.push({ type: 'text', text: PRUNED_SCREEN });
        return { ...r, parts };
      }),
    };
  });
}

function toParts(out: ToolOutput): AgentPart[] {
  return typeof out === 'string' ? [{ type: 'text', text: out }] : out.length > 0 ? out : [{ type: 'text', text: t('（結果なし）') }];
}

async function callWithRetry(ai: AiProvider, req: Parameters<AiProvider['turn']>[0], trace: (e: TraceEntry) => void): Promise<AgentTurnResult> {
  try {
    return await ai.turn(req);
  } catch (e) {
    if (!(e instanceof AiError) || !e.retryable) throw e;
    trace({ kind: 'retry', error: e.message });
    await new Promise((r) => setTimeout(r, 5_000));
    return ai.turn(req);
  }
}

export const NUDGE = t('道具を呼ばずに終わろうとしています。テストができたら finish、作れないなら give_up を呼んで終えてください。');

export async function runAgentLoop<C>(opts: AgentLoopOptions<C>): Promise<AgentLoopResult> {
  const trace = (e: TraceEntry) => {
    try {
      opts.trace?.(e);
    } catch {
      /* 記録できなくても仕事は止めない */
    }
  };
  const messages: AgentMessage[] = [opts.first, ...(opts.history ?? [])];
  if (!opts.history?.length) {
    trace({ kind: 'start', system: opts.system, tools: opts.tools.map(({ run: _run, ...t }) => t), first: opts.first, provider: opts.ai.label, model: opts.ai.model });
  }
  const tools = new Map(opts.tools.map((t) => [t.name, t]));
  const defs: AiTool[] = opts.tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
  const started = Date.now();
  // 同じループの呼び出しを提供元の同じキャッシュへ（OpenAI の prompt_cache_key）
  const cacheKey = `echo-${started.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const activeMs = () => Date.now() - started - opts.pausedMs();
  let nudged = false;
  let n = opts.startTurn ?? 0;
  const checkpoint = () => {
    try {
      opts.onCheckpoint?.(n, messages);
    } catch {
      /* 書けなくても仕事は止めない（止まったときに最初からになるだけ） */
    }
  };
  const end = (e: AgentEnd): AgentLoopResult => {
    trace({ kind: 'end', end: e, turns: n, activeMs: activeMs() });
    return { end: e, turns: n, messages };
  };

  /** 利用者の補足があれば履歴に積む。積んだら true */
  const takeSteering = (): boolean => {
    const steer = opts.steering?.() ?? [];
    if (steer.length === 0) return false;
    const header = opts.steeringHeader ?? t('利用者からの補足（作っている途中に会話で言われたこと。従う）:');
    const text = `${header}\n${steer.map((s) => `- ${s}`).join('\n')}`;
    messages.push({ role: 'user', parts: [{ type: 'text', text }] });
    trace({ kind: 'steer', text });
    return true;
  };

  for (;;) {
    if (opts.stopped()) return end({ kind: 'stopped' });
    if (n >= opts.maxTurns) return end({ kind: 'turns' });
    if (activeMs() > opts.maxMs) return end({ kind: 'time' });

    takeSteering();

    n++;
    opts.onThink?.(n);
    const t0 = Date.now();
    const res = await callWithRetry(opts.ai, { system: opts.system, tools: defs, messages: pruneScreens(messages), maxTokens: opts.maxTokens, cacheKey }, trace);
    const aiMs = Date.now() - t0;
    messages.push({ role: 'assistant', text: res.text, calls: res.calls, raw: res.raw, ...(res.from ? { from: res.from } : {}) });
    opts.onTurn?.(n, res.text, res.calls);

    if (res.stop === 'refusal') {
      trace({ kind: 'turn', n, text: res.text, calls: [], results: [], usage: res.usage, aiMs });
      return end({ kind: 'refused' });
    }
    if (res.calls.length === 0) {
      trace({ kind: 'turn', n, text: res.text, calls: [], results: [], usage: res.usage, aiMs });
      if (opts.textEnds && res.stop !== 'max_tokens') {
        // 返事を書いている間に利用者が書き足していたら、終えずにそれも読んで続ける
        if (!opts.stopped() && takeSteering()) {
          checkpoint();
          continue;
        }
        return end({ kind: 'done' });
      }
      if (nudged) return end({ kind: 'silent', text: res.text });
      nudged = true;
      const text = res.stop === 'max_tokens' ? `${t('出力が上限で切れました。短く区切って、道具を呼んで進めてください。')}${NUDGE}` : NUDGE;
      messages.push({ role: 'user', parts: [{ type: 'text', text }] });
      trace({ kind: 'nudge', text });
      checkpoint();
      continue;
    }

    // 同じ返事の中の呼び出しは順に（ブラウザは 1 つなので並べない）
    const results: Array<{ callId: string; name: string; parts: AgentPart[]; ms: number }> = [];
    for (const call of res.calls) {
      const tool = tools.get(call.name);
      const c0 = Date.now();
      opts.onCall?.(call);
      let parts: AgentPart[];
      if (!tool) {
        parts = toParts(`❌ ${t('「{name}」という道具はありません。使える道具: {tools}', { name: call.name, tools: [...tools.keys()].join(', ') })}`);
      } else if (opts.finished() || opts.stopped()) {
        parts = toParts(`❌ ${t('仕事はもう終わっています（この呼び出しは実行していません）')}`);
      } else {
        try {
          parts = toParts(await tool.run(call.input, opts.ctx));
        } catch (e) {
          // 道具は失敗を文で返す決まりだが、想定外の例外も AI に見せて続けさせる。止める依頼だけは外へ
          if (opts.stopped()) return end({ kind: 'stopped' });
          parts = toParts(`❌ ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      results.push({ callId: call.id, name: call.name, parts, ms: Date.now() - c0 });
      opts.onResult?.(call, parts, Date.now() - c0);
    }
    messages.push({ role: 'tool', results: results.map(({ ms: _ms, ...r }) => r) });
    trace({ kind: 'turn', n, text: res.text, calls: res.calls, results, usage: res.usage, aiMs });
    if (opts.finished()) return end({ kind: 'done' });
    checkpoint();
  }
}
