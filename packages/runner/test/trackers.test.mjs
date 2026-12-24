// echo のアクセスは計測・広告の送信を落とし、echo からだと名乗る（UA・画面の移動のヘッダー・window.__gnosisEcho）。
// GA4 の送信を自前のドメインで受ける形（/g/collect?tid=G-…）とプロジェクトで足した送り先を、手元のサーバーで受けて確かめる。
// 先に `npm run build` で core と runner の dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';

// import() に渡すのは URL（Windows の絶対パス D:\… は ESM が受け付けない）
const { newEchoContext } = await import(new URL('../dist/echo-context.js', import.meta.url).href);

function service() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, ua: req.headers['user-agent'] ?? '', echo: req.headers['x-gnosis-echo'] });
    if (req.url === '/tag.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end('window.tagLoaded = true;');
      return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><script src="/tag.js"></script><script>
window.sent = Promise.all([
  fetch('/g/collect?v=2&tid=G-TEST&en=page_view', { method: 'POST' }).then(() => 'sent', () => 'blocked'),
  fetch('/track/event').then(() => 'sent', () => 'blocked'),
  fetch('/api/data').then(() => 'sent', () => 'blocked'),
]);
</script><h1>top</h1>`);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}` })));
}

async function visit(trackers) {
  const svc = await service();
  const browser = await chromium.launch({ headless: true });
  try {
    const host = new URL(svc.base).host;
    const context = await newEchoContext(browser, { baseURL: svc.base }, { trackers: trackers && { ...trackers, hosts: [`${host}/track`] } });
    const page = await context.newPage();
    await page.goto('/');
    const sent = await page.evaluate('window.sent');
    const flags = await page.evaluate('[window.__gnosisEcho === true, window.tagLoaded === true, navigator.userAgent]');
    return { sent, flags, seen: svc.seen };
  } finally {
    await browser.close();
    svc.server.close();
  }
}

test('既定: 計測の送信と足した送り先は落とし、タグの本体と普通の API は通す。UA・ヘッダー・ページの変数で名乗る', async () => {
  const { sent, flags, seen } = await visit({ mode: 'block' });
  assert.deepEqual(sent, ['blocked', 'blocked', 'sent']);
  assert.equal(flags[0], true);
  assert.equal(flags[1], true);
  assert.match(flags[2], / gnosis-echo\/\S+$/);
  assert.ok(!seen.some((r) => r.url.startsWith('/g/collect') || r.url.startsWith('/track')));
  const top = seen.find((r) => r.url === '/');
  assert.equal(top.echo, '1');
  assert.match(top.ua, /gnosis-echo\//);
  // 画面の移動でない要求にはヘッダーを付けない（CORS の事前確認を増やさない）
  assert.equal(seen.find((r) => r.url === '/api/data').echo, undefined);
});

test('プロジェクトに mode が無ければユーザー設定（GNOSIS_ECHO_TRACKERS）に従う', async () => {
  process.env.GNOSIS_ECHO_TRACKERS = 'send';
  try {
    assert.deepEqual((await visit({})).sent, ['sent', 'sent', 'sent']);
    // プロジェクトの mode が勝つ
    assert.deepEqual((await visit({ mode: 'block' })).sent, ['blocked', 'blocked', 'sent']);
  } finally {
    delete process.env.GNOSIS_ECHO_TRACKERS;
  }
  assert.deepEqual((await visit({})).sent, ['blocked', 'blocked', 'sent']);
});

test('send: 本物と同じに送る（名乗りは付ける）', async () => {
  const { sent, flags } = await visit({ mode: 'send' });
  assert.deepEqual(sent, ['sent', 'sent', 'sent']);
  assert.equal(flags[0], true);
});

test('mark: 送るが、GA4 の送信には内部トラフィックの印 tt=internal を足す（ほかの送信は触らない）', async () => {
  const { sent, seen } = await visit({ mode: 'mark' });
  assert.deepEqual(sent, ['sent', 'sent', 'sent']);
  assert.equal(seen.find((r) => r.url.startsWith('/g/collect')).url, '/g/collect?v=2&tid=G-TEST&en=page_view&tt=internal');
  assert.equal(seen.find((r) => r.url.startsWith('/track')).url, '/track/event');
  // ユーザー設定から来ても同じ
  process.env.GNOSIS_ECHO_TRACKERS = 'mark';
  try {
    assert.ok((await visit({})).seen.some((r) => r.url.endsWith('&tt=internal')));
  } finally {
    delete process.env.GNOSIS_ECHO_TRACKERS;
  }
});
