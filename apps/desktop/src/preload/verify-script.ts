/**
 * 「要素を見る」の道具。対象のページの中（preload の隔離された世界）で動く。
 * 要素にカーソルを乗せると、枠と「種類 「名前」 幅×高さ」の札を出す（名前が無い要素は赤）。記録もクリックの横取りもしない。
 * 要素の指し方は記録スクリプトと同じ（window.__echoTarget）。ページには影を閉じた custom element 1 つしか足さない。
 * main とのやりとり: window.__echoSetVerify('inspect' | null) で on/off、window.__echoVerifyState({kind}) で変化を知らせる。
 */
import { t } from './i18n.ts';

/** ページの中で使う文（言語はプロセスごとに決まるので、ここで 1 度だけ作って埋め込む） */
const L = {
  title: t('要素を見る'),
  close: t('閉じる'),
  noName: t('名前なし'),
  quoted: t('「{name}」'),
};

export const VERIFY_JS = `(() => {
  if (window.__echoVerifyInstalled) return;
  window.__echoVerifyInstalled = true;
  const L = ${JSON.stringify(L)};
  const fill = (s, vars) => Object.keys(vars).reduce((acc, k) => acc.split('{' + k + '}').join(vars[k]), s);
    const CSS = [
    ':host{all:initial}',
    '.bar{position:fixed;top:8px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:2px;padding:4px;background:#fff;border:1px solid #d9dee7;border-radius:8px;box-shadow:0 4px 14px rgba(20,30,50,.12);font:12px system-ui,-apple-system,sans-serif;color:#1f2733;z-index:2}',
    '.bar button{border:0;background:transparent;padding:4px 9px;border-radius:6px;font:inherit;color:inherit;cursor:pointer}',
    '.bar button:hover{background:#f1f3f7}.bar button.on{background:#eef2ff;color:#3451d1;font-weight:600}',
    '.bar .t{padding:0 8px}.bar .x{color:#6b7280}',
    '.tip{position:fixed;padding:2px 6px;border-radius:4px;background:#1f2733;color:#fff;font:11px system-ui,-apple-system,sans-serif;white-space:nowrap;pointer-events:none;z-index:3}',
    '.tip.bad{background:#c0392b}',
    '.hl{position:fixed;pointer-events:none;outline:2px solid #3451d1;outline-offset:1px;border-radius:2px;z-index:1}',
    '.hl.ng{outline-color:#c0392b}',
    '[hidden]{display:none!important}',
  ].join('');
  let kind = null;
  let host = null;
  let shadow = null;
  let bar, tip, hl;
  let hover = null;
  const notify = () => { if (typeof window.__echoVerifyState === 'function') window.__echoVerifyState({ kind }); };
  const ensure = () => {
    if (host) return;
    host = document.createElement('echo-verify');
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;';
    shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = '<style>' + CSS + '</style><div class="hl" hidden></div><div class="bar"></div><div class="tip" hidden></div>';
    hl = shadow.querySelector('.hl'); bar = shadow.querySelector('.bar'); tip = shadow.querySelector('.tip');
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b && b.dataset.x) setKind(null);
    });
    (document.documentElement || document.body).appendChild(host);
  };
  const render = () => {
    if (!bar) return;
    bar.innerHTML = '<span class="t">' + L.title + '</span><button type="button" class="x" data-x="1" aria-label="' + L.close + '">×</button>';
  };
  const hideTip = () => { if (tip) tip.hidden = true; if (hl && !hl.classList.contains('ok') && !hl.classList.contains('ng')) hl.hidden = true; hover = null; };
  const setKind = (k) => {
    kind = k;
    if (k) { ensure(); host.hidden = false; render(); hideTip(); }
    else { hideTip(); if (host) host.hidden = true; }
    notify();
  };
  window.__echoSetVerify = (k) => setKind(k === 'inspect' ? k : null);
  // 監査の結果などから、指し方（target）で要素を光らせる（道具が閉じていても使える）
  window.__echoFlashTarget = (t) => {
    const el = window.__echoFind ? window.__echoFind(t) : null;
    if (!el) return false;
    ensure();
    if (host.hidden) { host.hidden = false; bar.hidden = true; } else bar.hidden = !kind;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    hl.hidden = false; hl.className = 'hl ng';
    hl.style.left = r.left + 'px'; hl.style.top = r.top + 'px'; hl.style.width = r.width + 'px'; hl.style.height = r.height + 'px';
    setTimeout(() => { if (hl.classList.contains('ng')) { hl.className = 'hl'; hl.hidden = true; if (!kind) host.hidden = true; bar.hidden = false; } }, 1500);
    return true;
  };
  const inHost = (e) => { const path = e.composedPath ? e.composedPath() : []; return host && path.indexOf(host) >= 0; };
  const pick = (e) => {
    const t = e.composedPath ? e.composedPath()[0] : e.target;
    if (!t || !t.matches || inHost(e)) return null;
    const want = 'a,button,[role],input,select,textarea,summary,td,th,li,h1,h2,h3,h4,h5,h6,label,p,img';
    // 先に要素が置かれた木（light の祖先 → 外側の host）を上がり、無いときだけ slot を通って部品の中を見る。
    // slot を通る道では押せる要素だけを拾い、部品の中の dialog・group などの枠には寄せない（記録と同じ）。
    for (let el = t; el && el.nodeType === 1; el = el.parentElement || el.getRootNode().host) {
      if (el.matches(want)) return el;
    }
    const pressable = 'a,button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=option],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=treeitem],[role=combobox],[role=textbox],[role=searchbox]';
    for (let el = t; el && el.nodeType === 1; el = el.assignedSlot || el.parentElement || el.getRootNode().host) {
      if (el.matches(pressable)) return el;
    }
    return t;
  };
  const showTip = (el) => {
    const info = window.__echoTarget ? window.__echoTarget(el) : { role: null, name: '' };
    const r = el.getBoundingClientRect();
    hl.hidden = false; hl.className = 'hl'; hl.style.left = r.left + 'px'; hl.style.top = r.top + 'px'; hl.style.width = r.width + 'px'; hl.style.height = r.height + 'px';
    tip.hidden = false;
    tip.className = 'tip' + (info.name ? '' : ' bad');
    tip.textContent = (info.role || el.tagName.toLowerCase()) + ' ' + (info.name ? fill(L.quoted, { name: info.name }) : L.noName) + ' ' + Math.round(r.width) + '×' + Math.round(r.height);
    tip.style.left = r.left + 'px'; tip.style.top = Math.max(0, r.top - 20) + 'px';
  };
  document.addEventListener('mousemove', (e) => {
    if (!kind || inHost(e)) return;
    const el = pick(e);
    if (!el) return;
    if (el !== hover) { hover = el; showTip(el); }
  }, { capture: true, passive: true });
  document.addEventListener('scroll', () => { if (kind && hover) showTip(hover); }, { capture: true, passive: true });
  window.addEventListener('keydown', (e) => { if (kind && e.key === 'Escape' && !inHost(e)) setKind(null); }, { capture: true });
})();`;
