// ページを開く OS の部品（EchoPage）の代わりを Playwright で置く。手元のブラウザで page.mjs・check.mjs を確かめるときに使う
import { BLOCK_LIST } from '../dist/page.mjs';

export async function nativePage(context, page) {
  let blocked, error, yes = false, dialogs = [];
  // OS の部品と同じ照合（EchoPage.swift・EchoPagePlugin.java）
  const stop = url => { const u = new URL(url); return BLOCK_LIST.some(b => (u.hostname === b.domain || u.hostname.endsWith('.' + b.domain)) && (!b.paths.length || b.paths.some(p => u.pathname.startsWith(p)))); };
  await context.route('**/*', r => r.request().isNavigationRequest() && stop(r.request().url()) ? (blocked = r.request().url(), r.abort('aborted')) : r.continue());
  page.on('dialog', d => { dialogs.push({ type: d.type(), text: d.message() }); return yes || d.type() === 'alert' ? d.accept() : d.dismiss(); });
  context.on('page', async p => { if (p !== page) { await p.waitForLoadState().catch(() => {}); const url = p.url(); await p.close(); await page.goto(url); } });
  const load = async ({ url }) => { await page.goto(url).catch(e => { if (!blocked) error = e.message; }); };
  const size = page.viewportSize();
  // リダイレクトの途中は route に出ないので、行き先を見て止める（この確かめだけの代わり）
  page.on('request', r => { if (r.redirectedFrom() && r.isNavigationRequest() && stop(r.url())) blocked = r.url(); });
  return {
    open: load, load,
    eval: async ({ script }) => ({ value: await page.evaluate(script) }),
    state: async ({ take } = {}) => { const s = { url: page.url(), title: await page.title().catch(() => ''), loading: false, blocked, error, dialogs }; if (take) { blocked = error = undefined; dialogs = []; } return s; },
    tap: ({ x, y }) => page.touchscreen.tap(x * size.width, y * size.width),
    enter: () => page.keyboard.press('Enter'),
    back: async () => ({ moved: !!await page.goBack() }),
    shot: async () => ({ data: (await page.screenshot({ type: 'jpeg', quality: 70 })).toString('base64'), ...size }),
    answer: async a => { yes = a.yes; },
    close: () => page.close(),
  };
}
