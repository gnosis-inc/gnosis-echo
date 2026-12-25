import { useEffect, useState } from 'react';
import type { AiConnectionView, AiKind } from '@gnosis-echo/ai';
import type { UsageSummary, UsageTotals } from '../../main/ai/ai-usage';
import { t } from './lib/i18n';
import { AiLogo } from './AiLogo';
import { openSettings } from './lib/open-settings.js';

/**
 * 設定 → 接続。Claude API / OpenAI API / Azure OpenAI / OpenAI 互換 API / Amazon Bedrock / Vertex AI / ChatGPT プランの接続をいくつでも登録し、1 つを既定にする。
 * 一覧の並びが使う順番（既定がいちばん上、残りは ↑↓ で並べ替える）。上限に達したら次の接続へ切り替える（#1499、人が入れたときだけ。既定は off）。
 * 種類はロゴつきのカードから選ぶ（#1215）。API キーで使うものは「〜 API」と呼び、ChatGPT プランと見分ける。
 * キーの値は main から返ってこない（hasKey だけ）。編集でキーを空のままにすると今のキーを使う。
 * ChatGPT プランはキーの代わりに既定のブラウザでログインし（main の chatgpt-plan）、モデルはそのアカウントの一覧から選ぶ。
 * echo の AI（#1397）は、使えるワークスペースで main が自動で足す。ここからは足せず消せない。直せるのは名前とモデル（サーバーの一覧から）だけ。
 */

const KINDS: Array<{ kind: AiKind; label: string; model: string; modelLabel: string }> = [
  { kind: 'anthropic', label: 'Claude API', model: 'claude-opus-5-5', modelLabel: t('モデル') },
  { kind: 'openai', label: 'OpenAI API', model: '', modelLabel: t('モデル') },
  { kind: 'azure', label: 'Azure OpenAI', model: '', modelLabel: t('デプロイ名') },
  { kind: 'compatible', label: t('OpenAI 互換 API'), model: '', modelLabel: t('モデル') },
  { kind: 'bedrock', label: 'Amazon Bedrock', model: 'jp.anthropic.claude-opus-5-5', modelLabel: t('モデル ID') },
  { kind: 'vertex', label: 'Vertex AI', model: 'claude-opus-5-5', modelLabel: t('モデル') },
  { kind: 'chatgpt', label: t('ChatGPT プラン'), model: '', modelLabel: t('モデル') },
];
/** echo の AI は追加の種類には出さない（main が作る） */
const ECHO_INFO = { kind: 'echo' as AiKind, label: t('echo の AI'), model: '', modelLabel: t('モデル') };
const kindInfo = (k: AiKind) => (k === 'echo' ? ECHO_INFO : (KINDS.find((x) => x.kind === k) ?? KINDS[0]!));

/**
 * 送り先の欄（種類ごと）。Bedrock はリージョン、Vertex AI は プロジェクト/リージョン で入れる（main が URL にして保存する）。
 * 一覧と編集では、保存した URL をこの短い形に戻して見せる
 */
const ENDPOINTS: Partial<Record<AiKind, { label: string; placeholder: string }>> = {
  azure: { label: t('エンドポイント'), placeholder: 'https://xxx.openai.azure.com' },
  compatible: { label: t('エンドポイント'), placeholder: 'https://api.sarashina.ai/v1' },
  bedrock: { label: t('リージョン'), placeholder: 'ap-northeast-1' },
  vertex: { label: t('プロジェクト ID / リージョン'), placeholder: 'my-project/global' },
};
const shortEndpoint = (kind: AiKind, url: string) => {
  const m = kind === 'bedrock' ? /^https:\/\/bedrock-runtime\.([^.]+)\./.exec(url) : kind === 'vertex' ? /\/projects\/([^/]+)\/locations\/([^/]+)/.exec(url) : null;
  return m ? m.slice(1).join('/') : url;
};

type ModelOption = { id: string; name: string };
/** credential 〜 planAllowed は ChatGPT プランだけ（ログインの結果）。models は選べるモデル（Claude はキーで読む、modelsKey はそのときのキー） */
type Draft = {
  id?: string;
  kind: AiKind;
  label: string;
  apiKey: string;
  model: string;
  endpoint: string;
  credential?: string;
  email?: string;
  planAllowed?: boolean;
  models?: ModelOption[];
  modelsKey?: string;
};

