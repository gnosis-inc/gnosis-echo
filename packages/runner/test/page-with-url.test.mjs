// 手の page（URL に含む文字）でアプリの中のページを選ぶ pageWithUrl の確認（#999）。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。ブラウザは使わない（context.pages() だけを見る）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageWithUrl } from '../dist/drivers/tabs.js';

const page = (url, closed = false) => ({ url: () => url, isClosed: () => closed });
const context = (pages) => ({ pages: () => pages });

test('URL に含むページのうち、最後に開いたものを返す', async () => {
  const main = page('file:///app/index.html');
  const a = page('http://127.0.0.1:5000/a');
  const b = page('http://127.0.0.1:5000/b');
  assert.equal(await pageWithUrl(context([main, a, b]), '127.0.0.1', 0), b);
  assert.equal(await pageWithUrl(context([main, a, b]), '/a', 0), a);
});

test('閉じたページは選ばない', async () => {
  const open = page('http://127.0.0.1:5000/x');
  assert.equal(await pageWithUrl(context([open, page('http://127.0.0.1:5000/y', true)]), '127.0.0.1', 0), open);
});

test('日本語は % の形でも、戻した形で書いても当たる', async () => {
  const p = page('data:text/html;charset=utf-8,<h1>%E8%A9%A6%E9%A8%93</h1>');
  assert.equal(await pageWithUrl(context([p]), '試験', 0), p);
});

test('出るまで待ち、待ち上限を過ぎたら null', async () => {
  const pages = [page('file:///app/index.html')];
  setTimeout(() => pages.push(page('http://127.0.0.1:5000/late')), 50);
  assert.equal((await pageWithUrl(context(pages), 'late', 2000, { intervalMs: 10 }))?.url(), 'http://127.0.0.1:5000/late');
  assert.equal(await pageWithUrl(context(pages), 'never', 30, { intervalMs: 10 }), null);
});

test('中止されたら待ち上限を待たずに null', async () => {
  let cancelled = false;
  setTimeout(() => (cancelled = true), 20);
  const began = Date.now();
  assert.equal(await pageWithUrl(context([page('file:///app/index.html')]), 'never', 10_000, { intervalMs: 5, isCancelled: () => cancelled }), null);
  assert.ok(Date.now() - began < 2000);
});
