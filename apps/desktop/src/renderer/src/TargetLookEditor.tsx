import { useRef, useState } from 'react';
import type { SessionTreeTarget } from '../../main/chat/chat-types';
import type { TargetLook } from '../../main/app/target-look';
import { t } from './lib/i18n.js';
import { LOOK_BAND, TargetIcon } from './TargetIcon.js';

const SIZE = 64;
const TEXT_MAX = 4;
/** 帯の色の候補（赤・橙・緑・青・紫・灰） */
const BANDS = ['#e5484d', '#f76b15', '#30a46c', '#0090ff', '#8e4ec6', '#60646c'];

/** 選んだ画像（ファイルか data URL）を 64×64 の PNG に縮める（設定のファイルを大きくしない。縦横比は保つ） */
export async function shrinkImage(file: File | string): Promise<string> {
  const url = typeof file === 'string' ? file : URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || SIZE;
    const h = img.naturalHeight || SIZE;
    const k = Math.min(SIZE / w, SIZE / h);
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (SIZE - w * k) / 2, (SIZE - h * k) / 2, w * k, h * k);
    return canvas.toDataURL('image/png');
  } finally {
    if (typeof file !== 'string') URL.revokeObjectURL(url);
  }
}

const same = (a: TargetLook, b: TargetLook) =>
  (a.image ?? '') === (b.image ?? '') && (a.hue ?? 0) === (b.hue ?? 0) && !!a.gray === !!b.gray &&
  (a.text ?? '') === (b.text ?? '') && (a.text ? a.band ?? LOOK_BAND : '') === (b.text ? b.band ?? LOOK_BAND : '');

/**
 * 設定 ▸ 対象サービス の「アイコン」（#1470）。画像の差し替え・色相・白黒・文字の帯を、見本を見ながら決めて保存する。
 * 見た目はこの PC の設定に置く（テスト先のリポジトリには書かない）
 */
export function TargetLookEditor(p: { target: SessionTreeTarget; onSave: (look: TargetLook) => Promise<void>; onReload?: () => Promise<string | undefined>; rowProps?: { className: string } & Record<string, unknown> }) {
  const saved = p.target.look ?? {};
  const [draft, setDraft] = useState<TargetLook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const look = draft ?? saved;
  const edit = (patch: Partial<TargetLook>) => setDraft({ ...look, ...patch });
  const dirty = draft !== null && !same(draft, saved);
  const save = async (next: TargetLook) => {
    setBusy(true);
    try {
      await p.onSave(next);
      setDraft(null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  // サイトの favicon を取り直し、そのまま差し替えた画像として登録する（#1504。色・白黒・札はそのまま）
  const reload = async () => {
    if (!p.onReload) return;
    setBusy(true);
    try {
      const got = await p.onReload();
      if (!got) throw new Error(t('サイトのアイコンを取れませんでした'));
      const image = await shrinkImage(got).catch(() => { throw new Error(t('この画像は読めません')); });
      await p.onSave({ ...look, image });
      setDraft(null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const band = look.band ?? LOOK_BAND;
  return (
    <>
      <div {...p.rowProps} className={`${p.rowProps?.className ?? 'set-row'} look-row`}>
        <span className="set-k">{t('アイコン')}</span>
        <span className="look-edit">
          <span className="look-preview" role="img" aria-label={t('アイコンの見本')}>
            <TargetIcon key={`${look.image ?? ''}|${p.target.icon ?? ''}`} target={{ name: p.target.name, icon: p.target.icon, look }} />
          </span>
          <span className="look-controls">
            <span className="look-line">
              <input
                ref={file}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/x-icon,.ico"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  void shrinkImage(f).then(
                    (image) => { edit({ image }); setError(null); },
                    () => setError(t('この画像は読めません')),
                  );
                }}
              />
              <button type="button" onClick={() => file.current?.click()}>{t('画像を選ぶ')}</button>
              {p.onReload && <button type="button" disabled={busy} onClick={() => void reload()}>{t('サイトから読み直す')}</button>}
              {look.image && <button type="button" onClick={() => edit({ image: undefined })}>{t('サイトの画像に戻す')}</button>}
            </span>
            <label className="look-line">
              <span className="look-k">{t('色')}</span>
              <input
                type="range"
                min={-180}
                max={180}
                step={5}
                value={look.hue ?? 0}
                aria-label={t('色')}
                onChange={(e) => edit({ hue: Number(e.target.value) })}
              />
              <span className="look-v">{look.hue ?? 0}°</span>
            </label>
            <label className="look-line">
              <input type="checkbox" checked={!!look.gray} onChange={(e) => edit({ gray: e.target.checked })} />
              {t('白黒')}
            </label>
            <span className="look-line">
              <span className="look-k">{t('札の文字')}</span>
              <input
                className="set-input look-text"
                value={look.text ?? ''}
                aria-label={t('札の文字')}
                spellCheck={false}
                onChange={(e) => edit({ text: [...e.target.value].slice(0, TEXT_MAX).join('') })}
              />
              {BANDS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`look-swatch ${band === c ? 'on' : ''}`}
                  style={{ background: c }}
                  aria-label={t('帯の色 {color}', { color: c })}
                  aria-pressed={band === c}
                  disabled={!look.text}
                  onClick={() => edit({ band: c })}
                />
              ))}
              <input type="color" className="look-color" value={band} aria-label={t('帯の色')} disabled={!look.text} onChange={(e) => edit({ band: e.target.value })} />
            </span>
          </span>
        </span>
      </div>
      {(dirty || Object.keys(saved).length > 0 || error) && (
        <div className="set-row">
          <span className="set-k" />
          <span className="s-btns">
            {dirty && <button className="primary" disabled={busy} onClick={() => void save(look)}>{t('保存')}</button>}
            {dirty && <button disabled={busy} onClick={() => { setDraft(null); setError(null); }}>{t('取消')}</button>}
            {!dirty && Object.keys(saved).length > 0 && <button disabled={busy} onClick={() => void save({})}>{t('既定に戻す')}</button>}
            {error && <span className="look-err">{error}</span>}
          </span>
        </div>
      )}
    </>
  );
}
