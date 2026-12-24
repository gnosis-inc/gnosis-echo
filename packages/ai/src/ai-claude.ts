import Anthropic from '@anthropic-ai/sdk';
import { attachmentBlocks } from './ai-attachments.ts';
import { AiOutputLimitError,
  AI_TIMEOUT_MS,
  AiError,
  capArrays,
  describeAiError,
  withoutArrayLimits,
  type AgentMessage,
  type AgentPart,
  type AgentTurnRequest,
  type AgentTurnResult,
  type AiProvider,
  type StructuredRequest,
  type StructuredResult,
  type UsageSink,
} from './ai-provider.ts';
import { t } from './i18n.ts';

type Block = Anthropic.Beta.BetaContentBlockParam;

/**
 * キーで使える Claude のモデルの一覧（新しいものが先。提供元の並びのまま、表示名つき）。設定の接続の画面で選ぶため。
 * 読めなければ理由つきで投げる（会話の欄の一覧は listModels が持つ。こちらは理由を画面に出したいので別）
 */
export async function listClaudeModels(apiKey: string): Promise<Array<{ id: string; name: string }>> {
  const client = new Anthropic({ apiKey, timeout: 30_000, maxRetries: 1 });
  const out: Array<{ id: string; name: string }> = [];
  try {
    for await (const m of client.models.list({ limit: 100 })) {
      if (m.id.startsWith('claude-')) out.push({ id: m.id, name: m.display_name || m.id });
    }
  } catch (e) {
    throw describeAiError('Claude API', e);
  }
  return out;
}
type Param = Anthropic.Beta.BetaMessageParam;
/** 使うのはこの口だけ（Bedrock・Vertex AI の SDK のクライアントも同じ形） */
export type ClaudeClient = { beta: { messages: Pick<Anthropic['beta']['messages'], 'stream'> } };

/** 構造化出力の代わりに答えを受け取る道具の名前（echo のサーバーの AI のとき） */
const ANSWER_TOOL = 'answer';

/**
 * Claude（Anthropic API）の実装。
 * 応答はストリーミングで受ける（非ストリーミングだと応答が返らずハングすることがあった）。
 * 分類器の誤検知（セキュリティ系のテスト文言など）で止まらないよう、推奨されるサーバー側フォールバックを有効にしている。
 */
export class ClaudeProvider implements AiProvider {
  readonly label: string;
  readonly model: string;
  private readonly client: ClaudeClient;
  private readonly onUsage?: UsageSink;

  /** echo のサーバーの AI（断りの文をサインイン・クレジットの言葉にする） */
  private readonly echo: boolean;
  /** Bedrock・Vertex AI（ai-cloud.ts がクライアントを渡す） */
  private readonly cloud: boolean;
  /** Anthropic の API だけにある指定を送らない（echo のサーバーの AI・Bedrock・Vertex AI） */
  private readonly basic: boolean;
  /** 履歴のここより前の返事からは、思考の記録を外して送る（unbound） */
  private unboundUpTo = 0;

  /** baseURL・fetch は echo のサーバーの AI のときだけ（送り先とトークンの差し込み） */
  constructor(
    opts: { label: string; model: string; onUsage?: UsageSink } & ({ apiKey: string; baseURL?: string; fetch?: typeof fetch; echo?: boolean } | { client: ClaudeClient }),
  ) {
    this.label = opts.label;
    this.model = opts.model;
    this.onUsage = opts.onUsage;
    this.cloud = 'client' in opts;
    this.echo = 'echo' in opts && Boolean(opts.echo);
    this.basic = this.cloud || this.echo;
    if ('client' in opts) {
      this.client = opts.client;
      return;
    }
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      timeout: AI_TIMEOUT_MS,
      maxRetries: 1,
      ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  /** 使った量を記録に渡す。Claude の input_tokens はキャッシュの分を含まないので足しておく */
  private meter<M extends { usage: Anthropic.Beta.BetaUsage }>(res: M): M {
    const u = res.usage;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    const cacheWrite = u.cache_creation_input_tokens ?? 0;
    try {
      this.onUsage?.({ input: u.input_tokens + cacheRead + cacheWrite, output: u.output_tokens, cacheRead, cacheWrite });
    } catch {
      // 記録できなくても呼び出しは止めない
    }
    return res;
  }

  /**
   * Anthropic の API だけにある指定（分類器の誤検知で止まらないサーバー側の切り替え）。
   * echo のサーバーの AI（Vertex AI の Claude）・Bedrock・Vertex AI は、この項目を受け付けない（400 Extra inputs are not permitted）ので送らない
   */
  private fallback(): { betas?: Anthropic.AnthropicBeta[]; fallbacks?: 'default' } {
    return this.basic ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };
  }

