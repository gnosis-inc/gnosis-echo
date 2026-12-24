import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import { maskTotpText } from './totp-qr.ts';
import { redactDiagnosticText } from '@gnosis-echo/core';
import type { ReviewHighlightState } from '../review/types.ts';

export type HighlightElement = { id: number; role: string; name: string };
export type HighlightPage = {
  url: string; elements: HighlightElement[];
  paint: (ids: number[]) => Promise<number[]>;
  state: () => Promise<ReviewHighlightState>;
  clear: () => Promise<void>;
};

// Runs only in the preload's isolated world. Keep DOM references there, never accept model selectors.
export function highlightSnapshotScript(token: string): string {
  return `(() => {
    window.__echoChangeClear?.();
    const token = ${JSON.stringify(token)}, url = location.href;
    const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return el.isConnected && r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.display !== 'none' && s.opacity !== '0' && !el.closest('[inert],[aria-hidden="true"]'); };
    const name = el => String(window.__echoTarget?.(el)?.name || '').slice(0, 160);
    const read = () => {
      const entries = [];
      for (const el of document.querySelectorAll('button,a,input,select,textarea,h1,h2,h3,label,p,[role],[data-testid]')) {
        if (entries.length >= 160) break;
        if (!visible(el) || el.matches('[type="password"],[autocomplete="one-time-code"]') || el.closest('[contenteditable],textarea,select,option') || el.querySelector('input,textarea,[contenteditable]')) continue;
        const n = name(el); if (!n) continue;
        entries.push({ el, name: n, role: window.__echoTarget?.(el)?.role || el.tagName.toLowerCase() });
      }
      return entries;
    };
    const entries = read(), elements = entries.map(({ role, name }, id) => ({ id, role, name }));
    // Watch controls, not changing paragraph text, input values, layout or our shadow overlay.
    const controls = entries => entries.filter(e => e.el.matches('button,a,input,[role],[data-testid]'));
    const same = (a, b) => a.length === b.length && a.every((e, i) => e.el === b[i].el && e.name === b[i].name && e.role === b[i].role);
    const initial = controls(entries);
    let previous = initial, changedAt = 0;
    let host, timer, located = [];
    const clear = wanted => { if (typeof wanted === 'string' && wanted !== token) return; clearInterval(timer); host?.remove(); located = []; window.__echoChangePaint = undefined; window.__echoChangeState = undefined; };
    window.__echoChangeClear = clear;
    const state = () => {
      const current = controls(read());
      if (!same(current, previous)) { previous = current; changedAt = performance.now(); }
      const changed = !same(current, initial);
      if (changed) { clearInterval(timer); host?.remove(); located = []; }
      return { located, changed, settled: performance.now() - changedAt >= 750 };
    };
    window.__echoChangeState = wanted => wanted === token && location.href === url ? state() : null;
    window.__echoChangePaint = (wanted, ids) => {
      if (wanted !== token || location.href !== url) return [];
      if (state().changed) return [];
      clearInterval(timer); host?.remove();
      host = document.createElement('div');
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;contain:strict';
      const shadow = host.attachShadow({ mode: 'closed' });
      document.documentElement.append(host);
      const selected = ids.map((id, index) => ({ id, index, entry: entries[id] })).filter(x => x.entry);
      const paint = () => {
        if (location.href !== url) { clear(); return []; }
        shadow.replaceChildren();
        const found = [];
        for (const { id, index, entry: { el, name: expected } } of selected) {
          if (!visible(el) || name(el) !== expected) continue;
          found.push(id);
          const r = el.getBoundingClientRect();
          if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
          const box = document.createElement('div');
          box.style.cssText = 'position:fixed;box-sizing:border-box;border:2px dashed #7c3aed;border-radius:5px;background:#7c3aed12;pointer-events:none';
          Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
          const badge = document.createElement('span'); badge.textContent = String(index + 1);
          badge.style.cssText = 'position:absolute;top:0;right:0;background:#6d28d9;color:white;padding:2px 5px;border-radius:3px;font:bold 11px system-ui;pointer-events:none';
          box.append(badge); shadow.append(box);
        }
        located = found; return found;
      };
      timer = setInterval(paint, 150);
      return paint();
    };
    addEventListener('pagehide', clear, { once: true });
    return { url, elements };
  })()`;
}

export async function readHighlightPage(wc: WebContents, current: () => boolean): Promise<HighlightPage> {
  const token = randomUUID();
  const execute = <T>(code: string): Promise<T> => wc.executeJavaScriptInIsolatedWorld(999, [{ code }]);
  const page = await execute<{ url: string; elements: HighlightElement[] }>(highlightSnapshotScript(token));
  const masked = JSON.parse(maskTotpText(JSON.stringify(page.elements))) as HighlightElement[];
  return {
    ...page, elements: masked.map(e => ({ ...e, name: redactDiagnosticText(e.name) })),
    paint: async (ids) => current() && !wc.isDestroyed() && wc.getURL() === page.url
      ? execute<number[]>(`window.__echoChangePaint?.(${JSON.stringify(token)}, ${JSON.stringify(ids)}) ?? []`) : [],
    state: async () => current() && !wc.isDestroyed()
      ? execute<ReviewHighlightState>(`window.__echoChangeState?.(${JSON.stringify(token)}) ?? { located: [], changed: false, settled: false }`)
      : { located: [], changed: false, settled: false },
    clear: async () => { if (!wc.isDestroyed()) await execute(`window.__echoChangeClear?.(${JSON.stringify(token)})`).catch(() => {}); },
  };
}
