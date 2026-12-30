import type { ActionTarget } from '../browser/page-driver.ts';
import type { PageStep } from '../browser/page-steps.ts';
import { t } from '../i18n.ts';
import { REVIEW_INPUT_VALUES } from './input-values.ts';
import type { ReviewInputProbe } from './types.ts';

/** 押しても画面の中を動くだけのキー */
const MOVE_KEYS = /^(Tab|Shift\+Tab|Escape|Home|End|Page(Up|Down)|Arrow(Up|Down|Left|Right))$/;

/**
 * その手がデータを変えうるか（#1701）。並んで動く確認どうしが混ざらないよう、変えうる手は 1 件ずつにする。操作を断る決まりではない。
 * AI の申告ではなく、押す直前の本物の部品で決め、分からないものは「変えうる」とする
 */
export function mayChangeData(step: PageStep, target: ActionTarget | null): boolean {
  if (['goto', 'reload', 'back', 'forward', 'scroll', 'hover'].includes(step.action)) return false;
  // href="#"・javascript: のリンクはボタンと同じ。別の画面へ移るリンクは読むだけ
  const link = /^https?:/.test(target?.href ?? '') && !/#$/.test(target!.href);
  if (step.action === 'press') return !MOVE_KEYS.test(String(step.key)) && !(step.key === 'Enter' && link);
  if (step.action === 'click') return !link && !target?.opens;
  if (step.action === 'fill') return target?.type !== 'search';
  return true;
}

/**
 * PR の確認で AI が起こす手の決まり。テスト先は試すための環境なので、送信・削除などの「危ない操作」という区別は持たない。
 * 止めるのは、テスト先の外へ出る・ログアウトで続きが動かなくなる・パスワードや認証コードの欄に入れる、の 3 つだけ。
 */
export function reviewActionProblem(step: PageStep, target: ActionTarget | null, origin: string): string | null {
  if (step.reviewInput) {
    const probe = step.reviewInput as ReviewInputProbe;
    if (!['goto', 'reload', 'scroll', 'fill', 'press'].includes(step.action) || (step.action === 'press' && !['Tab', 'Escape'].includes(String(step.key)))) return t('入力の確かめでは、決めた欄に決めた値を入れて様子を見るだけにします');
    if (step.action === 'fill' && (!Object.hasOwn(REVIEW_INPUT_VALUES, probe.kind) || step.value !== REVIEW_INPUT_VALUES[probe.kind] || !target?.input?.empty || !target.input.unique || target.input.name !== probe.field || !['text', 'email', 'url', 'tel', 'search', 'number', 'textarea'].includes(target.type))) return t('入力欄を一意に特定できないか、開始時の値が空ではありません');
  }
  if (target?.type === 'password' || /password|one-time-code/i.test(target?.autocomplete ?? '')) return t('パスワード・認証コードの欄には入れません');
  const destination = step.action === 'goto' ? String(step.path ?? '') : target?.href;
  if (destination) {
    try {
      const url = new URL(destination, origin);
      if (url.origin !== new URL(origin).origin || url.username || url.password) return t('テスト先の外へは移りません');
      if (/\/(logout|signout|sign-out|log-out)(\/|$)/i.test(url.pathname)) return t('ログアウトすると続きが動かなくなるので移りません');
    } catch { return t('テスト先の外へは移りません'); }
  }
  return null;
}
