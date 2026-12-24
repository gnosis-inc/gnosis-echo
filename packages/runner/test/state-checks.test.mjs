// 押せる・押せない・値・属性・件数の確認（#1071）。先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';

const html = `<!doctype html><html><body>
<button id="on">保存</button><button id="off" disabled>削除</button><button id="aria" aria-disabled="true">送信</button>
<button id="later" disabled>あとで</button>
<input id="name" aria-label="名前" value="山田"><input id="pw2" type="PassWord" value="UPPER-secret"><input id="pw" type="password" aria-label="合言葉" value="s3cret-xyz">
<select id="sel" aria-label="区分"><option value="a">個人</option><option value="b" selected>法人</option></select>
<button aria-pressed="true" id="pin">ピン</button>
<ul><li>りんご</li><li>みかん</li><li>ぶどう</li></ul>
<script>setTimeout(() => { document.getElementById('later').disabled = false; document.querySelector('ul').append(document.createElement('li')); }, 600);</script>
</body></html>`;

async function withPage(fn) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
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

const run = (page, step, timeoutMs = 1500) => execWebStep(page, { describe: 'x', ...step }, timeoutMs, 0, () => {}, async () => {});

test('expectEnabled / expectDisabled（disabled・aria-disabled・あとで押せるようになる）', async () => {
  await withPage(async (page) => {
    await run(page, { action: 'expectEnabled', role: 'button', name: '保存' });
    await run(page, { action: 'expectDisabled', role: 'button', name: '削除' });
    await run(page, { action: 'expectDisabled', role: 'button', name: '送信' });
    await run(page, { action: 'expectEnabled', role: 'button', name: 'あとで' }, 4000);
    await assert.rejects(run(page, { action: 'expectEnabled', role: 'button', name: '削除' }), /押せない状態/);
    await assert.rejects(run(page, { action: 'expectDisabled', role: 'button', name: '保存' }, 500), /押せる状態/);
  });
});

test('expectValue（入力欄・select は表示名も value も・含む）', async () => {
  await withPage(async (page) => {
    await run(page, { action: 'expectValue', role: 'textbox', name: '名前', value: '山田' });
    await run(page, { action: 'expectValue', role: 'textbox', name: '名前', contains: '山' });
    await run(page, { action: 'expectValue', role: 'combobox', name: '区分', value: '法人' });
    await run(page, { action: 'expectValue', role: 'combobox', name: '区分', value: 'b' });
    await assert.rejects(run(page, { action: 'expectValue', role: 'textbox', name: '名前', value: '佐藤' }, 500), /山田/);
    await assert.rejects(run(page, { action: 'expectValue', selector: 'ul', value: 'x' }, 500), /値を持つ要素/);
  });
});

test('expectAttribute（値の一致・あるだけ）', async () => {
  await withPage(async (page) => {
    await run(page, { action: 'expectAttribute', role: 'button', name: 'ピン', attribute: 'aria-pressed', value: 'true' });
    await run(page, { action: 'expectAttribute', role: 'button', name: 'ピン', attribute: 'aria-pressed' });
    await assert.rejects(run(page, { action: 'expectAttribute', role: 'button', name: 'ピン', attribute: 'aria-pressed', value: 'false' }, 500), /「true」/);
    await assert.rejects(run(page, { action: 'expectAttribute', role: 'button', name: 'ピン', attribute: 'data-x' }, 500), /属性がありません/);
  });
});

test('expectCount（ちょうど・以上・以下・0 件・あとで増える）', async () => {
  await withPage(async (page) => {
    await run(page, { action: 'expectCount', role: 'listitem', count: 3 });
    await run(page, { action: 'expectCount', role: 'listitem', min: 2, max: 3 });
    await run(page, { action: 'expectCount', text: '存在しない', count: 0 });
    await run(page, { action: 'expectCount', role: 'listitem', count: 4 }, 4000);
    await assert.rejects(run(page, { action: 'expectCount', role: 'listitem', min: 10 }, 500), /10 件以上.*4 件/);
  });
});

test('パスワード欄の実値は失敗の理由に出さない', async () => {
  await withPage(async (page) => {
    await assert.rejects(run(page, { action: 'expectValue', selector: '#pw', value: 'x' }, 500), (e) => !/s3cret/.test(e.message) && /伏せています/.test(e.message));
    await assert.rejects(run(page, { action: 'expectAttribute', selector: '#pw', attribute: 'value', value: 'x' }, 500), (e) => !/s3cret/.test(e.message));
    await assert.rejects(run(page, { action: 'expectAttribute', selector: '#pw2', attribute: 'value', value: 'x' }, 500), (e) => !/UPPER-secret/.test(e.message));
    await run(page, { action: 'expectValue', selector: '#pw', value: 's3cret-xyz' });
  });
});
