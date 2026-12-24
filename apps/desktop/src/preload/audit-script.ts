import { t } from './i18n.ts';
import { AUDIT_LABELS, blend, contrastRatio, parseCssColor, requiredContrast, type AuditKind, type Rgba } from '@gnosis-echo/core/a11y';

/**
 * アクセシビリティの簡易監査（preload の隔離された世界で動く）。ページの見えている要素だけを見る。
 * - 名前の無い入力欄（label / aria-label / placeholder / title が無い）
 * - 名前の無いボタン・リンク（文字も aria-label も title も無い。アイコンだけのボタン）
 * - alt の無い画像
 * - コントラスト不足（文字色と、親をたどった最初の不透明な背景の比。AA）
 * - 見出しの飛び（h1 → h3 など）
 * 指し方（target）は記録スクリプトと同じ __echoTarget なので、押すとページの中で光らせられる
 */
export type AuditFinding = { kind: AuditKind; label: string; detail: string; target: Record<string, unknown> };

type EchoWindow = Window & {
  __echoTarget?: (el: Element) => { target: Record<string, unknown>; label: string; role: string | null; name: string };
  __echoAudit?: () => { findings: AuditFinding[]; counts: Record<string, number>; labels: Record<string, string> };
};


function visible(el: Element): boolean {
  if (!el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  const st = getComputedStyle(el);
  return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
}

function backgroundOf(el: Element): Rgba {
  let cur: Element | null = el;
  let acc: Rgba = { r: 0, g: 0, b: 0, a: 0 };
  while (cur) {
    const st = getComputedStyle(cur);
    const c = parseCssColor(st.backgroundColor);
    if (st.backgroundImage && st.backgroundImage !== 'none') return { r: 128, g: 128, b: 128, a: 1 }; // 画像の上は測れない: 中間色として扱い、見逃す側に倒す
    if (c && c.a > 0) {
      acc = blend(acc, c);
      if (acc.a >= 0.999) return acc;
    }
    cur = cur.parentElement;
  }
  return blend(acc, { r: 255, g: 255, b: 255, a: 1 });
}

function ownText(el: Element): string {
  let t = '';
  for (const n of Array.from(el.childNodes)) if (n.nodeType === Node.TEXT_NODE) t += n.textContent ?? '';
  return t.replace(/\s+/g, ' ').trim();
}

export function installAudit(): void {
  const w = window as EchoWindow;
  w.__echoAudit = () => {
  const findings: AuditFinding[] = [];
  const tgt = (el: Element) => (w.__echoTarget ? w.__echoTarget(el) : { target: {}, label: t('この要素'), role: null, name: '' });
  const add = (kind: AuditKind, el: Element, detail: string) => {
    const info = tgt(el);
    const role = info.role ?? el.tagName.toLowerCase();
    const label = info.name
      ? t('{role} 「{name}」', { role, name: info.name })
      : t('{role}（{hint}）', { role, hint: ownText(el).slice(0, 30) || el.id || el.className?.toString().split(' ')[0] || t('名前なし') });
    findings.push({ kind, label, detail, target: info.target });
  };
  // 入力欄
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('input, select, textarea'))) {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type) || !visible(el)) continue;
    if (!tgt(el).name) add('unlabeled-input', el, `${el.tagName.toLowerCase()}${type !== 'text' ? `[type=${type}]` : ''}`);
  }
  // ボタン・リンク
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, a[href], [role=button], [role=link], input[type=submit], input[type=button], input[type=image]'))) {
    if (!visible(el)) continue;
    const name = tgt(el).name || (el as HTMLInputElement).value || el.getAttribute('aria-label') || el.getAttribute('title') || (el.querySelector('img[alt]') as HTMLImageElement | null)?.alt || '';
    if (!name.trim()) add('unnamed-control', el, el.tagName.toLowerCase());
  }
  // 画像
  for (const el of Array.from(document.querySelectorAll<HTMLImageElement>('img'))) {
    if (!visible(el) || el.getAttribute('role') === 'presentation' || el.getAttribute('aria-hidden') === 'true') continue;
    if (el.getAttribute('alt') === null) add('image-alt', el, (el.currentSrc || el.src || '').split('/').pop()?.slice(0, 40) ?? '');
  }
  // コントラスト（自分の文字を持つ要素だけ。最大 400 件）
  let seen = 0;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
    if (seen > 400) break;
    const text = ownText(el);
    if (!text || text.length < 2 || !visible(el)) continue;
    const st = getComputedStyle(el);
    const fg = parseCssColor(st.color);
    if (!fg) continue;
    seen++;
    const bg = backgroundOf(el);
    const ratio = contrastRatio(blend(fg, bg), bg);
    const need = requiredContrast(parseFloat(st.fontSize) || 16, parseInt(st.fontWeight, 10) >= 600);
    if (ratio < need) add('contrast', el, t('{ratio} : 1（{need} 以上が要る）「{text}」', { ratio: ratio.toFixed(1), need, text: text.slice(0, 24) }));
  }
  // 見出しの飛び
  let last = 0;
  for (const h of Array.from(document.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'))) {
    if (!visible(h)) continue;
    const lv = Number(h.tagName[1]);
    if (last && lv > last + 1) add('heading-skip', h, t('h{last} の次に h{lv}', { last, lv }));
    last = lv;
  }
  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
  return { findings, counts, labels: AUDIT_LABELS };
};
}
