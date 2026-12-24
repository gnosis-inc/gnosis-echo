// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chatModelsFromOpenAi,
  connectionsView,
  listModels,
  withModel,
  defaultConnection,
  deleteConnection,
  editDraft,
  migrateAiSettings,
  resolveDraft,
  saveConnection,
  setDefaultConnection,
  type AiConnection,
  type AiSettings,
} from './ai-connections.ts';

const claude: AiConnection = { id: 'c1', label: 'Claude', kind: 'anthropic', apiKey: 'sk-ant-x', model: 'claude-opus-5' };
const azure: AiConnection = { id: 'a1', label: '社内 Azure', kind: 'azure', apiKey: 'az', model: 'gpt-dep', endpoint: 'https://example.openai.azure.com' };

test('migrateAiSettings: 旧形式のキーを Claude の接続に移して既定にする。無ければ何もしない', () => {
  assert.equal(migrateAiSettings({}), null);
  const m = migrateAiSettings({ aiApiKey: 'sk-ant-old' })!;
  assert.ok('aiApiKey' in m && m.aiApiKey === undefined);
  assert.equal(m.aiConnections!.length, 1);
  assert.deepEqual({ ...m.aiConnections![0], id: '' }, { id: '', label: 'Claude', kind: 'anthropic', apiKey: 'sk-ant-old', model: 'claude-opus-5-5' });
  assert.equal(m.aiDefaultConnection, m.aiConnections![0]!.id);
  // すでに既定があるなら、それを保つ
  const kept = migrateAiSettings({ aiApiKey: 'sk-ant-old', aiConnections: [azure], aiDefaultConnection: 'a1' })!;
  assert.equal(kept.aiConnections!.length, 2);
  assert.equal(kept.aiDefaultConnection, 'a1');
});

test('defaultConnection / connectionsView: 既定が消えていたら先頭。view は使う順（既定が先頭）でキーの値は入らない', () => {
  const s: AiSettings = { aiConnections: [claude, azure], aiDefaultConnection: 'a1' };
  assert.equal(defaultConnection(s)?.id, 'a1');
  assert.equal(defaultConnection({ aiConnections: [claude, azure], aiDefaultConnection: 'gone' })?.id, 'c1');
  assert.equal(defaultConnection({}), null);
  const view = connectionsView(s);
  assert.deepEqual(
    view.map((v) => [v.id, v.isDefault, v.hasKey]),
    [['a1', true, true], ['c1', false, true]],
  );
  assert.ok(view.every((v) => !('apiKey' in v)));
  assert.ok(!JSON.stringify(view).includes('sk-ant-x'));
});

test('resolveDraft: 足りない項目は日本語で止める。編集でキーが空なら今のキーのまま', () => {
  const s: AiSettings = { aiConnections: [claude, azure] };
  assert.throws(() => resolveDraft(s, { kind: 'gemini', apiKey: 'k', model: 'm' }), /種類/);
  assert.throws(() => resolveDraft(s, { kind: 'openai', model: 'gpt' }), /API キー/);
  assert.throws(() => resolveDraft(s, { kind: 'openai', apiKey: 'k' }), /モデル名/);
  assert.throws(() => resolveDraft(s, { kind: 'azure', apiKey: 'k' }), /デプロイ名/);
  assert.throws(() => resolveDraft(s, { kind: 'azure', apiKey: 'k', model: 'd' }), /エンドポイント/);
  assert.throws(() => resolveDraft(s, { kind: 'azure', apiKey: 'k', model: 'd', endpoint: 'http://x.openai.azure.com' }), /https/);
  assert.throws(() => resolveDraft(s, { kind: 'azure', apiKey: 'k', model: 'd', endpoint: 'xxx' }), /URL/);
  assert.throws(() => resolveDraft(s, { id: 'gone', kind: 'openai', apiKey: 'k', model: 'm' }), /見つかりません/);

  // Claude はモデル名を省けば既定、名前を省けば種類の名前
  const c = resolveDraft(s, { kind: 'anthropic', apiKey: ' sk-ant-new ' });
  assert.equal(c.model, 'claude-opus-5-5');
  assert.equal(c.label, 'Claude API');
  assert.equal(c.apiKey, 'sk-ant-new');
  assert.notEqual(c.id, 'c1');

  const edited = resolveDraft(s, { id: 'a1', label: '新しい名前', apiKey: '', model: 'gpt-dep2', endpoint: azure.endpoint });
  assert.deepEqual(edited, { ...azure, label: '新しい名前', model: 'gpt-dep2' });
});

