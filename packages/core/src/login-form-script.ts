/**
 * ログインのフォームのページ側（Chrome のパスワードの保存と同じ考え方）。対象のページの中（preload の隔離された世界）で動く。
 * 操作の順番は見ない。フォームを読んで、欄に役割（ユーザー名・パスワード・2 段階認証のコード）を付けるだけ。
 *
 * 1) 人が送ったとき（送信・パスワード欄などの Enter・送信のボタンの押下。本物の操作 isTrusted だけ）:
 *    パスワード欄に値のあるフォームなら、ユーザー名とパスワードを window.__echoLoginSubmit で main に渡す（main がログインできたかを見てから保存する）。
 *    パスワード欄の無い、ユーザー名だけの画面（ユーザー名 → パスワードの 2 画面に分かれたログイン）ならユーザー名だけ渡す。
 *    パスワード管理ソフト向けの隠しのパスワード欄（aria-hidden の中・tabindex=-1）しか無い画面も、ユーザー名だけの画面と見る。
 *    新規登録・パスワードの変更（パスワード欄が 2 つ・new-password・登録の語）は渡さない。どの欄か分からない値は渡さない
 * 2) window.__echoLoginScan(): いまの画面にある欄 { pw, pwHidden, pwEmpty, signup, user, userWeak, code }（値は返さない）
 * 3) window.__echoLoginFill(kind, value, origin): ログインの欄に値を入れる（kind = 'login' はユーザー名とパスワード、'user' はユーザー名だけの画面、
 *    'code' は 2 段階認証のコード）。入れる直前に location.origin を確かめる。'ok' / 'wait'（欄が無効の間）/ 'none' / 'origin' / 'mismatch'
 * 4) window.__echoLoginPress(kind): その欄のフォームを送る（送信のボタン → フォームの送信 → Enter）。'ok' / 'wait' / 'none'
 * 値を決めるのは main。ここは見分けて入れるだけ
 */
