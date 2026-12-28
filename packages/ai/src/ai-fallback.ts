import { AiError, type AgentTurnRequest, type AgentTurnResult, type AiProvider, type StructuredRequest, type StructuredResult } from './ai-provider.ts';
import type { AiKind } from './ai-connections.ts';
import { adaptHistory } from './ai-history.ts';

/**
 * AI の接続を上から順に使う（#1499。設計: Notion「設計: AI の接続を上から順に使う」）。
 *
 * 今の接続が上限（AiError.limit）で断ったら、順番の次の接続で同じ依頼を送り直す。キーの誤りなど上限以外は切り替えない（直すべきものを隠さない）。
 * 一度切り替えたら、この入口の残りの呼び出しは切り替えた先で続ける。
 * 作業の途中（履歴に AI の前の返事がある turn）でも、種類の違う接続へ切り替える（#1681）。前の返事には書いた接続の印（from）を付け、
 * 別の接続へ送るときに相手が読める形へ直す（ai-history.ts）。
 * 上限になった接続はしばらく（LIMIT_COOLDOWN_MS）順番の後ろへ回す（毎回 1 つ目に断られてから次へ行く無駄を省く）。
 */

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

  async structured(req: StructuredRequest): Promise<StructuredResult> {
    return (await this.call((p) => p.structured(req))).res;
  }

  async turn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const { res, at } = await this.call((p, i) => p.turn({ ...req, messages: adaptHistory(req.messages, this.origin(i)) }));
    return { ...res, from: this.origin(at) };
  }

  private origin(i: number): { connection: string; format: string } {
    const c = this.candidates[i]!;
    return { connection: c.id, format: c.format ?? c.kind };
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

  /** from より後ろで使える候補。休ませている候補は、ほかに無いときだけ */
  private next(from: number): number {
    const rest = this.candidates.map((_, i) => i).filter((i) => i > from && this.provider(i) !== null);
    return rest.find((i) => !isCoolingDown(this.candidates[i]!.id)) ?? rest[0] ?? -1;
  }

  private switchTo(i: number): void {
    const from = this.candidates[this.index]!.id;
    this.index = i;
    this.onSwitch?.(from, this.candidates[i]!.id);
  }

  /** at は実際に答えた候補 */
  private async call<T>(fn: (p: AiProvider, at: number) => Promise<T>): Promise<{ res: T; at: number }> {
    // 最初の呼び出しで、休ませている先頭を飛ばす（休んでいない候補が無ければ先頭のまま）
    if (!this.started) {
      this.started = true;
      if (isCoolingDown(this.connectionId)) {
        const i = this.next(0);
        if (i > 0 && !isCoolingDown(this.candidates[i]!.id)) this.switchTo(i);
      }
    }
    for (;;) {
      const at = this.index;
      try {
        return { res: await fn(this.current(), at), at };
      } catch (e) {
        if (!(e instanceof AiError) || !e.limit) throw e;
        markLimited(this.candidates[at]!.id);
        // 待っている間に、並んで動く別の呼び出しがもう切り替えていたら、その先で送り直すだけ
        if (this.index !== at) continue;
        const i = this.next(at);
        if (i < 0) throw e;
        this.switchTo(i);
      }
    }
  }
}
