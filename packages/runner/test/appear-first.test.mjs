// expectHidden の appearFirst（出てから消えるのを待つ）の確認（#504）。
// 送った直後でまだ「停止」が出ていないと、appearFirst 無しの expectHidden はすぐ通ってしまう。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';
import { stepCeilingMs } from '../dist/drivers/guard.js';

// 「送信」を押すと show ms 後に「停止」が出て、hide ms 後に消えて回答が出るページ（hide < 0 なら消えない、show < 0 なら出ない）
const chatPage = (show, hide) => `<!doctype html><html><body>
<button id="send">送信</button><div id="out"></div>
<script>
  send.onclick = () => {
    if (${show} >= 0) setTimeout(() => { const b = document.createElement('button'); b.id = 'stop'; b.textContent = '停止'; document.body.append(b); }, ${show});
    if (${hide} >= 0) setTimeout(() => { document.getElementById('stop')?.remove(); out.textContent = '回答'; }, ${hide});
  };
</script></body></html>`;

async function withPage(show, hide, fn) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(chatPage(show, hide));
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
const stop = { action: 'expectHidden', role: 'button', name: '停止', exact: true };

test('appearFirst: 送った直後でまだ出ていない「停止」も、出てから消えるのを待つ', async () => {
  await withPage(800, 2500, async (page) => {
    await run(page, { action: 'click', role: 'button', name: '送信' });
    const start = Date.now();
    await run(page, { ...stop, appearFirst: true });
    assert.ok(Date.now() - start >= 2000, '消えるまで待っていない');
    await run(page, { action: 'expectVisible', text: '回答' }, 1000);
  });
});

test('appearFirst 無しなら今まで通り、まだ出ていないものは「無い」として通る', async () => {
  await withPage(800, 2500, async (page) => {
    await run(page, { action: 'click', role: 'button', name: '送信' });
    const start = Date.now();
    await run(page, stop);
    assert.ok(Date.now() - start < 800);
  });
});

test('appearFirst: 一度も出てこなければ、そう言って失敗する', async () => {
  await withPage(-1, -1, async (page) => {
    await run(page, { action: 'click', role: 'button', name: '送信' });
    await assert.rejects(run(page, { ...stop, appearFirst: true }, 1500), /2 秒待っても一度も出てきませんでした/);
  });
});

test('appearFirst: 指定の誤り（不正なセレクタ）は「出てこなかった」と言い換えず、元の理由で落ちる', async () => {
  await withPage(-1, -1, async (page) => {
    const start = Date.now();
    await assert.rejects(run(page, { action: 'expectHidden', selector: 'button[', appearFirst: true }, 3000), (e) => !/出てきませんでした/.test(e.message));
    assert.ok(Date.now() - start < 2000, '時間切れまで待っている');
  });
});

test('appearFirst: 出たが消えなければ、別の文言で失敗する', async () => {
  await withPage(300, -1, async (page) => {
    await run(page, { action: 'click', role: 'button', name: '送信' });
    await assert.rejects(run(page, { ...stop, appearFirst: true }, 1500), /出ましたが、2 秒待っても消えませんでした/);
  });
});

test('appearFirst: 出る・消えるは 1 つの締め切りを分け合い、手の上限（固まった扱い）を越えない', async () => {
  // 出るまでに上限の大半を使い、その後も消えない → 締め切りは timeoutMs 1 回分で切れる
  // （2 回使うと 1500 + 2000 = 3500ms 前後、1 回なら 2000ms 前後）
  await withPage(1500, -1, async (page) => {
    await run(page, { action: 'click', role: 'button', name: '送信' });
    const start = Date.now();
    await assert.rejects(run(page, { ...stop, appearFirst: true }, 2000), /消えませんでした/);
    const took = Date.now() - start;
    assert.ok(took < 3000, `締め切りを 2 回使っている（${took}ms）`);
    assert.ok(took < stepCeilingMs('expectHidden', 2000));
  });
});