  /**
   * 出力の形の指定。echo のサーバーの AI・Bedrock・Vertex AI では構造化出力（output_config）が組織のポリシーで止められていることがあるので、
   * 形を道具の引数として渡し、その道具で答えるよう頼む（引数がそのまま JSON の答え）。
   * 道具を必ず呼ばせる指定（tool_choice: tool）は Opus 5.5 が受け付けないので使わず、システムプロンプトの後ろに頼む文を足す
   */
  private shape(schema: StructuredRequest['schema']) {
    const s = withoutArrayLimits(schema) as Record<string, unknown>;
    if (!this.basic) return { output_config: { format: { type: 'json_schema' as const, schema: s } } };
    return { tools: [{ name: ANSWER_TOOL, description: t('答えをこの形で返す'), input_schema: s as Anthropic.Beta.BetaTool['input_schema'] }] };
  }

  /** 毎回同じシステムプロンプト（区切りを付ける）。道具で答えてもらうとき（basic）は答え方の頼みを後ろに足す */
  private system(text: string, structured: boolean): Anthropic.Beta.BetaTextBlockParam[] {
    const blocks: Anthropic.Beta.BetaTextBlockParam[] = [{ type: 'text', text, cache_control: { type: 'ephemeral' } }];
    if (structured && this.basic) blocks.push({ type: 'text', text: t('答えは文章で書かず、{tool} の道具を 1 回だけ呼んで、その引数として返してください。', { tool: ANSWER_TOOL }) });
    return blocks;
  }

  async structured(req: StructuredRequest): Promise<StructuredResult> {
    const response = await this.client.beta.messages
      .stream({
        model: this.model,
        max_tokens: req.maxTokens,
        ...this.fallback(),
        ...this.shape(req.schema),
        // システムプロンプトと出力の形は毎回同じなので区切りを付ける（付けないと 2 回目以降もすべて読み直しになる、#1178）
        system: this.system(req.system, true),
        messages: [{ role: 'user', content: this.content(req) }],
      })
      .finalMessage()
      .then((r) => this.meter(r))
      .catch((e: unknown) => {
        throw describeAiError(this.label, e, { echo: this.echo, cloud: this.cloud });
      });
    if (response.stop_reason === 'refusal') return { refused: true };
    // 途中で切れた JSON は解析できない。OpenAI と同じ文言で返す
    if (response.stop_reason === 'max_tokens') throw new AiOutputLimitError(t('AI の出力が上限で途中で切れました。依頼を小さく分けて試してください'));
    const answer = response.content.find((b) => b.type === 'tool_use' && b.name === ANSWER_TOOL);
    const textBlock = response.content.find((b) => b.type === 'text');
    if (!answer && (!textBlock || textBlock.type !== 'text')) throw new Error(t('AIから有効な応答が得られませんでした'));
    // 外した maxItems をここで効かせる（読めない JSON はそのまま返し、呼ぶ側の検証に任せる）
    let text = answer?.type === 'tool_use' ? JSON.stringify(answer.input ?? {}) : textBlock?.type === 'text' ? textBlock.text : '';
    try { text = JSON.stringify(capArrays(JSON.parse(text), req.schema)); } catch { /* そのまま */ }
    return { refused: false, text };
  }

  async turn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    try {
      return await this.send(req);
    } catch (e) {
      // 思考の記録は、それを出したときの履歴と結びついている。古い画面を省いて（ai-agent の pruneScreens）履歴が変わると
      // 断られることがあるので、そこまでの思考だけを外して 1 回送り直す。以後も外したまま送る
      if (!isUnboundThinking(e) || this.unboundUpTo >= req.messages.length) throw e;
      this.unboundUpTo = req.messages.length;
      return await this.send(req);
    }
  }

  private async send(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const res = await this.client.beta.messages
      .stream({
        model: this.model,
        max_tokens: req.maxTokens,
        ...this.fallback(),
        tools: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: withoutArrayLimits(t.parameters) as Anthropic.Beta.BetaTool['input_schema'],
        })),
        // 道具の定義とシステムプロンプトは毎ターン同じ。ここに区切りを付け、履歴の途中が変わっても頭は読み直しで済ませる
        system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
        messages: toClaudeMessages(withoutThinking(req.messages, this.unboundUpTo)),
      })
      .finalMessage()
      .then((r) => this.meter(r))
      .catch((e: unknown) => {
        throw describeAiError(this.label, e, { echo: this.echo, cloud: this.cloud });
      });
    const calls = res.content
      .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
      .map((b) => ({ id: b.id, name: b.name, input: (b.input ?? {}) as Record<string, unknown> }));
    const text = res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    const u = res.usage;
    return {
      text,
      calls,
      raw: res.content,
      usage: {
        input: u.input_tokens,
        output: u.output_tokens,
        cacheRead: u.cache_read_input_tokens ?? undefined,
        cacheWrite: u.cache_creation_input_tokens ?? undefined,
      },
      stop:
        res.stop_reason === 'refusal'
          ? 'refusal'
          : res.stop_reason === 'max_tokens'
            ? 'max_tokens'
            : calls.length > 0
              ? 'tool'
              : 'end',
    };
  }

  private content(req: Pick<StructuredRequest, 'head' | 'attachments' | 'text' | 'cacheAttachments'>): Anthropic.Beta.BetaContentBlockParam[] {
    return structuredContent(req);
  }
}

