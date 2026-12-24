/**
 * ブラウザのページに注入する「記録スクリプト」。ランナーの記録モードと、アプリの中のブラウザ（echo-browser）の
 * 履歴の両方が同じものを使う（捕まえ方が違うと、人がした操作と再生する手がずれる）。
 *
 * 実行する側は、先に window.__echoRecord（Step を受け取る関数）を用意してから評価する。
 * - window.__echoEnabled が真の間だけ記録する
 * - window.__echoAssert が真の間は「確認モード」: クリックした要素が expectVisible になる
 */

import { t, tc } from './i18n';

// 手の説明の型紙。言語ごとに語順が違うので、{target} などを差し込む形でページに渡す（日本語は前と同じ文になる）
const DESCRIBE = {
  label: tc('recorder', '「{name}」'),
  thisElement: t('この要素'),
  draw: t('{target}の上をなぞる'),
  drag: t('{target}を{to}の位置へ動かす'),
  visible: t('{target}が表示されている'),
  clickIn: t('{target}の中をクリックする'),
  click: t('{target}をクリックする'),
  scroll: t('{target}を最後まで送る'),
  fill: t('{target}に入力する'),
  pressOn: t('{target}で {key} を押す'),
  press: t('{key} を押す'),
  upload: t('ファイル「{name}」を選ぶ'),
  select: t('{target}で「{label}」を選ぶ'),
  space: t('スペース'),
};

