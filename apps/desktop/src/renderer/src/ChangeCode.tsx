import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewRun, ReviewTarget } from '../../main/review/types';
import { parsePatch, patchCounts, screensOfFile } from './lib/change-overview';
import { t } from './lib/i18n';

type ChangedFile = { path: string; status: string; previous?: string; patch?: string };

/**
 * 変更の「コード」: PR の差分の見方（ファイルごとの差分）に、そのファイルが関わる変わった画面と「見に行く」を添える。
 * 差分は読むだけ（コメントは書かない）。大きすぎて切った差分は「差分は大きすぎて出せません」
 */
export function ChangeCode({ files, run, busy, onLook, focus }: {
  files: ChangedFile[]; run: ReviewRun | null; busy: boolean; onLook: (target: ReviewTarget) => void;
  /** 付箋から開く場所（そのファイルを開き、行へ動かして強調する）。n は同じ場所をもう一度押したときも動かすための番号 */
  focus?: { file: string; line: number | null; n: number } | null;
}) {
  const parsed = useMemo(() => files.map((f) => ({ file: f, lines: f.patch ? parsePatch(f.patch) : null })), [files]);
  // 最初は 10 ファイルまで開いておく（多い差分で重くしない）
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(files.slice(0, 10).map((f) => f.path)));
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    setOpen((s) => (s.has(focus.file) ? s : new Set([...s, focus.file])));
    // 開いた後の描画を待ってから動かす。行が差分に無ければ（行番号が古い等）ファイルの先頭へ
    const timer = setTimeout(() => {
      const el = root.current;
      const row = focus.line ? el?.querySelector<HTMLElement>(`[data-file="${CSS.escape(focus.file)}"] tr[data-new="${focus.line}"]`) : null;
      (row ?? el?.querySelector<HTMLElement>(`[data-file="${CSS.escape(focus.file)}"]`))?.scrollIntoView({ block: 'center' });
    }, 0);
    return () => clearTimeout(timer);
  }, [focus]);
  const toggle = (path: string) => setOpen((s) => { const n = new Set(s); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  if (files.length === 0) return <div className="co-empty">{t('変わったファイルはありません')}</div>;
  return (
    <div className="cc-files" ref={root}>
      {parsed.map(({ file, lines }) => {
        const counts = lines ? patchCounts(lines) : null;
        const screens = screensOfFile(run, file.path);
        const isOpen = open.has(file.path);
        return (
          <section key={file.path} className="co-card cc-file" data-file={file.path}>
            <header className="cc-file-head">
              <button type="button" className="cc-toggle" aria-expanded={isOpen} onClick={() => toggle(file.path)}>{isOpen ? '▾' : '▸'}</button>
              <code className="cc-path" title={file.previous ? `${file.previous} → ${file.path}` : file.path}>{file.previous ? `${file.previous} → ` : ''}{file.path}</code>
              {counts && <span className="cc-counts"><span className="add">+{counts.add}</span> <span className="del">−{counts.del}</span></span>}
              <span className="co-spacer" />
              {screens.map((s) => (
                <button key={s.id} type="button" className="cc-screen" disabled={busy} title={t('この画面を見に行く')} onClick={() => onLook(s)}>{s.name} ›</button>
              ))}
            </header>
            {isOpen && (lines ? (
              <table className="cc-diff">
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={i} className={l.kind} data-new={l.newNo} data-hit={focus && focus.file === file.path && focus.line === l.newNo && l.kind !== 'hunk' ? '' : undefined}>
                      <td className="cc-no">{l.oldNo ?? ''}</td>
                      <td className="cc-no">{l.newNo ?? ''}</td>
                      <td className="cc-code">{l.kind === 'hunk' ? l.text : <><span className="cc-mark">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>{l.text}</>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <div className="cc-nopatch">{t('差分は大きすぎるか、文字でないため出せません')}</div>)}
          </section>
        );
      })}
    </div>
  );
}
