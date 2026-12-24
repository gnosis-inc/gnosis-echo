import type { ElementHandle, Locator, Page } from 'playwright';
import { Role, type DropTarget, type Step } from '@gnosis-echo/core';
import { locatorFor } from './web';
import { t } from '../i18n';

/**
 * AI が画面の読み取り（ariaSnapshot の mode: 'ai'）の参照（ref=e12）で指した要素を、
 * テストとして何度も走らせられる「長持ちする指定」に直す。
 *
 * ref はその場限り（次に走らせたときには無い）。優先順は、その画面で 1 つに決まる
 * role＋名前（完全一致）→ data-testid → aria-label → 位置の selector。
 * どれも「その要素 1 つだけに当たる」ことを確かめてから返す。1 つに決まらなければ直さずに理由を返す。
 */

export type Target = { role?: Role; name?: string; exact?: boolean; selector?: string; text?: string };

/**
 * その要素の CSS セレクタの候補（data-testid → aria-label → 位置。位置は安定した id か data-testid の祖先まで）。
 * ブラウザ内で評価する。この tsconfig に dom の型は無いので any で書く
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
function selectorsOf(el: any): { testid?: string; label?: string; path?: string } {
  const g = globalThis as any;
  const esc = (v: string) => (g.CSS && g.CSS.escape ? g.CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'));
  const stableId = (id: string) => Boolean(id) && !/\d{3,}/.test(id) && !/^radix-|_r_|:r[0-9a-z]+:/.test(id);
  const tag = String(el.tagName).toLowerCase();
  const out: { testid?: string; label?: string; path?: string } = {};
  const tid = el.getAttribute('data-testid');
  if (tid) out.testid = `[data-testid="${esc(tid)}"]`;
  const al = el.getAttribute('aria-label');
  if (al) out.label = `${tag}[aria-label="${esc(al)}"]`;
  const parts: string[] = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && cur !== g.document.body) {
    if (stableId(cur.id)) {
      parts.unshift(`#${esc(cur.id)}`);
      break;
    }
    const t = cur.getAttribute('data-testid');
    if (t && cur !== el) {
      parts.unshift(`[data-testid="${esc(t)}"]`);
      break;
    }
    let part = String(cur.tagName).toLowerCase();
    const parent = cur.parentElement;
    if (!parent) break;
    const sib = Array.from(parent.children as ArrayLike<any>).filter((c) => c.tagName === cur.tagName);
    if (sib.length > 1) part += `:nth-of-type(${sib.indexOf(cur) + 1})`;
    parts.unshift(part);
    cur = parent;
    if (parts.length >= 8) break;
  }
  out.path = parts.join(' > ');
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** ariaSnapshot の 1 行目（「- button "保存"」）から role と名前を取る */
export function roleAndName(snapshot: string): { role: string; name?: string } | null {
  const first = snapshot.split('\n')[0] ?? '';
  const m = /^\s*- ([a-z]+)(?: "((?:[^"\\]|\\.)*)")?/.exec(first);
  if (!m) return null;
  let name: string | undefined;
  if (m[2] !== undefined) {
    try {
      name = JSON.parse(`"${m[2]}"`) as string;
    } catch {
      name = m[2];
    }
  }
  return { role: m[1], name };
}

async function isOnly(cand: Locator, handle: ElementHandle): Promise<boolean> {
  try {
    if ((await cand.count()) !== 1) return false;
    return await cand.evaluate((e, t) => e === t, handle);
  } catch {
    return false;
  }
}

/**
 * ref の要素を先に掴んでおく。ariaSnapshot をどれか 1 回でも撮ると ref の表が作り直されて
 * 前の ref が引けなくなる（Playwright 1.63 で実測）ので、手を走らせる前に全部掴む。
 */
export async function grabRef(page: Page, ref: string): Promise<ElementHandle | string> {
  if (!/^[a-z0-9]+$/i.test(ref)) return t('ref「{ref}」の形が違います（look の要素にある e12 のような参照を渡す）', { ref });
  try {
    const loc = page.locator(`aria-ref=${ref}`);
    if ((await loc.count()) === 1) {
      const h = await loc.elementHandle({ timeout: 2_000 });
      if (h) return h;
    }
  } catch {
    /* 下の文言で返す */
  }
  return t('ref「{ref}」の要素がいまの画面にありません（画面が変わった。look で見直して新しい ref を使う）', { ref });
}