/** 思考の記録が履歴と合わないと断られたか（Invalid `signature` in `thinking` block …） */
function isUnboundThinking(e: unknown): boolean {
  return e instanceof AiError && /signature.{0,20}thinking/i.test(e.message);
}

/** 履歴の先頭から upTo 通の返事から、思考の記録を外す（文と道具の呼び出しは残す） */
export function withoutThinking(messages: AgentMessage[], upTo: number): AgentMessage[] {
  if (upTo === 0) return messages;
  return messages.map((m, i) =>
    i < upTo && m.role === 'assistant' && Array.isArray(m.raw) ? { ...m, raw: (m.raw as Block[]).filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking') } : m,
  );
}

/**
 * structured の利用者の 1 通。毎回同じ頭 → 資料 → 依頼文の順にし、頭にキャッシュの区切りを付ける（#1178）。
 * 画面の写しや読み取りのように毎回変わるものには付けない（読み直されることがなく、書き込みの割増しだけがかかる）
 */
export function structuredContent(req: Pick<StructuredRequest, 'head' | 'attachments' | 'text' | 'cacheAttachments'>): Block[] {
  const head: Block[] = req.head ? [{ type: 'text', text: req.head, cache_control: { type: 'ephemeral' } }] : [];
  return [...head, ...attachmentBlocks(req.attachments ?? [], { cache: req.cacheAttachments }), { type: 'text', text: req.text }];
}

function partBlocks(parts: AgentPart[]): Array<Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam> {
  return parts.map((p) =>
    p.type === 'text'
      ? { type: 'text' as const, text: p.text || t('（空）') }
      : { type: 'image' as const, source: { type: 'base64' as const, media_type: p.mediaType, data: p.data } },
  );
}

/**
 * 中立の履歴を Messages API の形にする。道具の結果と、続けて足した利用者の補足は 1 つの user にまとめる
 * （user と assistant が交互になるように）。
 *
 * キャッシュの区切りは「最初の依頼の終わり」と「最後の部品」の 2 つ（システムの 1 つと合わせて 3 つ。API の上限は 4）。
 * 最後の区切りで毎ターン前回までを読み直させる。古い画面を省いて履歴の途中が変わったときも、最初の依頼までは
 * 区切りがあるので書き直さずに済む（区切りが最後だけだと、変わった所より前に合う区切りが無く全部を書き直していた）
 */
export function toClaudeMessages(messages: AgentMessage[]): Param[] {
  const out: Param[] = [];
  const pushUser = (blocks: Block[]) => {
    const last = out[out.length - 1];
    if (last && last.role === 'user' && Array.isArray(last.content)) (last.content as Block[]).push(...blocks);
    else out.push({ role: 'user', content: blocks });
  };
  const mark = () => {
    const last = out[out.length - 1];
    if (!last || !Array.isArray(last.content) || last.content.length === 0) return;
    const blocks = last.content as Block[];
    const tail = blocks[blocks.length - 1] as Block & { cache_control?: { type: 'ephemeral' } };
    blocks[blocks.length - 1] = { ...tail, cache_control: { type: 'ephemeral' } } as Block;
  };
  for (const [i, m] of messages.entries()) {
    if (m.role === 'user') {
      // 添付ごとの区切りは付けない（区切りの数が上限を超えないように。最初の依頼の終わりの区切りが添付も含む）
      pushUser([...attachmentBlocks(m.attachments ?? []), ...partBlocks(m.parts)]);
      // 最初の依頼（仕事ごとの材料）の終わり。続く補足が同じ user にまとまっても、区切りはこの部品に残る
      if (i === 0) mark();
    } else if (m.role === 'assistant') {
      out.push({ role: 'assistant', content: m.raw as Block[] });
    } else {
      pushUser(
        m.results.map((r) => ({
          type: 'tool_result' as const,
          tool_use_id: r.callId,
          content: partBlocks(r.parts),
        })),
      );
    }
  }
  mark();
  return out;
}
