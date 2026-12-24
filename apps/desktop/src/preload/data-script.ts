/**
 * テストデータ投入のページ側。対象のページの中（preload の隔離された世界）で動く。
 * 1) window.__echoCollectFields(): 見えていて書き込める入力欄を集め、種類を見分ける材料（type・name・id・placeholder・label・
 *    maxLength・min・max・select の選択肢）を返す。要素は番号で覚えておく
 * 2) window.__echoApplyValues([{ i, value }]): 番号の入力欄に値を入れる。value の setter と input / change を起こすので、
 *    React 等の制御された入力欄にも入り、記録スクリプトにも「〜に入力する」として捕まる（値は履歴では伏せる）
 * 値を決めるのは main（core の testdata）。ここは集めて入れるだけ
 */
export const DATA_JS = `(() => {
  if (window.__echoDataInstalled) return;
  window.__echoDataInstalled = true;
  let fields = [];
  const visible = (el) => {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
  const SKIP = ['hidden', 'submit', 'button', 'reset', 'image', 'file', 'checkbox', 'radio'];
  window.__echoCollectFields = () => {
    fields = [];
    const out = [];
    for (const el of document.querySelectorAll('input, textarea, select')) {
      if (el.disabled || el.readOnly || !visible(el)) continue;
      const tag = el.tagName.toLowerCase();
      const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
      if (tag === 'input' && SKIP.includes(type)) continue;
      const info = window.__echoTarget ? window.__echoTarget(el) : { name: '' };
      const i = fields.push(el) - 1;
      out.push({
        i,
        tag,
        type,
        name: el.getAttribute('name') || undefined,
        id: el.id || undefined,
        placeholder: el.getAttribute('placeholder') || undefined,
        label: info.name || undefined,
        maxLength: el.maxLength > 0 ? el.maxLength : undefined,
        min: el.getAttribute('min') || undefined,
        max: el.getAttribute('max') || undefined,
        options: tag === 'select' ? Array.from(el.options).map((o) => (o.label || o.textContent || '').trim()) : undefined,
        empty: tag === 'select' ? el.selectedIndex <= 0 : !el.value,
      });
    }
    return out;
  };
  const setValue = (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, 'value');
    if (d && d.set) d.set.call(el, v); else el.value = v;
  };
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  window.__echoApplyValues = (list) => {
    let n = 0;
    for (const { i, value } of list) {
      const el = fields[i];
      if (!el || !el.isConnected) continue;
      if (el.tagName === 'SELECT') {
        const opt = Array.from(el.options).find((o) => (o.label || o.textContent || '').trim() === value || o.value === value);
        if (!opt) continue;
        el.focus();
        setValue(el, opt.value);
      } else {
        el.focus();
        setValue(el, value);
      }
      fire(el, 'input');
      fire(el, 'change');
      n++;
    }
    const last = fields[list.length ? list[list.length - 1].i : -1];
    if (last && last.blur) last.blur();
    return n;
  };
})();`;
