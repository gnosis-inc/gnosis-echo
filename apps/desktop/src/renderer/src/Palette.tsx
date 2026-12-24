import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { highlightRanges, scoreFields } from './lib/search.js';
import type { Os } from './lib/shortcuts.js';
import { t, tc } from './lib/i18n';

/**
 * ⌘K パレット「探す・操作」。テスト（まとまり含む）・操作・設定項目を 1 つの検索で出す。
 * cmdk は入れず素の React で書く（依存を増やさない。既存 UI は素の CSS で統一）。
 * 項目の中身は App が作り、ここは検索・選択・キー操作だけを持つ。
 */

export type PaletteGroup = 'test' | 'op' | 'settings';

export type PaletteItem = {
  id: string;
  group: PaletteGroup;
  title: string;
  /** 右端の補足（アカウント名・「まとまり · 3 件」・「設定 › ログイン情報」など） */
  sub?: string;
  /** 右端のキー表示 */
  keys?: string;
  /** 先頭の印（テストの結果ドット / まとまり） */
  mark?: 'ok' | 'ng' | 'no' | 'state' | 'op' | 'setting';
  keywords?: string[];
  /** 何も打っていないときに出す「よく使う操作」 */
  frequent?: boolean;
  disabled?: boolean;
  run: () => void;
};

const GROUP_ORDER: PaletteGroup[] = ['test', 'op', 'settings'];
/** 分類の見出し（GROUP_ORDER と同じ並び） */
const GROUP_LABEL = [tc('group', 'テスト'), tc('group', '操作'), tc('group', '設定')];

export function Highlight({ text, query }: { text: string; query: string }) {
  const ranges = highlightRanges(query, text);
  if (ranges.length === 0) return <>{text}</>;
  const out: Array<string | ReactElement> = [];
  let pos = 0;
  ranges.forEach(([s, e], i) => {
    if (s > pos) out.push(text.slice(pos, s));
    out.push(<b key={i}>{text.slice(s, e)}</b>);
    pos = e;
  });
  if (pos < text.length) out.push(text.slice(pos));
  return <>{out}</>;
}

export function Palette({
  items,
  os,
  onClose,
}: {
  items: PaletteItem[];
  os: Os;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => {
    const q = query.trim();
    let list: PaletteItem[];
    if (!q) {
      list = items.filter((it) => it.frequent);
    } else {
      list = items
        .map((it) => ({
          it,
          score: scoreFields(q, [
            ['title', it.title],
            ['description', it.sub ?? ''],
            ...(it.keywords ?? []).map((k): ['keyword', string] => ['keyword', k]),
          ]),
        }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.it);
    }
    // 分類ごとにまとめ、分類の順は固定
    return GROUP_ORDER.flatMap((g) => list.filter((it) => it.group === g)).slice(0, 40);
  }, [items, query]);

  useEffect(() => setIndex(0), [query]);

  // 選択行が見えるようにスクロール
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${index}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [index, results]);

  const pick = (it: PaletteItem | undefined) => {
    if (!it || it.disabled) return;
    onClose();
    it.run();
  };

  let lastGroup: PaletteGroup | null = null;
  return (
    <div className="modal-back palette-back" onClick={onClose}>
      <div className="palette" role="dialog" aria-label={t('探す・操作')} onClick={(e) => e.stopPropagation()}>
        <div className="pal-in">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-4-4" />
          </svg>
          <input
            autoFocus
            value={query}
            placeholder={t('テスト・操作・設定を探す')}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => Math.min(i + 1, Math.max(results.length - 1, 0)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                pick(results[index]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
          />
        </div>
        <div className="pal-list" ref={listRef}>
          {results.length === 0 && (
            <div className="pal-empty">
              {query.trim() ? t('該当するものがありません') : t('よく使う操作はありません')}
            </div>
          )}
          {results.map((it, i) => {
            const head = it.group !== lastGroup ? <div className="pal-grp">{GROUP_LABEL[GROUP_ORDER.indexOf(it.group)]}</div> : null;
            lastGroup = it.group;
            return (
              <div key={it.id}>
                {head}
                <div
                  data-idx={i}
                  className={`pal-it ${i === index ? 'on' : ''} ${it.disabled ? 'dis' : ''}`}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => pick(it)}
                >
                  {it.mark === 'state' ? (
                    <span className="lv-state-dot pal-mark" />
                  ) : it.mark === 'op' ? (
                    <span className="pal-mark pal-op">›</span>
                  ) : it.mark === 'setting' ? (
                    <svg className="pal-mark" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="3" />
                      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
                    </svg>
                  ) : (
                    <span className={`lv-mark pal-mark ${it.mark ?? 'no'}`}>
                      {it.mark === 'ok' ? '○' : it.mark === 'ng' ? '×' : ''}
                    </span>
                  )}
                  <span className="pal-title">
                    <Highlight text={it.title} query={query} />
                  </span>
                  {it.sub && <span className="pal-sub">{it.sub}</span>}
                  {it.keys && <kbd className="kbd">{it.keys}</kbd>}
                </div>
              </div>
            );
          })}
        </div>
        <div className="pal-foot">
          <span>{t('↑↓ 選ぶ')}</span>
          <span>{t('⏎ 開く・実行')}</span>
          <span>{t('Esc 閉じる')}</span>
          <span className="pal-foot-r">{t('{key} でいつでも開く', { key: os === 'mac' ? '⌘K' : 'Ctrl+K' })}</span>
        </div>
      </div>
    </div>
  );
}
