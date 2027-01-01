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
  type StructuredRequest,
  type StructuredResult,
  type UsageSink,
} from './ai-provider.ts';
import { CHATGPT_API } from './chatgpt-plan-protocol.ts';
import { t } from './i18n.ts';

type InputItem = OpenAI.Responses.ResponseInputItem;
type InputContent = OpenAI.Responses.ResponseInputContent;
type Response = OpenAI.Responses.Response;

/**
 * OpenAI と Azure OpenAI の実装（Responses API）。
 *
 * Azure は v1 エンドポイント（https://<resource>.openai.azure.com/openai/v1/）を base URL にすれば
 * 同じクライアントで呼べるので、api-version は持たない。
 * 会話の状態はサーバーに預けない（store: false）。ツールの往復の履歴は毎回こちらから送る。
 *
 * plan: ChatGPT のプランで呼ぶ（chatgpt-plan.ts のログインのアクセストークンを毎回もらう）。
 * この経路は max_output_tokens を受け付けず、上限に当たった 429 はやり直しても通らないので再試行しない。
 */
export class OpenAiProvider implements AiProvider {
  readonly label: string;
  readonly model: string;
  private readonly client: OpenAI;
  /**
   * 道具の結果（function_call_output）に画像を入れられるか。断られたら false にして、
   * 以後は画像を結果の直後の user メッセージで渡す（接続ごとに 1 回だけ試す）
   */
  private imagesInToolOutput = true;
  private readonly plan: boolean;
  /**
   * prompt_cache_key を付けるか（OpenAI API と ChatGPT プラン。Azure・互換の URL は受け付けない恐れがあるので付けない）。
   * プランの経路は、使えない項目の一覧にこの項目が無いが、使えるとも書かれていない。断られたら false にして外して送り直す
   */
  private cacheKeys: boolean;
  private readonly onUsage?: UsageSink;

