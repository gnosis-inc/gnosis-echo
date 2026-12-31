/**
 * 右上の「Issue」で開く、いま見ている画面に書き込みながら Issue を書く画面（#1434）。
 * 写しは押したときに映していたページ（テスト先の画面）だけ。echo の窓は写さない（ページを映していないときだけ窓）。
 * ペン・四角・矢印・文字・隠す（黒塗り）で書き込み、「送る」でテスト先の push 先のリポジトリに、書き込んだ写しつきの Issue を作る。
 * 出す先は必ずそのリポジトリ。できた Issue の複製を、選んだ Slack・Discord・Notion にも送る。
 * 本文の後ろには、そのページの URL・直前の操作（開いた URL・押したところ）・直近の console のエラー・警告・失敗した通信を足す（操作とログは外せる）。
 * モーダルにしない（外を触っても閉じない）。閉じるのはボタンだけ。閉じたら書きかけは捨てる（次に開くと空から。#1591）
 */
import { useEffect, useRef, useState } from 'react';
import type { IssueCapture, IssueOpened } from '../../preload/index.ts';
import { issueBodies } from '@gnosis-echo/core/report';
import type { IssueDestView, IssueFields, IssueOptions } from '@gnosis-echo/core';
import { DEST_LABEL, IssueDestForm } from './IssueDests';
import { IssueFieldsForm } from './IssueFieldsForm';
import { t } from './lib/i18n';
import { keepKnown } from './lib/issue-choices';
import { loadCopyTo, saveCopyTo, unsentCopies } from './lib/issue-dest-choice';
import { composeIssueShot, drawIssueMarks, exportScale, type IssueMark, type IssueTool, type Pt } from './lib/issue-marks';

const COLORS = ['#e5484d', '#f5a524', '#3f6ce0', '#1e9e63'] as const;
/** 上げる写しの幅の上限（px）。Retina の窓をそのまま上げると重いので縮める */
const MAX_EXPORT_WIDTH = 2000;

export type IssueDraft = { title: string; body: string; fields: IssueFields };
export const EMPTY_ISSUE_DRAFT: IssueDraft = { title: '', body: '', fields: {} };

/** main が投げた理由だけを取り出す（class の名前つきの頭も落とす） */
const ipcMessage = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');

/** 届いた複製の 1 行。本文を省いた・写しが付かなかったなどの注意も添える */
export const sentLine = (s: { name: string; cut?: boolean; reason?: string }): string =>
  `${t('{name} に送りました', { name: s.name })}${s.cut ? t('（本文は途中まで）') : ''}${s.reason ? `: ${s.reason}` : ''}`;

/** できた Issue に添える注意（伏せた値・付けられなかった項目） */
export const issueNotes = (r: Pick<IssueOpened, 'masked' | 'dropped'>): string =>
  [r.masked ? t('（秘密らしい値 {n} 件を伏せました）', { n: r.masked }) : '', r.dropped ? t('（付けられませんでした: {list}）', { list: r.dropped.join(', ') }) : ''].join('');

