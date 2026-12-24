import { useEffect, useState } from 'react';
import type { PromptLayer, PromptMode } from '@gnosis-echo/ai';
import type { PromptsListView } from '../../preload/index';
import { t } from './lib/i18n';

/**
 * 設定 → プロンプト。左にプロンプトの一覧、右に選んだプロンプトの「重なり」（上書き 4 段）と、
 * 選んだモデルに実際に渡る文。上書きは個人（この PC）とプロジェクト（prompts/、git で共有）に、
 * 全モデル・そのモデルだけの 2 通りで置ける。プロジェクトの上書きは、この PC で「使う」にしたときだけ当たる。
 */

type Slot = { layer: PromptLayer; all: boolean };
type Edit = Slot & { mode: PromptMode; text: string };

/** 弱い順（当てる順）。表もこの順に上から並べる */
const SLOTS: Slot[] = [
  { layer: 'project', all: true },
  { layer: 'project', all: false },
  { layer: 'personal', all: true },
  { layer: 'personal', all: false },
];

const LAYER_LABEL: Record<PromptLayer, string> = { personal: t('個人'), project: t('テスト先') };
const MODE_LABEL: Record<PromptMode, string> = { append: t('追記'), replace: t('置き換え') };

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

/** 渡る文を読みやすく: 「# 」は見出し、「- 」は箇条書き、空行は段落の区切り */
function PromptDoc({ text }: { text: string }) {
  return (
    <div className="prompt-doc">
      {text.split('\n').map((line, i) =>
        line.startsWith('# ') ? (
          <h5 key={i}>{line.slice(2)}</h5>
        ) : line.startsWith('- ') ? (
          <div key={i} className="prompt-doc-li">
            {line.slice(2)}
          </div>
        ) : line.trim() === '' ? (
          <div key={i} className="prompt-doc-gap" />
        ) : (
          <p key={i}>{line}</p>
        ),
      )}
    </div>
  );
}

