import { AiError, type AgentMessage, type AgentTurnRequest, type AgentTurnResult, type AiProvider, type StructuredRequest, type StructuredResult } from './ai-provider.ts';
import type { AiKind } from './ai-connections.ts';

/**
 * AI の接続を上から順に使う（#1499。設計: Notion「設計: AI の接続を上から順に使う」）。
 *
 * 今の接続が上限（AiError.limit）で断ったら、順番の次の接続で同じ依頼を送り直す。キーの誤りなど上限以外は切り替えない（直すべきものを隠さない）。
 * 一度切り替えたら、この入口の残りの呼び出しは切り替えた先で続ける。
 * 履歴に AI の前の返事がある turn は、同じ種類の接続にだけ切り替える（前の返事は提供元ごとの形のまま送り直すので、別の種類には渡せない）。
 * 上限になった接続はしばらく（LIMIT_COOLDOWN_MS）順番の後ろへ回す（毎回 1 つ目に断られてから次へ行く無駄を省く）。
 * 履歴の途中で別のアカウントへ移ったら、OpenAI の形（Responses API）の前の返事からは推論（reasoning）を外して送る
 * （暗号化された推論は出したアカウントでしか開けず、別のアカウントでは断られる）。
 */

/** 推論を外して送り直す種類（Responses API。raw は出力の項目の並び） */
const RESPONSES_KINDS: ReadonlySet<AiKind> = new Set(['openai', 'azure', 'chatgpt']);

/** 前の返事の raw（Responses API の出力の並び）から推論の項目を外す */
export function withoutReasoning(messages: AgentMessage[], upTo: number): AgentMessage[] {
  return messages.map((m, i) =>
    i < upTo && m.role === 'assistant' && Array.isArray(m.raw) ? { ...m, raw: (m.raw as Array<{ type?: unknown }>).filter((item) => item?.type !== 'reasoning') } : m,
  );
}

export type FallbackCandidate = {
  id: string;
  kind: AiKind;
  /** 履歴の形（historyFormat）。省けば kind と同じ */
  format?: string;
  /** 呼び出し先を作る。作れない（キーを開けないなど）候補は飛ばす */
  make: () => AiProvider;
};

export const LIMIT_COOLDOWN_MS = 10 * 60_000;

/** 接続 id → 上限で断られた時刻（このプロセスの中だけ。アプリを開き直せば忘れる） */
const limitedAt = new Map<string, number>();

export function markLimited(id: string, now = Date.now()): void {
  limitedAt.set(id, now);
}

export function isCoolingDown(id: string, now = Date.now()): boolean {
  const at = limitedAt.get(id);
  return at !== undefined && now - at < LIMIT_COOLDOWN_MS;
}

/** テスト用 */
export function resetLimited(): void {
  limitedAt.clear();
}

export class FallbackProvider implements AiProvider {
  private index = 0;
  private started = false;
  /** turn を一度でも返した（ループの履歴に今の種類の返事が入った）。以後は structured でも同じ種類にだけ切り替える */
  private turned = false;
  /** 履歴の先頭からいくつが、別のアカウントの返事か（そこまでの推論は外して送る） */
  private carried = 0;
  /** structured で移った。次の turn の履歴は全部、前のアカウントの返事 */
  private carryNext = false;
  private readonly made = new Map<number, AiProvider>();

  /** first: 先頭の候補の呼び出し先（作れないなら呼ぶ側がその場でエラーにするため、先に作って渡す） */
  private readonly candidates: FallbackCandidate[];
  private readonly onSwitch?: (from: string, to: string) => void;

  constructor(candidates: FallbackCandidate[], first: AiProvider, onSwitch?: (from: string, to: string) => void) {
    this.candidates = candidates;
    this.onSwitch = onSwitch;
    if (candidates.length === 0) throw new Error('no candidates');
    this.made.set(0, first);
  }

  get label(): string {
    return this.current().label;
  }

  get model(): string {
    return this.current().model;
  }

  /** 今使っている接続の id */
  get connectionId(): string {
    return this.candidates[this.index]!.id;
  }

  structured(req: StructuredRequest): Promise<StructuredResult> {
    return this.call((p) => p.structured(req), false, () => (this.carryNext = true));
  }

  async turn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    if (this.carryNext) {
      this.carried = req.messages.length;
      this.carryNext = false;
    }
    const res = await this.call(
      (p) => p.turn(this.adapt(req)),
      req.messages.some((m) => m.role === 'assistant'),
      () => (this.carried = req.messages.length),
    );
    this.turned = true;
    return res;
  }

  private adapt(req: AgentTurnRequest): AgentTurnRequest {
    if (this.carried === 0 || !RESPONSES_KINDS.has(this.candidates[this.index]!.kind)) return req;
    return { ...req, messages: withoutReasoning(req.messages, this.carried) };
  }

  private current(): AiProvider {
    return this.made.get(this.index)!;
  }

  /** i の候補の呼び出し先。作れなければ null */
  private provider(i: number): AiProvider | null {
    const have = this.made.get(i);
    if (have) return have;
    try {
      const p = this.candidates[i]!.make();
      this.made.set(i, p);
      return p;
    } catch {
      return null;
    }
  }

  /** from より後ろで使える候補。format を渡すと履歴の形が同じものだけ。休ませている候補は、ほかに無いときだけ */
  private next(from: number, format?: string): number {
    const ok = (i: number) => (!format || this.format(i) === format) && this.provider(i) !== null;
    const rest = this.candidates.map((_, i) => i).filter((i) => i > from && ok(i));
    return rest.find((i) => !isCoolingDown(this.candidates[i]!.id)) ?? rest[0] ?? -1;
  }

  private format(i: number): string {
    return this.candidates[i]!.format ?? this.candidates[i]!.kind;
  }

  private switchTo(i: number): void {
    const from = this.candidates[this.index]!.id;
    this.index = i;
    this.onSwitch?.(from, this.candidates[i]!.id);
  }

  /** carry: 履歴があるまま別のアカウントへ移ったときに呼ぶ */
  private async call<T>(fn: (p: AiProvider) => Promise<T>, history: boolean, carry: () => void): Promise<T> {
    const hasHistory = history || this.turned;
    // 最初の呼び出しで、休ませている先頭を飛ばす（同じ種類の中で。休んでいない候補が無ければ先頭のまま）
    if (!this.started) {
      this.started = true;
      if (isCoolingDown(this.connectionId)) {
        const i = this.next(0, hasHistory ? this.format(0) : undefined);
        if (i > 0 && !isCoolingDown(this.candidates[i]!.id)) {
          this.switchTo(i);
          if (hasHistory) carry();
        }
      }
    }
    for (;;) {
      try {
        return await fn(this.current());
      } catch (e) {
        if (!(e instanceof AiError) || !e.limit) throw e;
        markLimited(this.connectionId);
        const i = this.next(this.index, hasHistory ? this.format(this.index) : undefined);
        if (i < 0) throw e;
        this.switchTo(i);
        if (hasHistory) carry();
      }
    }
  }
}
