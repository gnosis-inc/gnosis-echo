// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeAiError, pingProvider, stripNulls, toStrictSchema, type AiProvider, type StructuredResult } from './ai-provider.ts';

const STEP = {
  type: 'object',
  additionalProperties: false,
  required: ['steps'],
  properties: {
    steps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['action', 'describe'],
        properties: {
          action: { type: 'string', enum: ['goto', 'click'] },
          describe: { type: 'string', description: '説明' },
          timeoutMs: { type: 'integer' },
          phase: { type: 'string', enum: ['finally'] },
        },
      },
    },
    reason: { type: 'string' },
  },
} as const;

test('toStrictSchema: 全項目を required にし、省略できた項目だけ null を許す（入れ子・配列の中も）', () => {
  const s = toStrictSchema(STEP) as any;
  assert.deepEqual(s.required, ['steps', 'reason']);
  assert.deepEqual(s.properties.steps.type, 'array');
  assert.deepEqual(s.properties.reason.type, ['string', 'null']);
  const item = s.properties.steps.items;
  assert.deepEqual(item.required, ['action', 'describe', 'timeoutMs', 'phase']);
  assert.equal(item.properties.action.type, 'string');
  assert.deepEqual(item.properties.action.enum, ['goto', 'click']);
  assert.deepEqual(item.properties.timeoutMs.type, ['integer', 'null']);
  assert.deepEqual(item.properties.phase.type, ['string', 'null']);
  assert.deepEqual(item.properties.phase.enum, ['finally', null]);
  assert.equal(item.properties.describe.description, '説明');
  assert.equal(item.additionalProperties, false);
  // 元のスキーマ（Claude に送る方）は書き換えない
  assert.deepEqual(STEP.properties.steps.items.required, ['action', 'describe']);
});

test('stripNulls: null の項目を外して元の「省略」に戻す。null 以外の偽の値は残す', () => {
  assert.deepEqual(stripNulls({ steps: [{ action: 'goto', path: '/', timeoutMs: null, phase: null }], reason: null }), {
    steps: [{ action: 'goto', path: '/' }],
  });
  assert.deepEqual(stripNulls({ a: 0, b: '', c: false, d: [] }), { a: 0, b: '', c: false, d: [] });
});

test('describeAiError: 状態コードごとに、どの接続の何を直せばよいかを言う', () => {
  const err = (status: number) => Object.assign(new Error(`${status} {"type":"error"}`), { status });
  assert.match(describeAiError('Claude', err(401)).message, /AI の接続「Claude」のキーが拒否されました（401）/);
  assert.match(describeAiError('社内 Azure', err(404)).message, /「社内 Azure」のモデル名（Azure ではデプロイ名）/);
  assert.match(describeAiError('x', err(429)).message, /利用上限/);
  assert.match(describeAiError('x', err(529)).message, /混み合って/);
  assert.match(describeAiError('x', err(400)).message, /受け付けませんでした（400）: 400/);
  assert.match(describeAiError('x', new Error('fetch failed')).message, /つながりませんでした/);
  assert.match(describeAiError('x', new Error('なにか')).message, /「x」でエラーが起きました: なにか/);
});

test('describeAiError: echo のサーバーがクレジットの残りが無いと断ったら、設定 → プラン へ導く', () => {
  const body = { error: 'not_available', detail: 'no_credits' };
  // Anthropic の SDK は本文を error に持つ
  assert.match(describeAiError('echo', Object.assign(new Error(`403 ${JSON.stringify(body)}`), { status: 403, error: body })).message, /クレジットが足りません。設定 → プラン/);
  // 本文を持たない SDK でも、文に本文が入っていれば分かる
  assert.match(describeAiError('echo', Object.assign(new Error(`403 ${JSON.stringify(body)}`), { status: 403 })).message, /クレジットが足りません/);
  assert.equal(describeAiError('echo', Object.assign(new Error('403'), { status: 403, error: body })).retryable, false);
  // 契約が無いなど、ほかの 403 はいままでどおり
  assert.match(describeAiError('x', Object.assign(new Error('403'), { status: 403, error: { error: 'not_available', detail: 'no_contract' } })).message, /権限がありません（403）/);
});

function fake(result: StructuredResult): AiProvider {
  return { label: 'テスト', model: 'test', structured: async () => result, turn: async () => { throw new Error('使わない'); } };
}

test('pingProvider: ok: true が返れば通る。拒否・JSON でない・形が違うは、その旨で止まる', async () => {
  await pingProvider(fake({ refused: false, text: '{"ok":true}' }));
  await assert.rejects(pingProvider(fake({ refused: true })), /確認の依頼を拒否/);
  await assert.rejects(pingProvider(fake({ refused: false, text: 'はい' })), /JSON になっていません/);
  await assert.rejects(pingProvider(fake({ refused: false, text: '{"ok":false}' })), /スキーマに沿っていません/);
});

test('Claude に送るスキーマから maxItems（と 2 以上の minItems）を外し、返事の配列は元の上限で切る', async () => {
  const { withoutArrayLimits, capArrays } = await import('./ai-provider.ts');
  const schema = { type: 'object', required: ['a'], properties: {
    a: { type: 'array', maxItems: 2, minItems: 3, items: { type: 'object', properties: { b: { type: 'array', maxItems: 1, minItems: 1, items: { type: 'string' } } } } },
    maxItems: { type: 'string' },
  } };
  const sent = withoutArrayLimits(schema) as typeof schema;
  assert.equal(JSON.stringify(sent).includes('"maxItems":'), true, '項目名の maxItems は残す');
  assert.deepEqual(sent.properties.a, { type: 'array', items: { type: 'object', properties: { b: { type: 'array', minItems: 1, items: { type: 'string' } } } } });
  assert.deepEqual(capArrays({ a: [{ b: ['x', 'y'] }, { b: [] }, { b: ['z'] }], maxItems: 'k' }, schema), { a: [{ b: ['x'] }, { b: [] }], maxItems: 'k' });
});
