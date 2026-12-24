// 下まで送ると続きを読み込む一覧（無限スクロール）での確かめる手の確認。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';

// 1 回 20 件ずつ、下端の目印が見えたら 300ms 遅れて続きを足す一覧（全 total 件）。名前は「行 0」〜
const listPage = (total) => `<!doctype html><html><body style="margin:0">
<button id="dlg">ダイアログ</button>
<div id="list" style="height:300px;overflow-y:auto">
  <ul id="items" style="margin:0"></ul><div id="sentinel" style="height:1px"></div>
</div>
<script>
  let n = 0, loading = false;
  const add = () => { for (let i = 0; i < 20 && n < ${total}; i++, n++) { const li = document.createElement('li'); li.style.height = '30px'; li.textContent = '行 ' + n; items.append(li); } };
  add();
  new IntersectionObserver((es) => {
    if (!es[0].isIntersecting || loading || n >= ${total}) return;
    loading = true; setTimeout(() => { add(); loading = false; }, 300);
  }, { root: list }).observe(sentinel);
  dlg.onclick = () => setTimeout(() => dlg.remove(), 300);
</script></body></html>`;

async function withPage(total, fn) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(listPage(total));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await fn(page);
  } finally {
    await browser.close();
    server.close();
  }
}

const run = (page, step, timeoutMs = 8000) => execWebStep(page, { describe: 'x', ...step }, timeoutMs, 0, () => {}, async () => {});

test('2 ページ目以降の行も、一覧を送って見つける（expectVisible・expectText）', async () => {
  await withPage(100, async (page) => {
    await run(page, { action: 'expectVisible', text: '行 75', exact: true });
    await run(page, { action: 'expectText', selector: '#items', contains: '行 99' });
  });
});

test('「無い」は終わりまで読んでから言う。読み進めて出てきたら失敗', async () => {
  await withPage(60, async (page) => {
    await run(page, { action: 'expectHidden', text: '行 999', exact: true });
    // 送った位置は元に戻す
    assert.equal(await page.locator('#list').evaluate((el) => el.scrollTop), 0);
  });
  await withPage(60, async (page) => {
    await assert.rejects(run(page, { action: 'expectHidden', text: '行 45', exact: true }), /下まで読み込むと「行 45」が出てきました/);
  });
});

test('上限までに読み終わらない一覧では「無い」と言い切らない', async () => {
  await withPage(100000, async (page) => {
    await assert.rejects(run(page, { action: 'expectHidden', text: '行 -1', exact: true }, 3000), /終わりまで読み込めず/);
  });
});

test('始めに見えていたものが消えるのを待つ確認では、一覧を読まない', async () => {
  await withPage(100000, async (page) => {
    await page.locator('#dlg').click();
    const t0 = Date.now();
    await run(page, { action: 'expectHidden', selector: '#dlg' }, 3000);
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(await page.locator('#list').evaluate((el) => el.scrollTop), 0);
  });
});

test('見つからなければ上限で失敗する', async () => {
  await withPage(40, async (page) => {
    await assert.rejects(run(page, { action: 'expectVisible', text: '行 999', exact: true }, 3000), /見えませんでした/);
    await assert.rejects(run(page, { action: 'expectText', selector: '#items', contains: '行 999' }, 3000), /見つかりませんでした/);
  });
});
