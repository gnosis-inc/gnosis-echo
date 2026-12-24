import OpenAI from 'openai';
import type { AiAttachment } from './ai-attachments.ts';
import { AiOutputLimitError,
  AI_TIMEOUT_MS,
  AiError,
  describeAiError,
  stripNulls,
  toStrictSchema,
  type AgentMessage,
  type AgentPart,
  type AgentTurnRequest,
  type AgentTurnResult,
  type AiProvider,
  type AiTool,
  type StructuredRequest,
  type StructuredResult,
  type UsageSink,
} from './ai-provider.ts';
import { t } from './i18n.ts';

type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type ContentPart = OpenAI.Chat.Completions.ChatCompletionContentPart;
type Completion = OpenAI.Chat.Completions.ChatCompletion;
type FunctionCall = OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall;

/** 画像・PDF を送れない接続で、代わりに入れる文 */
const NO_MEDIA = t('（この接続は画像・PDF を受け付けないため省きました）');

/**
 * OpenAI 互換の任意の URL（Chat Completions）の実装。Sarashina のような互換 API を試すための口。
 *
 * 互換 API は知らない項目を 400 で断るものがあるので、送る項目は最小にする
 * （max_tokens ではなく max_completion_tokens、tool の strict・stream_options・store は送らない）。
 * 中身を部品の配列で受け付けない API もあるので、文だけの中身は 1 つの文字列にまとめて送る。
 * tool_choice を省くと required として扱う API があるので、道具を渡すときは auto を明示する。
 * 画像・PDF を受け付けない接続もあるので、入れて断られたら外して送り直し、以後は外す（接続ごとに 1 回だけ試す）。
 */
export class ChatCompletionsProvider implements AiProvider {
  readonly label: string;
  readonly model: string;
  private readonly client: OpenAI;
  private media = true;

  private readonly onUsage?: UsageSink;

  /** echo のサーバーの AI（断りの文をサインイン・クレジットの言葉にする） */
  private readonly echo: boolean;

  /** Vertex AI の Gemini（ai-cloud.ts） */
  private readonly cloud: boolean;

  /** fetch は echo のサーバーの AI と Vertex AI のときだけ（トークンの差し込み） */
  constructor(opts: { label: string; apiKey: string; model: string; baseURL: string; onUsage?: UsageSink; fetch?: typeof fetch; echo?: boolean; cloud?: boolean }) {
    this.label = opts.label;
    this.model = opts.model;
    this.onUsage = opts.onUsage;
    this.echo = Boolean(opts.echo);
    this.cloud = Boolean(opts.cloud);
    this.client = new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseURL, timeout: AI_TIMEOUT_MS, maxRetries: 1, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  }

  async structured(req: StructuredRequest): Promise<StructuredResult> {
    const res = await this.call(
      (media) => ({
        messages: [
          { role: 'system', content: req.system },
          // 毎回同じ頭を先頭に置く（先頭が同じなら提供元が自動でキャッシュできる）
          { role: 'user', content: [...(req.head ? [{ type: 'text' as const, text: req.head }] : []), ...toContent(req.attachments ?? [], req.text, media)] },
        ],
        response_format: { type: 'json_schema', json_schema: { name: 'output', schema: toStrictSchema(req.schema) as Record<string, unknown>, strict: true } },
        max_completion_tokens: req.maxTokens,
      }),
      hasMedia(req.attachments),
    );
    const choice = res.choices[0];
    if (isRefused(choice)) return { refused: true };
    if (choice?.finish_reason === 'length') throw new AiOutputLimitError(t('AI の出力が上限で途中で切れました。依頼を小さく分けて試してください'));
    const text = unfence(choice?.message.content ?? '');
    if (!text) throw new Error(t('AIから有効な応答が得られませんでした'));
    try {
      return { refused: false, text: JSON.stringify(stripNulls(JSON.parse(text))) };
    } catch {
      // 呼び出し元の解析で、いつもの「解析できませんでした」にする
      return { refused: false, text };
    }
  }

  async turn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const res = await this.call(
      (media) => ({ messages: [{ role: 'system', content: req.system }, ...toChatMessages(req.messages, media)], ...toolParams(req.tools), max_completion_tokens: req.maxTokens }),
      req.messages.some((m) => (m.role === 'user' && (hasMedia(m.attachments) || m.parts.some((p) => p.type === 'image'))) || (m.role === 'tool' && m.results.some((r) => r.parts.some((p) => p.type === 'image')))),
    );
    const choice = res.choices[0];
    const msg = choice?.message;
    const calls = functionCalls(msg).map((c) => ({ id: c.id, name: c.function.name, input: parseArgs(c.function.arguments) }));
    const u = res.usage;
    return {
      text: (msg?.content ?? '').trim(),
      calls,
      raw: assistantParam(msg),
      usage: { input: u?.prompt_tokens ?? 0, output: u?.completion_tokens ?? 0, cacheRead: u?.prompt_tokens_details?.cached_tokens ?? undefined },
      stop: isRefused(choice) ? 'refusal' : calls.length > 0 ? 'tool' : choice?.finish_reason === 'length' ? 'max_tokens' : 'end',
    };
  }

  /** build(media) で組んだ依頼を送る。画像・PDF を入れて 400 で断られたら、外して送り直す */
  private async call(build: (media: boolean) => Omit<OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming, 'model'>, withMedia: boolean): Promise<Completion> {
    const send = async (media: boolean) => {
      try {
        const body = build(media);
        const res = await this.client.chat.completions.create({ ...body, messages: body.messages.map(flatten), model: this.model });
        const u = res.usage;
        try {
          if (u) this.onUsage?.({ input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, cacheRead: u.prompt_tokens_details?.cached_tokens ?? 0 });
        } catch {
          // 記録できなくても呼び出しは止めない
        }
        return res;
      } catch (e) {
        throw describeAiError(this.label, e, { echo: this.echo, cloud: this.cloud });
      }
    };
    if (!withMedia || !this.media) return send(false);
    try {
      return await send(true);
    } catch (e) {
      // 互換 API の 400 はどの項目かを言わないことがあるので、画像・PDF を入れていた 400 はまず外して試す
      if (!(e instanceof AiError) || !/[\uFF08(]4(?:00|22)[\uFF09)]|image|file/i.test(e.message)) throw e;
      const res = await send(false);
      this.media = false;
      return res;
    }
  }
}

