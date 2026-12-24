import { useEffect, useState } from 'react';
import type { CommitDetail, FileDiff } from '@gnosis-echo/core';
import type { GitTestInfo, GitView } from './GitPanel';
import { t, tc } from './lib/i18n';

/**
 * 本文（上半分）に開く git の差分。作業中のファイル 1 つか、履歴のコミット 1 つ（左にファイル、右に差分）。
 * テストのファイルなら、上にテストの名前・検査の結果（直すところ）・最後の結果と「走らせる」を出し、
 * 変えた中身をその場で確かめられるようにする。
 */

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const FULL = 100_000;

export function GitDiffView(p: {
  view: GitView;
  /** 状態を読み直すたびに増える（作業中のファイルの差分を読み直す） */
  tick: number;
  busy: boolean;
  testOf: (path: string) => GitTestInfo | null;
  onRunTest: (id: string) => void;
  onOpenTest: (id: string) => void;
  onBack: () => void;
  /** ステージ・外したあと（状態を読み直す） */
  onChanged: () => void;
}) {
  const { view } = p;
  const [commit, setCommit] = useState<CommitDetail | null>(null);
  const [commitFile, setCommitFile] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCommit(null);
    setCommitFile(null);
    setError(null);
    if (view.kind !== 'commit') return;
    let alive = true;
    void window.echo.gitShow(view.sha).then(
      (c) => {
        if (!alive) return;
        setCommit(c);
        setCommitFile(c.files[0]?.path ?? null);
      },
      (e) => alive && setError(errText(e)),
    );
    return () => {
      alive = false;
    };
  }, [view.kind === 'commit' ? view.sha : null]);

  if (view.kind === 'file') {
    return (
      <section className="gd">
        <div className="gd-head">
          <button className="link" onClick={p.onBack}>
            {'← '}{t('戻る')}
          </button>
          <span className="gd-path">{view.path}</span>
          <span className="gd-where">{view.staged ? t('ステージ済み') : t('作業中')}</span>
          <span className="sp" />
          <button
            onClick={() =>
              void (view.staged ? window.echo.gitUnstage([view.path]) : window.echo.gitStage([view.path])).then(p.onChanged, (e) =>
                setError(errText(e)),
              )
            }
          >
            {view.staged ? t('ステージから外す') : t('ステージする')}
          </button>
        </div>
        {error && <pre className="gx-error">{error}</pre>}
        <TestStrip test={p.testOf(view.path)} busy={p.busy} onRun={p.onRunTest} onOpen={p.onOpenTest} />
        <DiffBody key={`${view.path}:${view.staged}`} load={(ctx) => window.echo.gitDiff(view.path, view.staged, ctx)} reloadKey={p.tick} />
      </section>
    );
  }

  return (
    <section className="gd">
      <div className="gd-head">
        <button className="link" onClick={p.onBack}>
          {'← '}{t('戻る')}
        </button>
        {commit ? (
          <>
            <span className="gd-path">{commit.subject}</span>
            <span className="gd-where">
              {commit.short} · {commit.author} · {commit.date.slice(0, 16).replace('T', ' ')}
            </span>
          </>
        ) : (
          <span className="gd-where">{t('読み込み中…')}</span>
        )}
      </div>
      {error && <pre className="gx-error">{error}</pre>}
      {commit?.body && <pre className="gd-body">{commit.body}</pre>}
      {commit && (
        <div className="gd-split">
          <ul className="gd-files">
            {commit.files.map((f) => {
              const info = f.kind === 'D' ? null : p.testOf(f.path);
              return (
                <li key={f.path} className={commitFile === f.path ? 'on' : ''} onClick={() => setCommitFile(f.path)} title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}>
                  <span className={`gx-kind k-${f.kind}`}>{f.kind}</span>
                  <span className="gd-fname">{info ? info.title : f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
                  <span className="gx-fdir">{info ? f.path.slice(f.path.lastIndexOf('/') + 1) : f.path.slice(0, Math.max(0, f.path.lastIndexOf('/')))}</span>
                </li>
              );
            })}
          </ul>
          <div className="gd-right">
            {commitFile && (
              <>
                <TestStrip test={p.testOf(commitFile)} busy={p.busy} onRun={p.onRunTest} onOpen={p.onOpenTest} />
                <DiffBody key={`${commit.sha}:${commitFile}`} load={(ctx) => window.echo.gitCommitDiff(commit.sha, commitFile, ctx)} reloadKey={0} />
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** テストのファイルのとき: 名前・検査の結果・最後の結果と、走らせる・開く */
function TestStrip(p: { test: GitTestInfo | null; busy: boolean; onRun: (id: string) => void; onOpen: (id: string) => void }) {
  const test = p.test;
  if (!test) return null;
  const broken = test.problems.length > 0;
  return (
    <div className={`gd-test ${broken ? 'ng' : ''}`}>
      <div className="gd-test-top">
        <span className="gd-test-title">{test.title}</span>
        <span className={`gd-check ${broken ? 'ng' : 'ok'}`}>{broken ? t('直すところ {n}', { n: test.problems.length }) : t('検査 OK')}</span>
        {test.last && <span className={`gd-last ${test.last === 'passed' ? 'ok' : 'ng'}`}>{test.last === 'passed' ? t('前回 成功') : t('前回 失敗')}</span>}
        <span className="sp" />
        <button onClick={() => p.onOpen(test.id)}>{t('テストを開く')}</button>
        <button className="primary" disabled={p.busy || broken} onClick={() => p.onRun(test.id)}>
          {t('走らせる')}
        </button>
      </div>
      {broken && (
        <ul className="gd-problems">
          {test.problems.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DiffBody(p: { load: (context: number) => Promise<FileDiff>; reloadKey: number }) {
  const [full, setFull] = useState(false);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void p.load(full ? FULL : 3).then(
      (d) => {
        if (!alive) return;
        setDiff(d);
        setError(null);
      },
      (e) => alive && setError(errText(e)),
    );
    return () => {
      alive = false;
    };
    // load は描画のたびに作り直されるので、読み直しは full と reloadKey で決める
  }, [full, p.reloadKey]);

  if (error) return <pre className="gx-error">{error}</pre>;
  if (!diff) return <div className="gd-empty">{t('読み込み中…')}</div>;
  return (
    <div className="gd-diff">
      <div className="gd-stats">
        {diff.origPath && <span>{t('{path} から名前変更', { path: diff.origPath })}</span>}
        <span className="add">+{diff.added}</span>
        <span className="del">−{diff.removed}</span>
        <span className="sp" />
        {!diff.binary && diff.hunks.length > 0 && (
          <label className="gx-only">
            <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
            {tc('diff', '全体')}
          </label>
        )}
      </div>
      {diff.binary ? (
        <div className="gd-empty">{t('バイナリ')}</div>
      ) : diff.hunks.length === 0 ? (
        <div className="gd-empty">{t('差分なし')}</div>
      ) : (
        <table className="gd-table">
          <tbody>
            {diff.hunks.map((h, hi) => (
              <HunkRows key={hi} header={h.header} lines={h.lines} showHeader={!full} />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function HunkRows(p: { header: string; lines: FileDiff['hunks'][number]['lines']; showHeader: boolean }) {
  return (
    <>
      {p.showHeader && (
        <tr className="gd-hunk">
          <td colSpan={4}>{p.header}</td>
        </tr>
      )}
      {p.lines.map((l, i) => (
        <tr key={i} className={`gd-l ${l.type}`}>
          <td className="gd-no">{l.old ?? ''}</td>
          <td className="gd-no">{l.new ?? ''}</td>
          <td className="gd-sign">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ''}</td>
          <td className="gd-text">{l.text}</td>
        </tr>
      ))}
    </>
  );
}
