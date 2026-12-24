import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CatchUpView, GitChange, GitCommit, GitStatus } from '@gnosis-echo/core';
import { t } from './lib/i18n';

/**
 * 右の「git」タブ。VS Code のソース管理と同じ扱いで、リポジトリ全体の変更を
 * 衝突・ステージ済み・変更に分けて並べ、行を押すと差分を本文（上半分）に開く。
 * コミットはステージしたものだけ（無ければ全部）。pull・push・同期・履歴・PR もここ。
 * ブランチは切り替えない（echo は追うブランチ 1 本で動く。マージ前のブランチは PR の確認で試す）。
 *
 * テストのファイル（<プロジェクト>/tests/<id>.yaml）はテストの名前と検査の結果を添え、
 * 変更したテストをまとめて走らせて確かめられるようにする。
 */

export type GitTestInfo = { id: string; title: string; problems: string[]; last?: 'passed' | 'failed' };

/** 差分を本文に開く対象 */
export type GitView =
  | { kind: 'file'; path: string; staged: boolean }
  | { kind: 'commit'; sha: string };

const KIND_LABEL: Record<string, string> = { M: t('変更'), A: t('追加'), D: t('削除'), R: t('名前変更'), '?': t('新規'), U: t('衝突') };

/** git の状態を読み続ける（バッジ用に App でも使う）。tick は読み直すたびに増える。
 * リモートの取得はアプリ本体が裏でする（開いたとき・5 分ごと）。ここは結果（共有のブランチとの差）を読むだけ */
export function useGitStatus(projectPath: string | null): {
  status: GitStatus | null;
  tick: number;
  reload: () => Promise<void>;
  catchUp: CatchUpView | null;
  reloadCatchUp: () => Promise<void>;
} {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [catchUp, setCatchUp] = useState<CatchUpView | null>(null);
  const [tick, setTick] = useState(0);
  // 重なりで止まっている間は、無視しているファイルを退けても git の状態は変わらないので、ファイルの変化・戻ってきたときにも差を読み直す
  const blockedRef = useRef(false);
  blockedRef.current = catchUp?.block === 'overlap';
  const reload = useCallback(async () => {
    try {
      setStatus(await window.echo.gitStatus());
    } catch {
      setStatus(null);
    }
    setTick((t) => t + 1);
  }, []);
  const reloadCatchUp = useCallback(async () => {
    try {
      setCatchUp(await window.echo.gitCatchUpState());
    } catch {
      setCatchUp(null);
    }
  }, []);
  useEffect(() => {
    setStatus(null);
    setCatchUp(null);
    if (!projectPath) return;
    void reload();
    const off = window.echo.onProjectChanged(() => {
      void reload();
      if (blockedRef.current) void reloadCatchUp();
    });
    // 裏の取得が終わった・始まった
    const offRemote = window.echo.onGitRemote(() => {
      void reload();
      void reloadCatchUp();
    });
    const onFocus = () => {
      void reload();
      if (blockedRef.current) void reloadCatchUp();
    };
    window.addEventListener('focus', onFocus);
    const poll = setInterval(() => void reload(), 5_000);
    return () => {
      off();
      offRemote();
      window.removeEventListener('focus', onFocus);
      clearInterval(poll);
    };
  }, [projectPath, reload, reloadCatchUp]);
  // 差の計算は重いので、状態が変わったとき（コミット・取り込み・手元の変更の増減）だけ読み直す
  const changeKey = status
    ? `${status.head}|${status.branch}|${status.upstream}|${status.behind}|${status.ahead}|${status.inProgress}|${[...status.staged, ...status.unstaged, ...status.conflicts].map((c) => c.path).join(',')}`
    : '';
  useEffect(() => {
    if (status) void reloadCatchUp();
  }, [changeKey, reloadCatchUp]);
  return { status, tick, reload, catchUp, reloadCatchUp };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function splitPath(p: string): { name: string; dir: string } {
  const i = p.lastIndexOf('/');
  return i === -1 ? { name: p, dir: '' } : { name: p.slice(i + 1), dir: p.slice(0, i) };
}

function ago(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return t('たった今');
  if (s < 3600) return t('{n} 分前', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} 時間前', { n: Math.floor(s / 3600) });
  if (s < 86400 * 30) return t('{n} 日前', { n: Math.floor(s / 86400) });
  return iso.slice(0, 10);
}

const Icon = {
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  undo: <path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />,
  fetch: <path d="M21 12a9 9 0 1 1-3-6.7M21 4v5h-5" />,
  pull: <path d="M12 4v14M6 12l6 6 6-6" />,
  push: <path d="M12 20V6M6 12l6-6 6 6" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1.3" />
      <circle cx="12" cy="12" r="1.3" />
      <circle cx="19" cy="12" r="1.3" />
    </>
  ),
  branch: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="8" r="2" />
      <path d="M6 7v10M18 10c0 4-6 3-11.5 7.5" />
    </>
  ),
  chevron: <path d="M9 6l6 6-6 6" />,
  play: <path d="M7 5l12 7-12 7z" />,
  issue: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="1.3" />
    </>
  ),
};

