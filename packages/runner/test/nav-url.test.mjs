// 再読み込み・戻る・進む（reload / goBack / goForward）と、expectUrl の take（URL から値を取る）。#1181
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium と手元の HTTP サーバーを使う。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';
import { Step, fillValues } from '@gnosis-echo/core';

// /list?q=… は絞り込みを URL に持つ一覧、/items/new は保存すると /items/<id> へ移る（URL だけ変わる SPA の作り）、
// /form は入れた値を localStorage に保存する。/slow は応答を遅らせて、待ってから次へ進むことを見る
const PAGES = {
  '/list': `<h1>一覧</h1><a id="open" href="/detail">詳細</a>`,
  '/detail': `<h1>詳細</h1>`,
  '/items/new': `<h1>新規</h1><button id="save" onclick="setTimeout(()=>history.pushState(null,'','/items/42?tab=main&amp;code=a%20b'),300)">保存</button>`,
  '/form': `<input id="v"><button id="save" onclick="localStorage.setItem('v',document.getElementById('v').value)">保存</button>
<p id="mem">未</p><script>document.getElementById('v').value=localStorage.getItem('v')??'';</script>`,
};
let server;
let base;
before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = () => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><meta charset="utf-8">${PAGES[url.pathname] ?? (url.pathname.startsWith('/items/') ? `<h1>案件 ${url.pathname.slice(7)}</h1>` : '<h1>?</h1>')}`);
    };
    if (url.searchParams.has('slow')) setTimeout(send, 600);
    else send();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function withPage(fn) {
  const b = await chromium.launch();
  try {
    await fn(await b.newPage());
  } finally {
    await b.close();
  }
}
const run = (p, raw, values = {}, took = {}) => {
  const step = Step.parse(raw);
  const bound = { ...step };
  for (const [k, v] of Object.entries(bound)) if (typeof v === 'string' && k !== 'action') bound[k] = fillValues(v, values);
  return execWebStep(p, bound, 3000, 0, () => undefined, undefined, undefined, undefined, undefined, { onTook: (n, v) => (took[n] = v) }).then(() => took);
};

test('reload: 保存した値は再読み込みの後も残り、保存していない画面の状態は消える', async () => {
  await withPage(async (p) => {
    await run(p, { action: 'goto', describe: 'd', path: `${base}/form` });
    await run(p, { action: 'fill', describe: 'd', selector: '#v', value: '残る値' });
    await run(p, { action: 'click', describe: 'd', selector: '#save' });
    await p.evaluate(() => (document.getElementById('mem').textContent = '書き換えた'));
    await run(p, { action: 'reload', describe: '再読み込みする' });
    await run(p, { action: 'expectValue', describe: 'd', selector: '#v', value: '残る値' });
    await run(p, { action: 'expectText', describe: 'd', selector: '#mem', contains: '未' });
  });
});

test('goBack / goForward: 履歴を戻って進む。読み込みが終わるまで待つ', async () => {
  await withPage(async (p) => {
    await run(p, { action: 'goto', describe: 'd', path: `${base}/list?q=abc` });
    await run(p, { action: 'goto', describe: 'd', path: `${base}/detail?slow=1` });
    await run(p, { action: 'goBack', describe: '一覧へ戻る' });
    // 戻った先の URL に絞り込みが残っている
    assert.equal(p.url(), `${base}/list?q=abc`);
    await run(p, { action: 'expectUrl', describe: 'd', contains: 'q=abc' });
    await run(p, { action: 'goForward', describe: '詳細へ進む' });
    // 遅い応答でも、手が終わった時点で着いている（goto と同じ待ち方）
    assert.equal(await p.textContent('h1'), '詳細');
  });
});

test('goBack: 戻る先が無くても失敗にしない', async () => {
  await withPage(async (p) => {
    await run(p, { action: 'goto', describe: 'd', path: `${base}/list` });
    await run(p, { action: 'goBack', describe: 'd' });
    await run(p, { action: 'goBack', describe: 'd' });
    await run(p, { action: 'goForward', describe: 'd' });
  });
});

test('expectUrl take: 保存で URL が変わるのを待って id を取り、別の画面から goto で戻る', async () => {
  await withPage(async (p) => {
    await run(p, { action: 'goto', describe: 'd', path: `${base}/items/new` });
    await run(p, { action: 'click', describe: 'd', selector: '#save' });
    const took = await run(p, { action: 'expectUrl', describe: 'id を取る', take: { name: 'itemId', pattern: '/items/(\\d+)' } });
    assert.equal(took.itemId, '42');
    // クエリの値はデコードして取る。contains と一緒にも書ける
    await run(p, { action: 'expectUrl', describe: 'd', contains: '/items/', take: { name: 'tab', query: 'tab' } }, {}, took);
    await run(p, { action: 'expectUrl', describe: 'd', take: { name: 'code', query: 'code' } }, {}, took);
    assert.equal(took.tab, 'main');
    assert.equal(took.code, 'a b');
    await run(p, { action: 'goto', describe: 'd', path: `${base}/list` });
    await run(p, { action: 'goto', describe: '作った案件に戻る', path: `${base}/items/{{itemId}}` }, took);
    await run(p, { action: 'expectText', describe: 'd', selector: 'h1', contains: '案件 42' });
  });
});

test('expectUrl take: 取り出せなければ理由つきで失敗する', async () => {
  await withPage(async (p) => {
    await run(p, { action: 'goto', describe: 'd', path: `${base}/list` });
    await assert.rejects(run(p, { action: 'expectUrl', describe: 'd', timeoutMs: 500, take: { name: 'itemId', query: 'id' } }), /URL から値「itemId」を取り出せません（query: id/);
    await assert.rejects(run(p, { action: 'expectUrl', describe: 'd', timeoutMs: 500, contains: '/nope', take: { name: 'x', pattern: 'list' } }), /URL に "\/nope" が含まれていません/);
  });
});

test('schema: expectUrl は contains か take が要り、take は pattern か query のどちらか 1 つ', () => {
  assert.equal(Step.safeParse({ action: 'expectUrl', describe: 'd' }).success, false);
  assert.equal(Step.safeParse({ action: 'expectUrl', describe: 'd', take: { name: 'x' } }).success, false);
  assert.equal(Step.safeParse({ action: 'expectUrl', describe: 'd', take: { name: 'x', pattern: 'a', query: 'b' } }).success, false);
  assert.equal(Step.safeParse({ action: 'expectUrl', describe: 'd', take: { name: 'x', query: 'id' } }).success, true);
  assert.equal(Step.safeParse({ action: 'reload', describe: 'd' }).success, true);
  assert.equal(Step.safeParse({ action: 'goBack', describe: 'd' }).success, true);
  assert.equal(Step.safeParse({ action: 'goForward', describe: 'd' }).success, true);
});