  constructor(
    opts: ({ label: string; apiKey: string; model: string; baseURL?: string; azure?: boolean } | { label: string; model: string; plan: () => Promise<string> }) & { onUsage?: UsageSink },
  ) {
    this.label = opts.label;
    this.model = opts.model;
    this.onUsage = opts.onUsage;
    if ('plan' in opts) {
      this.plan = true;
      this.cacheKeys = true;
      // スマホ版は画面（WebView）の中から呼ぶ。渡るのは、その端末の利用者が自分でログインした鍵だけ
      this.client = new OpenAI({ apiKey: opts.plan, baseURL: CHATGPT_API, timeout: AI_TIMEOUT_MS, maxRetries: 0, dangerouslyAllowBrowser: true });
      return;
    }
    this.plan = false;
    this.cacheKeys = !opts.azure && !opts.baseURL;
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      baseURL: opts.baseURL,
      timeout: AI_TIMEOUT_MS,
      maxRetries: 1,
      // Azure の v1 は Authorization: Bearer でも通るが、キー認証の正式なヘッダーも付けておく
      defaultHeaders: opts.azure ? { 'api-key': opts.apiKey } : undefined,
    });
  }

  async structured(req: StructuredRequest): Promise<StructuredResult> {
    const res = await this.call({
      instructions: req.system,
      // 毎回同じ頭を先頭に置く（OpenAI は先頭が同じなら自動でキャッシュする）
      input: [{ role: 'user', content: [...(req.head ? [{ type: 'input_text' as const, text: req.head }] : []), ...toInputContent(req.attachments ?? [], req.text)] }],
      text: { format: { type: 'json_schema', name: 'output', schema: toStrictSchema(req.schema) as Record<string, unknown>, strict: true } },
      ...this.limit(req.maxTokens),
    });
    if (isRefused(res)) return { refused: true };
    const text = outputText(res);
    if (!text) throw new Error(t('AIから有効な応答が得られませんでした'));
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // 呼び出し元の解析で、いつもの「解析できませんでした」にする
      return { refused: false, text };
    }
    return { refused: false, text: JSON.stringify(stripNulls(parsed)) };
  }

  async turn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const tools: OpenAI.Responses.FunctionTool[] = req.tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.parameters as Record<string, unknown>,
      // 省略できる引数がある（中身は道具の側で確かめる）
      strict: false,
    }));
    const sendOnce = (imagesInToolOutput: boolean) =>
      this.call(
        {
          instructions: req.system,
          input: toOpenAiInput(req.messages, imagesInToolOutput),
          tools,
          ...this.limit(req.maxTokens),
          include: ['reasoning.encrypted_content'],
          ...(this.cacheKeys && req.cacheKey ? { prompt_cache_key: req.cacheKey } : {}),
        },
        { allowIncomplete: true },
      );
    const send = async (imagesInToolOutput: boolean) => {
      const keyed = this.cacheKeys && Boolean(req.cacheKey);
      try {
        return await sendOnce(imagesInToolOutput);
      } catch (e) {
        // キャッシュの指定を受け付けない接続。以後も外したまま送る
        if (!this.plan || !keyed || !(e instanceof AiError) || !/prompt_cache_key/.test(e.message)) throw e;
        this.cacheKeys = false;
        return sendOnce(imagesInToolOutput);
      }
    };
    let res: Response;
    try {
      res = await send(this.imagesInToolOutput);
    } catch (e) {
      // 画像を道具の結果に入れられない接続（古いデプロイなど）。画像を別のメッセージにして送り直す
      if (this.imagesInToolOutput && e instanceof AiError && /image|input_image|function_call_output/i.test(e.message)) {
        this.imagesInToolOutput = false;
        res = await send(false);
      } else throw e;
    }
    const calls = res.output
      .filter((o): o is OpenAI.Responses.ResponseFunctionToolCall => o.type === 'function_call')
      .map((c) => {
        let input: Record<string, unknown> = {};
        try {
          input = (JSON.parse(c.arguments || '{}') ?? {}) as Record<string, unknown>;
        } catch {
          // 壊れた引数は道具の側の「引数が足りない」で返す
        }
        return { id: c.call_id, name: c.name, input };
      });
    const u = res.usage;
    return {
      text: outputText(res).trim(),
      calls,
      raw: res.output,
      usage: {
        input: u?.input_tokens ?? 0,
        output: u?.output_tokens ?? 0,
        cacheRead: u?.input_tokens_details?.cached_tokens ?? undefined,
      },
      stop: isRefused(res)
        ? 'refusal'
        : res.status === 'incomplete' && res.incomplete_details?.reason === 'max_output_tokens' && calls.length === 0
          ? 'max_tokens'
          : calls.length > 0
            ? 'tool'
            : 'end',
    };
  }

  /** 使った量を記録に渡す（OpenAI の input_tokens はキャッシュの分を含む） */
  private meter(res: Response): void {
    const u = res.usage;
    if (!u) return;
    try {
      this.onUsage?.({ input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.input_tokens_details?.cached_tokens ?? 0 });
    } catch {
      // 記録できなくても呼び出しは止めない
    }
  }

  /** 出力の上限（ChatGPT のプランの経路は受け付けない） */
  private limit(maxTokens: number): { max_output_tokens?: number } {
    return this.plan ? {} : { max_output_tokens: maxTokens };
  }

  private async call(
    body: Omit<OpenAI.Responses.ResponseCreateParamsStreaming, 'model' | 'stream'>,
    opts: { allowIncomplete?: boolean } = {},
  ): Promise<Response> {
    let res: Response;
    try {
      // 生成は数分かかることがあるので、つながりを保つためにストリーミングで受ける
      res = this.plan
        ? await this.planCall(body)
        : ((await this.client.responses.stream({ ...body, model: this.model, store: false }).finalResponse()) as Response);
    } catch (e) {
      if (e instanceof AiError) throw e;
      // ログインのトークンを取れなかった（ログインし直し等）。SDK が包んだ元の文言をそのまま出す
      const cause = (e as { cause?: unknown })?.cause;
      throw cause instanceof AiError ? cause : describeAiError(this.label, e, { plan: this.plan });
    }
    this.meter(res);
    if (!opts.allowIncomplete && res.status === 'incomplete' && res.incomplete_details?.reason === 'max_output_tokens') {
      throw new AiOutputLimitError(t('AI の出力が上限で途中で切れました。依頼を小さく分けて試してください'));
    }
    if (res.status === 'failed') {
      // 上限は流れている途中に response.failed で来ることもある
      throw describeAiError(this.label, Object.assign(new Error(res.error?.message ?? t('応答が失敗しました')), { code: res.error?.code }), { plan: this.plan });
    }
    return res;
  }

  /**
   * ChatGPT のプランの経路はイベントを自分で読む。SDK の responses.stream() は知らないイベント
   * （この経路が流す response.metadata など）で止まるため。応答は終わりのイベントから取り、
   * それが来ないまま切れたら失敗にする（途中まででは使わない）。
   * 終わりのイベントの output は空で届くので、出力は response.output_item.done を並び順に集めて入れる
   */
  private async planCall(body: Omit<OpenAI.Responses.ResponseCreateParamsStreaming, 'model' | 'stream'>): Promise<Response> {
    const stream = await this.client.responses.create({ ...body, model: this.model, store: false, stream: true });
    const items: Response['output'] = [];
    type Ev = { type: string; response?: Response; item?: Response['output'][number]; output_index?: number };
    for await (const ev of stream as AsyncIterable<Ev>) {
      if (ev.type === 'response.output_item.done' && ev.item) items[ev.output_index ?? items.length] = ev.item;
      if ((ev.type === 'response.completed' || ev.type === 'response.incomplete' || ev.type === 'response.failed') && ev.response) {
        const output = ev.response.output?.length ? ev.response.output : items.filter(Boolean);
        return { ...ev.response, output };
      }
    }
    throw new AiError(t('AI の接続「{label}」の応答が途中で切れました。少し待ってから試してください', { label: this.label }), true);
  }
}

