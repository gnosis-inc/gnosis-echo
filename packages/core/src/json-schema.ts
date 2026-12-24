import { t } from './i18n';
import { z } from 'zod';
import { FlowNode, Step, Inbox } from './schema';
import { TestGraph } from './test-graph';

/**
 * zod 定義から JSON Schema（draft 2020-12 の部分集合）を作る。
 *
 * 何のためにあるか: `gnosis-echo agent-context` / `schema --json` で、LLM エージェントに
 * 「書けるステップの形」を機械可読で渡すため。schema.ts の zod 定義が唯一の真実なので、
 * 手書きの JSON Schema を別に持たず、ここで変換する。
 *
 * 変換そのものは zod 4 標準の `z.toJSONSchema` に任せる（zod の内部構造を自前で辿らない）。
 * ここで足しているのは、LLM に渡す形として決めていること 3 つだけ:
 *   - オブジェクトは `additionalProperties: false`（定義に無いキーを書かせない）
 *   - discriminatedUnion には `discriminator` を付ける（どのキーで形が決まるかを示す）
 *   - `.int()` が自動で付ける安全な整数の上下限は載せない（意味のない巨大な数が並ぶだけ）
 * JSON Schema で表せない型は {} （何でも可）に落ち、変換漏れで CLI が落ちることはない。
 */
export type JsonSchema = Record<string, unknown>;

export function zodToJsonSchema(schema: z.ZodType): JsonSchema {
  const { $schema: _dialect, ...out } = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    // 入力として書ける形（既定値のあるキーは省略できる）
    io: 'input',
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      const def = zodSchema._zod.def;
      if (def.type === 'object') jsonSchema.additionalProperties = false;
      if (def.type === 'union' && 'discriminator' in def) {
        jsonSchema.discriminator = { propertyName: def.discriminator };
      }
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
      if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
    },
  });
  return out;
}

/** 1ステップの JSON Schema。fill の「value か valueFrom のどちらか必須」は説明文で補う。 */
export function stepJsonSchema(): JsonSchema {
  return {
    ...zodToJsonSchema(Step),
    description:
      t('テストの1ステップ。action で種類が決まる。要素指定は role+name を優先し、selector / text は最後の手段。fill は value か valueFrom（秘密の参照名）のどちらかが必須。'),
  };
}

/** ノード（cases/<id>.yaml 1ファイル）の JSON Schema。 */
export function nodeJsonSchema(): JsonSchema {
  return zodToJsonSchema(FlowNode);
}

/** テスト（tests/<id>.yaml 1ファイル。操作と確認の DAG）の JSON Schema。 */
export function testGraphJsonSchema(): JsonSchema {
  const schema = zodToJsonSchema(TestGraph);
  // tags は読むとき緩く受ける（書き間違いでテストを読めなくしない）ため要素の型が {} に落ちる。書く形は文字列の配列と示す
  const tags = (schema.properties as Record<string, JsonSchema> | undefined)?.tags;
  if (tags) tags.items = { type: 'string' };
  return {
    ...schema,
    description:
      t('テスト = 操作と確認を順序つきでつないだもの。nodes の各節は use（遷移図の手の id か、別のテストの id）・steps・check・task のどれか 1 つを持つ。確認（check）は confirms（features のどれか）と、causedBy（変化を起こした節）か pairOf（対になる確認）を持つ。task は手順を書かず goal（終わりの状態）と persona（利用者の役柄）だけを書き、AI がその人として画面を触る。task の後ろで同じアカウントを使う節は goto から始める。'),
  };
}

/** Connection schema shared with CLI and AI configuration tools. */
export function inboxJsonSchema(): JsonSchema {
  return { ...zodToJsonSchema(Inbox), description: 'echo-mail (paid): id, kind echo-mail and workspace (org id) only; the address comes from the echo server (inbox address <id>). Mailpit: user/passwordFrom must be provided together. IMAP: exactly one of passwordFrom or oauth is required. IMAP oauth is microsoft only (outlook.office365.com, TLS/993). Gmail uses kind gmail with oauth google. Gmail and Microsoft need a paid workspace and a person to connect them (inbox connect). Slack: channel and tokenFrom. Credentials stay outside project.yaml.' };
}