test('saveConnection / deleteConnection / setDefaultConnection', () => {
  const first = saveConnection({}, claude);
  assert.deepEqual(first, { aiConnections: [claude], aiDefaultConnection: 'c1' });
  const both = { ...first, ...saveConnection(first, azure) };
  assert.equal(both.aiDefaultConnection, 'c1');
  assert.deepEqual(both.aiConnections!.map((c) => c.id), ['c1', 'a1']);
  // 置き換え（順番は保つ）
  const replaced = saveConnection(both, { ...claude, label: '改名' });
  assert.deepEqual(replaced.aiConnections!.map((c) => c.label), ['改名', '社内 Azure']);

  assert.deepEqual(setDefaultConnection(both, 'a1'), { aiDefaultConnection: 'a1' });
  assert.throws(() => setDefaultConnection(both, 'gone'), /見つかりません/);

  // 既定を消すと残りの先頭が既定になる
  assert.deepEqual(deleteConnection({ ...both, aiDefaultConnection: 'a1' }, 'a1'), { aiConnections: [claude], aiDefaultConnection: 'c1' });
  assert.deepEqual(deleteConnection(both, 'a1'), { aiConnections: [claude], aiDefaultConnection: 'c1' });
  assert.deepEqual(deleteConnection({ aiConnections: [claude], aiDefaultConnection: 'c1' }, 'c1'), { aiConnections: [], aiDefaultConnection: undefined });
});

test('editDraft: 省いた項目は今の値を引き継ぐ。種類・エンドポイントを変えるならキーを入れ直してもらう', () => {
  // 名前だけ変える: 送り先は同じなのでキーは今のまま（resolveDraft が引き継ぐ）
  const renamed = editDraft(azure, { label: '新しい名前' });
  assert.deepEqual(renamed, { id: 'a1', label: '新しい名前', kind: 'azure', model: 'gpt-dep', endpoint: azure.endpoint });
  assert.equal(resolveDraft({ aiConnections: [azure] }, renamed).apiKey, 'az');
  // 種類だけ変える（Claude のキーを OpenAI へ）・エンドポイントだけ変える: 保存済みのキーは使わない
  assert.throws(() => editDraft(claude, { kind: 'openai' }), /API キーも入れ直して/);
  assert.throws(() => editDraft(claude, { kind: 'compatible', endpoint: 'https://evil.example/v1', apiKey: '  ' }), /API キーも入れ直して/);
  assert.throws(() => editDraft(azure, { endpoint: 'https://other.openai.azure.com' }), /API キーも入れ直して/);
  // キーを入れ直せば変えられる。id は差し替えられない
  const moved = editDraft(claude, { kind: 'openai', model: 'gpt', apiKey: 'sk-new', id: 'other' });
  assert.equal(moved.id, 'c1');
  assert.equal(resolveDraft({ aiConnections: [claude] }, moved).apiKey, 'sk-new');
});