function Svg({ children, size = 14 }: { children: React.ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

function IconBtn(p: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      className={`gx-ibtn ${p.danger ? 'danger' : ''}`}
      title={p.label}
      aria-label={p.label}
      disabled={p.disabled}
      onClick={(e) => {
        e.stopPropagation();
        p.onClick();
      }}
    >
      {p.children}
    </button>
  );
}

export function GitPanel(p: {
  status: GitStatus | null;
  tick: number;
  reload: () => Promise<void>;
  /** 実行・記録・組み立て中（作業ツリーを書き換える操作を止める） */
  busy: boolean;
  /** 差分を本文に開いているもの */
  view: GitView | null;
  onView: (v: GitView | null) => void;
  /** リポジトリのパス → テスト（テストのファイルでなければ null） */
  testOf: (path: string) => GitTestInfo | null;
  onRunTests: (ids: string[]) => void;
  /** ブランチを替えた・取り込んだ等でファイルが入れ替わったあと、アプリ全体を読み直す */
  onFilesChanged: () => void;
  /** URL だけで始めた、リポジトリの無いテスト先のとき。PR を出せないので「PR を作る」の代わりに出す（#1570） */
  onAttachRepo?: () => void;
}) {
  const { status } = p;
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [menu, setMenu] = useState<'more' | 'commit' | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);
  const [closed, setClosed] = useState<Record<string, boolean>>({ history: true });
  const [history, setHistory] = useState<GitCommit[] | null>(null);
  const [historyOnlyProject, setHistoryOnlyProject] = useState(true);
  const confirmTimer = useRef<number | null>(null);

  // 履歴は開いているときだけ読む（HEAD が動いたら読み直す）
  const headKey = `${status?.head ?? ''}:${status?.branch ?? ''}`;
  useEffect(() => {
    if (closed.history) return;
    let alive = true;
    void window.echo.gitLog(historyOnlyProject).then(
      (l) => alive && setHistory(l),
      () => alive && setHistory([]),
    );
    return () => {
      alive = false;
    };
  }, [closed.history, historyOnlyProject, headKey]);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null);
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.gx-menu, .gx-menu-btn')) setMenu(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [menu]);

  const changedTests = useMemo(() => {
    if (!status) return [];
    const seen = new Map<string, GitTestInfo>();
    for (const c of [...status.staged, ...status.unstaged, ...status.conflicts]) {
      if (c.kind === 'D') continue;
      const info = p.testOf(c.path);
      if (info) seen.set(info.id, info);
    }
    return [...seen.values()];
  }, [status, p.testOf, p.tick]);

  if (!status) return <div className="empty side-empty">{t('git 管理外のテスト先です')}</div>;

  const run = async (label: string, fn: () => Promise<unknown>, opts: { files?: boolean; doneText?: string } = {}) => {
    setWorking(label);
    setError(null);
    setDone(null);
    setMenu(null);
    try {
      await fn();
      if (opts.doneText) setDone(opts.doneText);
      return true;
    } catch (e) {
      setError(errText(e));
      return false;
    } finally {
      setWorking(null);
      await p.reload();
      if (opts.files) p.onFilesChanged();
    }
  };

  const total = status.staged.length + status.unstaged.length + status.conflicts.length;
  const canCommit = (status.staged.length > 0 || status.unstaged.length > 0) && status.conflicts.length === 0;
  const commitMsg = message.trim();
  const commit = async (then?: 'push') => {
    const ok = await run('commit', async () => {
      await window.echo.gitCommit(commitMsg);
      if (then === 'push') await window.echo.gitPush();
    });
    if (ok) setMessage('');
  };

  const onDefault = status.defaultBranch ? status.branch === status.defaultBranch : status.branch === 'main' || status.branch === 'master';
  const lock = !!working;
  const fileLock = lock || p.busy;

  const askDiscard = (key: string, fn: () => void) => {
    if (confirmDiscard === key) {
      setConfirmDiscard(null);
      fn();
      return;
    }
    setConfirmDiscard(key);
    if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current);
    confirmTimer.current = window.setTimeout(() => setConfirmDiscard(null), 3000);
  };

  const row = (c: GitChange, group: 'staged' | 'unstaged' | 'conflicts') => {
    const { name, dir } = splitPath(c.path);
    const staged = group === 'staged';
    const isOpen = p.view?.kind === 'file' && p.view.path === c.path && p.view.staged === staged;
    const test = c.kind === 'D' ? null : p.testOf(c.path);
    const key = `${group}:${c.path}`;
    return (
      <li key={key} className={`gx-file ${isOpen ? 'on' : ''}`} onClick={() => p.onView({ kind: 'file', path: c.path, staged })} title={c.origPath ? `${c.origPath} → ${c.path}` : c.path}>
        <span className="gx-fname">
          <span className={c.kind === 'D' ? 'gone' : ''}>{test ? test.title : name}</span>
          <span className="gx-fdir">{test ? name : dir}</span>
        </span>
        {test && test.problems.length > 0 && (
          <span className="gx-prob" title={test.problems.join('\n')}>
            {t('直すところ {n}', { n: test.problems.length })}
          </span>
        )}
        <span className="gx-acts">
          {group === 'unstaged' && (
            <IconBtn label={confirmDiscard === key ? t('もう一度押すと捨てます') : t('変更を捨てる')} danger={confirmDiscard === key} disabled={fileLock} onClick={() => askDiscard(key, () => void run('discard', () => window.echo.gitDiscard([c.path]), { files: true }))}>
              <Svg size={13}>{Icon.undo}</Svg>
            </IconBtn>
          )}
          {staged ? (
            <IconBtn label={t('ステージから外す')} disabled={lock} onClick={() => void run('unstage', () => window.echo.gitUnstage([c.path]))}>
              <Svg size={13}>{Icon.minus}</Svg>
            </IconBtn>
          ) : (
            <IconBtn label={t('ステージする')} disabled={lock} onClick={() => void run('stage', () => window.echo.gitStage([c.path]))}>
              <Svg size={13}>{Icon.plus}</Svg>
            </IconBtn>
          )}
        </span>
        <span className={`gx-kind k-${c.kind === '?' ? 'new' : c.kind}`} title={KIND_LABEL[c.kind]}>
          {c.kind === '?' ? 'U' : c.kind === 'U' ? '!' : c.kind}
        </span>
      </li>
    );
  };

  const section = (id: 'conflicts' | 'staged' | 'unstaged', label: string, list: GitChange[], actions: React.ReactNode) => {
    if (list.length === 0 && id !== 'unstaged') return null;
    const isClosed = closed[id];
    return (
      <div className="gx-sec">
        <div className="gx-sec-head" onClick={() => setClosed((c) => ({ ...c, [id]: !c[id] }))}>
          <span className={`gx-chev ${isClosed ? '' : 'open'}`}>
            <Svg size={11}>{Icon.chevron}</Svg>
          </span>
          <span className="gx-sec-label">{label}</span>
          <span className="gx-acts">{actions}</span>
          <span className="gx-count">{list.length}</span>
        </div>
        {!isClosed && <ul className="gx-files">{list.map((c) => row(c, id))}</ul>}
      </div>
    );
  };

  const runnable = changedTests.filter((t) => t.problems.length === 0);

  return (
    <div className="gx">
      <div className="gx-bar">
        <span className="gx-branch">
          <Svg size={13}>{Icon.branch}</Svg>
          <span className="gx-branch-name">{status.branch ?? `(${status.head ?? 'detached'})`}</span>
        </span>
        <span className="gx-sync">
          {status.behind > 0 && <span>↓{status.behind}</span>}
          {status.ahead > 0 && <span>↑{status.ahead}</span>}
        </span>
        <span className="sp" />
        <IconBtn label="fetch" disabled={lock || !status.remote} onClick={() => void run('fetch', () => window.echo.gitFetch())}>
          <Svg>{Icon.fetch}</Svg>
        </IconBtn>
        <IconBtn label="pull" disabled={fileLock || !status.upstream} onClick={() => void run('pull', () => window.echo.gitPull(false), { files: true })}>
          <Svg>{Icon.pull}</Svg>
        </IconBtn>
        <IconBtn label="push" disabled={lock || !status.remote || !status.branch || onDefault} onClick={() => void run('push', () => window.echo.gitPush())}>
          <Svg>{Icon.push}</Svg>
        </IconBtn>
        <IconBtn label="Issue" onClick={() => setIssueOpen((o) => !o)}>
          <Svg>{Icon.issue}</Svg>
        </IconBtn>
        <span className="gx-menu-wrap">
          <button className="gx-ibtn gx-menu-btn" title={t('その他')} aria-label={t('その他')} aria-expanded={menu === 'more'} onClick={() => setMenu(menu === 'more' ? null : 'more')}>
            <Svg>{Icon.more}</Svg>
          </button>
          {menu === 'more' && (
            <div className="gx-menu" role="menu">
              <button role="menuitem" disabled={fileLock || !status.upstream || onDefault} onClick={() => void run('sync', () => window.echo.gitSync(), { files: true })}>
                {t('同期（pull して push）')}
              </button>
              <button role="menuitem" disabled={fileLock || !status.upstream} onClick={() => void run('pull', () => window.echo.gitPull(true), { files: true })}>
                {t('pull（rebase）')}
              </button>
              <hr />
              <button role="menuitem" disabled={lock || !status.head || status.ahead === 0} onClick={() => void run('undo', () => window.echo.gitUndoCommit())}>
                {t('直前のコミットを取り消す')}
              </button>
            </div>
          )}
        </span>
      </div>

      {issueOpen && (
        <IssueForm
          busy={lock}
          noRemote={!status.remote}
          onClose={() => setIssueOpen(false)}
          onCreate={(title, body) =>
            run('issue', async () => {
              const r = await window.echo.gitIssue({ title, body });
              if (!r.opened && !r.created) throw new Error(r.reason ?? t('Issue を作れませんでした'));
              setIssueOpen(false);
              setDone(issueNotice(r));
            })
          }
        />
      )}

      {status.inProgress && (
        <div className="gx-progress">
          <span>{status.inProgress === 'merge' ? t('マージ中') : status.inProgress === 'rebase' ? t('rebase 中') : t('cherry-pick 中')}</span>
          <span className="sp" />
          <button disabled={fileLock || status.conflicts.length > 0} onClick={() => void run('continue', () => window.echo.gitContinue(), { files: true })}>
            {t('続ける')}
          </button>
          <button disabled={fileLock} onClick={() => void run('abort', () => window.echo.gitAbort(), { files: true })}>
            {t('中止')}
          </button>
        </div>
      )}

      <div className="gx-commit">
        <textarea
          className="gx-msg"
          value={message}
          rows={2}
          placeholder={t('メッセージ')}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && commitMsg && canCommit && !lock) void commit();
          }}
          spellCheck={false}
        />
        <div className="gx-commit-btns">
          <button className={`${onDefault ? '' : 'primary '}gx-commit-main`} disabled={lock || !commitMsg || !canCommit} onClick={() => void commit()}>
            {working === 'commit' ? t('コミット中…') : status.staged.length > 0 ? t('コミット') : t('すべてコミット')}
          </button>
          <span className="gx-menu-wrap">
            <button className={`${onDefault ? '' : 'primary '}gx-commit-more gx-menu-btn`} aria-label={t('コミットのその他')} disabled={lock || !commitMsg} onClick={() => setMenu(menu === 'commit' ? null : 'commit')}>
              <Svg size={12}>
                <path d="M6 9l6 6 6-6" />
              </Svg>
            </button>
            {menu === 'commit' && (
              <div className="gx-menu" role="menu">
                <button role="menuitem" disabled={!commitMsg || !canCommit || onDefault} onClick={() => void commit('push')}>
                  {t('コミットして push')}
                </button>
                <button
                  role="menuitem"
                  disabled={!commitMsg || !status.head}
                  onClick={() =>
                    void run('commit', () => window.echo.gitCommit(commitMsg, true)).then((ok) => ok && setMessage(''))
                  }
                >
                  {t('直前のコミットを直す（amend）')}
                </button>
              </div>
            )}
          </span>
          {p.onAttachRepo ? (
            <button className="gx-pr" disabled={lock} onClick={p.onAttachRepo}>
              {t('リポジトリを紐付ける')}
            </button>
          ) : (
            <button
              className={`${onDefault ? 'primary ' : ''}gx-pr`}
              disabled={lock || !status.remote || (total > 0 && !commitMsg)}
              title={onDefault ? t('新しいブランチを切って PR を作る') : t('{branch} の PR を作る', { branch: status.branch ?? '' })}
              onClick={() =>
                void run(
                  'pr',
                  async () => {
                    const r = await window.echo.gitPullRequest(commitMsg || t('テストを更新'));
                    setMessage('');
                    if (!r.url) throw new Error(t('{branch} を push しました。PR を作る画面が分からないので、リポジトリのサイトで作ってください', { branch: r.branch }));
                    setDone(t('{branch} の PR 画面をブラウザで開きました', { branch: r.branch }));
                  },
                  { files: true },
                )
              }
            >
              {working === 'pr' ? t('PR を準備中…') : t('PR を作る')}
            </button>
          )}
        </div>
      </div>

      {working && working !== 'commit' && working !== 'pr' && <div className="gx-working">{t('{working} 中…', { working })}</div>}
      {done && <div className="gx-done">{done}</div>}
      {error && (
        <pre className="gx-error" onClick={() => setError(null)}>
          {error}
        </pre>
      )}

      {changedTests.length > 0 && (
        <div className="gx-tests">
          <span>
            {t('変更したテスト {n}', { n: changedTests.length })}
            {changedTests.length > runnable.length && <span className="gx-prob">{t('直すところあり {n}', { n: changedTests.length - runnable.length })}</span>}
          </span>
          <span className="sp" />
          <button disabled={p.busy || runnable.length === 0} onClick={() => p.onRunTests(runnable.map((t) => t.id))}>
            <Svg size={11}>{Icon.play}</Svg>
            {runnable.length > 0 ? t('走らせる {n}', { n: runnable.length }) : t('走らせる')}
          </button>
        </div>
      )}

      <div className="gx-scroll">
        {section(
          'conflicts',
          t('衝突'),
          status.conflicts,
          <IconBtn label={t('すべてステージ（解決済みにする）')} disabled={lock} onClick={() => void run('stage', () => window.echo.gitStage(status.conflicts.map((c) => c.path)))}>
            <Svg size={13}>{Icon.plus}</Svg>
          </IconBtn>,
        )}
        {section(
          'staged',
          t('ステージ済み'),
          status.staged,
          <IconBtn label={t('すべて外す')} disabled={lock} onClick={() => void run('unstage', () => window.echo.gitUnstage(status.staged.map((c) => c.path)))}>
            <Svg size={13}>{Icon.minus}</Svg>
          </IconBtn>,
        )}
        {section(
          'unstaged',
          t('変更'),
          status.unstaged,
          status.unstaged.length > 0 && (
            <>
              <IconBtn
                label={confirmDiscard === 'all' ? t('もう一度押すと全部捨てます') : t('すべて捨てる')}
                danger={confirmDiscard === 'all'}
                disabled={fileLock}
                onClick={() => askDiscard('all', () => void run('discard', () => window.echo.gitDiscard(status.unstaged.map((c) => c.path)), { files: true }))}
              >
                <Svg size={13}>{Icon.undo}</Svg>
              </IconBtn>
              <IconBtn label={t('すべてステージ')} disabled={lock} onClick={() => void run('stage', () => window.echo.gitStage(status.unstaged.map((c) => c.path)))}>
                <Svg size={13}>{Icon.plus}</Svg>
              </IconBtn>
            </>
          ),
        )}
        {total === 0 && <div className="gx-clean">{t('変更なし')}</div>}

        <div className="gx-sec">
          <div className="gx-sec-head" onClick={() => setClosed((c) => ({ ...c, history: !c.history }))}>
            <span className={`gx-chev ${closed.history ? '' : 'open'}`}>
              <Svg size={11}>{Icon.chevron}</Svg>
            </span>
            <span className="gx-sec-label">{t('履歴')}</span>
            {!closed.history && (
              <label className="gx-only" onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={historyOnlyProject} onChange={(e) => setHistoryOnlyProject(e.target.checked)} />
                {t('テストだけ')}
              </label>
            )}
          </div>
          {!closed.history && (
            <ul className="gx-log">
              {history === null && <li className="empty">{t('読み込み中…')}</li>}
              {history?.length === 0 && <li className="empty">{t('なし')}</li>}
              {history?.map((c) => (
                <li
                  key={c.sha}
                  className={`gx-commitrow ${p.view?.kind === 'commit' && p.view.sha === c.sha ? 'on' : ''}`}
                  onClick={() => p.onView({ kind: 'commit', sha: c.sha })}
                  title={`${c.subject}\n${c.short} · ${c.author} · ${c.date}`}
                >
                  <span className="gx-subj">{c.subject}</span>
                  <span className="gx-meta">
                    {c.refs && (
                      <span className="gx-refs">
                        {c.refs
                          .split(', ')
                          .map((r) => r.replace(/^HEAD -> /, ''))
                          .filter((r) => r !== 'HEAD' && !r.endsWith('/HEAD'))
                          .map((r) => (
                            <span key={r} className={`gx-ref ${r.includes('/') && !r.startsWith('tag:') ? 'remote' : ''}`}>
                              {r}
                            </span>
                          ))}
                      </span>
                    )}
                    <span>{c.author}</span>
                    <span>{ago(c.date)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** Issue を書く欄。パネルの中に開く（モーダルにしない。Esc か閉じるで閉じる。作ったら閉じる） */
function IssueForm(p: { busy: boolean; noRemote: boolean; onClose: () => void; onCreate: (title: string, body: string) => Promise<boolean> }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const ok = title.trim().length > 0 && !p.busy && !p.noRemote;
  const create = () => {
    if (ok) void p.onCreate(title.trim(), body);
  };
  return (
    <div
      className="gx-branches gx-issue"
      onKeyDown={(e) => {
        if (e.key === 'Escape') p.onClose();
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) create();
      }}
    >
      <input autoFocus className="gx-bq" value={title} aria-label={t('題')} placeholder={t('題')} onChange={(e) => setTitle(e.target.value)} spellCheck={false} />
      <textarea className="gx-msg" value={body} rows={4} aria-label={t('本文')} placeholder={t('本文')} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
      {p.noRemote && <div className="gx-error">{t('リモートが無いので Issue を作れません。push 先のリモートを足してください')}</div>}
      <div className="gx-issue-btns">
        <span className="sp" />
        <button onClick={p.onClose}>{t('閉じる')}</button>
        <button className="primary" disabled={!ok} onClick={create}>
          {p.busy ? t('作っています…') : t('Issue を作る')}
        </button>
      </div>
    </div>
  );
}

/** Issue にした結果の一言。作れなかったときは理由（書く画面を開いたならそれも） */
function issueNotice(r: { created: boolean; copied: boolean; number?: number; reason?: string }): string | null {
  if (r.created) return r.number ? t('Issue #{n} を作りました', { n: r.number }) : t('Issue を作りました');
  if (r.copied) return t('本文はクリップボードに入れました');
  return r.reason ?? null;
}
