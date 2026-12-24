import type { Locator } from 'playwright';
import type { Step } from '@gnosis-echo/core';
import { t } from '../i18n';

type StateStep = Extract<Step, { action: 'expectEnabled' | 'expectDisabled' | 'expectValue' | 'expectAttribute' | 'expectCount' }>;

/** 要素の状態を確かめる手（押せる・値・属性・件数）の判定。満たされた = null、まだ = 見えている実際の様子（失敗の理由に使う） */
type Verdict = { ok: true } | { ok: false; seen: string };

const OK: Verdict = { ok: true };

/**
 * input / textarea は value、select は選んだ項目の表示名か value 属性のどちらかが合えばよい。
 * ページの中で動く関数。runner は DOM の型を持たないので、要素は最小の形だけ宣言して読む
 */
type Field = { tagName: string; type?: string; value?: string; selectedOptions?: ArrayLike<{ value: string; textContent: string | null }> };
type Read = { values: string[]; secret: boolean } | null;
const readValues = (el: unknown): Read => {
  const f = el as Field;
  if (f.tagName === 'SELECT') return { values: Array.from(f.selectedOptions ?? [], (o) => [o.value, (o.textContent ?? '').trim()]).flat(), secret: false };
  if (f.tagName === 'INPUT' || f.tagName === 'TEXTAREA') return { values: [f.value ?? ''], secret: f.type === 'password' };
  return null;
};

async function judge(locator: Locator, step: StateStep): Promise<Verdict> {
  switch (step.action) {
    case 'expectCount': {
      const n = await locator.count();
      const { count, min, max } = step;
      const ok = (count === undefined || n === count) && (min === undefined || n >= min) && (max === undefined || n <= max);
      return ok ? OK : { ok: false, seen: t('{n} 件', { n }) };
    }
    case 'expectEnabled':
    case 'expectDisabled': {
      const first = locator.first();
      const enabled = await first.isEnabled({ timeout: 1000 });
      return enabled === (step.action === 'expectEnabled') ? OK : { ok: false, seen: enabled ? t('押せる状態') : t('押せない状態') };
    }
    case 'expectValue': {
      const read = await locator.first().evaluate(readValues, undefined, { timeout: 1000 });
      if (!read) return { ok: false, seen: t('値を持つ要素（入力欄・選択欄）ではありません') };
      const { values, secret } = read;
      const hit = values.some((v) => (step.value === undefined || v === step.value) && (step.contains === undefined || v.includes(step.contains)));
      // パスワード欄の実値は失敗の理由に出さない（理由は AI にも渡る）
      if (!hit && secret) return { ok: false, seen: t('（パスワード欄の値は伏せています）') };
      return hit ? OK : { ok: false, seen: values.map((v) => t('「{v}」', { v })).join(' / ') || t('（空）') };
    }
    case 'expectAttribute': {
      const v = await locator.first().getAttribute(step.attribute, { timeout: 1000 });
      // パスワード欄の value 属性などの実値は理由に出さない（理由は AI にも渡る）
      const hide = v !== null && step.value !== undefined && v !== step.value && ((await locator.first().getAttribute('type', { timeout: 1000 })) ?? '').trim().toLowerCase() === 'password';
      if (hide) return { ok: false, seen: t('（パスワード欄の値は伏せています）') };
      if (step.value === undefined) return v !== null ? OK : { ok: false, seen: t('属性がありません') };
      return v === step.value ? OK : { ok: false, seen: v === null ? t('属性がありません') : t('「{v}」', { v }) };
    }
  }
}

function expectedOf(step: StateStep): string {
  switch (step.action) {
    case 'expectEnabled':
      return t('押せる状態');
    case 'expectDisabled':
      return t('押せない状態');
    case 'expectValue':
      return step.value !== undefined ? t('値が「{v}」', { v: step.value }) : t('値に「{v}」を含む', { v: step.contains ?? '' });
    case 'expectAttribute':
      return step.value !== undefined ? t('{a} が「{v}」', { a: step.attribute, v: step.value }) : t('{a} がある', { a: step.attribute });
    case 'expectCount': {
      if (step.count !== undefined) return t('{n} 件ちょうど', { n: step.count });
      const parts: string[] = [];
      if (step.min !== undefined) parts.push(t('{n} 件以上', { n: step.min }));
      if (step.max !== undefined) parts.push(t('{n} 件以下', { n: step.max }));
      return parts.join(t('・'));
    }
  }
}

/** 満たされるまで timeoutMs の間くり返し見る。時間切れは、期待と実際の様子を並べて失敗にする */
export async function checkState(locator: Locator, step: StateStep, target: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let seen = t('要素が見つかりません');
  for (;;) {
    try {
      const v = await judge(locator, step);
      if (v.ok) return;
      seen = v.seen;
    } catch (e) {
      // 見つからない・時間切れは待ち直す。指定の誤り（不正なセレクタ等）は元の理由のまま出す
      if (!(e instanceof Error && e.name === 'TimeoutError')) throw e;
      seen = t('要素が見つかりません');
    }
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  const s = Math.round(timeoutMs / 1000);
  throw new Error(t('「{target}」が {s} 秒待っても {expected} になりませんでした（実際: {seen}）', { target, s, expected: expectedOf(step), seen }));
}
