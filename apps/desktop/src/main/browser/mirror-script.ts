import type { Step } from '@gnosis-echo/core';

/**
 * 入力の同期: 片方のペインで人がした手を、もう片方のページの中で起こす JS。
 * 要素は記録スクリプトが window に置く __echoFind（role+name / text / selector）で探す。
 * 起こした操作は向こうの記録スクリプトにも捕まるので、履歴には両方のペインの手が並ぶ。
 * 戻り値は 'ok' / 'not-found' / 'skip'（ファイル選択・ドラッグは起こせない）。
 */
export function mirrorScript(step: Step): string {
  return `(() => {
  const step = ${JSON.stringify(step)};
  const find = window.__echoFind;
  if (typeof find !== 'function') return 'not-found';
  // 対象の無いキー（ページに対して押した Escape・「/」等）は、いまフォーカスのある要素に
  const onPage = step.action === 'press' && !step.selector && !step.role && !step.text;
  const el = onPage ? document.activeElement || document.body : find(step);
  if (!el) return 'not-found';
  const fire = (type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  const setValue = (v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, 'value');
    if (d && d.set) d.set.call(el, v); else el.value = v;
  };
  switch (step.action) {
    case 'click':
      if (el.scrollIntoView) el.scrollIntoView({ block: 'center' });
      el.click();
      return 'ok';
    case 'fill':
      el.focus();
      if (el.isContentEditable) {
        el.innerText = step.value || '';
        fire('input');
        return 'ok';
      }
      setValue(step.value || '');
      fire('input');
      fire('change');
      return 'ok';
    case 'select': {
      const want = (step.value || '').trim();
      const opt = Array.from(el.options || []).find((o) => (o.label || o.textContent || '').trim() === want || o.value === want);
      if (!opt) return 'not-found';
      setValue(opt.value);
      fire('input');
      fire('change');
      return 'ok';
    }
    case 'press': {
      const parts = String(step.key || 'Enter').split('+');
      const key = parts[parts.length - 1];
      // ControlOrMeta は Mac なら ⌘、ほかは Ctrl
      const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
      const either = parts.includes('ControlOrMeta');
      const init = { key: key === 'Space' ? ' ' : key, code: key, bubbles: true, cancelable: true, ctrlKey: parts.includes('Control') || (either && !mac), metaKey: parts.includes('Meta') || (either && mac), altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift') };
      if (!onPage) el.focus();
      const notPrevented = el.dispatchEvent(new KeyboardEvent('keydown', init));
      el.dispatchEvent(new KeyboardEvent('keyup', init));
      // 作ったキーイベントでは既定の動き（Enter でフォーム送信）が起きないので、ブラウザと同じように送る:
      // 既定の送信ボタンがあれば押す（ボタンのクリック処理も動く。無効なら送らない）、無ければフォームを送る
      if (notPrevented && key === 'Enter' && parts.length === 1 && el.form && el.tagName !== 'TEXTAREA') {
        const submitter = Array.from(el.form.elements).find((x) => x.type === 'submit' || x.type === 'image');
        if (submitter) submitter.click();
        else if (el.form.requestSubmit) el.form.requestSubmit();
        else el.form.submit();
      }
      return 'ok';
    }
    default:
      return 'skip';
  }
})()`;
}