/** 一覧から選ぶ既定: いちばん新しい Opus（一覧は新しいものが先） */
const preferredModel = (models: ModelOption[]) => (models.find((m) => m.id.includes('opus')) ?? models[0])?.id;
const fromPlan = (models: Array<{ slug: string; name: string }>): ModelOption[] => models.map((m) => ({ id: m.slug, name: m.name }));
const emptyDraft = (kind: AiKind = 'anthropic'): Draft => ({ kind, label: '', apiKey: '', model: kindInfo(kind).model, endpoint: '' });

/** 利用状況の画面がある種類（main の USAGE_PAGES と揃える） */
const HAS_USAGE_PAGE: AiKind[] = ['anthropic', 'openai', 'chatgpt'];

/** 1234 → 1.2k、1234567 → 1.2M */
const tokens = (n: number) => {
  const one = (v: number) => v.toFixed(1).replace(/\.0$/, '');
  return n >= 1e6 ? `${one(n / 1e6)}M` : n >= 1e3 ? `${one(n / 1e3)}k` : String(n);
};
const sum = (u: UsageTotals) => u.input + u.output;
const detail = (u: UsageTotals) =>
  t('{calls} 回・入力 {input}（うちキャッシュ {cache}）・出力 {output}', { calls: u.calls, input: tokens(u.input), cache: tokens(u.cacheRead), output: tokens(u.output) });

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

