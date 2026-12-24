import { useEffect, useState } from 'react';
import type React from 'react';
import type { TraceLine, TracePart } from '../../main/jobs/agent-trace';
import type { JobView } from '../../main/jobs/job-types';
import './consult-screen.css';
import { t } from './lib/i18n';

/**
 * 仕事の記録。AI が何を見て、どの道具をどう呼び、何が返ったかを順に読む（「どういう入力で、どういう往復があったか」）。
 * 画像（画面の写し）は開いたときだけ読む。
 */
export function JobTrace({ job, onClose }: { job: JobView; onClose: () => void }) {
  const [lines, setLines] = useState<TraceLine[] | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void window.echo
        .jobTrace(job.id)
        .then((l) => alive && setLines(l))
        .catch(() => alive && setLines([]));
    load();
    // 走っている間は読み直す
    const timer = setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [job.id]);

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <h3>{t('「{title}」の記録', { title: job.item.title })}</h3>
        {lines === null ? (
          <p>{t('読んでいます…')}</p>
        ) : lines.length === 0 ? (
          <p>{t('記録はまだありません。')}</p>
        ) : (
          <div className="trace-list">
            {lines.map((l, i) => (
              <Line key={i} l={l} jobId={job.id} />
            ))}
          </div>
        )}
        <div className="modal-btns">
          <button onClick={onClose}>{t('閉じる')}</button>
        </div>
      </div>
    </div>
  );
}

function Line({ l, jobId }: { l: TraceLine; jobId: string }) {
  const at = new Date(l.at).toLocaleTimeString();
  switch (l.kind) {
    case 'start':
      return (
        <div className="trace-turn">
          <div className="trace-head">
            <span>{at}</span>
            <span>{t('始め（{provider} / {model}）', { provider: l.provider, model: l.model })}</span>
          </div>
          <Lazy summary={t('最初に渡したもの')}>
            {() => (
              <>
                <Parts parts={l.first} jobId={jobId} />
                {l.attachments.length > 0 && <div>{t('添付:')} {l.attachments.map((a) => a.name).join(t('、'))}</div>}
              </>
            )}
          </Lazy>
          <details>
            <summary>{t('決まり（system）と道具 {n} 個', { n: l.tools.length })}</summary>
            <pre>{l.system}</pre>
            <div>{l.tools.map((tool) => tool.name).join(' / ')}</div>
          </details>
        </div>
      );
    case 'turn':
      return (
        <div className="trace-turn">
          <div className="trace-head">
            <span>{at}</span>
            <span>{t('{n} 回目', { n: l.n })}</span>
            <span>
              {t('{s} 秒・入力 {n}', { s: Math.round(l.aiMs / 100) / 10, n: l.usage.input + (l.usage.cacheRead ?? 0) + (l.usage.cacheWrite ?? 0) })}
              {l.usage.cacheRead ? t('（うちキャッシュから {n}）', { n: l.usage.cacheRead }) : ''}{t('・出力 {n}', { n: l.usage.output })}
            </span>
          </div>
          {l.text && <div className="trace-said">{l.text}</div>}
          {l.calls.map((c) => {
            const r = l.results.find((x) => x.callId === c.id);
            const first = r?.parts.find((p) => p.type === 'text');
            const bad = first && first.type === 'text' && first.text.startsWith('❌');
            return (
              <div key={c.id} className={`trace-call ${bad ? 'bad' : ''}`}>
                <b>{c.name}</b> <code>{JSON.stringify(c.input)}</code>
                {r && <Lazy summary={t('結果（{s} 秒）', { s: Math.round(r.ms / 100) / 10 })}>{() => <Parts parts={r.parts} jobId={jobId} />}</Lazy>}
              </div>
            );
          })}
        </div>
      );
    case 'end':
      return (
        <div className="trace-note">
          {at} {t('終わり: {end}（{turns} 回・{s} 秒）', { end: l.end, turns: l.turns, s: Math.round(l.activeMs / 1000) })}
        </div>
      );
    case 'steer':
    case 'nudge':
    case 'note':
      return (
        <div className="trace-note">
          {at} {l.text}
        </div>
      );
    case 'retry':
      return (
        <div className="trace-note">
          {at} {t('呼び直し:')} {l.error}
        </div>
      );
  }
}

/** 開いたときだけ中身を描く（写しを全部いちどに読まない） */
function Lazy({ summary, children }: { summary: string; children: () => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{summary}</summary>
      {open && children()}
    </details>
  );
}

function Parts({ parts, jobId }: { parts: TracePart[]; jobId: string }) {
  return (
    <>
      {parts.map((p, i) => (p.type === 'text' ? <pre key={i}>{p.text}</pre> : <TraceImage key={i} jobId={jobId} file={p.file} />))}
    </>
  );
}

function TraceImage({ jobId, file }: { jobId: string; file: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void window.echo.jobTraceImage(jobId, file).then((d) => alive && d && setSrc(`data:image/${file.endsWith('.png') ? 'png' : 'jpeg'};base64,${d}`));
    return () => {
      alive = false;
    };
  }, [jobId, file]);
  return src ? <img src={src} alt={t('その時の画面')} /> : <div className="trace-note">{t('画面を読んでいます…')}</div>;
}
