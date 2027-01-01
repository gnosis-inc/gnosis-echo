// ページの操作（page.mjs・page-script.mjs）を手元のブラウザで確かめる。OS の部品の代わりは test/browser-page.mjs。
//   node apps/mobile/build.mjs && node apps/mobile/verify-page.mjs [chromium|webkit]
// chromium は Android（本物の指）、webkit は iOS（ページの中から押す）の道を通す。アプリの中の確かめは test/native.mjs
import assert from 'node:assert/strict';
import { chromium, webkit, devices } from 'playwright';
import { openPage, BLOCK_LIST, normalize } from './dist/page.mjs';
import { nativePage } from './test/browser-page.mjs';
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
  const native = await nativePage(context, page);
  try {
    // PC の WebKit には指の仕組み（Touch）が無い。iOS では test/native.mjs が確かめる
    const got = (await steps(openPage(native, platform), site.url, undefined, platform)).filter(s => platform !== 'ios' || s[0] !== 'touch only');
    for (const s of got) if (!s[1]) console.log(engine.name(), '✗', ...s);
    assert.deepEqual(got.filter(s => !s[1]).map(s => s[0]), []);
    console.log(engine.name(), 'OK', got.length);
  } finally { await browser.close(); site.close(); }
}