export const LOGIN_FORM_JS = `(() => {
  if (window.__echoLoginFormInstalled) return;
  window.__echoLoginFormInstalled = true;
  const visible = (el) => {
    if (!el || !el.isConnected || el.getClientRects().length === 0) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
  const typeOf = (el) => (el.getAttribute('type') || 'text').toLowerCase();
  const ac = (el) => (el.getAttribute('autocomplete') || '').toLowerCase();
  const labelOf = (el) => {
    const parts = [el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder')];
    if (el.labels) for (const l of el.labels) parts.push(l.textContent);
    const by = el.getAttribute('aria-labelledby');
    if (by) for (const id of by.split(/ +/)) { const x = document.getElementById(id); if (x) parts.push(x.textContent); }
    return parts.filter(Boolean).join(' ').toLowerCase();
  };
  const TEXTLIKE = ['text', 'email', 'tel', 'number', ''];
  const USER_HINT = /user|login|e-?mail|mail|account|identifier|ユーザー|メール|アカウント|ログイン|社員番号|会員番号|^id$|[ _-]id$|^id[ _-]/;
  const CODE_HINT = /otp|totp|mfa|2fa|one.?time|passcode|verif|auth.?code|security.?code|ワンタイム|認証コード|確認コード|検証コード|セキュリティコード/;
  const SIGNUP_PATH = /(?:^|[/_-])(?:sign-?up|register|registration|join|create-?account|new-?account|enroll)(?:$|[/_.?#-])/i;
  const SIGNUP_LABEL = /sign ?up|register|create (?:an )?account|新規登録|会員登録|ユーザー登録|アカウント(?:を)?作成|パスワード(?:を)?(?:変更|再設定)|change password|reset password/i;
  const SUBMIT_LABEL = /log ?in|sign ?in|next|continue|submit|verify|confirm|ログイン|サインイン|次へ|続行|続ける|送信|認証|確認|進む/i;
  const inputs = (root) => Array.from((root || document).querySelectorAll('input')).filter((el) => visible(el));
  const containerOf = (el) => el.form || el.closest('form, [role=form], dialog, [role=dialog]') || document.body;
  const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const isPw = (el) => typeOf(el) === 'password';
  // 1 桁ずつに分かれたコードの欄の組（同じ親の、1 文字の欄が 4〜8 個）
  const boxGroupOf = (el) => {
    if (el.maxLength !== 1 || !el.parentElement) return null;
    let root = el.parentElement;
    for (let i = 0; i < 3 && root; i++, root = root.parentElement) {
      const group = inputs(root).filter((x) => x.maxLength === 1 && !isPw(x) && TEXTLIKE.includes(typeOf(x)));
      if (group.length >= 4 && group.length <= 8) return group;
    }
    return null;
  };
  // 検索・絞り込みの欄: autocomplete="one-time-code" をブラウザの候補を止める目的で付けるサイトがあるので、コードの欄とは見ない
  const SEARCH_LABEL = /search|filter|query|検索|絞り込み|絞込/;
  const isSearch = (el) => typeOf(el) === 'search' || ['searchbox', 'combobox'].includes((el.getAttribute('role') || '').toLowerCase()) || Boolean(el.closest('[role=search]')) || (SEARCH_LABEL.test(labelOf(el)) && !CODE_HINT.test(labelOf(el)));
  const isCode = (el) => !isPw(el) && !isSearch(el) && TEXTLIKE.includes(typeOf(el)) && (ac(el).includes('one-time-code') || CODE_HINT.test(labelOf(el)) || Boolean(boxGroupOf(el)));
  // 2 段階認証のコードの欄: 1 つの欄か、1 桁ずつの欄の組
  const codeTarget = () => {
    for (const el of inputs()) {
      if (!isCode(el)) continue;
      const group = boxGroupOf(el);
      return group ? { boxes: group } : { field: el };
    }
    return null;
  };
  const isUserField = (el) => !isPw(el) && !isCode(el) && TEXTLIKE.includes(typeOf(el)) && typeOf(el) !== 'number';
  // パスワード欄のユーザー名の欄: autocomplete が username / email の欄、無ければ同じフォームでパスワード欄より前の最後の欄
  const userFieldFor = (pw) => {
    const c = containerOf(pw);
    const cands = inputs(c).filter((el) => isUserField(el) && before(el, pw));
    return cands.find((el) => /username|email/.test(ac(el))) || cands[cands.length - 1] || null;
  };
  // パスワード管理ソフトのために置いた隠しのパスワード欄（Clerk のメールアドレスの画面など）。支援技術から隠し、Tab でも届かない。
  // 人が打つ欄ではないので、ユーザー名だけの画面かを見るときは数えない
  const isHiddenPw = (el) => isPw(el) && (el.tabIndex < 0 || Boolean(el.closest('[aria-hidden=true]')));
  // パスワード欄の無い、ユーザー名だけの画面のユーザー名の欄。strong = autocomplete で名乗っている
  const userOnly = () => {
    if (inputs().some((el) => isPw(el) && !isHiddenPw(el))) return null;
    const cands = inputs().filter(isUserField);
    const strong = cands.find((el) => /username|webauthn/.test(ac(el)));
    if (strong) return { el: strong, strong: true };
    if (cands.length !== 1) return null;
    const el = cands[0];
    return typeOf(el) === 'email' || USER_HINT.test(labelOf(el)) || ac(el) === 'email' ? { el, strong: false } : null;
  };
  // 新規登録・パスワードの変更のフォームか（パスワード欄が 2 つ・new-password・登録の URL や語）
  const signupOf = (pw, button) => {
    const c = containerOf(pw);
    const pws = inputs(c).filter(isPw);
    if (pws.length >= 2 || pws.some((el) => ac(el).includes('new-password'))) return true;
    if (SIGNUP_PATH.test(location.pathname)) return true;
    const label = button ? (button.innerText || button.value || button.getAttribute('aria-label') || '') : '';
    return SIGNUP_LABEL.test(label.trim());
  };
  const firstPw = () => inputs().find((el) => isPw(el) && !ac(el).includes('new-password')) || null;
  window.__echoLoginScan = () => {
    const pw = firstPw();
    // pwHidden = 見つけたパスワード欄はパスワード管理ソフト向けの隠しの欄（ユーザー名だけの画面。Clerk のメールアドレスの画面）
    const pwHidden = Boolean(pw && isHiddenPw(pw));
    const u = pw && !pwHidden ? null : userOnly();
    return { pw: Boolean(pw), pwHidden, pwEmpty: Boolean(pw && !pw.value), signup: pw ? signupOf(pw, null) : false, user: Boolean(u && u.strong), userWeak: Boolean(u && !u.strong), code: Boolean(codeTarget()) };
  };

  const setValue = (el, v) => {
    el.focus();
    const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (d && d.set) d.set.call(el, v); else el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const usable = (el) => !el.disabled && !el.readOnly;
  window.__echoLoginFill = (kind, value, origin) => {
    if (location.origin !== origin) return 'origin';
    if (kind === 'login') {
      const pw = firstPw();
      if (!pw || signupOf(pw, null)) return 'none';
      if (!usable(pw)) return 'wait';
      const u = userFieldFor(pw);
      if (u && value.username && usable(u) && u.value !== value.username) setValue(u, value.username);
      setValue(pw, value.password || '');
      return 'ok';
    }
    if (kind === 'user') {
      const u = userOnly();
      if (!u) return 'none';
      if (!usable(u.el)) return 'wait';
      setValue(u.el, value.username || '');
      return 'ok';
    }
    if (kind === 'code') {
      const t = codeTarget();
      if (!t) return 'none';
      const code = String(value.code || '');
      if (t.field) {
        if (!usable(t.field)) return 'wait';
        setValue(t.field, code);
        return 'ok';
      }
      if (t.boxes.length !== code.length) return 'mismatch';
      if (!t.boxes.every(usable)) return 'wait';
      t.boxes.forEach((el, i) => setValue(el, code[i]));
      return 'ok';
    }
    return 'none';
  };

  // その欄のフォームを送る: 送信のボタン（無効なら待つ）→ フォームの送信 → Enter
  const buttonsIn = (c) => Array.from(c.querySelectorAll('button, input[type=submit], input[type=image], [role=button]')).filter((el) => visible(el));
  const submitButtonFor = (el) => {
    const c = containerOf(el);
    const list = buttonsIn(c).filter((b) => !(b.form && el.form && b.form !== el.form));
    const typed = list.find((b) => (b.tagName === 'BUTTON' && (b.getAttribute('type') || 'submit').toLowerCase() === 'submit' && b.form) || b.type === 'submit' || b.type === 'image');
    if (typed) return typed;
    return list.find((b) => SUBMIT_LABEL.test((b.innerText || b.value || b.getAttribute('aria-label') || '').trim())) || null;
  };
  const enter = (el) => {
    const init = { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true };
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', init));
    el.dispatchEvent(new KeyboardEvent('keyup', init));
  };
  // echo が送っている間（ボタンの click() から UA が起こす送信は本物の操作に見えるので、ここで見分ける）
  let pressing = false;
  window.__echoLoginPress = (kind) => {
    pressing = true;
    try {
      return pressNow(kind);
    } finally {
      pressing = false;
    }
  };
  const pressNow = (kind) => {
    let el = null;
    if (kind === 'login') el = firstPw();
    else if (kind === 'user') el = (userOnly() || {}).el || null;
    else if (kind === 'code') { const t = codeTarget(); el = t ? (t.field || t.boxes[t.boxes.length - 1]) : null; }
    if (!el) return 'none';
    const b = submitButtonFor(el);
    if (b) {
      if (b.disabled || b.getAttribute('aria-disabled') === 'true') return 'wait';
      b.click();
      return 'ok';
    }
    if (el.form && el.form.requestSubmit) { el.form.requestSubmit(); return 'ok'; }
    enter(el);
    return 'ok';
  };

  // ---- 人が送ったログインを拾う ----
  let last = '';
  let lastAt = 0;
  const report = (from, button) => {
    if (pressing || typeof window.__echoLoginSubmit !== 'function') return;
    const c = from ? containerOf(from) : document;
    const pw = inputs(c).find((el) => isPw(el) && el.value) || null;
    let payload = null;
    if (pw) {
      if (signupOf(pw, button)) return;
      const u = userFieldFor(pw);
      payload = { kind: 'login', url: location.href, password: pw.value, username: u && u.value ? u.value.trim() : '' };
    } else {
      const u = userOnly();
      if (!u || !u.el.value.trim() || (from && containerOf(u.el) !== c && c !== document.body)) return;
      payload = { kind: 'user', url: location.href, username: u.el.value.trim() };
    }
    const key = JSON.stringify(payload);
    if (key === last && Date.now() - lastAt < 1500) return;
    last = key;
    lastAt = Date.now();
    window.__echoLoginSubmit(payload);
  };
  document.addEventListener('submit', (e) => { if (e.isTrusted && e.target && e.target.tagName === 'FORM') report(e.target.querySelector('input') || e.target, e.submitter || null); }, { capture: true });
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (!e.isTrusted || e.key !== 'Enter' || e.isComposing || !el || el.tagName !== 'INPUT') return;
    report(el, null);
  }, { capture: true });
  document.addEventListener('click', (e) => {
    if (!e.isTrusted || !e.target || !e.target.closest) return;
    const b = e.target.closest('button, input[type=submit], input[type=image], [role=button]');
    if (!b) return;
    // パスワードを見せる目のボタンなどでも拾うが、main はログインできたと見えたときだけ保存する（値は同じ）
    report(b, b);
  }, { capture: true });
})();`;
