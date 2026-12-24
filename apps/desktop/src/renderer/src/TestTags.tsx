import { useEffect, useId, useState } from 'react';
import { TAG_MAX_LENGTH } from '@gnosis-echo/core/test-tags';
import { shownTags, tagFromInput, toggleTag } from './lib/test-tags';
import { t } from './lib/i18n';

/**
 * テストのタグ（グループ）の部品。一覧の行の札（TagChips）・上の欄の絞り込み（TagFilter）・
 * 本文の詳細でのその場の付け外し（TagEditor）。形の決まりは core の test-tags.ts。
 */

/** 長いタグ名だけを省略し、実行する本数は常に残す。ボタンの aria-label は全文を持つ。 */
export function TagRunLabel(p: { tags: string[]; n: number }) {
  return (
    <>
      <span aria-hidden="true">▶</span>
      <span className="tag-run-name">{p.tags.join(' ')}</span>
      <span className="tag-run-count">{p.n === 1 ? t('1 本') : t('{n} 本', { n: p.n })}</span>
    </>
  );
}

/** 行の札。数個まで見せて残りは「+N」。押すとそのタグで絞り込む（行の押下には伝えない） */
export function TagChips(p: { tags: string[]; limit: number; picked: string[]; onPick: (tag: string) => void }) {
  if (p.tags.length === 0) return null;
  const { shown, more } = shownTags(p.tags, p.limit);
  return (
    <span className="tags">
      {shown.map((tag) => (
        <button
          key={tag}
          className={`tag ${p.picked.includes(tag) ? 'on' : ''}`}
          title={p.picked.includes(tag) ? t('タグ「{tag}」の絞り込みを外す', { tag }) : t('タグ「{tag}」で絞り込む', { tag })}
          onClick={(e) => {
            e.stopPropagation();
            p.onPick(tag);
          }}
        >
          {tag}
        </button>
      ))}
      {more > 0 && (
        <span className="tag more" title={p.tags.slice(shown.length).join(' ')}>
          +{more}
        </span>
      )}
    </span>
  );
}

/** 上の欄の絞り込み。今あるタグを並べ、押したものを全部持つテストに絞る（AND）。タグが無ければ何も出さない */
export function TagFilter(p: { candidates: string[]; picked: string[]; onChange: (picked: string[]) => void }) {
  if (p.candidates.length === 0 && p.picked.length === 0) return null;
  // 絞っているタグがもう無くなっても（最後の 1 本から外した）、外せるよう並べる
  const all = [...p.candidates, ...p.picked.filter((x) => !p.candidates.includes(x))];
  return (
    <div className="tag-filter" role="group" aria-label={t('タグで絞り込む')}>
      {all.map((tag) => {
        const on = p.picked.includes(tag);
        return (
          <button key={tag} className={`tag ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => p.onChange(toggleTag(p.picked, tag))}>
            {tag}
          </button>
        );
      })}
      {p.picked.length > 0 && (
        <button className="link tag-clear" onClick={() => p.onChange([])}>
          {t('絞り込みを外す')}
        </button>
      )}
    </div>
  );
}

/**
 * その場の付け外し。今のタグに × と、足す欄（今あるタグを候補に出す。Enter か , で足す）。
 * 大文字は小文字にそろえ、決まりに合わない文字はその場で理由を出して断る。保存は 1 回ごと（モーダルは出さない）
 */
export function TagEditor(p: { tags: string[]; candidates: string[]; busy?: boolean; onChange: (tags: string[]) => Promise<void> }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const listId = useId();
  useEffect(() => setError(null), [p.tags]);
  const save = async (next: string[]) => {
    setSaving(true);
    try {
      await p.onChange(next);
      setText('');
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const add = () => {
    if (!text.trim()) return;
    const tag = tagFromInput(text);
    if (!tag) {
      setError(t('タグは英数字と - _ だけ、{max} 文字まで', { max: TAG_MAX_LENGTH }));
      return;
    }
    if (p.tags.includes(tag)) {
      setText('');
      setError(null);
      return;
    }
    void save([...p.tags, tag]);
  };
  const options = p.candidates.filter((x) => !p.tags.includes(x));
  return (
    <div className="tag-editor">
      <span className="tag-editor-label">{t('タグ')}</span>
      {p.tags.map((tag) => (
        <span key={tag} className="tag on">
          {tag}
          <button className="tag-x" aria-label={t('タグ「{tag}」を外す', { tag })} disabled={saving || p.busy} onClick={() => void save(p.tags.filter((x) => x !== tag))}>
            ×
          </button>
        </span>
      ))}
      <input
        className={`tag-input ${error ? 'bad' : ''}`}
        list={listId}
        value={text}
        disabled={saving || p.busy}
        placeholder={t('タグを足す')}
        aria-label={t('タグを足す')}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          setText(e.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          } else if (e.key === 'Escape') {
            setText('');
            setError(null);
          }
        }}
        onBlur={() => {
          if (text.trim()) add();
        }}
      />
      <datalist id={listId}>
        {options.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
      {error && (
        <span className="tag-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
