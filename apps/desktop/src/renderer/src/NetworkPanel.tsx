import { useEffect, useMemo, useState } from 'react';
import {
  NET_ACTION_LABELS,
  NET_ERROR_REASONS,
  describeAction,
  describeRule,
  isNetApi,
  isNetFailed,
  isSecretHeader,
  newRuleId,
  suggestPattern,
  type NetAction,
  type NetDetail,
  type NetEntry,
  type NetErrorReason,
  type NetRule,
} from '@gnosis-echo/core/net-rules';
import { t } from './lib/i18n.js';

/**
 * 右タブ「通信」: 見えているセッションの通信を 1 行 1 要求で見る・開いて中身を見る・その要求に細工を当てる。
 * 細工（失敗させる・つながらない・遅らせる・止めておく・差し替える）はプロジェクトの全セッションに効く。
 * ヘッダーの資格情報は押すまで伏せる（「データ」タブの値と同じ）。
 */
type Scope = 'all' | 'api' | 'doc' | 'failed';

const SCOPES: ReadonlyArray<[Scope, string]> = [
  ['all', t('すべて')],
  ['api', 'API'],
  ['doc', t('文書')],
  ['failed', t('失敗')],
];

const METHODS = ['*', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;


/** 対象と同じ origin ならパスだけ */
const shortUrl = (url: string, base: string): string => {
  try {
    const u = new URL(url);
    const b = base ? new URL(base) : null;
    return b && u.origin === b.origin ? `${u.pathname}${u.search}` : `${u.host}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
};

const clock = (t: string) => {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** 状態の色分け（2xx / 3xx / 4xx・5xx・つながらない / 止め中 / まだ） */
const statusClass = (e: NetEntry): string =>
  e.held ? 'held' : e.tracker ? 'wait' : e.error ? 'bad' : e.status === undefined ? 'wait' : e.status >= 400 ? 'bad' : e.status >= 300 ? 'redir' : 'good';

/** パスと問い合わせを分けて見せる（問い合わせは薄く） */
function UrlText({ url, base }: { url: string; base: string }) {
  const text = shortUrl(url, base);
  const q = text.indexOf('?');
  return q < 0 ? (
    <>{text}</>
  ) : (
    <>
      {text.slice(0, q)}
      <span className="net-q">{text.slice(q)}</span>
    </>
  );
}

const statusText = (e: NetEntry) => (e.held ? t('止め中') : e.tracker ? t('止めた') : e.error ? t('失敗') : e.status !== undefined ? String(e.status) : '…');

const prettyBody = (body: string): string => {
  const t = body.trim();
  if (!/^[[{]/.test(t)) return body;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return body;
  }
};

/** 細工の書きかけ（入力欄はすべて文字で持つ） */
type Draft = {
  id: string | null;
  method: string;
  pattern: string;
  kind: NetAction['kind'];
  status: string;
  body: string;
  contentType: string;
  reason: NetErrorReason;
  seconds: string;
  once: boolean;
  times: string;
};

const draftFor = (entry: NetEntry | null, detail: NetDetail | null): Draft => ({
  id: null,
  method: entry && entry.method && METHODS.includes(entry.method as (typeof METHODS)[number]) ? entry.method : '*',
  pattern: entry ? suggestPattern(entry.url) : '*',
  kind: 'fail',
  status: '500',
  body: detail?.responseBody ?? '',
  contentType: detail?.entry.mimeType || 'application/json',
  reason: 'ConnectionReset',
  seconds: '5',
  once: false,
  times: '1',
});

const draftOf = (r: NetRule): Draft => {
  const a = r.action;
  return {
    id: r.id,
    method: r.method,
    pattern: r.pattern,
    kind: a.kind,
    status: a.kind === 'fail' || a.kind === 'replace' ? String(a.status) : '500',
    body: a.kind === 'fail' ? (a.body ?? '') : a.kind === 'replace' ? a.body : '',
    contentType: a.kind === 'replace' ? a.contentType : 'application/json',
    reason: a.kind === 'error' ? a.reason : 'ConnectionReset',
    seconds: a.kind === 'delay' ? String(a.ms / 1000) : '5',
    once: r.times !== undefined,
    times: r.times !== undefined ? String(Math.max(1, r.times)) : '1',
  };
};

const actionOf = (d: Draft): NetAction => {
  const status = Number(d.status) || 500;
  switch (d.kind) {
    case 'fail':
      return { kind: 'fail', status, ...(d.body ? { body: d.body } : {}) };
    case 'error':
      return { kind: 'error', reason: d.reason };
    case 'delay':
      return { kind: 'delay', ms: Math.round((Number(d.seconds) || 0) * 1000) };
    case 'hold':
      return { kind: 'hold' };
    case 'replace':
      return { kind: 'replace', status: Number(d.status) || 200, body: d.body, contentType: d.contentType || 'application/json' };
  }
};

function RuleForm({ draft, setDraft, onSave, onCancel }: { draft: Draft; setDraft: (d: Draft) => void; onSave: () => void; onCancel: () => void }) {
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  return (
    <div className="net-form">
      <div className="net-form-row">
        <select aria-label={t('メソッド')} value={draft.method} onChange={(e) => set({ method: e.target.value })}>
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {m === '*' ? t('すべて') : m}
            </option>
          ))}
        </select>
        <input type="text" aria-label={t('URL のパターン')} className="net-mono" value={draft.pattern} onChange={(e) => set({ pattern: e.target.value })} />
      </div>
      <div className="net-kinds" role="radiogroup" aria-label={t('すること')}>
        {(Object.keys(NET_ACTION_LABELS) as Array<NetAction['kind']>).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={draft.kind === k} className={draft.kind === k ? 'on' : ''} onClick={() => set({ kind: k, status: k === 'replace' ? (draft.kind === 'fail' ? '200' : draft.status) : k === 'fail' && draft.kind === 'replace' ? '500' : draft.status })}>
            {NET_ACTION_LABELS[k]}
          </button>
        ))}
      </div>
      {(draft.kind === 'fail' || draft.kind === 'replace') && (
        <div className="net-form-row">
          <label>
            {t('状態')}
            <input type="number" aria-label={t('状態コード')} className="net-num" min={100} max={599} value={draft.status} onChange={(e) => set({ status: e.target.value })} />
          </label>
          {draft.kind === 'replace' && (
            <label className="grow">
              {t('種類')}
              <input type="text" aria-label="Content-Type" className="net-mono" value={draft.contentType} onChange={(e) => set({ contentType: e.target.value })} />
            </label>
          )}
        </div>
      )}
      {(draft.kind === 'fail' || draft.kind === 'replace') && (
        <textarea aria-label={t('本文')} className="net-mono net-body-input" rows={draft.kind === 'replace' ? 6 : 2} placeholder={t('本文')} value={draft.body} onChange={(e) => set({ body: e.target.value })} />
      )}
      {draft.kind === 'error' && (
        <div className="net-form-row">
          <select aria-label={t('理由')} value={draft.reason} onChange={(e) => set({ reason: e.target.value as NetErrorReason })}>
            {NET_ERROR_REASONS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {draft.kind === 'delay' && (
        <div className="net-form-row">
          <label>
            <input type="number" aria-label={t('秒')} className="net-num" min={0.1} step={0.5} value={draft.seconds} onChange={(e) => set({ seconds: e.target.value })} />{t('秒')}
          </label>
        </div>
      )}
      <div className="net-form-row">
        <label>
          <input type="radio" name="net-times" checked={!draft.once} onChange={() => set({ once: false })} />
          {t('ずっと')}
        </label>
        <label>
          <input type="radio" name="net-times" checked={draft.once} onChange={() => set({ once: true })} />
          {t('次の')}
          <input type="number" aria-label={t('回数')} className="net-num" min={1} value={draft.times} onChange={(e) => set({ times: e.target.value, once: true })} />{t('回')}
        </label>
        <span className="sp" />
        <button type="button" className="primary" disabled={!draft.pattern.trim()} onClick={onSave}>
          {draft.id ? t('保存') : t('当てる')}
        </button>
        <button type="button" onClick={onCancel}>
          {t('取消')}
        </button>
      </div>
    </div>
  );
}

function Headers({ list, reveal, setReveal, prefix }: { list: Array<{ name: string; value: string }>; reveal: Set<string>; setReveal: (s: Set<string>) => void; prefix: string }) {
  if (list.length === 0) return null;
  return (
    <table className="mp-dev net-headers">
      <tbody>
        {list.map((h, i) => {
          const key = `${prefix}:${i}`;
          const hide = isSecretHeader(h.name) && !reveal.has(key);
          return (
            <tr key={key}>
              <td className="k">{h.name}</td>
              <td className="v">
                {hide ? (
                  <button className="link" type="button" onClick={() => setReveal(new Set(reveal).add(key))}>
                    {t('●●●（{n} 文字）見る', { n: h.value.length })}
                  </button>
                ) : (
                  <code>{h.value}</code>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function NetworkPanel({
  baseUrl,
  list,
  detail,
  clear,
  release,
  rules,
  setRules,
  subscribe,
  setError,
}: {
  /** 対象の URL（同じ origin はパスだけ見せる） */
  baseUrl: string;
  list: () => Promise<NetEntry[]>;
  detail: (id: string) => Promise<NetDetail | null>;
  clear: () => Promise<unknown>;
  release: (id: string, how: 'continue' | 'fail') => Promise<unknown>;
  rules: NetRule[];
  setRules: (rules: NetRule[]) => Promise<unknown>;
  /** 通信の一覧が変わった知らせ（購読をやめる関数を返す） */
  subscribe: (fn: () => void) => () => void;
  setError: (message: string | null) => void;
}) {
  const [entries, setEntries] = useState<NetEntry[]>([]);
  const [scope, setScope] = useState<Scope>('all');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [opened, setOpened] = useState<NetDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [reveal, setReveal] = useState<Set<string>>(new Set());
  const [tick, setTick] = useState(0);

  useEffect(() => subscribe(() => setTick((t) => t + 1)), [subscribe]);
  useEffect(() => {
    let alive = true;
    list()
      .then((l) => alive && setEntries(l))
      .catch(() => alive && setEntries([]));
    return () => {
      alive = false;
    };
  }, [tick]);
  // 開いている行の中身（状態・時間が後から埋まるので、一覧が変わるたび読み直す）
  useEffect(() => {
    if (!openId) {
      setOpened(null);
      return;
    }
    let alive = true;
    detail(openId)
      .then((d) => alive && setOpened(d))
      .catch(() => alive && setOpened(null));
    return () => {
      alive = false;
    };
  }, [openId, openId ? entries.find((e) => e.id === openId)?.status : undefined, openId ? entries.find((e) => e.id === openId)?.ms : undefined]);

  const run = (p: Promise<unknown>) => p.catch((e) => setError(e instanceof Error ? e.message : String(e)));
  const ruleById = useMemo(() => new Map(rules.map((r) => [r.id, r])), [rules]);
  const held = entries.filter((e) => e.held);
  const q = query.trim().toLowerCase();
  const shown = entries
    .filter((e) => {
      if (e.nav) return scope === 'all' && !q;
      if (scope === 'api' && !isNetApi(e)) return false;
      if (scope === 'doc' && e.type !== 'Document') return false;
      if (scope === 'failed' && !isNetFailed(e)) return false;
      return !q || e.url.toLowerCase().includes(q);
    })
    .reverse();

  const saveDraft = (d: Draft) => {
    const rule: NetRule = {
      id: d.id ?? newRuleId(),
      enabled: true,
      method: d.method,
      pattern: d.pattern.trim(),
      action: actionOf(d),
      ...(d.once ? { times: Math.max(1, Math.round(Number(d.times) || 1)) } : {}),
      hits: d.id ? (ruleById.get(d.id)?.hits ?? 0) : 0,
    };
    const next = d.id ? rules.map((r) => (r.id === d.id ? rule : r)) : [rule, ...rules];
    void run(setRules(next));
    setDraft(null);
  };

  return (
    <div className="hist net">
      <div className="hist-sp">
        <div className="hist-sp-head">
          <span className="hist-sp-title">{t('細工')}{rules.length > 0 ? ` ${rules.length}` : ''}</span>
          <span className="sp" />
          {!draft && (
            <button type="button" onClick={() => { setOpenId(null); setDraft(draftFor(null, null)); }}>
              {t('足す')}
            </button>
          )}
        </div>
        {draft && !draft.id && openId === null && <RuleForm draft={draft} setDraft={setDraft} onSave={() => saveDraft(draft)} onCancel={() => setDraft(null)} />}
        {rules.map((r) =>
          draft?.id === r.id ? (
            <RuleForm key={r.id} draft={draft} setDraft={setDraft} onSave={() => saveDraft(draft)} onCancel={() => setDraft(null)} />
          ) : (
            <div key={r.id} className={`hist-sp-row net-rule k-${r.action.kind} ${r.enabled && r.times !== 0 ? '' : 'off'}`}>
              <input type="checkbox" aria-label={t('当てる')} checked={r.enabled && r.times !== 0} onChange={(e) => void run(setRules(rules.map((x) => (x.id === r.id ? { ...x, enabled: e.target.checked, ...(e.target.checked && x.times === 0 ? { times: 1 } : {}) } : x))))} />
              <button type="button" className="hist-text net-rule-text" onClick={() => setDraft(draftOf(r))}>
                <span className="hist-main net-mono">
                  {r.method !== '*' && <span className={`net-method m-${r.method.toLowerCase()}`}>{r.method}</span>}
                  {r.pattern}
                </span>
                <span className="hist-sub">
                  <span className={`net-act k-${r.action.kind}`}>{describeAction(r.action)}</span>
                  {r.times !== undefined ? ` ${t('残り {n} 回', { n: r.times })}` : ''}
                  {r.hits > 0 ? ` · ${t('{n} 回当てた', { n: r.hits })}` : ''}
                </span>
              </button>
              <button type="button" className="hist-sp-del" aria-label={t('消す')} onClick={() => void run(setRules(rules.filter((x) => x.id !== r.id)))}>
                <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
              </button>
            </div>
          ),
        )}
        {held.map((e) => (
          <div key={e.id} className="hist-sp-row net-held">
            <span className="hist-text">
              <span className="hist-main net-mono">
                <span className={`net-method m-${e.method.toLowerCase()}`}>{e.method}</span>
                <UrlText url={e.url} base={baseUrl} />
              </span>
              <span className="hist-sub">{t('止めている')}</span>
            </span>
            <button type="button" className="primary" onClick={() => void run(release(e.id, 'continue'))}>
              {t('通す')}
            </button>
            <button type="button" onClick={() => void run(release(e.id, 'fail'))}>
              {t('失敗させる')}
            </button>
          </div>
        ))}
      </div>
      <div className="rep-scope" role="tablist" aria-label={t('種類')}>
        {SCOPES.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={scope === id} className={scope === id ? 'on' : ''} onClick={() => setScope(id)}>
            {label}
            {id === 'failed' && entries.some(isNetFailed) ? ` ${entries.filter(isNetFailed).length}` : ''}
          </button>
        ))}
        <input className="net-query" type="search" aria-label={t('URL で絞る')} placeholder="URL" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="rep-body net-body">
        {shown.length === 0 && <div className="hist-empty">{t('ありません')}</div>}
        {shown.map((e) => {
          if (e.nav) {
            return (
              <div key={e.id} className="net-nav">
                <span className="net-mono net-nav-path">
                  <UrlText url={e.url} base={baseUrl} />
                </span>
                <span>{clock(e.t)}</span>
              </div>
            );
          }
          const rule = e.rule ? ruleById.get(e.rule) : undefined;
          const open = openId === e.id;
          return (
            <div key={e.id} className={`net-item ${open ? 'open' : ''}`}>
              <button type="button" className={`net-row ${isNetFailed(e) ? 'ng' : ''} ${e.held ? 'held' : ''} ${e.rule ? 'ruled' : ''} ${e.type === 'Document' ? 'doc' : ''}`} aria-expanded={open} onClick={() => { setOpenId(open ? null : e.id); setReveal(new Set()); if (draft && !draft.id) setDraft(null); }}>
                <span className={`net-status ${statusClass(e)}`}>{statusText(e)}</span>
                <span className={`net-method m-${e.method.toLowerCase()}`}>{e.method}</span>
                <span className="net-url net-mono">
                  <UrlText url={e.url} base={baseUrl} />
                </span>
                {e.rule && <span className={`net-act k-${rule?.action.kind ?? 'none'}`}>{rule ? describeAction(rule.action) : t('細工')}</span>}
                {e.tracker && <span className="net-act">{e.tracker}</span>}
                {e.marked && <span className="net-act">{t('GA に印')}</span>}
                <span className={`net-ms ${e.ms !== undefined && e.ms >= 1000 ? 'slow' : ''}`}>{e.ms !== undefined ? `${e.ms} ms` : ''}</span>
              </button>
              {open && (
                <div className="net-detail">
                  <div className="net-detail-head">
                    <code className="net-full">{e.url}</code>
                    <span className="sp" />
                    {!draft && (
                      <button type="button" onClick={() => setDraft(draftFor(e, opened))}>
                        {t('細工する')}
                      </button>
                    )}
                  </div>
                  {draft && !draft.id && <RuleForm draft={draft} setDraft={setDraft} onSave={() => saveDraft(draft)} onCancel={() => setDraft(null)} />}
                  <div className="net-meta">
                    {e.type} · {clock(e.t)}
                    {e.error ? ` · ${e.error}` : ''}
                    {e.size !== undefined ? ` · ${e.size >= 1024 ? `${Math.round(e.size / 1024)} KB` : `${e.size} B`}` : ''}
                    {rule ? ` · ${describeRule(rule)}` : ''}
                  </div>
                  {opened && opened.entry.id === e.id && (
                    <>
                      <div className="net-sec">{t('要求')}</div>
                      <Headers list={opened.requestHeaders} reveal={reveal} setReveal={setReveal} prefix="q" />
                      {opened.requestBody !== undefined && <pre className="net-pre">{prettyBody(opened.requestBody)}</pre>}
                      <div className="net-sec">{t('応答')}</div>
                      <Headers list={opened.responseHeaders} reveal={reveal} setReveal={setReveal} prefix="s" />
                      {opened.responseBody !== undefined && <pre className="net-pre">{prettyBody(opened.responseBody)}</pre>}
                      {opened.bodyNote && <div className="net-meta">{opened.bodyNote}</div>}
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="hist-foot">
        <span className="sp" />
        <button type="button" onClick={() => void run(clear().then(() => setTick((t) => t + 1)))}>
          {t('消す')}
        </button>
      </div>
    </div>
  );
}
