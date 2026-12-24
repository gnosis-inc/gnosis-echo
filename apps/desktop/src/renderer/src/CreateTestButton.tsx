import { useState } from 'react';
import { t } from './lib/i18n';

/**
 * 「＋ テストを作成」。押すとボタンの下に記録 / AI / タスクの択が出る（外を押すか Esc で閉じる）。
 * テストの画面と操作の画面の両方に置くので部品にしてある。
 */
export function CreateTestButton(p: { busy: boolean; onRecord: () => void; onAi: () => void; onTask?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="create-wrap"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button className="primary" disabled={p.busy} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {t('＋ テストを作成')}
      </button>
      {open && (
        <div className="ref-add-menu create-menu" role="menu">
          <button
            role="menuitem"
            autoFocus
            onClick={() => {
              setOpen(false);
              p.onRecord();
            }}
          >
            {t('⏺ 記録で作成')}
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              p.onAi();
            }}
          >
            {t('✨ AI と話して作る')}
          </button>
          {p.onTask && (
            <button
              role="menuitem"
              onClick={() => {
                setOpen(false);
                p.onTask?.();
              }}
            >
              {t('🎯 タスクで作る')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
