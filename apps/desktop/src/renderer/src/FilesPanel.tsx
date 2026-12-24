import { useEffect, useRef, useState } from 'react';
import { InboxesSection } from './InboxesSection';
import { locale, t } from './lib/i18n';

/**
 * 右タブ「テストの材料」。files/（upload が上げる資産）と、アプリの中のブラウザで受け取ったファイル（この PC だけ）と、
 * シークレット（fill の valueFrom が指す参照名。値は OS キーチェーンにだけあり、ここには返ってこない）を並べる。
 * シークレットは「使えるページ」（origin）にだけ入る。足すときと値を入れるときに一緒に決め、あとから変えられる。
 * 中身を見る・足す（落とす / 選ぶ）・名前を変える（使っているテストの手も書き換わる）・消す（ゴミ箱へ）・受け取ったものを files/ へ移す。
 * テストが使っているのに files/ に無いファイルは先頭に出して、その場で置けるようにする。
 */

export type FileArea = 'files' | 'received';
type FileUse = { kind: 'test' | 'hand' | 'node'; id: string; title: string };
type FileRow = { rel: string; bytes: number; mtime: string };
type SecretRow = { name: string; source: 'keyring' | 'env' | null; origins: string[]; wants: string[]; uses: FileUse[] };
type FilesList = {
  files: Array<FileRow & { uses: FileUse[] }>;
  received: FileRow[];
  missing: Array<{ rel: string; uses: FileUse[] }>;
  /** 名札（files/*.dvc）だけで、本体は置き場にあるもの（実行の前に取る） */
  notPulled?: Array<{ rel: string; bytes: number; uses: FileUse[] }>;
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

const when = (iso: string) => new Date(iso).toLocaleString(locale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const baseName = (rel: string) => rel.split('/').pop() ?? rel;
const usesText = (uses: FileUse[]) => uses.map((u) => u.title).join(t('、'));

export function FilesPanel({ onView, onError }: { onView: (area: FileArea, rel: string) => void; onError: (m: string) => void }) {
  const [list, setList] = useState<FilesList | null>(null);
  const [secrets, setSecrets] = useState<SecretRow[] | null>(null);
  /** シークレットの行の入力（値を入れる・名前を変える・使えるページ・足す）。値は入れたらすぐ捨てる */
  const [secretEdit, setSecretEdit] = useState<{
    mode: 'value' | 'rename' | 'pages' | 'add';
    name: string;
    value: string;
    /** 使えるページ（空白・改行・カンマ区切りの URL / origin）。null なら変えない */
    pages: string | null;
    from?: string;
  } | null>(null);
  const [renaming, setRenaming] = useState<{ rel: string; name: string } | null>(null);
  const [dropping, setDropping] = useState(false);
  /** 足した・移した直後のファイル（一覧で目立たせる） */
  const [fresh, setFresh] = useState<string[]>([]);
  const depth = useRef(0);
  /** 一覧の行をつかんで外へ出している間（自分の一覧に落としても足し直さない）。落としたあと最初にマウスが動いたら戻す */
  const draggingOut = useRef(false);

  const load = async () => {
    try {
      setList((await window.echo.filesList()) as FilesList);
      setSecrets(((await window.echo.secretsStatus()) as { secrets: SecretRow[] }).secrets);
    } catch (e) {
      onError(errText(e));
    }
  };
  useEffect(() => {
    void load();
    const off = window.echo.onFilesChanged(() => void load());
    // テストの手が変わると使っているところも変わるので、開いている間は時々読み直す
    const t = setInterval(() => void load(), 5000);
    return () => {
      off();
      clearInterval(t);
    };
  }, []);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      onError(errText(e));
    }
    await load();
  };
  const add = (paths?: string[]) =>
    act(async () => {
      const added = await window.echo.filesAdd(paths);
      if (added.length) setFresh(added);
    });
  const rename = () => {
    const r = renaming;
    if (!r) return;
    setRenaming(null);
    if (r.name.trim() === baseName(r.rel)) return;
    void act(async () => setFresh([await window.echo.filesRename(r.rel, r.name.trim())]));
  };

  const saveSecret = () => {
    const ed = secretEdit;
    if (!ed) return;
    setSecretEdit(null);
    if (ed.mode === 'rename') {
      if (ed.from && ed.name.trim() && ed.name.trim() !== ed.from) void act(() => window.echo.secretsRename(ed.from!, ed.name.trim()));
      return;
    }
    if (ed.mode === 'pages') {
      void act(() => window.echo.secretsPages(ed.name, splitPages(ed.pages ?? '')));
      return;
    }
    if (!ed.name.trim() || !ed.value) return;
    void act(() => window.echo.secretsSet(ed.name.trim(), ed.value, ed.pages === null ? undefined : splitPages(ed.pages)));
  };
  const pagesInput = (ed: NonNullable<typeof secretEdit>, autoFocus = false) => (
    <input
      className="file-rename mono"
      autoFocus={autoFocus}
      placeholder={t('使えるページの URL')}
      value={ed.pages ?? ''}
      onChange={(e) => setSecretEdit({ ...ed, pages: e.target.value })}
      onKeyDown={secretKeys}
    />
  );
  const secretKeys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) saveSecret();
    if (e.key === 'Escape') setSecretEdit(null);
  };

  /** 行をつかんだ: OS のファイルのドラッグにして、隣のページのアップロード欄や Finder へ落とせるようにする */
  const dragOut = (e: React.DragEvent, area: FileArea, rel: string) => {
    e.preventDefault();
    draggingOut.current = true;
    window.addEventListener('mousemove', () => (draggingOut.current = false), { once: true });
    window.echo.filesDrag(area, rel);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    depth.current = 0;
    setDropping(false);
    if (draggingOut.current) {
      draggingOut.current = false;
      return;
    }
    const paths = [...e.dataTransfer.files].map((f) => window.echo.pathOfFile(f)).filter(Boolean);
    if (paths.length) void add(paths);
  };

  return (
    <div
      className={`dock-inner files-panel ${dropping ? 'dropping' : ''}`}
      onDragEnter={(e) => {
        if (draggingOut.current || !e.dataTransfer.types.includes('Files')) return;
        depth.current += 1;
        setDropping(true);
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDropping(false);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={onDrop}
    >
      {list && list.missing.length > 0 && (
        <section className="files-sec">
          <h3 className="files-h">{t('無いファイル')}</h3>
          <ul className="files-list">
            {list.missing.map((m) => (
              <li key={m.rel} className="file missing">
                <div className="file-top">
                  <span className="file-name mono">{m.rel}</span>
                  <span className="pill failed">{t('無い')}</span>
                </div>
                <div className="file-uses">{usesText(m.uses)}</div>
                <div className="file-actions">
                  <button className="link" onClick={() => void act(() => window.echo.filesPlace(m.rel))}>
                    {t('置く')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="files-sec">
        <div className="dock-head">
          <h3 className="files-h">{t('テストで使うファイル')}</h3>
          <span className="sp" />
          <button className="link" onClick={() => void window.echo.filesReveal('files')}>
            {t('フォルダ')}
          </button>
          <button className="link" onClick={() => void add()}>
            {t('＋ 追加')}
          </button>
        </div>
        <ul className="files-list">
          {list === null && <li className="empty">{t('読み込んでいます…')}</li>}
          {list !== null && list.files.length === 0 && !list.notPulled?.length && <li className="empty">{t('まだありません')}</li>}
          {list?.notPulled?.map((f) => (
            <li key={f.rel} className="file">
              <div className="file-top">
                <span className="file-name mono">{f.rel}</span>
                <span className="file-meta">{formatBytes(f.bytes)}</span>
                <span className="pill">{t('未取得')}</span>
              </div>
              {f.uses.length > 0 && <div className="file-uses">{usesText(f.uses)}</div>}
              <div className="file-actions">
                <button className="link" onClick={() => void act(() => window.echo.filesTrash('files', f.rel))}>
                  {t('消す')}
                </button>
              </div>
            </li>
          ))}
          {list?.files.map((f) => (
            <li key={f.rel} className={`file ${fresh.includes(f.rel) ? 'fresh' : ''}`} draggable={renaming?.rel !== f.rel} onDragStart={(e) => dragOut(e, 'files', f.rel)}>
              <div className="file-top">
                {renaming?.rel === f.rel ? (
                  <input
                    className="file-rename mono"
                    autoFocus
                    value={renaming.name}
                    onChange={(e) => setRenaming({ rel: f.rel, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) rename();
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                    onBlur={rename}
                  />
                ) : (
                  <button className="file-name link mono" onClick={() => onView('files', f.rel)}>
                    {f.rel}
                  </button>
                )}
                <span className="file-meta">{formatBytes(f.bytes)}</span>
              </div>
              {f.uses.length > 0 && <div className="file-uses">{usesText(f.uses)}</div>}
              <div className="file-actions">
                <button className="link" onClick={() => setRenaming({ rel: f.rel, name: baseName(f.rel) })}>
                  {t('名前を変える')}
                </button>
                <button className="link" onClick={() => void window.echo.filesReveal('files', f.rel)}>
                  {t('フォルダで見る')}
                </button>
                <button className="link" onClick={() => void act(() => window.echo.filesTrash('files', f.rel))}>
                  {t('消す')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="files-sec">
        <div className="dock-head">
          <h3 className="files-h">{t('受け取ったファイル')}</h3>
          <span className="sp" />
          <button className="link" onClick={() => void window.echo.filesReveal('received')}>
            {t('フォルダ')}
          </button>
        </div>
        <ul className="files-list">
          {list !== null && list.received.length === 0 && <li className="empty">{t('まだありません')}</li>}
          {list?.received
            .slice()
            .sort((a, b) => (a.mtime < b.mtime ? 1 : -1))
            .map((f) => (
              <li key={f.rel} className="file" draggable onDragStart={(e) => dragOut(e, 'received', f.rel)}>
                <div className="file-top">
                  <button className="file-name link mono" onClick={() => onView('received', f.rel)}>
                    {f.rel}
                  </button>
                  <span className="file-meta">
                    {formatBytes(f.bytes)} · {when(f.mtime)}
                  </span>
                </div>
                <div className="file-actions">
                  <button
                    className="link"
                    onClick={() =>
                      void act(async () => {
                        setFresh([await window.echo.filesKeep(f.rel)]);
                      })
                    }
                  >
                    {t('テストで使う')}
                  </button>
                  <button className="link" onClick={() => void window.echo.filesReveal('received', f.rel)}>
                    {t('フォルダで見る')}
                  </button>
                  <button className="link" onClick={() => void act(() => window.echo.filesTrash('received', f.rel))}>
                    {t('消す')}
                  </button>
                </div>
              </li>
            ))}
        </ul>
      </section>

      <section className="files-sec">
        <div className="dock-head">
          <h3 className="files-h">{t('シークレット')}</h3>
          <span className="sp" />
          <button className="link" onClick={() => setSecretEdit({ mode: 'add', name: '', value: '', pages: '' })}>
            {t('＋ 追加')}
          </button>
        </div>
        <ul className="files-list">
          {secretEdit?.mode === 'add' && (
            <li className="file">
              <div className="file-top">
                <input
                  className="file-rename mono"
                  autoFocus
                  placeholder={t('名前')}
                  value={secretEdit.name}
                  onChange={(e) => setSecretEdit({ ...secretEdit, name: e.target.value })}
                  onKeyDown={secretKeys}
                />
                <input
                  className="file-rename mono"
                  type="password"
                  placeholder={t('値')}
                  autoComplete="new-password"
                  value={secretEdit.value}
                  onChange={(e) => setSecretEdit({ ...secretEdit, value: e.target.value })}
                  onKeyDown={secretKeys}
                />
              </div>
              <div className="file-top">{pagesInput(secretEdit)}</div>
              <div className="file-actions">
                <button
                  className="link"
                  disabled={!secretEdit.name.trim() || !secretEdit.value || splitPages(secretEdit.pages ?? '').length === 0}
                  onClick={saveSecret}
                >
                  {t('入れる')}
                </button>
                <button className="link" onClick={() => setSecretEdit(null)}>
                  {t('やめる')}
                </button>
              </div>
            </li>
          )}
          {secrets !== null && secrets.length === 0 && secretEdit?.mode !== 'add' && <li className="empty">{t('まだありません')}</li>}
          {secrets?.map((r) => {
            const editing = secretEdit && secretEdit.mode !== 'add' && (secretEdit.from ?? secretEdit.name) === r.name ? secretEdit : null;
            return (
              <li key={r.name} className={`file ${r.source ? '' : 'missing'}`}>
                <div className="file-top">
                  {editing?.mode === 'rename' ? (
                    <input
                      className="file-rename mono"
                      autoFocus
                      value={editing.name}
                      onChange={(e) => setSecretEdit({ ...editing, name: e.target.value })}
                      onKeyDown={secretKeys}
                      onBlur={saveSecret}
                    />
                  ) : (
                    <span className="file-name mono">{r.name}</span>
                  )}
                  {r.source ? (
                    <span className="pill passed">{r.source === 'keyring' ? t('キーチェーン') : t('環境変数')}</span>
                  ) : (
                    <span className="pill failed">{t('未登録')}</span>
                  )}
                  {r.source && r.origins.length === 0 && (r.uses.length > 0 || r.wants.length > 0) && <span className="pill failed">{t('使えるページ無し')}</span>}
                </div>
                {r.origins.length > 0 && <div className="file-uses mono">{r.origins.join('  ')}</div>}
                {r.source === 'keyring' &&
                  r.wants.map((w) => (
                    <div key={w} className="file-top">
                      <span className="file-uses mono">{w}</span>
                      <span className="pill failed">{t('未許可')}</span>
                      <span className="sp" />
                      <button className="link" onClick={() => void act(() => window.echo.secretsPages(r.name, [...r.origins, w]))}>
                        {t('許可する')}
                      </button>
                    </div>
                  ))}
                {r.uses.length > 0 && <div className="file-uses">{usesText(r.uses)}</div>}
                {editing?.mode === 'value' && (
                  <div className="file-top">
                    <input
                      className="file-rename mono"
                      type="password"
                      autoFocus
                      placeholder={t('値')}
                      autoComplete="new-password"
                      value={editing.value}
                      onChange={(e) => setSecretEdit({ ...editing, value: e.target.value })}
                      onKeyDown={secretKeys}
                    />
                  </div>
                )}
                {editing?.pages != null && editing.mode !== 'rename' && <div className="file-top">{pagesInput(editing, editing.mode === 'pages')}</div>}
                <div className="file-actions">
                  {editing?.mode === 'value' || editing?.mode === 'pages' ? (
                    <>
                      <button className="link" disabled={editing.mode === 'value' && !editing.value} onClick={saveSecret}>
                        {t('入れる')}
                      </button>
                      <button className="link" onClick={() => setSecretEdit(null)}>
                        {t('やめる')}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="link"
                        onClick={() => setSecretEdit({ mode: 'value', name: r.name, value: '', pages: r.source === 'keyring' && r.origins.length ? null : '' })}
                      >
                        {r.source ? t('値を変える') : t('値を入れる')}
                      </button>
                      {r.source === 'keyring' && (
                        <button className="link" onClick={() => setSecretEdit({ mode: 'pages', name: r.name, value: '', pages: r.origins.join(' ') })}>
                          {t('使えるページ')}
                        </button>
                      )}
                      <button className="link" onClick={() => setSecretEdit({ mode: 'rename', name: r.name, value: '', pages: null, from: r.name })}>
                        {t('名前を変える')}
                      </button>
                      {(r.source === 'keyring' || (!r.source && r.uses.length === 0)) && (
                        <button className="link" onClick={() => void act(() => window.echo.secretsForget(r.name))}>
                          {t('消す')}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <InboxesSection onError={onError} />
    </div>
  );
}

const splitPages = (text: string) => text.split(/[\s,]+/).filter(Boolean);

function errText(e: unknown): string {
  return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
}