export function PromptsPanel({ flash }: { flash: (id: string, base: string) => Record<string, string> }) {
  const [view, setView] = useState<PromptsListView | null>(null);
  const [selected, setSelected] = useState<string>('chat');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.echo.prompts().then(setView);
  }, []);

  if (!view) return null;
  const model = view.model;
  const prompt = view.prompts.find((p) => p.id === selected) ?? view.prompts[0];
  if (!prompt) return null;

  const run = async (fn: () => Promise<PromptsListView>) => {
    setBusy(true);
    try {
      setView(await fn());
      setError(null);
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const overrideAt = (s: Slot) => prompt.overrides.find((o) => o.layer === s.layer && o.model === (s.all ? null : model));
  const usable = (s: Slot) => (s.layer === 'personal' || (view.project.open && view.project.trusted)) && (s.all || Boolean(model));
  const target = (s: Slot) => ({ layer: s.layer, id: prompt.id, model: s.all ? null : model });
  const same = (a: Slot | null, b: Slot) => Boolean(a && a.layer === b.layer && a.all === b.all);
  const models = model && !view.models.includes(model) ? [model, ...view.models] : view.models;

  return (
    <section className="prompts">
      <div className="prompts-head">
        <h3 className="set-h">{t('プロンプト')}</h3>
        <label {...flash('prompts.model', 'prompts-head-item')}>
          <span className="set-k">{t('モデル')}</span>
          <select
            value={model}
            onChange={(e) => {
              setEdit(null);
              void run(() => window.echo.prompts(e.target.value));
            }}
          >
            {models.length === 0 && <option value="">{t('接続がありません')}</option>}
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        {view.project.open && (
          <div {...flash('prompts.project', 'prompts-head-item')}>
            <span className="set-k">{t('プロジェクトの上書き')}</span>
            <span>{t('{n} 件', { n: view.project.overrides })}</span>
            <button disabled={busy} className={view.project.trusted ? 'on' : ''} onClick={() => void run(() => window.echo.trustProjectPrompts(!view.project.trusted, model))}>
              {view.project.trusted ? t('使っています') : t('使う')}
            </button>
          </div>
        )}
      </div>
      {error && <div className="conn-result ng">{error}</div>}

      <div className="prompts-split">
        <ul {...flash('prompts.list', 'prompts-nav')}>
          {view.prompts.map((p) => (
            <li key={p.id}>
              <button
                className={p.id === prompt.id ? 'on' : ''}
                onClick={() => {
                  setSelected(p.id);
                  setEdit(null);
                }}
              >
                <span className="prompts-nav-name">{p.label}</span>
                <span className="prompts-nav-sub">{p.applied.length === 0 ? t('組み込み') : t('上書き {n}', { n: p.applied.length })}</span>
              </button>
            </li>
          ))}
        </ul>

        <div className="prompts-detail">
          <table className="prompt-layers">
            <tbody>
              <tr className="prompt-layer base">
                <td>{t('組み込み')}</td>
                <td />
                <td />
                <td />
              </tr>
              {SLOTS.map((s) => {
                const o = overrideAt(s);
                const ok = usable(s);
                const key = `${s.layer}-${s.all}`;
                const editing = same(edit, s);
                return (
                  <tr key={key} className={`prompt-layer ${o ? 'has' : ''} ${editing ? 'editing' : ''}`}>
                    <td>{LAYER_LABEL[s.layer]}</td>
                    <td className="mono">{s.all ? t('全モデル') : model || '—'}</td>
                    <td>{o ? <span className={`pill ${o && ok ? 'passed' : ''}`}>{MODE_LABEL[o.mode]}</span> : <span className="prompt-none">{t('なし')}</span>}</td>
                    <td className="prompt-layer-act">
                      {s.layer === 'project' && !view.project.open ? null : (
                        <button
                          disabled={!s.all && !model}
                          onClick={() => setEdit(editing ? null : { ...s, mode: o?.mode ?? 'append', text: o?.text ?? '' })}
                        >
                          {editing ? t('やめる') : o ? t('編集') : t('追加')}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {edit && (
            <div className="prompt-edit">
              <div className="prompt-edit-head">
                <span>
                  {LAYER_LABEL[edit.layer]} · {edit.all ? t('全モデル') : model}
                </span>
                <span className="seg">
                  {(['append', 'replace'] as const).map((m) => (
                    <button key={m} className={edit.mode === m ? 'on' : ''} onClick={() => setEdit({ ...edit, mode: m })}>
                      {MODE_LABEL[m]}
                    </button>
                  ))}
                </span>
                {edit.mode === 'replace' && !edit.text.trim() && <button onClick={() => setEdit({ ...edit, text: prompt.base })}>{t('組み込みの文を写す')}</button>}
              </div>
              <textarea
                className="prompt-input"
                value={edit.text}
                rows={edit.mode === 'replace' ? 18 : 6}
                spellCheck={false}
                autoFocus
                onChange={(e) => setEdit({ ...edit, text: e.target.value })}
              />
              <div className="prompt-edit-actions">
                <button
                  className="primary"
                  disabled={busy || !edit.text.trim()}
                  onClick={() => void run(() => window.echo.savePrompt({ ...target(edit), mode: edit.mode, text: edit.text }, model)).then((ok) => ok && setEdit(null))}
                >
                  {t('保存')}
                </button>
                {overrideAt(edit) && (
                  <button disabled={busy} onClick={() => void run(() => window.echo.deletePrompt(target(edit), model)).then((ok) => ok && setEdit(null))}>
                    {t('削除')}
                  </button>
                )}
              </div>
            </div>
          )}

          <h4 className="prompt-doc-h">{model ? t('{model} に渡る文', { model }) : t('渡る文')}</h4>
          <PromptDoc text={prompt.text} />
        </div>
      </div>
    </section>
  );
}
