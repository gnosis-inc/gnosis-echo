/**
 * アクセシビリティの簡易監査の計算（純粋）。色の読み取りとコントラスト比（WCAG 2.x）。
 * 要素を集めるのはアプリの中のブラウザの preload（audit-script）。
 */
import { t } from './i18n';

export type Rgba = { r: number; g: number; b: number; a: number };

/** getComputedStyle の色（rgb() / rgba() / #hex / transparent）を読む。読めなければ null */
export function parseCssColor(s: string): Rgba | null {
  const t = (s || '').trim().toLowerCase();
  if (!t || t === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  let m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(t);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  m = /^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+%?)\s*)?\)$/.exec(t);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4] };
  m = /^#([0-9a-f]{3,8})$/.exec(t);
  if (m) {
    const h = m[1];
    const n = (i: number, l: number) => parseInt(l === 1 ? h[i] + h[i] : h.slice(i, i + 2), 16);
    if (h.length === 3 || h.length === 4) return { r: n(0, 1), g: n(1, 1), b: n(2, 1), a: h.length === 4 ? n(3, 1) / 255 : 1 };
    if (h.length === 6 || h.length === 8) return { r: n(0, 2), g: n(2, 2), b: n(4, 2), a: h.length === 8 ? n(6, 2) / 255 : 1 };
  }
  return null;
}

/** 前景を背景に重ねた色（アルファ合成） */
export function blend(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const ch = (f: number, b: number) => (f * fg.a + b * bg.a * (1 - fg.a)) / a;
  return { r: ch(fg.r, bg.r), g: ch(fg.g, bg.g), b: ch(fg.b, bg.b), a };
}

export function relativeLuminance(c: Rgba): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** コントラスト比（1〜21） */
export function contrastRatio(fg: Rgba, bg: Rgba): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** 必要な比（AA）。大きな文字（24px 以上、太字なら 18.66px 以上）は 3、それ以外は 4.5 */
export function requiredContrast(fontPx: number, bold: boolean): number {
  return fontPx >= 24 || (bold && fontPx >= 18.66) ? 3 : 4.5;
}

export type AuditKind = 'unlabeled-input' | 'unnamed-control' | 'image-alt' | 'contrast' | 'heading-skip';

export const AUDIT_LABELS: Record<AuditKind, string> = {
  'unlabeled-input': t('名前の無い入力欄'),
  'unnamed-control': t('名前の無いボタン・リンク'),
  'image-alt': t('alt の無い画像'),
  contrast: t('コントラスト不足'),
  'heading-skip': t('見出しの飛び'),
};