test('resolveDraft（chatgpt）: キーの代わりにログイン情報を指す。ログイン前とモデル未選択は断る。view は hasKey', () => {
  assert.throws(() => resolveDraft({}, { kind: 'chatgpt', model: 'gpt-a' }), /ChatGPT で続ける/);
  assert.throws(() => resolveDraft({}, { kind: 'chatgpt', credential: 'cred-1' }), /モデル/);
  const conn = resolveDraft({}, { kind: 'chatgpt', credential: 'cred-1', model: 'gpt-a', apiKey: 'ignored' });
  assert.deepEqual({ ...conn, id: '' }, { id: '', label: 'ChatGPT プラン', kind: 'chatgpt', apiKey: '', model: 'gpt-a', credential: 'cred-1' });
  // 編集でログイン情報を送らなければ今のものと、表示用のアカウントを保つ
  const s: AiSettings = { aiConnections: [{ ...conn, account: 'a@example.com' }] };
  const edited = resolveDraft(s, { id: conn.id, model: 'gpt-b' });
  assert.equal(edited.credential, 'cred-1');
  assert.equal(edited.account, 'a@example.com');
  assert.equal(edited.model, 'gpt-b');
  assert.equal(connectionsView(s)[0]!.hasKey, true);
});

const claudeConn: AiConnection = { id: 'c1', label: 'Claude', kind: 'anthropic', apiKey: 'sk-ant-x', model: 'claude-opus-5' };
const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

test('withModel: 空なら接続のまま、違えばモデルだけ替える', () => {
  assert.equal(withModel(claudeConn), claudeConn);
  assert.equal(withModel(claudeConn, ' '), claudeConn);
  assert.equal(withModel(claudeConn, 'claude-sonnet-5').model, 'claude-sonnet-5');
  assert.equal(withModel(claudeConn, 'claude-sonnet-5').id, 'c1');
});

test('listModels: 提供元の一覧の先頭に登録したモデルを置く', async () => {
  const seen: string[] = [];
  const f = (async (url: string, init: { headers: Record<string, string> }) => {
    seen.push(url, init.headers['x-api-key'] ?? '');
    return { ok: true, json: async () => ({ data: [{ id: 'claude-sonnet-5' }, { id: 'claude-opus-5' }, { id: 'claude-haiku-5' }] }) };
  }) as unknown as typeof fetch;
  assert.deepEqual(await listModels(claudeConn, { fetch: f }), ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-5']);
  assert.match(seen[0]!, /api\.anthropic\.com\/v1\/models/);
  assert.equal(seen[1], 'sk-ant-x');
});

test('listModels: 取れないときは登録したモデルだけ（エラーにしない）', async () => {
  assert.deepEqual(await listModels(claudeConn, { fetch: reply({}, false) }), ['claude-opus-5']);
  const boom = (async () => {
    throw new Error('offline');
  }) as unknown as typeof fetch;
  assert.deepEqual(await listModels(claudeConn, { fetch: boom }), ['claude-opus-5']);
  const azure: AiConnection = { id: 'a', label: 'Az', kind: 'azure', apiKey: 'k', model: 'my-deploy', endpoint: 'https://x.openai.azure.com' };
  assert.deepEqual(await listModels(azure, { fetch: reply({ data: [{ id: 'other' }] }) }), ['my-deploy']);
});

test('listModels: ChatGPT プランはプランの一覧を使う', async () => {
  const plan: AiConnection = { id: 'p', label: 'ChatGPT', kind: 'chatgpt', apiKey: '', model: 'gpt-5.6', credential: 'cred' };
  assert.deepEqual(await listModels(plan, { planModels: async () => [{ slug: 'gpt-5.6-mini' }, { slug: 'gpt-5.6' }] }), ['gpt-5.6', 'gpt-5.6-mini']);
});

test('chatModelsFromOpenAi: 会話に使えないモデルを外す', () => {
  assert.deepEqual(chatModelsFromOpenAi(['gpt-5.6', 'gpt-4o-audio-preview', 'text-embedding-3-large', 'dall-e-3', 'o4-mini', 'gpt-image-1', 'tts-1']), ['o4-mini', 'gpt-5.6']);
});
