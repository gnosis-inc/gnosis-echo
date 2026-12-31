import { useEffect, useState } from 'react';
import { ipcErrorMessage } from './lib/attachments.js';
import { t } from './lib/i18n.js';

/**
 * Google ドライブの中から資料を選ぶ画面。echo の中で完結させる（ブラウザへ行かせない）。
 * 見えるのは「接続」のサービスアカウントに共有されている範囲だけ。
 */

export type DriveFolder = { id: string; name: string };
type DriveEntry = Awaited<ReturnType<typeof window.echo.listDriveFiles>>[number];

const KIND: Record<string, string> = {
  'application/vnd.google-apps.document': t('ドキュメント'),
  'application/vnd.google-apps.spreadsheet': t('スプレッドシート'),
  'application/vnd.google-apps.presentation': t('スライド'),
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint',
};

function kindOf(f: DriveEntry): string {
  if (f.folder) return '';
  if (f.mimeType.startsWith('image/')) return t('画像');
  if (f.mimeType.startsWith('text/')) return t('テキスト');
  return KIND[f.mimeType] ?? '';
}

export function DrivePicker({
  start,
  onPick,
  onClose,
}: {
  /** 最初に開くフォルダ。null なら入口（共有ドライブと、共有されているもの）。 */
  start: DriveFolder | null;
  onPick: (file: DriveFolder) => void;
  onClose: () => void;
}) {
  const [path, setPath] = useState<DriveFolder[]>(start ? [start] : []);
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<DriveEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const folderId = path[path.length - 1]?.id;

  // 打つたびに探しに行かないよう、少し待ってから反映する
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    let stale = false;
    setEntries(null);
    setError(null);
    window.echo.listDriveFiles({ folderId, query: query || undefined }).then(
      (list) => !stale && setEntries(list),
      (e) => !stale && setError(ipcErrorMessage(e)),
    );
    return () => {
      stale = true;
    };
  }, [folderId, query]);

  const open = (folder: DriveFolder) => {
    setTyped('');
    setQuery('');
    setPath((p) => [...p, folder]);
  };

  return (
    <div
      className="modal-back"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="modal drive" onClick={(e) => e.stopPropagation()}>
        <h3>{t('Google ドライブから選ぶ')}</h3>
        <input
          type="text"
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={t('名前で探す')}
        />
        {!query && (
          <div className="drive-path">
            <button type="button" className="link" disabled={path.length === 0} onClick={() => setPath([])}>
              {t('共有されているもの')}
            </button>
            {path.map((f, i) => (
              <span key={f.id}>
                {' › '}
                <button
                  type="button"
                  className="link"
                  disabled={i === path.length - 1}
                  onClick={() => setPath(path.slice(0, i + 1))}
                >
                  {f.name}
                </button>
              </span>
            ))}
          </div>
        )}
        {error && <div className="uierror">{error}</div>}
        {!error && entries === null && <div className="drive-note">{t('読み込み中…')}</div>}
        {entries?.length === 0 && (
          <div className="drive-note">
            {query
              ? t('見つかりませんでした')
              : folderId
                ? t('このフォルダには何もありません')
                : t('共有されているものがありません。読みたいフォルダやファイルを、「設定 → Notion・Google Drive」の Google Drive のサービスアカウントのアドレスに共有してください')}
          </div>
        )}
        {entries && entries.length > 0 && (
          <ul className="drive-list">
            {entries.map((f) => (
              <li key={f.id}>
                <button type="button" onClick={() => (f.folder ? open(f) : onPick(f))}>
                  <span className="drive-icon">{f.folder ? '📁' : '📄'}</span>
                  <span className="drive-name">{f.name}</span>
                  <span className="drive-kind">{kindOf(f)}</span>
                  <span className="drive-date">{f.modifiedTime?.slice(0, 10) ?? ''}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="modal-btns">
          <button type="button" onClick={onClose}>
            {t('閉じる')}
          </button>
        </div>
      </div>
    </div>
  );
}
