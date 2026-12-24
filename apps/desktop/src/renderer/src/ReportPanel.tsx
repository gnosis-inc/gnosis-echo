import { useEffect, useMemo, useState } from 'react';
import { reportMarkdown, type Report } from '@gnosis-echo/core/report';
import { clock, currentSection, type HistoryItem } from './lib/history-rows.js';
import { t } from './lib/i18n.js';

/**
 * 右タブ「報告」: アプリの中のブラウザでやった一連の操作を 1 つのバグ報告にして、会話・issue・コピーへ。
 * 範囲（今の区切り / 今日）の手と写し、その間の console のエラー・失敗した通信、誰が・どこで（ブランチ・アカウント・端末）。
 * 再現手順は履歴の手をそのまま並べる。「AI に書いてもらう」で題・手順・期待・実際を書き直す（技術情報は AI を通さない）。
 */
type Scope = 'section' | 'today';
type AiText = { title: string; steps: string[]; expected: string; actual: string };

const shotCache = new Map<string, Promise<string | null>>();
function Shot({ file, load }: { file: string | undefined; load: (file: string) => Promise<string | null> }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return;
    let alive = true;
    let p = shotCache.get(file);
    if (!p) {
      p = load(file).catch(() => null);
      shotCache.set(file, p);
    }
    void p.then((s) => alive && setSrc(s));
    return () => {
      alive = false;
    };
  }, [file, load]);
  return <span className="hist-shot row">{src && <img src={src} alt="" />}</span>;
}