/** 互換 API の base URL（…/v1 まで）。…/chat/completions まで貼られても受け付ける。http は手元のサーバーだけ */
export function compatibleBaseUrl(endpoint: string): string {
  const url = new URL(endpoint.trim());
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error(t('エンドポイントは https:// で始まる URL にしてください（http:// は手元のサーバーだけ）'));
  }
  const path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  return `${url.origin}${path}`;
}

/** 添付と依頼文を user の中身にする（添付が先、依頼文が最後。Claude と同じ並び）。media が false なら画像・PDF は省く */
export function toContent(attachments: AiAttachment[], text: string, media: boolean): ContentPart[] {
  const parts: ContentPart[] = [];
  for (const a of attachments) {
    if (a.kind === 'image') {
      parts.push({ type: 'text', text: t('添付資料（画像）: {name}', { name: a.name }) + (media ? '' : NO_MEDIA) });
      if (media) parts.push({ type: 'image_url', image_url: { url: `data:${a.mediaType};base64,${a.data}` } });
    } else if (a.kind === 'pdf') {
      parts.push(
        media
          ? { type: 'file', file: { filename: a.name, file_data: `data:application/pdf;base64,${a.data}` } }
          : { type: 'text', text: t('添付資料（PDF）: {name}', { name: a.name }) + NO_MEDIA },
      );
    } else {
      parts.push({ type: 'text', text: `<document title="${a.name.replace(/"/g, "'")}">\n${a.text}\n</document>` });
    }
  }
  if (text) parts.push({ type: 'text', text });
  return parts;
}

function partContent(p: AgentPart, media: boolean): ContentPart {
  if (p.type === 'text') return { type: 'text', text: p.text || t('（空）') };
  return media ? { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } } : { type: 'text', text: t('（画像）') + NO_MEDIA };
}

/**
 * 中立の履歴を Chat Completions の messages にする。道具の結果は文だけ（tool の中身に画像は入らない）なので、
 * 画像は全部の結果のあとの user メッセージで渡す。
 */
export function toChatMessages(messages: AgentMessage[], media: boolean): Message[] {
  const out: Message[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: [...toContent(m.attachments ?? [], '', media), ...m.parts.map((p) => partContent(p, media))] });
    } else if (m.role === 'assistant') {
      out.push(m.raw as Message);
    } else {
      const later: ContentPart[] = [];
      for (const r of m.results) {
        const texts = r.parts.filter((p) => p.type === 'text');
        const images = r.parts.filter((p) => p.type === 'image');
        out.push({ role: 'tool', tool_call_id: r.callId, content: texts.map((p) => p.text).join('\n\n') || t('（空）') });
        if (images.length > 0) later.push({ type: 'text', text: t('{name} の結果の画像:', { name: r.name }) }, ...images.map((p) => partContent(p, media)));
      }
      if (later.length > 0) out.push({ role: 'user', content: later });
    }
  }
  return out;
}

/** 文だけの中身（部品の配列）を 1 つの文字列にする。画像・PDF が入っていればそのまま */
export function flatten(m: Message): Message {
  if (m.role !== 'user' && m.role !== 'system') return m;
  const parts = m.content as Array<{ type: string; text?: string }> | string;
  if (!Array.isArray(parts) || !parts.every((p) => p.type === 'text')) return m;
  return { ...m, content: parts.map((p) => p.text ?? '').join('\n\n') } as Message;
}

function toolParams(tools: AiTool[]): Pick<OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming, 'tools' | 'tool_choice'> {
  if (tools.length === 0) return {};
  return {
    tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters as Record<string, unknown> } })),
    tool_choice: 'auto',
  };
}

function functionCalls(msg: OpenAI.Chat.Completions.ChatCompletionMessage | undefined): FunctionCall[] {
  return (msg?.tool_calls ?? []).filter((c): c is FunctionCall => c.type === 'function');
}

/** 応答を次の往復で送り返す形にする。互換 API が知らない項目（refusal・annotations など）は落とす */
function assistantParam(msg: OpenAI.Chat.Completions.ChatCompletionMessage | undefined): Message {
  const calls = functionCalls(msg);
  return calls.length > 0
    ? { role: 'assistant', content: msg?.content || null, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments } })) }
    : { role: 'assistant', content: msg?.content ?? '' };
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  try {
    return (JSON.parse(raw || '{}') ?? {}) as Record<string, unknown>;
  } catch {
    // 壊れた引数は道具の側の「引数が足りない」で返す
    return {};
  }
}

function isRefused(choice: Completion['choices'][number] | undefined): boolean {
  return choice?.finish_reason === 'content_filter' || Boolean(choice?.message.refusal);
}

function hasMedia(attachments: AiAttachment[] | undefined): boolean {
  return (attachments ?? []).some((a) => a.kind === 'image' || a.kind === 'pdf');
}

/** スキーマを守っても ```json で囲んで返すモデルがあるので外す */
export function unfence(text: string): string {
  const m = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/.exec(text);
  return (m ? m[1]! : text).trim();
}
