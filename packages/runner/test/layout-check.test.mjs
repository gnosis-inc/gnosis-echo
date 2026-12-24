// 画面全体の崩れ（expectNoOverlap、#1435）。先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';
import { scanLayout } from '../dist/drivers/layout-check.js';

const page0 = (body) => `<!doctype html><html><head><style>body { margin: 20px; font: 16px sans-serif; color: #111 }</style></head><body>${body}</body></html>`;

let browser;
test.before(async () => {
  browser = await chromium.launch({ headless: true });
});
test.after(async () => {
  await browser?.close();
});

async function scan(body) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await page.setContent(page0(body));
    return (await scanLayout(page)).issues;
  } finally {
    await page.close();
  }
}

const run = (page, timeoutMs = 600, emit = () => {}) =>
  execWebStep(page, { action: 'expectNoOverlap', describe: '崩れがない' }, timeoutMs, 0, emit, async () => {}, '/tmp', async () => '');

test('覆われた矢印を、覆っている要素つきで見つける', async () => {
  const issues = await scan(`<div style="position:relative;width:80px;height:40px"><button aria-label="次へ">→</button><div id="cover" style="position:absolute;inset:0"></div></div>`);
  assert.deepEqual(issues, [{ kind: 'covered', target: { label: '次へ', selector: 'button' }, by: { label: '', selector: 'div#cover' } }]);
});

test('文字の重なりを、両方の文言と位置つきで見つける', async () => {
  const issues = await scan(`<div style="position:relative;height:50px"><span>振込金額</span><span style="position:absolute;left:8px;top:2px">利用可能額</span></div>`);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, 'overlap');
  assert.deepEqual([issues[0].a, issues[0].b].sort(), ['利用可能額', '振込金額'].sort());
});

test('正常な画面・装飾・意図した無効状態・モーダルの後ろ・隠れた文字は通る', async () => {
  const issues = await scan(`
    <p><button>保存</button> <a href="#x">一覧へ</a> <span>振込金額</span><span>利用可能額</span></p>
    <div style="position:relative"><span>金額</span><span aria-hidden="true" style="position:absolute;left:0;top:0">金額</span></div>
    <div style="position:relative;width:80px;height:40px"><button disabled>→</button><div style="position:absolute;inset:0"></div></div>
    <div style="position:relative;width:80px;height:40px"><button aria-disabled="true">次</button><div style="position:absolute;inset:0"></div></div>
    <div style="position:relative;width:200px;height:60px"><span>下の本文</span>
      <div role="menu" style="position:absolute;left:0;top:0;background:#fff;border:1px solid #888"><span>開いたメニュー</span></div></div>
    <label><input type="checkbox" style="position:absolute;opacity:0.01"> 同意する</label>
    <div style="height:20px;overflow:hidden"><span>見える行</span><br><span>切れて見えない行</span></div>
    <div style="position:relative;left:40px"><span>切れた行の場所の文字</span></div>
    <button><span role="button">中の役割</span></button>
    <a href="#y" style="position:relative;display:inline-block"><span>カード</span></a>
    <div inert><div style="position:relative;width:80px;height:40px"><button>奥</button><div style="position:absolute;inset:0"></div></div></div>
  `);
  assert.deepEqual(issues, []);
});

test('開いたモーダルの外の押せるものは見ない', async () => {
  const issues = await scan(`<button>後ろのボタン</button>
    <div style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>
    <div role="dialog" aria-modal="true" style="position:fixed;left:200px;top:100px;background:#fff;padding:20px"><button>閉じる</button></div>`);
  assert.deepEqual(issues, []);
});

test('手は時間切れまで見直し、理由に画面と場所を出す。後から直る崩れは通る', async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await page.setContent(page0(`<div style="position:relative;width:80px;height:40px"><button aria-label="次へ">→</button><div id="cover" style="position:absolute;inset:0"></div></div>`));
    await assert.rejects(run(page), /画面（.*）が崩れています（1 件）: 「次へ」（button） の真ん中が div#cover に覆われていて押せません/);
    await page.setContent(page0(`<div style="position:relative;width:80px;height:40px"><button aria-label="次へ">→</button><div id="cover" style="position:absolute;inset:0"></div></div>
      <script>setTimeout(() => document.getElementById('cover').remove(), 300)</script>`));
    await run(page, 3000);
  } finally {
    await page.close();
  }
});

test('上限を超えて見なかったものは、通っても記録に残す', async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await page.setContent(page0(Array.from({ length: 5200 }, (_, i) => `<span>語${i} </span>`).join('')));
    const logs = [];
    await run(page, 3000, (e) => e.type === 'log' && logs.push(e.message));
    assert.equal(logs.length, 1);
    assert.match(logs[0], /文字の塊 \d+ 個は崩れを確かめていません/);
  } finally {
    await page.close();
  }
});