export function ReportPanel({
  history,
  loadShot,
  busy,
  build,
  ask,
  onChat,
  onIssue,
  onCopy,
  setError,
}: {
  history: HistoryItem[];
  loadShot: (file: string) => Promise<string | null>;
  busy: boolean;
  build: (range: { from: string; to: string }) => Promise<Report>;
  ask: (report: Report) => Promise<AiText>;
  /** 会話に: 本文と、添える写し（ファイル） */
  onChat: (text: string, shots: string[]) => void;
  onIssue: (title: string, body: string) => Promise<{ opened: boolean; copied: boolean; reason?: string }>;
  onCopy: (text: string) => Promise<void>;
  setError: (message: string | null) => void;
}) {
  const [scope, setScope] = useState<Scope>('section');
  const [report, setReport] = useState<Report | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [include, setInclude] = useState({ console: true, requests: true });
  const [ai, setAi] = useState<AiText | null>(null);
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const range = useMemo(() => {
    const rows = history.filter((h) => h.kind !== 'mark');
    const now = new Date().toISOString();
    if (scope === 'today') return rows.length > 0 ? { from: rows[0].t, to: now } : null;
    const sec = currentSection(history);
    const first = sec.mark?.t ?? sec.rows[0]?.t;
    return first ? { from: first, to: now } : null;
  }, [scope, history.length, history[history.length - 1]?.id]);

  useEffect(() => {
    if (!range) {
      setReport(null);
      return;
    }
    let alive = true;
    build(range)
      .then((r) => {
        if (!alive) return;
        setReport(r);
        setAi(null);
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [range?.from, range?.to]);


  const shownTitle = title ?? ai?.title ?? report?.title ?? '';
  const markdown = () =>
    report ? reportMarkdown({ ...report, title: shownTitle }, { include, note, steps: ai?.steps, expected: ai?.expected || undefined, actual: ai?.actual || undefined }) : '';
  const shots = () => (report ? report.steps.filter((s) => s.shot).map((s) => s.shot as string) : []);
  const ready = report !== null && report.steps.length > 0;

  const runAi = async () => {
    if (!report) return;
    setAsking(true);
    setError(null);
    try {
      setAi(await ask(report));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="hist rep">
      <div className="rep-scope" role="tablist" aria-label={t('範囲')}>
        {(
          [
            ['section', t('今の区切り')],
            ['today', t('今日')],
          ] as ReadonlyArray<readonly [Scope, string]>
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={scope === id} className={scope === id ? 'on' : ''} onClick={() => setScope(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="rep-body">
        {!ready && <div className="hist-empty">{report === null ? '…' : t('この範囲に操作がありません')}</div>}
        {ready && report && (
          <>
            <input className="rep-title" type="text" aria-label={t('題')} value={shownTitle} onChange={(e) => setTitle(e.target.value)} spellCheck={false} />
            <div className="rep-tags">
              {report.branch && (
                <span className="rep-tag">
                  {report.branch}
                  {report.head ? ` @ ${report.head}` : ''}
                </span>
              )}
              <span className="rep-tag">
                {report.accountLabel} · {report.device}
              </span>
              <span className="rep-tag">
                {t('{from}〜{to}', { from: clock(report.from), to: clock(report.to) })}
              </span>
            </div>
            <div className="rep-h">
              <span>{t('再現手順 {n}', { n: ai ? ai.steps.length : report.steps.length })}</span>
              <span className="sp" />
              {ai ? (
                <button type="button" onClick={() => setAi(null)}>
                  {t('元の手順に戻す')}
                </button>
              ) : (
                <button type="button" disabled={asking || busy} onClick={() => void runAi()}>
                  {asking ? t('書いています…') : t('AI に書いてもらう')}
                </button>
              )}
            </div>
            {ai ? (
              <ol className="rep-ai-steps">
                {ai.steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            ) : (
              <div className="rep-steps">
                {report.steps.map((s, i) => (
                  <div key={s.id} className="rep-step">
                    <span className="rep-n">{i + 1}</span>
                    <Shot file={s.shot} load={loadShot} />
                    <span className="hist-text">
                      <span className="hist-main">{s.text}</span>
                      <span className={`hist-sub ${s.fails ? 'ng' : ''}`}>
                        {clock(s.t)}
                        {s.moved ? ` · → ${shortPath(s.moved)}` : ''}
                        {s.fails ? ` · ${t('通信の失敗 {n}', { n: s.fails })}` : ''}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            )}
            {ai && (ai.expected || ai.actual) && (
              <div className="rep-ea">
                {ai.expected && (
                  <div>
                    <span className="rep-k">{t('期待')}</span>
                    <span>{ai.expected}</span>
                  </div>
                )}
                {ai.actual && (
                  <div>
                    <span className="rep-k">{t('実際')}</span>
                    <span>{ai.actual}</span>
                  </div>
                )}
              </div>
            )}
            <div className="rep-h">
              <span>{t('添える')}</span>
            </div>
            <div className="rep-chips">
              <span className="rep-chip on" aria-disabled="true">
                {t('写し {n}', { n: shots().length })}
              </span>
              <button type="button" className={`rep-chip ${include.console ? 'on' : ''}`} aria-pressed={include.console} disabled={report.console.length === 0} onClick={() => setInclude((v) => ({ ...v, console: !v.console }))}>
                console {report.console.length}
              </button>
              <button type="button" className={`rep-chip ${include.requests ? 'on' : ''}`} aria-pressed={include.requests} disabled={report.requests.length === 0} onClick={() => setInclude((v) => ({ ...v, requests: !v.requests }))}>
                {t('通信の失敗 {n}', { n: report.requests.length })}
              </button>
            </div>
            <textarea className="rep-note" aria-label={t('補足')} placeholder={t('補足')} value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
          </>
        )}
      </div>
      <div className="hist-foot">
        <span className="hist-foot-label">{notice ?? ''}</span>
        <span className="sp" />
        <button
          type="button"
          className="primary"
          disabled={!ready || busy}
          onClick={() =>
            void onIssue(shownTitle, markdown()).then(
              (r) => setNotice(r.opened ? (r.copied ? t('本文はクリップボードに入れました') : null) : (r.reason ?? null)),
              (e) => setError(e instanceof Error ? e.message : String(e)),
            )
          }
        >
          {t('issue にする')}
        </button>
        <button type="button" disabled={!ready || busy} onClick={() => onChat(`${shownTitle}\n\n${markdown()}`, shots())}>
          {t('会話に')}
        </button>
        <button
          type="button"
          disabled={!ready}
          onClick={() => {
            // 書けたのを確かめてから知らせる（書けなければ理由を出す）
            onCopy(`# ${shownTitle}\n\n${markdown()}`).then(
              () => {
                setNotice(t('コピーしました'));
                setTimeout(() => setNotice(null), 1500);
              },
              (e) => setError(e instanceof Error ? e.message : String(e)),
            );
          }}
        >
          {t('コピー')}
        </button>
      </div>
    </div>
  );
}

function shortPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}` || '/';
  } catch {
    return url;
  }
}
