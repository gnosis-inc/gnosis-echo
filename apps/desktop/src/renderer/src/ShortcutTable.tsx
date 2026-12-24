import { SHORTCUTS, SHORTCUT_GROUP_LABEL, bindingOf, formatBinding } from './lib/shortcuts.js';
import { t } from './lib/i18n';
import type { Os, ShortcutGroup } from './lib/shortcuts.js';

/** ショートカット一覧の表。⌘/ のモーダルと設定の「ショートカット」タブが同じものを出す。 */
export function ShortcutTable({ os }: { os: Os }) {
  const columns: ShortcutGroup[][] = [
    ['global', 'project', 'browser'],
    ['test', 'panel'],
  ];
  return (
    <div className="sc-grid">
      {columns.map((groups, ci) => (
        <div key={ci}>
          {groups.map((g) => (
            <div key={g}>
              <div className="sc-g">
                {SHORTCUT_GROUP_LABEL[g]}
                {SHORTCUTS.filter((s) => s.group === g).every((s) => s.isNew) && <i className="sc-new">{t('新')}</i>}
              </div>
              {SHORTCUTS.filter((s) => s.group === g).map((s) => (
                <div key={s.id} className="sc-r">
                  <span>
                    {s.title}
                    {s.isNew && !SHORTCUTS.filter((x) => x.group === g).every((x) => x.isNew) && (
                      <i className="sc-new">{t('新')}</i>
                    )}
                  </span>
                  <kbd className="kbd">{formatBinding(bindingOf(s, os), os)}</kbd>
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function ShortcutsModal({ os, onClose }: { os: Os; onClose: () => void }) {
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal sc-win" role="dialog" aria-label={t('ショートカット')} onClick={(e) => e.stopPropagation()}>
        <div className="sc-head">
          <h3>{t('ショートカット')}</h3>
          <button className="drawer-close" title={t('閉じる (Esc)')} onClick={onClose}>
            ✕
          </button>
        </div>
        <ShortcutTable os={os} />
      </div>
    </div>
  );
}