export function IssueScreen(p: {
  capture: IssueCapture;
  draft: IssueDraft;
  onDraft: (d: IssueDraft) => void;
  onClose: () => void;
  onSent: (r: IssueOpened) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [base, setBase] = useState<HTMLCanvasElement | null>(null);
  const [marks, setMarks] = useState<IssueMark[]>([]);
  const [redo, setRedo] = useState<IssueMark[]>([]);
  const [drawing, setDrawing] = useState<IssueMark | null>(null);
  const [tool, setTool] = useState<IssueTool>('pen');
  const [color, setColor] = useState<string>(COLORS[0]);
  const [typing, setTyping] = useState<{ at: Pt; screen: { x: number; y: number }; text: string } | null>(null);
  const [attach, setAttach] = useState(true);
  const logCount = p.capture.console.length + p.capture.requests.length;
  const [withLogs, setWithLogs] = useState(true);
  const [withSteps, setWithSteps] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<IssueOpened | null>(null);
  const [bodyCopied, setBodyCopied] = useState(false);
  /** 担当者・ラベルなどの候補。null = 読んでいる・選べない（ログインが無いなど） */
  const [options, setOptions] = useState<IssueOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const fields = options ? keepKnown(p.draft.fields, options) : {};
  const titleRef = useRef<HTMLInputElement>(null);
  const [dests, setDests] = useState<IssueDestView[]>([]);
  const [copyTo, setCopyTo] = useState(() => loadCopyTo(p.capture.repo));
  /** できた Issue。届かなかった複製があるときだけ画面が残り、次に押すと複製だけを送り直す */
  const [madeUrl, setMadeUrl] = useState<string | undefined>(undefined);
  const [addingDest, setAddingDest] = useState(false);
  // 消した送り先の覚えは数えない
  const to = copyTo.filter((id) => dests.some((d) => d.id === id));
  /** 人が選び直したら、その場で覚える（出さずに閉じても、次に開いたとき同じ選び方で始まる）。送り直しで減らした分は覚えない */
  const choose = (next: string[]) => {
    setCopyTo(next);
    if (!madeUrl) saveCopyTo(p.capture.repo, next);
  };
  const slackPicked = dests.some((d) => d.kind === 'slack' && to.includes(d.id));

  useEffect(() => {
    let live = true;
    window.echo.issueDests().then(
      (l) => live && setDests(l),
      (e) => live && setError(ipcMessage(e)),
    );
    return () => {
      live = false;
    };
  }, []);

  // 候補は画面を出してから読む（読めなくても、題と本文だけで出せる）
  useEffect(() => {
    let live = true;
    window.echo.issueOptions().then(
      (o) => live && setOptions(o),
      (e) => live && setOptionsError(ipcMessage(e)),
    );
    return () => {
      live = false;
    };
  }, []);

  // 見えているページの写しを 1 枚にする
  useEffect(() => {
    let live = true;
    void composeIssueShot(p.capture).then(
      (c) => live && setBase(c),
      () => live && setError(t('画面を写せませんでした')),
    );
    return () => {
      live = false;
    };
  }, [p.capture]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !base) return;
    c.width = base.width;
    c.height = base.height;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(base, 0, 0);
    drawIssueMarks(ctx, drawing ? [...marks, drawing] : marks, base.width / Math.max(1, p.capture.width));
  }, [base, marks, drawing, p.capture.width]);

  useEffect(() => {
    if (!p.draft.title) titleRef.current?.focus();
    // 最初に開いたときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const undo = () => {
    if (marks.length === 0) return;
    setRedo((r) => [...r, marks[marks.length - 1]]);
    setMarks((m) => m.slice(0, -1));
  };
  const redoOne = () => {
    if (redo.length === 0) return;
    setMarks((m) => [...m, redo[redo.length - 1]]);
    setRedo((r) => r.slice(0, -1));
  };
  const add = (m: IssueMark) => {
    setMarks((all) => [...all, m]);
    setRedo([]);
  };

  // ⌘Z / ⇧⌘Z（文字を打っている欄の中では、その欄の取り消しに任せる）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoOne();
        else undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const toImage = (e: React.PointerEvent | React.MouseEvent): Pt => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height };
  };

  const commitText = () => {
    if (typing && typing.text.trim()) add({ kind: 'text', color, at: typing.at, text: typing.text.trim() });
    setTyping(null);
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || !base) return;
    // 文字は押し終わってから欄を出す（押した瞬間に出すと、押したことによる焦点の移動で欄がすぐ閉じる）
    if (tool === 'text') return;
    const at = toImage(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrawing(tool === 'pen' ? { kind: 'pen', color, pts: [at] } : { kind: tool, color, a: at, b: at });
  };
  const onClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (tool !== 'text' || !base) return;
    commitText();
    const wrap = e.currentTarget.parentElement!.getBoundingClientRect();
    setTyping({ at: toImage(e), screen: { x: e.clientX - wrap.left, y: e.clientY - wrap.top }, text: '' });
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing) return;
    const at = toImage(e);
    setDrawing(drawing.kind === 'pen' ? { ...drawing, pts: [...drawing.pts, at] } : drawing.kind === 'text' ? drawing : { ...drawing, b: at });
  };
  const onUp = () => {
    if (!drawing) return;
    const tiny = drawing.kind === 'pen' ? drawing.pts.length < 2 : drawing.kind !== 'text' && Math.hypot(drawing.b.x - drawing.a.x, drawing.b.y - drawing.a.y) < 4;
    if (!tiny) add(drawing);
    setDrawing(null);
  };

  const send = async () => {
    const title = p.draft.title.trim();
    if (!title) {
      setError(t('題を書いてください'));
      titleRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    setBodyCopied(false);
    try {
      let png: string | null = null;
      if (attach && canvasRef.current) {
        const c = canvasRef.current;
        const s = exportScale(c.width, MAX_EXPORT_WIDTH);
        if (s === 1) png = c.toDataURL('image/png');
        else {
          const out = document.createElement('canvas');
          out.width = Math.round(c.width * s);
          out.height = Math.round(c.height * s);
          out.getContext('2d')?.drawImage(c, 0, 0, out.width, out.height);
          png = out.toDataURL('image/png');
        }
      }
      const [body, ...shorter] = issueBodies(p.draft.body, { urls: p.capture.pages.map((x) => x.url), steps: p.capture.steps, console: p.capture.console, requests: p.capture.requests }, { logs: withLogs, steps: withSteps });
      const r = await window.echo.issueSubmit({ title, body, shorter, png, fields, to, ...(madeUrl ? { issueUrl: madeUrl } : {}) });
      if (!madeUrl && !r.created) {
        // Issue ができていないので、複製も送られていない
        if (r.opened) setResult(r);
        else setError(r.reason ?? t('Issue を作れませんでした'));
        return;
      }
      if (r.created) {
        setMadeUrl(r.url);
      }
      const left = unsentCopies(to, r.sent);
      if (left.length === 0) return p.onSent(r);
      // 届いた先は外す（もう一度押しても二重に届かない）
      setCopyTo(left);
      const sent = r.sent ?? [];
      setError(
        [
          ...sent.filter((x) => !x.ok).map((x) => `${x.name}: ${x.reason ?? ''}`),
          ...(r.created ? [`${t('Issue を作りました')}${issueNotes(r)}`] : []),
          ...sent.filter((x) => x.ok).map(sentLine),
        ].join('\n'),
      );
    } catch (e) {
      setError(ipcMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const tools: { id: IssueTool; label: string; icon: React.ReactNode }[] = [
    { id: 'pen', label: t('ペン'), icon: <path d="M4 20l4-1 11-11-3-3L5 16l-1 4z" /> },
    { id: 'rect', label: t('四角'), icon: <rect x="4" y="6" width="16" height="12" rx="1" /> },
    { id: 'arrow', label: t('矢印'), icon: <path d="M5 19L19 5M10 5h9v9" /> },
    { id: 'text', label: t('文字'), icon: <path d="M5 6V4h14v2M12 4v16M9 20h6" /> },
    { id: 'hide', label: t('隠す'), icon: <rect x="4" y="8" width="16" height="8" fill="currentColor" /> },
  ];

  return (
    <div className="issue-screen" data-over-page="" data-testid="issue-screen">
      <div className="is-bar">
        <span className="is-title">{t('Issue を書く')}</span>
        <span className="is-tools" role="toolbar">
          {tools.map((x) => (
            <button key={x.id} className={`is-tool ${tool === x.id ? 'on' : ''}`} title={x.label} aria-label={x.label} aria-pressed={tool === x.id} onClick={() => { commitText(); setTool(x.id); }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                {x.icon}
              </svg>
            </button>
          ))}
          <span className="is-sep" />
          {COLORS.map((c) => (
            <button key={c} className={`is-color ${color === c ? 'on' : ''}`} style={{ background: c }} aria-label={c} aria-pressed={color === c} onClick={() => setColor(c)} />
          ))}
          <span className="is-sep" />
          <button className="is-tool" title={t('元に戻す')} aria-label={t('元に戻す')} disabled={marks.length === 0} onClick={undo}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3" /></svg>
          </button>
          <button className="is-tool" title={t('やり直す')} aria-label={t('やり直す')} disabled={redo.length === 0} onClick={redoOne}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M15 14l5-5-5-5M20 9H9a5 5 0 000 10h3" /></svg>
          </button>
        </span>
        <button className="is-close" onClick={p.onClose}>{t('閉じる')}</button>
      </div>
      <div className="is-body">
        <div className="is-stage">
          <div className="is-canvas-wrap">
            <canvas
              ref={canvasRef}
              className={`is-canvas tool-${tool}`}
              data-testid="issue-canvas"
              onPointerDown={onDown}
              onClick={onClick}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
            />
            {typing && (
              <input
                className="is-text-input"
                autoFocus
                style={{ left: typing.screen.x, top: typing.screen.y, color }}
                value={typing.text}
                onChange={(e) => setTyping({ ...typing, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitText();
                  if (e.key === 'Escape') setTyping(null);
                }}
                onBlur={commitText}
              />
            )}
          </div>
        </div>
        <aside className="is-form">
          <div className="is-dest">
            <span className="is-label">{t('出す先')}</span>
            <span className="is-repo">{p.capture.repo ?? t('リモートがありません')}</span>
          </div>
          <div className="is-dest">
            <span className="is-label">{t('複製を送る先')}</span>
            {dests.map((d) => (
              <label key={d.id} className="is-check" data-testid="issue-dest">
                <input type="checkbox" checked={to.includes(d.id)} onChange={(e) => choose(e.target.checked ? [...to, d.id] : to.filter((x) => x !== d.id))} />
                <span className="is-repo">{d.name}</span>
                <span className="is-label">{DEST_LABEL[d.kind]}</span>
              </label>
            ))}
            {addingDest ? (
              <IssueDestForm
                onAdded={(l) => {
                  // 足したばかりのものは、送るつもりなので選んでおく
                  const added = l.filter((d) => !dests.some((x) => x.id === d.id)).map((d) => d.id);
                  setDests(l);
                  choose([...to, ...added]);
                  setAddingDest(false);
                }}
                onCancel={() => setAddingDest(false)}
              />
            ) : (
              <button className="is-dest-add" onClick={() => setAddingDest(true)}>{t('＋ 送り先')}</button>
            )}
          </div>
          <input
            ref={titleRef}
            className="is-input"
            placeholder={t('題')}
            aria-label={t('題')}
            value={p.draft.title}
            onChange={(e) => p.onDraft({ ...p.draft, title: e.target.value })}
          />
          <textarea
            className="is-input is-text"
            placeholder={t('何が起きたか、どうなってほしいか')}
            aria-label={t('本文')}
            value={p.draft.body}
            onChange={(e) => p.onDraft({ ...p.draft, body: e.target.value })}
          />
          {!madeUrl && options && <IssueFieldsForm options={options} fields={fields} onChange={(f) => p.onDraft({ ...p.draft, fields: f })} />}
          {!madeUrl && optionsError && <div className="is-note">{optionsError}</div>}
          <label className="is-check">
            <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
            {t('写しを添える')}
          </label>
          {attach && slackPicked && <div className="is-note">{t('Slack には写しが付きません')}</div>}
          {p.capture.steps.length > 0 && (
            <label className="is-check" data-testid="issue-steps">
              <input type="checkbox" checked={withSteps} onChange={(e) => setWithSteps(e.target.checked)} />
              {t('直前の操作を添える（{n}）', { n: p.capture.steps.length })}
            </label>
          )}
          {logCount > 0 && (
            <label className="is-check" data-testid="issue-logs">
              <input type="checkbox" checked={withLogs} onChange={(e) => setWithLogs(e.target.checked)} />
              {t('console と失敗した通信を添える（{n}）', { n: logCount })}
            </label>
          )}
          {p.capture.skipped && <div className="is-note">{t('認証アプリの鍵が出ているページは写していません')}</div>}
          {error && <div className="is-error">{error}</div>}
          {result && (
            <div className="is-note">
              {[result.reason, result.masked ? t('秘密らしい値 {n} 件を伏せました', { n: result.masked }) : null, result.imageCopied ? t('作成画面を開きました。写しはクリップボードに入っているので貼り付けてください') : t('作成画面を開きました'), result.fullBody ? t('本文は長いので一部を省きました') : null, to.length > 0 ? t('Issue ができていないので、複製は送っていません') : null]
                .filter(Boolean)
                .join(' / ')}
            </div>
          )}
          {result?.fullBody && (
            <button data-testid="issue-copy-body" onClick={() => void navigator.clipboard.writeText(result.fullBody!).then(() => setBodyCopied(true), (e) => setError(ipcMessage(e)))}>
              {bodyCopied ? t('コピーしました') : t('本文の全文をコピー')}
            </button>
          )}
          <button className="primary is-send" disabled={busy || !p.capture.repo || (madeUrl !== undefined && to.length === 0) || !p.draft.title.trim()} onClick={() => void send()}>
            {busy ? t('送っています…') : madeUrl ? t('複製を送り直す') : t('Issue を出す')}
          </button>
        </aside>
      </div>
    </div>
  );
}
