// 人の目に見えるかの確かめ（expectVisible の readable / framed、#1182）。先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';
import { contrastRatio } from '../dist/drivers/readable.js';

const html = `<!doctype html><html><head><style>
body { margin: 20px; background: #fff; font: 16px sans-serif }
.btn { padding: 6px 12px; border: 1px solid #888; background: #f3f3f3; color: #222; border-radius: 4px }
.bare { padding: 6px 12px; border: 0; background: none; color: #222 }
</style></head><body>
<p><button id="normal" class="btn">保存</button></p>
<p><button id="current" style="padding:6px 12px;border:1px solid;background:none;color:#222">現在色の枠</button></p>
<p><button id="white" style="border:0;background:none;color:#fff">-</button></p>
<p><button id="frameless" class="bare">削除</button></p>
<p><button id="light" class="btn" style="border-color:#ddd;background:#fff">取消</button></p>
<p><button id="filled" style="border:0;background:#1a73e8;color:#fff;padding:6px 12px">送信</button></p>
<p><span id="gray" style="color:#aaa">補足</span> <span id="strict" style="color:#777">注記</span></p>
<p><span id="faded" style="opacity:0">消えた</span> <span id="away" style="position:absolute;left:-9999px">外</span></p>
<p style="background:linear-gradient(#000,#111);padding:4px"><span id="ongrad" style="color:#fff">暗い帯</span></p>
<div style="position:relative;height:30px"><span id="covered">下の文字</span><div style="position:absolute;inset:0;background:#fff"></div></div>
<p><button id="icon" class="bare" aria-label="閉じる"><svg width="16" height="16"><rect width="16" height="16" fill="#222"/></svg></button>
<button id="ghost" class="bare" aria-label="空"><svg width="16" height="16"><rect width="16" height="16" fill="#fff"/></svg></button></p>
<p><button id="later" style="border:0;background:none;color:#fff">あとで</button></p>
<p><span id="shadowhost"></span> <button id="outlined" style="padding:6px 12px;border:0;background:none;color:#222;outline:2px solid #888">輪郭だけ</button></p>
<p><button id="outline1" style="padding:6px 12px;border:0;background:none;color:#222;outline:1px solid #000">細い輪郭</button> <span id="barehost"></span></p>
<script>document.getElementById('shadowhost').attachShadow({ mode: 'open' }).innerHTML = '<button style="border:0;background:none;color:#fff">影の中</button>';
const bare = document.getElementById('barehost'); bare.style.color = '#fff'; bare.attachShadow({ mode: 'open' }).append('直下の文字');
setTimeout(() => { document.getElementById('later').style.color = '#222'; }, 600);</script>
</body></html>`;

async function withPage(fn) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent(html);
    await fn(page);
  } finally {
    await browser.close();
  }
}

const run = (page, step, timeoutMs = 1500) => execWebStep(page, { describe: 'x', action: 'expectVisible', ...step }, timeoutMs, 0, () => {}, async () => {});

test('contrastRatio は WCAG の値（白と黒で 21、同じ色で 1）', () => {
  assert.equal(Math.round(contrastRatio([0, 0, 0], [255, 255, 255])), 21);
  assert.equal(contrastRatio([255, 255, 255], [255, 255, 255]), 1);
  assert.ok(Math.abs(contrastRatio([0x76, 0x76, 0x76], [255, 255, 255]) - 4.54) < 0.01);
});

test('普通のボタンは readable でも framed でも通る', async () => {
  await withPage(async (page) => {
    await run(page, { selector: '#normal', readable: true });
    await run(page, { selector: '#normal', framed: true });
    await run(page, { selector: '#light', framed: true });
    await run(page, { selector: '#filled', framed: true, minContrast: 4.5 });
    // 色を書かない枠線は文字色（currentColor）で描かれる。文字を消して撮っても枠は残る
    await run(page, { selector: '#current', framed: true });
  });
});