export const RECORDER_JS = `(() => {
  const DESCRIBE = ${JSON.stringify(DESCRIBE)};
  const say = (k, v) => DESCRIBE[k].replace(/\\{(\\w+)\\}/g, (m, n) => (n in v ? v[n] : m));
  if (window.__echoRecorderInstalled) return;
  window.__echoRecorderInstalled = true;
  const ROLES = ['button','link','heading','textbox','checkbox','radio','combobox','option','tab','listitem','row','cell','img','alert','dialog','menuitem','menu','switch','searchbox','tablist','tabpanel','table','columnheader','gridcell','list','navigation','main','region','group','tooltip','status','progressbar','treeitem','spinbutton','article','paragraph'];
  const roleOf = (el) => {
    const attr = el.getAttribute && el.getAttribute('role');
    if (attr && ROLES.includes(attr)) return attr;
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'img') return 'img';
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'button' || t === 'submit' || t === 'reset') return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      return 'textbox';
    }
    return null;
  };
  // querySelectorAll は shadow root を越えない。文書と open な root を同じ順で探索する。
  // 木を辿るのはブラウザの querySelectorAll に任せ、host のところでだけ root に降りる（JS で全要素を再帰しない）。
  function* elements(root) {
    for (const el of root.querySelectorAll('*')) {
      yield el;
      if (el.shadowRoot) yield* elements(el.shadowRoot);
    }
  }
  const parentOf = (el) => el.assignedSlot || el.parentElement || (el.getRootNode && el.getRootNode().host);
  const containsComposed = (outer, inner) => {
    for (let cur = inner; cur; cur = parentOf(cur)) if (cur === outer) return true;
    return false;
  };
  // 先に要素が置かれた木（light の祖先 → 外側の host）を上がる。slot に入れた文字が部品の中の枠
  // （dialog・group 等）に寄らないよう、slot を通る道は木の上に何も無いときだけ、押せる要素に限って使う。
  const SLOT_PICK = 'a,button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=option],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=treeitem],[role=combobox],[role=textbox],[role=searchbox]';
  const closest = (el, selector) => {
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host)) {
      if (cur.matches(selector)) return cur;
    }
    for (let cur = el; cur && cur.nodeType === 1; cur = parentOf(cur)) if (cur.matches(selector) && cur.matches(SLOT_PICK)) return cur;
    return null;
  };
  // 翻訳部品の shadow root・slot の割り当て・fallback の文字も、表示される側だけ読む。
  // all=true（textContent で読んでいた所。参照されるラベル等）は、非表示の文字も読む。
  const renderedText = (node, all) => {
    if (node.nodeType === 3) return node.textContent || '';
    if (node.nodeType !== 1 && node.nodeType !== 11) return '';
    if (node.nodeType === 1) {
      if (node.matches('script,style,noscript,template')) return '';
      if (!all) {
        if (node.matches('[aria-hidden="true"]')) return '';
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return '';
      }
      if (node.tagName === 'SLOT') {
        const assigned = node.assignedNodes({ flatten: true });
        if (assigned.length) return assigned.map((n) => renderedText(n, all)).join('');
      }
    }
    const text = Array.from((node.shadowRoot || node).childNodes).map((n) => renderedText(n, all)).join('');
    if (node.nodeType !== 1) return text;
    const display = getComputedStyle(node).display;
    return node.tagName === 'BR' || (display !== 'inline' && display !== 'contents') ? ' ' + text + ' ' : text;
  };
  // shadow を含まない要素は前と同じ読み方のまま（content=true は textContent、既定は innerText）。
  // text-transform 等の見た目が名前に入らないよう、textContent で読んでいた所はそのまま textContent。
  const textOf = (el, content) => {
    // 中に slot を持つ要素（割り当てた light の文字は innerText に出ない）も同じく読む。
    // slot 自身は前と同じ読み方（割り当てた文字は light 側の要素の文字として数える）
    let hasShadow = Boolean(el.shadowRoot);
    if (!hasShadow) for (const n of el.querySelectorAll('*')) if (n.shadowRoot || n.tagName === 'SLOT') { hasShadow = true; break; }
    if (hasShadow) return renderedText(el, content);
    return content ? (el.textContent || '') : (el.innerText || el.textContent || '');
  };
  // selector を「 >> 」で区切る。引用符の中の「 >> 」（属性値）は区切らない。
  const splitChain = (sel) => {
    const parts = [];
    let cur = '';
    let quote = '';
    for (let i = 0; i < sel.length; i++) {
      const c = sel[i];
      if (quote) {
        cur += c;
        if (c === '\\\\' && i + 1 < sel.length) cur += sel[++i];
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") { quote = c; cur += c; }
      else if (sel.startsWith(' >> ', i)) { parts.push(cur); cur = ''; i += 3; }
      else cur += c;
    }
    parts.push(cur);
    return parts;
  };
  const wrappingLabel = (el) => {
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return '';
    const lab = el.closest && el.closest('label');
    if (!lab) return '';
    const t = (textOf(lab, true) || '').replace(/\\s+/g, ' ').trim();
    return t.length <= 60 ? t : '';
  };
  const nameOf = (el) => {
    const aria = el.getAttribute && el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    const labelled = el.getAttribute && el.getAttribute('aria-labelledby');
    if (labelled) {
      const t = labelled.split(/\\s+/).map((id) => {
        const root = el.getRootNode();
        const n = root.getElementById ? root.getElementById(id) : document.getElementById(id);
        return n ? textOf(n, true) : '';
      }).join(' ').replace(/\\s+/g, ' ').trim();
      if (t) return t;
    }
    if (el.id) {
      const lab = el.getRootNode().querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (lab && textOf(lab, true).trim()) return textOf(lab, true).replace(/\\s+/g, ' ').trim();
    }
    // <label>ユーザー <input></label> のように label の中に置かれた入力欄は、その label の文字が名前
    const wrap = wrappingLabel(el);
    if (wrap) return wrap;
    if (el.tagName === 'IMG' && el.getAttribute('alt')) return el.getAttribute('alt').trim();
    const text = textOf(el).replace(/\\s+/g, ' ').trim();
    if (text && text.length <= 60) return text;
    const ph = el.getAttribute && el.getAttribute('placeholder');
    if (ph && ph.trim()) return ph.trim();
    const title = el.getAttribute && el.getAttribute('title');
    if (title && title.trim()) return title.trim();
    return '';
  };
  const cssPath = (el) => {
    const root = el.getRootNode();
    // 要素自身の id は前と同じく最初に使う（shadow の中なら host の指し先を前につなぐ）。
    if (el.id) return (root.host ? cssPath(root.host) + ' >> ' : '') + '#' + CSS.escape(el.id);
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 5) {
      const tid = cur.getAttribute('data-testid');
      if (tid) { parts.unshift('[data-testid="' + tid.replace(/["\\\\]/g, '\\\\$&') + '"]'); break; }
      if (cur.id) { parts.unshift('#' + CSS.escape(cur.id)); break; }
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 11 ? cur.parentNode : null);
      if (parent) {
        const sibs = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
      cur = parent;
    }
    const local = parts.join(' > ');
    return root.host ? cssPath(root.host) + ' >> ' + local : local;
  };
  // 中身の文字を名前にできる role。それ以外（listitem・list・group 等）は aria-label 等が無いと
  // 名前が付かないので、role+name で指すと実行時に当たらない。短い表示文字で指す
  const NAMED_BY_CONTENT = ['button','link','heading','checkbox','radio','combobox','option','tab','menuitem','switch','searchbox','row','cell','columnheader','gridcell','treeitem','tooltip','alert','status','textbox'];
  const explicitName = (el) => Boolean(
    (el.getAttribute('aria-label') || '').trim() || el.getAttribute('aria-labelledby') ||
    (el.id && el.getRootNode().querySelector('label[for="' + CSS.escape(el.id) + '"]')) || wrappingLabel(el) ||
    (el.tagName === 'IMG' && el.getAttribute('alt')) || (el.getAttribute('placeholder') || '').trim() || (el.getAttribute('title') || '').trim());
  const targetFor = (el) => {
    const role = roleOf(el);
    const name = nameOf(el);
    if (role && name && (NAMED_BY_CONTENT.includes(role) || explicitName(el))) return { role, name };
    const text = textOf(el).replace(/\s+/g, ' ').trim();
    if (text && text.length <= 60) {
      let n = 0;
      for (const cand of elements(document)) {
        if (cand.children.length === 0 && textOf(cand, true).replace(/\s+/g, ' ').trim() === text) n++;
      }
      if (n === 1) return { text, exact: true };
    }
    return { selector: cssPath(el) };
  };
  const labelFor = (el) => {
    const n = nameOf(el);
    return n ? say('label', { name: n }) : DESCRIBE.thisElement;
  };
  const pick = (e) => {
    let el = e.composedPath ? e.composedPath()[0] : e.target;
    if (el && el.closest) {
      el = closest(el, 'a,button,[role],input,select,textarea,summary') || e.target;
    }
    return el;
  };
  // 要素の指し方と名前（「確認を置く」の道具が使う。記録と同じ決め方で指す）
  window.__echoTarget = (el) => ({ target: targetFor(el), label: labelFor(el), role: roleOf(el), name: nameOf(el) });
  // 手の指し先（role+name / text / selector）から要素を探す。記録の逆向き。
  // 別のペインに同じ手を入れる「入力の同期」が使う（window から呼べるようにしておく）
  window.__echoFind = (t) => {
    if (!t) return null;
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    if (t.selector) {
      try {
        // まず全体を普通の CSS として探す（shadow を跨がない今までの指定はここで当たる）。
        const whole = (() => { try { return document.querySelector(t.selector); } catch (e) { return null; } })();
        if (whole) return whole;
        let scope = document;
        for (const part of splitChain(t.selector)) {
          let found = scope.querySelector(part);
          if (!found && scope.shadowRoot) found = scope.shadowRoot.querySelector(part);
          if (!found) {
            for (const el of elements(scope)) {
              if (el.shadowRoot) found = el.shadowRoot.querySelector(part);
              if (found) break;
            }
          }
          if (!found) return null;
          scope = found;
        }
        return scope;
      } catch (e) { return null; }
    }
    if (t.role && t.name) {
      const want = norm(t.name);
      const exact = [];
      const loose = [];
      for (const el of elements(document)) {
        if (roleOf(el) !== t.role) continue;
        const n = norm(nameOf(el));
        if (n === want) exact.push(el);
        else if (!t.exact && n.includes(want)) loose.push(el);
      }
      return best(exact.length ? exact : loose);
    }
    if (t.text) {
      const want = norm(t.text);
      const exact = [];
      const loose = [];
      for (const el of elements(document.body || document)) {
        if (el.children.length !== 0) continue;
        const n = norm(textOf(el, true));
        if (n === want) exact.push(pick({ target: el }));
        else if (!t.exact && n.includes(want)) loose.push(pick({ target: el }));
      }
      return best(exact.length ? exact : loose);
    }
    return null;
  };
  // 同じ指し先に当たる要素がいくつもあれば、人が押せるものを選ぶ。見えていない（大きさ 0・非表示）もの、
  // ダイアログの裏で隠されている（inert・aria-hidden）もの、上に別の要素が重なっているものは後回し。
  // 同じ順位なら文書の順（前のもの）
  const rankOf = (el) => {
    if (!shown(el)) return 0;
    if (closest(el, '[inert],[aria-hidden="true"]')) return 1;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return 3;
    let top = document.elementFromPoint(x, y);
    // 文書からは host が返るので、押す点の最前面まで open root を降りる。
    while (top && top.shadowRoot) {
      const inner = top.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === top) break;
      top = inner;
    }
    return !top || top === el || containsComposed(el, top) || containsComposed(top, el) ? 3 : 2;
  };
  const best = (els) => {
    let out = null;
    let rank = -1;
    for (const el of els) {
      const r = rankOf(el);
      if (r > rank) {
        out = el;
        rank = r;
        if (r === 3) break;
      }
    }
    return out;
  };
  // AI 向けにページを読む（会話の AI が人の見ているタブを操作する道具）。上から順に、押せる・入れられる要素と
  // 見えている文字を 1 行ずつ。要素の名前は記録と同じ決め方なので、行の role + 名前をそのまま手の指し先にできる。
  // role + 名前で指せない要素には、記録と同じ指し方（text= / selector=）を添える
  const OUTLINE_ROLES = ['button','link','heading','textbox','checkbox','radio','combobox','option','tab','menuitem','switch','searchbox','img','alert','dialog','status','treeitem','spinbutton','columnheader'];
  const TEXT_SKIP = 'script,style,noscript,template,svg,a,button,select,textarea,input,label,option,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"],h1,h2,h3,h4,h5,h6,[role="heading"]';
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
  };
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
  window.__echoOutline = (max) => {
    const limit = typeof max === 'number' ? max : 40000;
    const lines = [];
    let size = 0;
    let textEl = null;
    const push = (line) => {
      if (lines[lines.length - 1] === line) return true;
      size += line.length + 1;
      if (size > limit) return false;
      lines.push(line);
      return true;
    };
    for (const el of document.body ? elements(document.body) : []) {
      const role = roleOf(el);
      if (role && OUTLINE_ROLES.includes(role)) {
        if (!shown(el)) continue;
        const name = nameOf(el).replace(/\\s+/g, ' ').trim();
        if (role === 'img' && !name) continue;
        let line = '- ' + role + (name ? ' "' + clip(name, 80) + '"' : '');
        const tag = el.tagName.toLowerCase();
        if (role === 'textbox' || role === 'searchbox' || role === 'spinbutton') {
          const v = el.isContentEditable ? (el.innerText || '') : (el.value || '');
          // パスワードとワンタイムのコード（echo が認証アプリの鍵で打ったもの・コードの欄らしいもの）は AI に読ませない
          const marks = window.__echoTypedCode;
          const typed = marks && marks.get && (marks.get(el) || 0) > 0;
          const hint = [el.getAttribute('autocomplete'), el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder'), name].join(' ').toLowerCase();
          // 1 桁の欄は、同じフォームに 1 桁の欄が 4 つ以上並ぶとき（コードの組）だけ
          const home = (x) => x.form || x.parentElement;
          const box = el.maxLength === 1 && home(el) && Array.from(home(el).querySelectorAll('input')).filter((x) => x.maxLength === 1 && home(x) === home(el)).length >= 4;
          const code = /^[\\d\\s-]{1,10}$/.test(v) && (box || /one-time-code|otp|totp|mfa|2fa|one.?time|passcode|verif|auth.?code|security.?code|ワンタイム|認証コード|確認コード|検証コード|セキュリティコード/.test(hint));
          if (v) line += ' = "' + (el.type === 'password' || typed || code ? '••••' : clip(v.replace(/\\s+/g, ' '), 80)) + '"';
        }
        if (role === 'checkbox' || role === 'radio' || role === 'switch') {
          if (el.checked || el.getAttribute('aria-checked') === 'true') line += ' [checked]';
        }
        if (tag === 'select') {
          const opts = Array.from(el.options || []).map((o) => (o.label || o.textContent || '').trim());
          const cur = el.selectedOptions && el.selectedOptions[0];
          if (cur) line += ' = "' + clip((cur.label || cur.textContent || '').trim(), 60) + '"';
          if (opts.length) line += ' ' + ${JSON.stringify(t('選べる:'))} + ' ' + opts.slice(0, 20).map((o) => '"' + clip(o, 40) + '"').join(' ') + (opts.length > 20 ? ' …' : '');
        }
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' [disabled]';
        if (role === 'link') {
          const href = el.getAttribute('href') || '';
          if (href && !href.startsWith('javascript:')) line += ' → ' + clip(href, 80);
        }
        if (role !== 'heading' && role !== 'img' && role !== 'dialog' && role !== 'status' && role !== 'alert') {
          const t = targetFor(el);
          if (!(t.role && t.name)) line += t.text ? ' text="' + clip(t.text, 60) + '"' : ' selector="' + t.selector + '"';
        }
        if (!push(line)) break;
        continue;
      }
      if (textEl && textEl.contains(el)) continue;
      const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own || closest(el, TEXT_SKIP) || !shown(el)) continue;
      const text = textOf(el).replace(/\\s+/g, ' ').trim();
      if (!text) continue;
      textEl = el;
      if (!push('- text: ' + clip(text, 200))) break;
    }
    return lines.join('\\n') + (size > limit ? '\\n' + ${JSON.stringify(t('…(以下省略)'))} : '');
  };
  // ---- ドラッグ ----
  // HTML5 の DnD（dragstart → drop / dragend）も、ポインター・マウスのイベントで作られた並び替え
  // （pointerdown → 動かす → pointerup）も、「掴んだ要素」と「落とした先の要素」の 1 手にする。
  // 落とす先は、離した点の下にある別の要素。ただし並び替え UI は、掴んだ要素が付いてくる・
  // 近づいた項目を逃がす・重なった瞬間に入れ替えるので、離した瞬間の下は掴んだ要素か一覧そのものに
  // なりがち。その時は、掴んだ時点の各要素の位置を覚えておき、離した点がどの要素の上だったかで決める
  // （再生側が落とす先を掴んだ直後に測るのと同じ考え。動かす前の見た目で指すのが人の意図に近い）
  const pickDrag = (el) => (el && el.closest ? (el.closest('[draggable="true"],[role],li,tr,a,button,summary') || el) : el);
  const apart = (el, self) => el !== self && !self.contains(el) && !el.contains(self);
  const underPoint = (x, y, self) => {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === document.documentElement || el === document.body) return null;
      if (!apart(el, self)) continue;
      const picked = pickDrag(el);
      if (apart(picked, self)) return picked;
    }
    return null;
  };
  const snapshotRects = (self) => {
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      if (!apart(el, self)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      out.push({ el, l: r.left, t: r.top, r: r.right, b: r.bottom, area: r.width * r.height });
    }
    return out;
  };
  const atOriginal = (rects, x, y, self) => {
    let best = null;
    for (const c of rects) {
      if (x >= c.l && x <= c.r && y >= c.t && y <= c.b && c.el.isConnected && (!best || c.area < best.area)) best = c;
    }
    if (!best) return null;
    const picked = pickDrag(best.el);
    return apart(picked, self) ? picked : best.el;
  };
  // ---- 面（キャンバス・SVG の図・画像・地図・自作のスライダー）----
  // 中の部品に名前が無いので、押した位置（要素の中の割合）を手に付ける。押したまま動かしたら draw（なぞる）。
  // ボタンの中のアイコン・小さな画像は面にしない（押したのはボタン）
  const SURFACE = 'canvas, svg, img, video, [role="slider"], [role="application"], .leaflet-container, .mapboxgl-map, .gm-style';
  const INTERACTIVE = 'a, button, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], label, summary';
  const surfaceOf = (target) => {
    let el = target && target.closest ? target.closest(SURFACE) : null;
    if (!el) return null;
    // SVG は一番外側の図。スライダーのつまみ（小さい）は動く範囲（親）を面にする
    while (el.ownerSVGElement) el = el.ownerSVGElement;
    let r = el.getBoundingClientRect();
    if (el.getAttribute('role') === 'slider' && (r.width < 40 || r.height < 40) && el.parentElement) {
      el = el.parentElement;
      r = el.getBoundingClientRect();
    }
    if (r.width < 40 || r.height < 40) return null;
    if (el.closest(INTERACTIVE) || el.querySelector(INTERACTIVE)) return null;
    return el;
  };
  const ratio = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
  const pointIn = (rect, x, y) => ({ x: ratio((x - rect.left) / rect.width), y: ratio((y - rect.top) / rect.height) });
  let drag = null; // { el, x, y, on, rects, html5, surface?, rect?, points? }
  let swallowClickUntil = 0;
  const liftDrag = () => {
    if (!drag || drag.on) return;
    drag.on = true;
    drag.rects = snapshotRects(drag.el);
  };
  const finishDrag = (x, y) => {
    const d = drag;
    drag = null;
    if (!d || !d.on) return;
    swallowClickUntil = Date.now() + 500; // 離した後に出る click は操作ではない
    if (d.surface) {
      d.points.push(pointIn(d.rect, x, y));
      // 点が多すぎると手が読めないので、形が分かる程度（最大 40 点）に間引く
      const step = Math.max(1, Math.ceil(d.points.length / 40));
      const path = d.points.filter((_, i) => i % step === 0 || i === d.points.length - 1);
      window.__echoRecord({ action: 'draw', describe: say('draw', { target: labelFor(d.surface) }), ...targetFor(d.surface), path });
      return;
    }
    const over = underPoint(x, y, d.el) || atOriginal(d.rects, x, y, d.el);
    if (!over) return;
    window.__echoRecord({ action: 'drag', describe: say('drag', { target: labelFor(d.el), to: labelFor(over) }), ...targetFor(d.el), to: targetFor(over) });
  };
  document.addEventListener('pointerdown', (e) => {
    if (!window.__echoEnabled || window.__echoAssert || e.button !== 0) return;
    const el = pickDrag(e.target);
    if (!el || !el.tagName) return;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable) return; // 文字の範囲選択
    const surface = surfaceOf(e.target);
    if (surface) {
      const rect = surface.getBoundingClientRect();
      drag = { el: surface, x: e.clientX, y: e.clientY, on: false, rects: [], html5: false, surface, rect, points: [pointIn(rect, e.clientX, e.clientY)] };
      return;
    }
    drag = { el, x: e.clientX, y: e.clientY, on: false, rects: [], html5: false };
  }, { capture: true });
  document.addEventListener('pointermove', (e) => {
    if (!drag || drag.html5) return;
    if (drag.surface) {
      const last = drag.points[drag.points.length - 1];
      const p = pointIn(drag.rect, e.clientX, e.clientY);
      if (Math.hypot((p.x - last.x) * drag.rect.width, (p.y - last.y) * drag.rect.height) >= 4) drag.points.push(p);
      if (!drag.on && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) >= 5) drag.on = true;
      return;
    }
    if (drag.on) return;
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) >= 5) liftDrag();
  }, { capture: true });
  document.addEventListener('pointerup', (e) => {
    if (!drag || drag.html5) return;
    finishDrag(e.clientX, e.clientY);
  }, { capture: true });
  document.addEventListener('pointercancel', () => {
    if (drag && !drag.html5) drag = null;
  }, { capture: true });
  document.addEventListener('dragstart', (e) => {
    if (!window.__echoEnabled || window.__echoAssert) return;
    const el = pickDrag(e.target);
    if (!el || !el.tagName) return;
    drag = { el, x: e.clientX, y: e.clientY, on: false, rects: [], html5: true };
    liftDrag();
  }, { capture: true });
  document.addEventListener('drop', (e) => {
    if (!drag || !drag.html5) return;
    finishDrag(e.clientX, e.clientY);
  }, { capture: true });
  document.addEventListener('dragend', (e) => {
    if (!drag || !drag.html5) return;
    // drop が来なかった（落とす先が受け取らなかった）時もここに来る。離した点で記録する
    finishDrag(e.clientX, e.clientY);
  }, { capture: true });

  let enterSubmit = null;
  document.addEventListener('click', (e) => {
    if (!window.__echoEnabled) return; // 経路の自動再生中は記録しない
    if (Date.now() < swallowClickUntil) return;
    const el = pick(e);
    if (!el || !el.tagName) return;
    if (window.__echoAssert) {
      e.preventDefault();
      e.stopPropagation();
      window.__echoRecord({ action: 'expectVisible', describe: say('visible', { target: labelFor(el) }), ...targetFor(el) });
      return;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      // テキスト入力へのクリックはフォーカスなので記録しない（changeで拾う）
      if (t !== 'button' && t !== 'submit' && t !== 'reset' && t !== 'checkbox' && t !== 'radio') return;
    }
    if (tag === 'select' || tag === 'textarea') return;
    const surface = surfaceOf(e.target);
    if (surface) {
      const at = pointIn(surface.getBoundingClientRect(), e.clientX, e.clientY);
      window.__echoRecord({ action: 'click', describe: say('clickIn', { target: labelFor(surface) }), ...targetFor(surface), at });
      return;
    }
    // 入力欄の Enter で送ったときにブラウザが起こす送信ボタンの押下は手にしない（人が押したのではない。Enter の手を再現すれば同じ押下が起きる）
    if (e.detail === 0 && el.type === 'submit' && el.form && enterSubmit && enterSubmit.form === el.form && Date.now() - enterSubmit.at < 100) return;
    window.__echoRecord({ action: 'click', describe: say('click', { target: labelFor(el) }), ...targetFor(el) });
  }, { capture: true });
  // ---- スクロール ----
  // ページ全体のスクロールは雑音（要素は再生側が送って探す）。ページの中のスクロールできる領域を
  // 端まで送ったときだけ手にする（規約を最後まで読むと同意できる UI 等）。同じ領域は 1 回だけ
  document.addEventListener('scroll', (e) => {
    if (!window.__echoEnabled || window.__echoAssert) return;
    const el = e.target;
    if (!el || !el.tagName || el === document.documentElement || el === document.body || el.__echoScrolledEnd) return;
    if (el.scrollHeight <= el.clientHeight + 2 || el.scrollTop + el.clientHeight < el.scrollHeight - 2) return;
    el.__echoScrolledEnd = true;
    window.__echoRecord({ action: 'scroll', describe: say('scroll', { target: labelFor(el) }), ...targetFor(el), to: 'end' });
  }, { capture: true, passive: true });
  // 入力欄の内容は change（フォーカスが外れた時）で拾うが、Enter で送信する UI（チャット等）では
  // change より先に送信が走る。Enter の keydown 時点で fill を確定させてから press を記録する。
  // パスワード欄は手に値を書かない。アプリの中のブラウザ（__echoSecretCapture が真）は値を別に渡し、
  // main がキーチェーンに入れて手を参照名（valueFrom）にする。ランナーの記録モードは空の値のまま
  // ワンタイムのコードの欄らしいか（記録で値を伏せる欄）
  const otpField = (el) => {
    if ((el.getAttribute('autocomplete') || '').toLowerCase().includes('one-time-code')) return true;
    const hint = [el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder'), nameOf(el)].join(' ').toLowerCase();
    return /otp|totp|mfa|2fa|one.?time|passcode|verif|auth.?code|security.?code|ワンタイム|認証コード|確認コード|検証コード|セキュリティコード/.test(hint);
  };
  // 1 桁ずつに分かれたコードの欄: 同じフォームの 1 文字の欄の組の何番目か（画面の並びで見る。入力の順ではない）
  const otpBox = (el) => {
    // 組が見分けられなくてもコードの欄ではある（total: 0 = 位置は分からない。値を覚えず人に渡す）
    const root = el.form || el.parentElement;
    if (!root || el.maxLength !== 1) return { index: -1, total: 0 };
    const group = Array.from(root.querySelectorAll('input')).filter((x) => x.maxLength === 1 && otpField(x));
    return { index: group.indexOf(el), total: group.length };
  };
  // echo がメニューから打った認証アプリのコードの欄（main/browser/totp-qr.ts が入れる）。名前で分からない 1 桁の欄も組の位置を添える
  // 印には期限がある（過ぎた後・数字でない値は、人の入力としてふつうに記録する）
  const typedMeta = (el, value) => {
    const marks = window.__echoTypedCode;
    if (!marks || !marks.get || !((marks.get(el) || 0) > Date.now()) || !/^[\\d\\s-]+$/.test(String(value))) return undefined;
    if (el.maxLength !== 1) return { typed: true, otp: true };
    const root = el.form || el.parentElement;
    const group = root ? Array.from(root.querySelectorAll('input')).filter((x) => x.maxLength === 1) : [el];
    return { typed: true, box: { index: group.indexOf(el), total: group.length } };
  };
  const otpMeta = (el, value) => {
    const typed = typedMeta(el, value);
    if (typed) return typed;
    if (!otpField(el)) return undefined;
    const text = String(value).trim();
    if (/^\\d{4,8}$/.test(text)) return { otp: true };
    return /^\\d$/.test(text) ? { box: otpBox(el) } : undefined;
  };
  const recordPassword = (el) => {
    const secretValue = window.__echoSecretCapture && el.value ? el.value : '';
    window.__echoRecord({ action: 'fill', describe: say('fill', { target: labelFor(el) }), value: '', ...targetFor(el) }, secretValue ? { secretValue } : undefined);
  };
  const flushFill = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea' && !el.isContentEditable) return;
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['checkbox','radio','button','submit','reset','file'].includes(t)) return;
      if (t === 'password') {
        if (window.__echoSecretCapture && el.value) recordPassword(el);
        return;
      }
    }
    const value = el.isContentEditable ? (el.innerText || '') : el.value;
    if (!value || el.__echoFlushed === value) return;
    // 後から来る change で同じ値をもう一度記録しない
    el.__echoFlushed = value;
    window.__echoRecord({ action: 'fill', describe: say('fill', { target: labelFor(el) }), value, ...targetFor(el) }, otpMeta(el, value));
  };
  // ---- キー操作 ----
  // 雑音（入力欄の中のカーソル移動・ページのスクロール・打った文字）は手にしない。手にするのは:
  // Escape、ページが自分で処理したキー（既定の動きを止めた = 候補の ↓・「/」で検索・Tab で確定 等）、
  // 修飾キー付きのショートカット（入力欄の中のコピー・貼り付け・全選択・取り消しは除く）、
  // 入力欄の外の矢印・Backspace・Delete・Home・End・PageUp・PageDown、ファンクションキー。
  // Mac の ⌘ と Windows の Ctrl は ControlOrMeta にする（どちらの PC で再生しても同じキーになる）
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  const editable = (el) => {
    if (!el || !el.tagName) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName.toLowerCase();
    if (tag === 'textarea' || tag === 'select') return true;
    if (tag !== 'input') return false;
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    return !['checkbox','radio','button','submit','reset','file','range','color'].includes(t);
  };
  const keyName = (e) => {
    if (e.key === ' ') return 'Space';
    // Mac の Option は文字を変える（Option+k = ˚）ので、文字・数字は物理キーで
    if (e.altKey && /^(Key[A-Z]|Digit[0-9])$/.test(e.code)) return e.code.slice(e.code.startsWith('Key') ? 3 : 5).toLowerCase();
    return e.key;
  };
  const keyCombo = (e) => {
    const name = keyName(e);
    const primary = isMac ? e.metaKey : e.ctrlKey;
    const other = isMac ? e.ctrlKey : e.metaKey;
    const mods = [primary ? 'ControlOrMeta' : '', other ? (isMac ? 'Control' : 'Meta') : '', e.altKey ? 'Alt' : ''].filter(Boolean);
    // 打った文字そのもの（? や A）は Shift 込みの文字なので Shift を足さない。修飾キー付き・名前のキーは足す
    if (e.shiftKey && (name.length > 1 || mods.length > 0)) mods.push('Shift');
    return [...mods, mods.length && name.length === 1 ? name.toLowerCase() : name].join('+');
  };
  const KEY_LABEL = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Escape: 'Esc', Space: DESCRIBE.space, ControlOrMeta: isMac ? '⌘' : 'Ctrl' };
  const keyLabel = (combo) => combo.split('+').map((k) => KEY_LABEL[k] || k).join('+');
  const EDIT_COMBOS = ['a', 'c', 'v', 'x', 'z', 'y'];
  const NAV_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'];
  /** 押しただけで手にするキーか（ページが処理したかは別に見る） */
  const wantKey = (e, el) => {
    if (e.key === 'Escape') return true;
    if (/^F([1-9]|1[0-2])$/.test(e.key)) return true;
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    if (mod) return !(editable(el) && !e.altKey && EDIT_COMBOS.includes(keyName(e).toLowerCase()));
    if (!editable(el) && NAV_KEYS.includes(e.key)) {
      // 何も選んでいないページの上の矢印・Page キーはスクロールなので手にしない
      return !(el === document.body || el === document.documentElement) || e.key === 'Backspace' || e.key === 'Delete';
    }
    return false;
  };
  // ページが使ったかを待っているキー。次のキーが来た時点で前のキーの処理は終わっているので、先に片付けて順番を保つ
  let waiting = [];
  const drainKeys = () => {
    const due = waiting;
    waiting = [];
    for (const k of due) if (k.e.defaultPrevented && window.__echoEnabled && !window.__echoAssert) recordKey(k.e, k.el, keyCombo(k.e));
  };
  const recordKey = (e, el, combo) => {
    const onPage = !el || el === document.body || el === document.documentElement;
    if (!onPage) flushFill(el);
    window.__echoRecord({ action: 'press', key: combo, describe: onPage ? say('press', { key: keyLabel(combo) }) : say('pressOn', { target: labelFor(el), key: keyLabel(combo) }), ...(onPage ? {} : targetFor(el)) });
  };
  document.addEventListener('keydown', (e) => {
    if (!window.__echoEnabled || window.__echoAssert) return;
    if (e.isComposing || e.keyCode === 229) return; // IME の変換中
    if (['Shift', 'Control', 'Meta', 'Alt', 'CapsLock', 'Dead', 'Unidentified', 'Process'].includes(e.key)) return;
    const el = e.target;
    if (!el || !el.tagName) return;
    drainKeys();
    // 入力欄の Enter: change より先に送信が走る UI があるので、ここで fill を確定させてから press を記録する。
    // 修飾キーを落とさない（Ctrl+Enter 送信の UI で素の Enter を記録すると再生で送信されない）。Shift+Enter は改行
    if (e.key === 'Enter' && editable(el) && el.tagName.toLowerCase() !== 'select') {
      if (e.shiftKey) return;
      // 修飾キーなしの Enter を手にしたときだけ、続く送信ボタンの押下を省く（再現の Enter が同じ押下を起こす）
      if (el.tagName.toLowerCase() === 'input' && el.form && !e.ctrlKey && !e.metaKey && !e.altKey) enterSubmit = { form: el.form, at: Date.now() };
      return recordKey(e, el, keyCombo(e));
    }
    if (wantKey(e, el)) return recordKey(e, el, keyCombo(e));
    // ページの処理を待ってから、既定の動きを止めたか（= ページがそのキーを使った）を見る。
    // 文字を打つ・Tab で次へ・Enter / Space で押す、のうち止められたものだけが手になる
    waiting.push({ e, el });
    setTimeout(drainKeys, 0);
  }, { capture: true });
  document.addEventListener('change', (e) => {
    if (!window.__echoEnabled) return;
    if (window.__echoAssert) return;
    const el = e.target;
    if (!el || !el.tagName) return;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'file') {
        // ファイルの実体パスはページからは取れない。アプリの中のブラウザは preload が __echoFilePath で渡し、
        // main がそのファイルを files/ に写して file を写した先にする。ランナーの記録モードはファイル名だけ
        const f = el.files && el.files[0];
        const name = f ? f.name : '';
        const filePath = f && typeof window.__echoFilePath === 'function' ? window.__echoFilePath(f) : '';
        if (name) window.__echoRecord({ action: 'upload', file: name, describe: say('upload', { name }), ...targetFor(el) }, filePath ? { filePath } : undefined);
        return;
      }
      if (t === 'checkbox' || t === 'radio' || t === 'button' || t === 'submit' || t === 'reset') return;
      if (t === 'password') return recordPassword(el);
      if (el.__echoFlushed === el.value) return;
      window.__echoRecord({ action: 'fill', describe: say('fill', { target: labelFor(el) }), value: el.value, ...targetFor(el) }, otpMeta(el, el.value));
    } else if (tag === 'textarea') {
      if (el.__echoFlushed === el.value) return;
      window.__echoRecord({ action: 'fill', describe: say('fill', { target: labelFor(el) }), value: el.value, ...targetFor(el) });
    } else if (tag === 'select') {
      const opt = el.options && el.options[el.selectedIndex];
      const label = opt ? (opt.label || opt.textContent || opt.value || '').trim() : el.value;
      window.__echoRecord({ action: 'select', describe: say('select', { target: labelFor(el), label }), value: label, ...targetFor(el) });
    }
  }, { capture: true });
})();`;
