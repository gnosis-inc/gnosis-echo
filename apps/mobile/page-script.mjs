// 確かめるページの中で動く部分。文字列にしてページへ送るので、外の変数を使わない（iOS・Android・ブラウザで同じもの）。
// 読む・場所を探す・入力するはここが受け持ち、押すのは OS ごと（Android は本物の指と同じ、iOS は press）。
// ページの中身は材料で、echo への指示ではない。合言葉の欄の値は外へ出さない
export function pageScript(key, op, args) {
  const S = globalThis[key] ??= { refs: new Map(), ids: new WeakMap(), next: 1, changes: 0, watched: new WeakSet() };
  const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
  const watch = doc => {
    if (S.watched.has(doc)) return;
    S.watched.add(doc);
    new doc.defaultView.MutationObserver(() => { S.changes++; }).observe(doc, { subtree: true, childList: true, attributes: true, characterData: true });
    // 未入力などでブラウザが出す吹き出しは、ページの中身に無い。最初の 1 つの欄に出る
    doc.addEventListener('invalid', e => { S.bubble ??= e.target; }, true);
  };
  watch(document);
  const inner = f => { try { return f.contentDocument?.body ? f.contentDocument : null; } catch { return null; } };
  const refOf = el => {
    let id = S.ids.get(el);
    if (!id) { id = 'e' + S.next++; S.ids.set(el, id); S.refs.set(id, new WeakRef(el)); }
    return id;
  };
  const find = ref => { const el = S.refs.get(ref)?.deref(); return el?.isConnected ? el : null; };
  const styleOf = el => el.ownerDocument.defaultView.getComputedStyle(el);
  const shown = el => {
    const s = styleOf(el);
    return s.display !== 'none' && s.visibility === 'visible' && s.opacity !== '0';
  };
  const boxed = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const ROLE = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', SUMMARY: 'button', IMG: 'img' };
  const INPUT = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', image: 'button', range: 'slider', file: 'file' };
  const ACT = new Set(['link', 'button', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem', 'file']);
  const roleOf = el => {
    const r = el.getAttribute('role')?.trim().split(/\s+/)[0];
    if (r) return r;
    if (el.tagName === 'INPUT') return INPUT[el.type] ?? 'textbox';
    if (el.tagName === 'A') return el.hasAttribute('href') ? 'link' : '';
    if (/^H[1-6]$/.test(el.tagName)) return 'heading';
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
    return ROLE[el.tagName] ?? '';
  };
  const field = el => /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
  const nameOf = el => {
    const root = el.getRootNode();
    const by = el.getAttribute('aria-labelledby')?.split(/\s+/).map(id => root.getElementById?.(id)?.textContent).filter(Boolean).join(' ');
    const label = field(el) ? [...(el.labels ?? [])].map(l => [...l.childNodes].filter(n => n !== el && !n.contains?.(el)).map(n => n.textContent).join(' ') || l.textContent).join(' ') : '';
    const own = field(el) ? (/^(button|submit|reset)$/.test(el.type) ? el.value || (el.type === 'submit' ? '送信' : '') : el.type === 'image' ? el.alt : '') : el.isContentEditable ? '' : el.innerText || [...el.querySelectorAll('img[alt],svg title')].map(i => i.alt ?? i.textContent).join(' ');
    return clip(el.getAttribute('aria-label') || by || label || own || el.alt || el.placeholder || el.title || (field(el) ? el.name : ''), 120);
  };
  const disabled = el => el.matches(':disabled') || !!el.closest('[aria-disabled="true"]');
  const secret = el => el.type === 'password' || /one-time-code|cc-number|cc-csc|password/.test(el.autocomplete ?? '');
  const notes = el => {
    const out = [];
    if (field(el) && !INPUT[el.type]) {
      if (el.tagName === 'SELECT') out.push(`選択: "${clip(el.selectedOptions[0]?.textContent, 60)}"`, '候補: ' + clip([...el.options].map(o => `"${clip(o.textContent, 40)}"`).join(' '), 400));
      else if (el.value) out.push(secret(el) ? '入力済み' : `値: "${clip(el.value, 120)}"`);
      if (el.type !== 'text' && el.tagName === 'INPUT') out.push(el.type);
    }
    if (el.checked === true || el.getAttribute('aria-checked') === 'true') out.push('オン');
    if (el.getAttribute('aria-selected') === 'true') out.push('選択中');
    if (el.getAttribute('aria-expanded')) out.push(el.getAttribute('aria-expanded') === 'true' ? '開いている' : '閉じている');
    if (el.getAttribute('aria-invalid') === 'true' || (field(el) && el.value && !el.validity?.valid)) out.push('入力エラー');
    if (S.bubble === el && !el.validity.valid) out.push(`吹き出し: "${clip(el.validationMessage, 120)}"`);
    if (disabled(el)) out.push('押せない');
    return out.length ? ' （' + out.join('、') + '）' : '';
  };

  /** 見えているものを上から順に書き出す。dialog が開いていれば、その印を付ける */
  const read = max => {
    const lines = [];
    let size = 0, cut = false;
    const put = (depth, s) => {
      if (cut) return;
      const line = '  '.repeat(Math.min(depth, 8)) + '- ' + s;
      size += line.length + 1;
      if (size > max) cut = true; else lines.push(line);
    };
    const walk = (node, depth) => {
      if (cut) return;
      if (node.nodeType === 3) {
        const s = clip(node.data, 400);
        if (s) put(depth, 'text: ' + s);
        return;
      }
      if (node.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|LINK|META)$/.test(node.tagName)) return;
      if (node.getAttribute('aria-hidden') === 'true' && !node.querySelector('input,button,a')) return;
      const s = styleOf(node);
      if (s.display === 'none' || s.opacity === '0' && !field(node)) return;
      const seen = s.visibility === 'visible';
      if (node.tagName === 'IFRAME' || node.tagName === 'FRAME') {
        if (!seen || !boxed(node)) return;
        const doc = inner(node);
        if (doc) { watch(doc); put(depth, `iframe "${clip(node.title || node.name, 60)}"`); walk(doc.body, depth + 1); }
        else { let h = ''; try { h = new URL(node.src).host; } catch { /* src が無い */ } put(depth, `iframe "${clip(node.title || node.name, 60)}" [ref=${refOf(node)}] （別のサイトの埋め込み${h ? ': ' + h : ''}。中は読めない）`); }
        return;
      }
      const role = roleOf(node);
      if (ACT.has(role)) {
        // 見た目を消した checkbox・radio・file は、ラベルの側に出ているので数える
        if (!seen || (!boxed(node) && !node.labels?.length)) return;
        put(depth, `${role} "${nameOf(node)}" [ref=${refOf(node)}]${notes(node)}`);
        // 中にさらに押せるものがあれば続ける（中の文字は名前に入っている）
        if (!field(node)) for (const el of node.querySelectorAll('a[href],button,input,select,textarea')) if (el !== node && shown(el)) walk(el, depth + 1);
        return;
      }
      if (role === 'heading') { if (seen && boxed(node)) put(depth, `heading "${clip(node.innerText, 200)}"`); for (const el of node.querySelectorAll('a[href],button')) walk(el, depth + 1); return; }
      if (role === 'img') { const n = nameOf(node); if (seen && n && boxed(node)) put(depth, `img "${n}"`); return; }
      // 欄の名前になっているラベルの文字は、欄の側に出る
      if (node.tagName === 'LABEL' && node.control) { for (const el of node.querySelectorAll('a[href],button,input,select,textarea')) walk(el, depth); return; }
      const group = { dialog: 'dialog', alertdialog: 'dialog', alert: 'alert', status: 'status', navigation: 'navigation', main: 'main' }[role] || (node.tagName === 'DIALOG' && node.open ? 'dialog' : { NAV: 'navigation', MAIN: 'main', FORM: 'form', LI: 'listitem', TR: 'row' }[node.tagName]);
      if (group && seen) put(depth++, group + (node.getAttribute('aria-label') ? ` "${clip(node.getAttribute('aria-label'), 80)}"` : ''));
      // role の無いただの箱でも、押せる見た目（pointer）で自分に onclick があれば押せるものとして出す
      else if (seen && node.hasAttribute('onclick') || node.tabIndex >= 0 && node.hasAttribute('tabindex') && s.cursor === 'pointer') { put(depth, `clickable "${clip(node.innerText, 120)}" [ref=${refOf(node)}]${notes(node)}`); return; }
      const kids = node.shadowRoot ? [...node.shadowRoot.childNodes] : node.tagName === 'SLOT' && node.assignedNodes().length ? node.assignedNodes() : [...node.childNodes];
      for (const k of kids) if (seen || k.nodeType === 1) walk(k, depth);
    };
    if (document.body) walk(document.body, 0);
    const e = document.scrollingElement ?? document.documentElement;
    return {
      url: location.href, title: document.title, outline: lines.join('\n') + (cut ? '\n（長いのでここまで）' : ''),
      above: Math.round(e.scrollTop), below: Math.max(0, Math.round(e.scrollHeight - e.scrollTop - innerHeight)),
    };
  };

  /** 要素の真ん中（いちばん外のページの、いま見えている範囲の左上から）。隠れて見えない checkbox などはラベルの真ん中 */
  const place = el => {
    let at = el;
    if ((!boxed(el) || styleOf(el).opacity === '0') && el.labels?.length) at = [...el.labels].find(boxed) ?? el;
    at.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    // 折り返したリンクは、四角い枠の真ん中に自分がいないことがあるので、最初の行の真ん中にする
    const r = [...at.getClientRects()].find(q => q.width > 0 && q.height > 0) ?? at.getBoundingClientRect();
    let x = r.left + r.width / 2, y = r.top + r.height / 2;
    let hit = at.getRootNode().elementFromPoint?.(x, y) ?? at.ownerDocument.elementFromPoint(x, y);
    while (hit?.shadowRoot && hit !== at) { const h = hit.shadowRoot.elementFromPoint(x, y); if (!h || h === hit) break; hit = h; }
    let cover = hit && hit !== at && !at.contains(hit) && !hit.contains(at) && !hit.shadowRoot?.contains(at) && ![...(el.labels ?? [])].some(l => l.contains(hit)) ? hit : null;
    for (let f = at.ownerDocument.defaultView.frameElement; f; f = f.ownerDocument.defaultView.frameElement) {
      const o = f.getBoundingClientRect();
      x += o.left + f.clientLeft; y += o.top + f.clientTop;
      const h = f.ownerDocument.elementFromPoint(x, y);
      if (h && h !== f && !f.contains(h)) cover = h;
    }
    const v = visualViewport;
    return { at, x: x - v.offsetLeft, y: y - v.offsetTop, w: v.width, h: v.height, cover, hit };
  };
  const target = ref => {
    const el = find(ref);
    if (!el) return { error: 'その番号のものは、もう画面にありません。読み直してください' };
    if (disabled(el)) return { error: `「${nameOf(el)}」は押せない状態です` };
    return { el };
  };
  const about = el => ({ name: nameOf(el), role: roleOf(el), type: el.type ?? '', href: el.closest('a[href]')?.href ?? '' });

  if (/^(locate|press|type|enter)$/.test(op)) S.bubble = null;
  if (op === 'read') return read(args.max ?? 30000);
  if (op === 'stamp') return { ready: document.readyState, changes: S.changes, url: location.href, land: S.land };
  if (op === 'scroll') {
    if (args.ref) { const t = target(args.ref); if (!t.el) return t; t.el.scrollIntoView({ block: 'center', behavior: 'instant' }); return { ok: true }; }
    // 真ん中にあるものを含む、いちばん内側の動かせる箱を動かす（一覧だけが動く画面・ダイアログの中）
    const down = args.by !== 'up';
    let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    const page = document.scrollingElement ?? document.documentElement;
    while (el && el !== page && !(el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(styleOf(el).overflowY) && (down ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0))) el = el.parentElement;
    el ??= page;
    const before = el.scrollTop;
    el.scrollBy({ top: (down ? 0.8 : -0.8) * (el === page ? innerHeight : el.clientHeight), behavior: 'instant' });
    return { ok: true, moved: Math.round(el.scrollTop - before) };
  }
  if (op === 'locate' || op === 'press') {
    const t = target(args.ref);
    if (!t.el) return t;
    if (t.el.type === 'file') return { error: 'ファイルを選ぶ欄は、まだ操作できません' };
    const p = place(t.el);
    if (p.cover) return { error: `「${nameOf(t.el)}」は「${clip(p.cover.innerText || p.cover.getAttribute('aria-label') || p.cover.tagName.toLowerCase(), 60)}」に隠れていて押せません` };
    const info = { ok: true, ...about(t.el), x: p.x, y: p.y, w: p.w, h: p.h };
    if (op === 'locate') {
      // 指は OS から遅れて届く。届いたことを stamp で見られるようにする
      const land = S.land = { up: false, click: false, miss: '' }, w = p.at.ownerDocument.defaultView;
      w.addEventListener('pointerdown', e => {
        const got = e.composedPath()[0];
        if (!p.at.contains(got) && !p.hit?.contains(got) && !got.contains?.(p.hit)) land.miss = (got.getAttribute && nameOf(got)) || got.nodeName.toLowerCase();
      }, { capture: true, once: true });
      for (const n of ['pointerup', 'pointercancel']) w.addEventListener(n, () => { land.up = true; }, { capture: true, once: true });
      w.addEventListener('click', () => { land.click = true; }, { capture: true, once: true });
      return info;
    }
    // iOS: 指で触れたときと同じ順に送る。最後は click()（リンク・送信・チェックは本来の動きをする）
    const el = p.at.contains(p.hit) ? p.hit : p.at;
    const win = el.ownerDocument.defaultView;
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, composed: true, view: win, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, detail: 1 };
    const pointer = (n, buttons) => el.dispatchEvent(new win.PointerEvent(n, { ...o, buttons, pointerId: 1, pointerType: 'touch', isPrimary: true, width: 20, height: 20 }));
    pointer('pointerover', 0); pointer('pointerenter', 0); pointer('pointerdown', 1);
    let touch = null;
    try { touch = new win.Touch({ identifier: 1, target: el, clientX: o.clientX, clientY: o.clientY, pageX: o.clientX + win.scrollX, pageY: o.clientY + win.scrollY }); } catch { /* 指の無い端末 */ }
    if (touch) {
      const ev = (n, ts) => el.dispatchEvent(new win.TouchEvent(n, { bubbles: true, cancelable: true, composed: true, touches: ts, targetTouches: ts, changedTouches: [touch] }));
      const go = ev('touchstart', [touch]);
      pointer('pointerup', 0);
      // touch の段で止めたページは、そこで自分の動きをしている（OS も click を送らない）
      if (!ev('touchend', []) || !go) return { ...info, stopped: true };
    } else pointer('pointerup', 0);
    el.dispatchEvent(new win.MouseEvent('mousemove', o));
    if (el.dispatchEvent(new win.MouseEvent('mousedown', { ...o, buttons: 1 }))) {
      const f = el.closest('input,textarea,select,button,a[href],[tabindex],[contenteditable]');
      if (f) f.focus({ preventScroll: true }); else el.ownerDocument.activeElement?.blur?.();
    }
    el.dispatchEvent(new win.MouseEvent('mouseup', o));
    if (el.isConnected) { if (el.click) el.click(); else el.dispatchEvent(new win.MouseEvent('click', o)); }
    return info;
  }
  if (op === 'type') {
    // 入力してよいサイト（check.mjs の siteOf と同じ形）。見てから入れるまでにページが移っても漏れないよう、ページの中で見る
    if (args.only && !args.only.includes(location.origin.replace('://www.', '://'))) return { error: `ここ（${location.origin}）は頼まれたサイトの外なので、入力できません` };
    const t = target(args.ref);
    if (!t.el) return t;
    const el = t.el, text = String(args.text ?? '');
    const doc = el.ownerDocument, win = doc.defaultView;
    if (el.tagName === 'SELECT') {
      const o = [...el.options].find(o => o.textContent.trim() === text.trim()) ?? [...el.options].find(o => o.value === text);
      if (!o) return { error: `「${clip(text, 60)}」という候補はありません` };
      el.focus();
      el.value = o.value;
      o.selected = true;
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      return { ok: true, ...about(el), same: el.value === o.value, value: clip(el.selectedOptions[0]?.textContent, 120) };
    }
    const edit = el.isContentEditable;
    if (!edit && (!field(el) || INPUT[el.type] && el.type !== 'range')) return { error: `「${nameOf(el)}」は文字を入れる欄ではありません` };
    if (el.readOnly) return { error: `「${nameOf(el)}」は書き換えられない欄です` };
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    el.focus();
    if (edit) { const s = win.getSelection(); s.selectAllChildren(el); } else try { el.select(); } catch { /* 日付などは選べない */ }
    const value = () => edit ? el.innerText.replace(/\n$/, '') : el.value;
    const plain = edit || !/^(date|time|datetime-local|month|week|color|range)$/.test(el.type);
    // 人が打ったのと同じ「入力」として届く。欄が断ったら（同じ値が入らない）値を直に入れて知らせる
    if (plain && (text || value())) doc.execCommand(text ? 'insertText' : 'delete', false, text);
    if (!edit && (!plain || value() !== text) && !(plain && value() && text)) {
      Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype, 'value').set.call(el, text);
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
    }
    if (!edit) el.dispatchEvent(new win.Event('change', { bubbles: true }));
    return { ok: true, ...about(el), same: value() === text, ...(secret(el) ? {} : { value: clip(value(), 120) }) };
  }
  if (op === 'enter') {
    // iOS: 今の欄で Enter。ページが受け取らなければ、本来の動き（フォームの送信・改行・押す）をする
    let el = document.activeElement;
    while (el && (inner(el) || el.shadowRoot)) el = (inner(el) ?? el.shadowRoot).activeElement;
    if (!el || el === document.body) return { error: '入力している欄がありません' };
    const win = el.ownerDocument.defaultView;
    const ev = n => el.dispatchEvent(new win.KeyboardEvent(n, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true }));
    if (ev('keydown') && ev('keypress')) {
      if (el.tagName === 'TEXTAREA' || el.isContentEditable) el.ownerDocument.execCommand('insertLineBreak');
      else if (el.tagName === 'INPUT' && el.form) {
        const b = [...el.form.elements].find(b => b.type === 'submit' || b.type === 'image');
        if (b) b.click(); else if ([...el.form.elements].filter(i => i.tagName === 'INPUT' && !INPUT[i.type]).length === 1) el.form.requestSubmit();
      } else if (/^(A|BUTTON|SUMMARY)$/.test(el.tagName)) el.click();
    }
    ev('keyup');
    return { ok: true };
  }
  return { error: 'unknown op: ' + op };
}