/** 最後の読み取りから、その ref の行（「- button "保存" [ref=e8] …」）を探す */
export function refLine(aria: string, ref: string): string | null {
  const mark = `[ref=${ref}]`;
  return aria.split('\n').find((l) => l.includes(mark)) ?? null;
}

/**
 * 掴んだ要素を長持ちする指定に直す。line はその要素の読み取りの行（role と名前を取る）。
 * 要素が消えていた（手の途中で画面が変わった）ら、その旨を返す。
 */
export async function durableTarget(page: Page, handle: ElementHandle, ref: string, line: string | null): Promise<{ target: Target } | { error: string }> {
  const attached = await handle.evaluate((e) => (e as { isConnected?: boolean }).isConnected === true).catch(() => false);
  if (!attached) return { error: t('ref「{ref}」の要素は、前の手で画面が変わって無くなりました。look で見直して新しい ref を使う', { ref }) };
  const rn = line ? roleAndName(line) : null;
  if (rn && rn.name && (Role.options as readonly string[]).includes(rn.role)) {
    const role = rn.role as Role;
    if (await isOnly(page.getByRole(role, { name: rn.name, exact: true }), handle)) return { target: { role, name: rn.name, exact: true } };
  }
  const sels = await handle.evaluate(selectorsOf).catch(() => ({}) as ReturnType<typeof selectorsOf>);
  for (const sel of [sels.testid, sels.label]) {
    if (sel && (await isOnly(page.locator(sel), handle))) return { target: { selector: sel } };
  }
  // 名前を持たない role（listitem・一覧の行のかたまり等）は、短い表示文字が 1 つに決まるならそれで指す
  // （位置の selector より、並び替え・追加で壊れにくい。ドラッグで掴む・落とす先に多い）
  const text = await handle
    .evaluate((e) => String((e as { innerText?: string }).innerText ?? '').replace(/\s+/g, ' ').trim())
    .catch(() => '');
  if (text && text.length <= 60 && (await isOnly(page.getByText(text, { exact: true }), handle))) return { target: { text, exact: true } };
  if (sels.path && (await isOnly(page.locator(sels.path), handle))) return { target: { selector: sels.path } };
  return {
    error:
      t('ref「{ref}」の要素は、名前・data-testid・aria-label・表示文字・位置のどれでも 1 つに決められませんでした{which}。親の要素や近くの別の要素を指すか、ask_human で相談する', {
        ref,
        which: rn ? ` (${rn.role}${rn.name ? ` "${rn.name}"` : ''})` : '',
      }),
  };
}

/**
 * 要素を指す手が、いまの画面で 2 つ以上に当たらないか（実行時は先頭を押すので、作る時点で 1 つに決めておく）。
 * まだ現れていない（0 件）なら確かめない（その手を走らせると現れるまで待つ）。
 */
export async function ambiguity(page: Page, step: Step): Promise<string | null> {
  const tg = step as Extract<Step, { selector?: string }>;
  const own = await countOf(page, tg);
  if (own) return own;
  // drag は落とす先も 1 つに決まっていないといけない
  if (step.action === 'drag') return (await countOf(page, step.to, t('落とす先の'))) ?? null;
  return null;
}

async function countOf(page: Page, tg: DropTarget, prefix = ''): Promise<string | null> {
  if (!tg.selector && !tg.role && !tg.text) return null;
  let n = 0;
  try {
    n = (await locatorFor(page, tg)?.count()) ?? 0;
  } catch {
    return null;
  }
  if (n <= 1) return null;
  const how = tg.selector
    ? t('selector「{selector}」', { selector: tg.selector })
    : tg.role
      ? tg.name
        ? t('{role}「{name}」', { role: tg.role, name: tg.name })
        : tg.role
      : t('文字「{text}」', { text: tg.text ?? '' });
  return t('{prefix}{how} は、いまの画面で {n} 個に当たります（実行時は先頭を黙って押してしまう）。look で目当ての要素の ref を確かめて ref で指すか、exact: true で完全一致にする', { prefix, how, n });
}