test('白地に白文字は、文字色・背景色・比を出して失敗（readable なしなら今まで通り通る）', async () => {
  await withPage(async (page) => {
    await run(page, { selector: '#white' });
    await assert.rejects(run(page, { selector: '#white', readable: true }, 500), (e) => {
      assert.match(e.message, /人の目に見えません/);
      assert.match(e.message, /「-」/);
      assert.match(e.message, /#ffffff/);
      assert.match(e.message, /1\.00/);
      return true;
    });
  });
});

test('枠線と背景の消えたボタンは framed で失敗（文字は読めるので readable は通る）', async () => {
  await withPage(async (page) => {
    await run(page, { selector: '#frameless', readable: true });
    await assert.rejects(run(page, { selector: '#frameless', framed: true }, 500), /枠も背景も周りと区別できません.*周り #ffffff/);
  });
});

test('コントラストの基準: 既定は 3、minContrast で厳しくできる', async () => {
  await withPage(async (page) => {
    // #aaa は白に約 2.3、#777 は約 4.48
    await assert.rejects(run(page, { selector: '#gray', readable: true }, 500), /「補足」.*3 以上が必要/);
    await run(page, { selector: '#strict', readable: true });
    await assert.rejects(run(page, { selector: '#strict', readable: true, minContrast: 4.5 }, 500), /4\.5 以上が必要/);
  });
});

test('透明・画面の外・上に被さって隠れた文字は失敗、グラデーションの上の白文字は通る', async () => {
  await withPage(async (page) => {
    await assert.rejects(run(page, { selector: '#faded', readable: true }, 500), /透明です/);
    await assert.rejects(run(page, { selector: '#away', readable: true }, 500), /画面の外/);
    await assert.rejects(run(page, { selector: '#covered', readable: true }, 500), /描かれていません/);
    await run(page, { selector: '#ongrad', readable: true });
  });
});

test('文字の無いボタンは、中に周りと見分けられるものがあるかを見る', async () => {
  await withPage(async (page) => {
    await run(page, { selector: '#icon', readable: true });
    await assert.rejects(run(page, { selector: '#ghost', readable: true }, 500), /見分けられるものが描かれていません/);
  });
});

test('あとで読めるようになるものは待つ。確かめたあと文字の色は元に戻っている', async () => {
  await withPage(async (page) => {
    await run(page, { selector: '#later', readable: true }, 4000);
    const after = await page.evaluate(() => ({ color: getComputedStyle(document.getElementById('normal')).color, sheets: document.adoptedStyleSheets.length }));
    assert.deepEqual(after, { color: 'rgb(34, 34, 34)', sheets: 0 });
  });
});

test('確かめている間に要素が消えても、文字を透明にする表はページに残らない', async () => {
  await withPage(async (page) => {
    // 撮る直前（表を足した直後）に要素を消す
    await page.evaluate(() => {
      const el = document.getElementById('white');
      const add = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets');
      Object.defineProperty(document, 'adoptedStyleSheets', {
        configurable: true,
        get() { return add.get.call(this); },
        set(v) { add.set.call(this, v); if (v.length) el.remove(); },
      });
    });
    await assert.rejects(run(page, { selector: '#white', readable: true }, 500));
    assert.equal(await page.evaluate(() => document.adoptedStyleSheets.length), 0);
  });
});

test('部品の中の影の木（shadowRoot）の読めない文字も落とし、outline だけの枠は区切られているとみなす', async () => {
  await withPage(async (page) => {
    await assert.rejects(run(page, { selector: '#shadowhost', readable: true }, 500), /「影の中」.*1\.00/);
    await run(page, { selector: '#outlined', framed: true });
    await run(page, { selector: '#outline1', framed: true });
    await assert.rejects(run(page, { selector: '#barehost', readable: true }, 500), /「直下の文字」.*1\.00/);
    assert.equal(await page.evaluate(() => document.getElementById('shadowhost').shadowRoot.adoptedStyleSheets.length), 0);
  });
});
