// ページの操作（page.mjs・page-script.mjs）を手元のブラウザで確かめる。OS の部品の代わりを Playwright で置く。
//   node apps/mobile/build.mjs && node apps/mobile/verify-page.mjs [chromium|webkit]
// chromium は Android（本物の指）、webkit は iOS（ページの中から押す）の道を通す。アプリの中の確かめは test/native.mjs
import assert from 'node:assert/strict';
import { chromium, webkit, devices } from 'playwright';
import { openPage, BLOCK_LIST, normalize } from './dist/page.mjs';
import { serve } from './test/site.mjs';
import { steps } from './test/page-steps.mjs';

assert.equal(normalize('example.com/a'), 'https://example.com/a');
assert.equal(normalize('localhost:3000/a'), 'https://localhost:3000/a');
assert.equal(normalize('javascript:alert(1)'), null);
assert.equal(normalize('ひみつ の 場所'), null);
assert.ok(BLOCK_LIST.length > 100);
const only = process.argv[2];
for (const [engine, platform, device, port] of [[chromium, 'android', 'Pixel 7', 47131], [webkit, 'ios', 'iPhone 14', 47133]]) {
  if (only && engine.name() !== only) continue;
  const site = await serve(port);
  const browser = await engine.launch();
  const context = await browser.newContext({ ...devices[device], ...(platform === 'android' ? { permissions: ['clipboard-write'] } : {}) });
  const page = await context.newPage();
  let blocked, error, yes = false, dialogs = [];
  // OS の部品と同じ照合（EchoPage.swift・EchoPagePlugin.java）
  const stop = url => { const u = new URL(url); return BLOCK_LIST.some(b => (u.hostname === b.domain || u.hostname.endsWith('.' + b.domain)) && (!b.paths.length || b.paths.some(p => u.pathname.startsWith(p)))); };
  await context.route('**/*', r => r.request().isNavigationRequest() && stop(r.request().url()) ? (blocked = r.request().url(), r.abort('aborted')) : r.continue());
  page.on('dialog', d => { dialogs.push({ type: d.type(), text: d.message() }); return yes || d.type() === 'alert' ? d.accept() : d.dismiss(); });
  context.on('page', async p => { if (p !== page) { await p.waitForLoadState().catch(() => {}); const url = p.url(); await p.close(); await page.goto(url); } });
  const load = async ({ url }) => { await page.goto(url).catch(e => { if (!blocked) error = e.message; }); };
  const size = page.viewportSize();
  const native = {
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
  // リダイレクトの途中は route に出ないので、行き先を見て止める（この確かめだけの代わり）
  page.on('request', r => { if (r.redirectedFrom() && r.isNavigationRequest() && stop(r.url())) blocked = r.url(); });
  try {
    // PC の WebKit には指の仕組み（Touch）が無い。iOS では test/native.mjs が確かめる
    const got = (await steps(openPage(native, platform), site.url, undefined, platform)).filter(s => platform !== 'ios' || s[0] !== 'touch only');
    for (const s of got) if (!s[1]) console.log(engine.name(), '✗', ...s);
    assert.deepEqual(got.filter(s => !s[1]).map(s => s[0]), []);
    console.log(engine.name(), 'OK', got.length);
  } finally { await browser.close(); site.close(); }
}