export function AiConnections({ flash, onSaved, startAdding = false }: { flash: (id: string, base: string) => Record<string, string>; onSaved?: (id: string) => void; startAdding?: boolean }) {
  const [list, setList] = useState<AiConnectionView[]>([]);
  const [draft, setDraft] = useState<Draft | null>(() => startAdding ? emptyDraft() : null);
  const [busy, setBusy] = useState<string | null>(null);
  /** 行ごと・下書きの「試す」の結果（キー: 接続 id か 'draft'） */
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const [usage, setUsage] = useState<Record<string, UsageSummary>>({});
  const [fallback, setFallback] = useState<boolean | null>(null);
  useEffect(() => {
    void window.echo.aiConnections().then(setList);
    void window.echo.aiFallback().then(setFallback);
    void window.echo.aiUsage().then(setUsage);
    // 別の端末から届いたら出し直す
    return window.echo.onAiConnectionsChanged(() => {
      void window.echo.aiConnections().then(setList);
      void window.echo.aiFallback().then(setFallback);
    });
  }, []);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      setResults((r) => ({ ...r, [key]: { ok: false, text: message(e) } }));
    } finally {
      setBusy(null);
    }
  };

  const test = (key: string, d: Partial<Draft> & { id?: string }) =>
    run(key, async () => {
      setResults((r) => ({ ...r, [key]: { ok: true, text: t('試しています…') } }));
      await window.echo.testAiConnection(d);
      setResults((r) => ({ ...r, [key]: { ok: true, text: t('つながりました（キー・モデル名・構造化出力とも通りました）') } }));
    });

  const save = () =>
    draft &&
    run('draft', async () => {
      const next = await window.echo.saveAiConnection(draft);
      const saved = next.find((c) => draft.id ? c.id === draft.id : !list.some((old) => old.id === c.id));
      setList(next);
      setDraft(null);
      setResults((r) => ({ ...r, draft: { ok: true, text: '' } }));
      if (saved) onSaved?.(saved.id);
    });

  /** 下書きをやめる。この下書きでログインしたもの（まだどの接続も使っていない）は取り消す */
  const close = () => {
    const saved = draft?.id ? list.find((c) => c.id === draft.id)?.credential : undefined;
    if (draft?.credential && draft.credential !== saved) void window.echo.chatgptDiscard(draft.credential);
    if (busy === 'signin') void window.echo.chatgptCancel();
    setDraft(null);
  };

  const signIn = (d: Draft) =>
    run('signin', async () => {
      setResults((r) => ({ ...r, draft: { ok: true, text: t('ブラウザで ChatGPT にログインしてください…') } }));
      const saved = d.id ? list.find((c) => c.id === d.id)?.credential : undefined;
      // 許可を断ったあとは同じログイン情報で改めて許可を求める
      const again = d.credential && d.planAllowed === false;
      const r = await window.echo.chatgptSignIn({ credential: d.credential ?? saved, consent: Boolean(again) });
      const models = fromPlan(r.models);
      const model = models.some((m) => m.id === d.model) ? d.model : (models[0]?.id ?? d.model);
      setDraft((cur) => (cur ? { ...cur, credential: r.credential, email: r.email, planAllowed: r.planAllowed, models, model } : cur));
      setResults((res) => ({
        ...res,
        draft: r.planAllowed
          ? { ok: true, text: t('ChatGPT プランを使います。使った量は ChatGPT の設定で確かめられます') }
          : { ok: false, text: t('ChatGPT プランの利用が許可されませんでした。もう一度押して許可してください') },
      }));
    });

  /** ChatGPT プランの接続を編集するとき、そのアカウントのモデルの一覧を読む */
  useEffect(() => {
    if (draft?.kind !== 'chatgpt' || draft.models || !draft.credential) return;
    const credential = draft.credential;
    void window.echo
      .chatgptModels(credential)
      .then((models) => setDraft((cur) => (cur && cur.credential === credential ? { ...cur, models: fromPlan(models) } : cur)))
      .catch((e) => {
        setDraft((cur) => (cur && cur.credential === credential ? { ...cur, models: [] } : cur));
        setResults((r) => ({ ...r, draft: { ok: false, text: message(e) } }));
      });
  }, [draft?.kind, draft?.credential, draft?.models]);

  const editing = draft?.id ? list.find((c) => c.id === draft.id) : undefined;
  const info = draft ? kindInfo(draft.kind) : null;

  /** Claude API は、入れたキー（編集なら今のキー）で使えるモデルを読んで選べるようにする。キーを打ち終えるのを少し待つ */
  const claudeKey = draft?.kind === 'anthropic' ? draft.apiKey.trim() : null;
  const claudeId = draft?.id;
  const claudeHasKey = Boolean(editing?.hasKey);
  useEffect(() => {
    if (claudeKey === null) return;
    if (claudeKey ? claudeKey.length < 20 : !claudeHasKey) return;
    if (draft?.models && draft.modelsKey === claudeKey) return;
    const timer = setTimeout(() => {
      void window.echo
        .claudeModels({ id: claudeId, apiKey: claudeKey })
        .then(({ models, error }) => {
          setDraft((cur) => {
            if (!cur || cur.kind !== 'anthropic' || cur.apiKey.trim() !== claudeKey) return cur;
            // 編集では今のモデルが一覧にあればそのまま。新しい接続と、一覧に無いモデルは一番新しい Opus に
            const keep = cur.id && models.some((m) => m.id === cur.model);
            return { ...cur, models, modelsKey: claudeKey, model: keep ? cur.model : (preferredModel(models) ?? cur.model) };
          });
          setResults((r) => ({ ...r, draft: error ? { ok: false, text: t('モデルの一覧を読めませんでした: {error}', { error }) } : { ok: true, text: '' } }));
        })
        .catch((e) => setResults((r) => ({ ...r, draft: { ok: false, text: message(e) } })));
    }, 500);
    return () => clearTimeout(timer);
  }, [claudeKey, claudeId, claudeHasKey, draft?.models, draft?.modelsKey]);

  return (
    <section>
      <h3 className="set-h">{t('AI の接続')}</h3>
      <p className="s-hint">
        {t(
          'AI を使うと、指示、検証対象の画面・スクリーンショット、テスト、添付・参照資料の内容が、この PC から選んだ接続先へ送られます。echo の AI では echo のサーバーと提供元（Google Cloud）を通り、それ以外では gnosis のサーバーは経由しません。検証の許可とは別に、個人情報や秘密情報をその接続先へ送る権限があるか確認してください。接続先の保存期間・学習利用・国外での取り扱いと、所属組織の規則を確認し、必要な情報だけを送ってください。',
        )}
      </p>
      <ul {...flash('ai.connections', 'set-list ai-conn-list')}>
        {list.length === 0 && <li className="s-hint">{t('接続がありません')}</li>}
        {list.map((c, i) => (
          <li key={c.id} className="ai-conn">
            <div className="set-row">
              <AiLogo kind={c.kind} size={18} />
              <span className="set-name ai-conn-name">{c.label}</span>
              {c.isDefault ? <span className="pill passed">{t('既定')}</span> : null}
              <span className="set-v ai-conn-meta">
                {[c.label === kindInfo(c.kind).label ? '' : kindInfo(c.kind).label, c.models?.find((m) => m.id === c.model)?.label ?? c.model].filter(Boolean).join(' · ')}
                {c.endpoint ? ` · ${shortEndpoint(c.kind, c.endpoint)}` : ''}
                {c.account ? ` · ${c.account}` : ''}
                {c.hasKey ? '' : ` · ${t('キー未登録')}`}
              </span>
              <span className="ai-conn-actions">
                {c.kind === 'echo' && (
                  <button className="link" onClick={() => openSettings('plan', 'plan.credits', c.workspace)}>
                    {t('クレジット')}
                  </button>
                )}
                {HAS_USAGE_PAGE.includes(c.kind) && (
                  <button className="link" onClick={() => void window.echo.openAiUsage(c.id)}>
                    {t('利用状況')}
                  </button>
                )}
                {!c.isDefault && (
                  <button onClick={() => void run(c.id, async () => setList(await window.echo.setDefaultAiConnection(c.id)))}>{t('既定にする')}</button>
                )}
                {list.length > 2 && !c.isDefault && (
                  <>
                    <button aria-label={t('上へ')} title={t('上へ')} disabled={i <= 1} onClick={() => void run(c.id, async () => setList(await window.echo.moveAiConnection(c.id, -1)))}>
                      ↑
                    </button>
                    <button aria-label={t('下へ')} title={t('下へ')} disabled={i >= list.length - 1} onClick={() => void run(c.id, async () => setList(await window.echo.moveAiConnection(c.id, 1)))}>
                      ↓
                    </button>
                  </>
                )}
                <button disabled={busy === c.id} onClick={() => void test(c.id, { id: c.id })}>
                  {busy === c.id ? t('試しています…') : t('試す')}
                </button>
                <button
                  onClick={() => {
                    setDraft({
                      id: c.id,
                      kind: c.kind,
                      label: c.label,
                      apiKey: '',
                      model: c.model,
                      endpoint: shortEndpoint(c.kind, c.endpoint ?? ''),
                      credential: c.credential,
                      email: c.account,
                      ...(c.kind === 'echo' ? { models: (c.models ?? []).map((m) => ({ id: m.id, name: m.label })) } : {}),
                    });
                    setResults((r) => ({ ...r, draft: { ok: true, text: '' } }));
                  }}
                >
                  {t('編集')}
                </button>
                {c.kind !== 'echo' && (
                <button
                  className={confirmDelete === c.id ? 'danger' : ''}
                  onClick={() => {
                    if (confirmDelete !== c.id) return setConfirmDelete(c.id);
                    setConfirmDelete(null);
                    void run(c.id, async () => {
                      setList(await window.echo.deleteAiConnection(c.id));
                      if (draft?.id === c.id) setDraft(null);
                    });
                  }}
                  onBlur={() => setConfirmDelete((x) => (x === c.id ? null : x))}
                >
                  {confirmDelete === c.id ? t('もう一度押すと削除') : t('削除')}
                </button>
                )}
              </span>
            </div>
            {usage[c.id] && (
              <div className="ai-conn-usage">
                {(
                  [
                    [t('今日'), usage[c.id]!.today],
                    [t('7 日'), usage[c.id]!.week],
                    [t('今月'), usage[c.id]!.month],
                  ] as const
                ).map(([k, u]) => (
                  <span key={k} title={detail(u)}>
                    {k} <b>{tokens(sum(u))}</b>
                  </span>
                ))}
                <span>{t('トークン')}</span>
              </div>
            )}
            {c.blocked === 'no_credits' && (
              <div className="conn-result ng">
                {t('ワークスペースのクレジットが足りません')}{' '}
                <button className="link" onClick={() => openSettings('plan', 'plan.credits', c.workspace)}>
                  {t('クレジットを買う')}
                </button>
              </div>
            )}
            {results[c.id]?.text && <div className={`conn-result ${results[c.id]!.ok ? '' : 'ng'}`}>{results[c.id]!.text}</div>}
          </li>
        ))}
      </ul>
      {list.length > 1 && fallback !== null && (
        <label {...flash('ai.fallback', 'privacy-toggle ai-conn-fallback')}>
          <input type="checkbox" checked={fallback} onChange={(e) => void window.echo.setAiFallback(e.target.checked).then(setFallback)} />
          {t('上限に達したら次の接続に切り替える')}
        </label>
      )}

      {!draft && (
        <button className="ai-conn-add" onClick={() => setDraft(emptyDraft(list.length === 0 ? 'anthropic' : 'openai'))}>
          {t('＋ 接続を追加')}
        </button>
      )}

      {draft && info && (
        <div className="ai-conn-form">
          <h4 className="ai-conn-form-h">{editing ? t('「{label}」を編集', { label: editing.label }) : t('接続を追加')}</h4>
          <div className="set-rows">
            <div className="set-row ai-kind-row">
              <span className="set-k">{t('種類')}</span>
              <div className="ai-kinds" role="radiogroup" aria-label={t('種類')}>
                {(draft.kind === 'echo' ? [ECHO_INFO] : KINDS.filter((k) => !editing || k.kind === draft.kind)).map((k) => (
                  <label key={k.kind} className={`ai-kind${draft.kind === k.kind ? ' on' : ''}`}>
                    <input
                      type="radio"
                      name="ai-kind"
                      value={k.kind}
                      checked={draft.kind === k.kind}
                      onChange={() => setDraft({ ...draft, kind: k.kind, model: k.model, endpoint: '', models: undefined, modelsKey: undefined })}
                    />
                    <AiLogo kind={k.kind} />
                    <span>{k.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <label className="set-row">
              <span className="set-k">{t('名前')}</span>
              <input
                className="set-input"
                value={draft.label}
                placeholder={info.kind === 'azure' ? t('例: 社内 Azure') : info.label}
                onChange={(e) => setDraft({ ...draft, label: e.target.value })}
              />
            </label>
            {ENDPOINTS[draft.kind] && (
              <label className="set-row">
                <span className="set-k">{ENDPOINTS[draft.kind]!.label}</span>
                <input
                  className="set-input"
                  value={draft.endpoint}
                  placeholder={ENDPOINTS[draft.kind]!.placeholder}
                  spellCheck={false}
                  onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
                />
              </label>
            )}
            {draft.kind === 'chatgpt' && (
              <div className="set-row">
                <span className="set-k">{t('アカウント')}</span>
                {draft.email && <span className="set-v">{draft.email}</span>}
                <button className={draft.credential ? '' : 'chatgpt-continue'} disabled={busy === 'signin'} onClick={() => void signIn(draft)}>
                  {busy === 'signin' ? t('ログインを待っています…') : draft.credential ? t('ログインし直す') : t('ChatGPT で続ける')}
                </button>
                {busy === 'signin' && (
                  <button className="link" onClick={() => void window.echo.chatgptCancel()}>
                    {t('やめる')}
                  </button>
                )}
              </div>
            )}
            {(draft.kind === 'chatgpt' || draft.kind === 'anthropic' || draft.kind === 'echo') && draft.models && draft.models.length > 0 ? (
              <label className="set-row">
                <span className="set-k">{info.modelLabel}</span>
                <select value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })}>
                  {!draft.models.some((m) => m.id === draft.model) && <option value={draft.model}>{draft.model}</option>}
                  {draft.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : draft.kind === 'chatgpt' && !draft.credential ? null : (
            <label className="set-row">
              <span className="set-k">{info.modelLabel}</span>
              <input
                className="set-input"
                value={draft.model}
                placeholder={draft.kind === 'azure' ? t('Azure で作ったデプロイの名前') : draft.kind === 'openai' ? t('例: {model}', { model: 'gpt-5.6' }) : draft.kind === 'compatible' ? t('例: {model}', { model: 'sarashina3-mini' }) : draft.kind === 'bedrock' ? 'jp.anthropic.claude-opus-5-5' : draft.kind === 'chatgpt' ? '' : 'claude-opus-5-5'}
                spellCheck={false}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              />
            </label>
            )}
            {draft.kind !== 'chatgpt' && draft.kind !== 'echo' && (
            <label className="set-row">
              <span className="set-k">{draft.kind === 'vertex' ? t('認証の JSON') : t('API キー')}</span>
              <input
                className="set-input"
                type="password"
                autoComplete="new-password"
                value={draft.apiKey}
                placeholder={editing?.hasKey ? t('変えないなら空のまま') : draft.kind === 'anthropic' ? 'sk-ant-…' : draft.kind === 'openai' ? 'sk-…' : draft.kind === 'azure' ? t('Azure のキー') : draft.kind === 'bedrock' ? t('Bedrock の API キーか、ロールの設定の JSON') : draft.kind === 'vertex' ? t('サービスアカウントのキーなどの中身を貼る') : t('API キー')}
                spellCheck={false}
                onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
              />
            </label>
            )}
          </div>
          <div className="ai-conn-form-actions">
            <button disabled={busy === 'draft' || (draft.kind === 'chatgpt' && !draft.credential)} onClick={() => void test('draft', draft)}>
              {busy === 'draft' ? t('試しています…') : t('試す')}
            </button>
            <button className="primary" disabled={busy === 'draft' || (draft.kind === 'chatgpt' && !draft.credential)} onClick={() => void save()}>
              {t('保存')}
            </button>
            <button className="link" onClick={close}>
              {t('やめる')}
            </button>
          </div>
          {results.draft?.text && <div className={`conn-result ${results.draft.ok ? '' : 'ng'}`}>{results.draft.text}</div>}
        </div>
      )}
    </section>
  );
}