/** Azure のエンドポイント（リソースの URL。/openai/v1 付きでも可）を v1 の base URL にする */
export function azureBaseUrl(endpoint: string): string {
  const url = new URL(endpoint.trim());
  if (url.protocol !== 'https:') throw new Error(t('Azure のエンドポイントは https:// で始まる URL にしてください'));
  return `${url.origin}/openai/v1/`;
}

/** 添付と依頼文を Responses API の入力にする（添付が先、依頼文が最後。Claude と同じ並び） */
export function toInputContent(attachments: AiAttachment[], text: string): InputContent[] {
  const parts: InputContent[] = [];
  for (const a of attachments) {
    if (a.kind === 'image') {
      parts.push({ type: 'input_text', text: t('添付資料（画像）: {name}', { name: a.name }) });
      parts.push({ type: 'input_image', detail: 'auto', image_url: `data:${a.mediaType};base64,${a.data}` });
    } else if (a.kind === 'pdf') {
      parts.push({ type: 'input_file', filename: a.name, file_data: `data:application/pdf;base64,${a.data}` });
    } else {
      parts.push({ type: 'input_text', text: `<document title="${a.name.replace(/"/g, "'")}">\n${a.text}\n</document>` });
    }
  }
  parts.push({ type: 'input_text', text });
  return parts;
}

function outputText(res: Response): string {
  const texts: string[] = [];
  for (const o of res.output) {
    if (o.type !== 'message') continue;
    for (const c of o.content) if (c.type === 'output_text') texts.push(c.text);
  }
  return texts.join('');
}

/** モデルの拒否と、Azure のコンテンツフィルターで止まったものは「拒否」として扱う */
function isRefused(res: Response): boolean {
  if (res.status === 'incomplete' && res.incomplete_details?.reason === 'content_filter') return true;
  return res.output.some((o) => o.type === 'message' && o.content.some((c) => c.type === 'refusal'));
}

function partContent(p: AgentPart): InputContent {
  return p.type === 'text'
    ? { type: 'input_text', text: p.text || t('（空）') }
    : { type: 'input_image', detail: 'auto', image_url: `data:${p.mediaType};base64,${p.data}` };
}

/**
 * 中立の履歴を Responses API の入力にする。assistant は応答の出力（推論・道具の呼び出し）をそのまま送り返す。
 * imagesInToolOutput が false なら、道具の結果の画像は結果の直後の user メッセージで渡す。
 */
export function toOpenAiInput(messages: AgentMessage[], imagesInToolOutput: boolean): InputItem[] {
  const out: InputItem[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const parts = toInputContent(m.attachments ?? [], '').filter((c) => !(c.type === 'input_text' && c.text === ''));
      out.push({ role: 'user', content: [...parts, ...m.parts.map(partContent)] });
    } else if (m.role === 'assistant') {
      out.push(...(m.raw as InputItem[]));
    } else {
      const later: InputContent[] = [];
      for (const r of m.results) {
        const texts = r.parts.filter((p) => p.type === 'text');
        const images = r.parts.filter((p) => p.type === 'image');
        if (images.length === 0 || !imagesInToolOutput) {
          out.push({ type: 'function_call_output', call_id: r.callId, output: texts.map((p) => p.text).join('\n\n') || t('（空）') });
          if (images.length > 0) {
            later.push({ type: 'input_text', text: t('{name} の結果の画像:', { name: r.name }) }, ...images.map(partContent));
          }
        } else {
          out.push({
            type: 'function_call_output',
            call_id: r.callId,
            output: r.parts.map(partContent) as OpenAI.Responses.ResponseFunctionCallOutputItemList,
          });
        }
      }
      if (later.length > 0) out.push({ role: 'user', content: later });
    }
  }
  return out;
}
