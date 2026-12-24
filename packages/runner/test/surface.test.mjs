// 面（キャンバス）の位置付きクリックとなぞる、内側の領域のスクロール、見た目の確認、無限スクロールの一覧の 2 ページ目の行を押す。
// 記録スクリプトが人の操作をこれらの手にし、そのまま再生できること。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { Step } from '@gnosis-echo/core';
import { execWebStep } from '../dist/drivers/web.js';
import { RECORDER_JS } from '../dist/record.js';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font-family:sans-serif} #pad{border:1px solid #333;display:block;margin:8px}
#terms{height:80px;overflow:auto;border:1px solid #999;width:300px} #feed{height:120px;overflow:auto;width:300px}
</style></head><body>
<canvas id="pad" width="300" height="150" aria-label="描くところ"></canvas>
<p id="dot"></p>
<div id="terms" aria-label="規約"><p style="height:400px">規約の本文</p></div>
<label><input type="checkbox" id="agree" disabled>同意する</label>
<ul id="feed" aria-label="一覧"></ul>
<p id="opened"></p>
<script>
const pad=document.getElementById('pad');const g=pad.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,300,150);g.lineWidth=4;
let down=false;
pad.addEventListener('pointerdown',e=>{down=true;g.beginPath();g.moveTo(e.offsetX,e.offsetY);});
pad.addEventListener('pointermove',e=>{if(!down)return;g.lineTo(e.offsetX,e.offsetY);g.stroke();});
pad.addEventListener('pointerup',()=>{down=false;});
pad.addEventListener('click',e=>{document.getElementById('dot').textContent=e.offsetX<150?'左':'右';});
const terms=document.getElementById('terms');
terms.addEventListener('scroll',()=>{if(terms.scrollTop+terms.clientHeight>=terms.scrollHeight-2)document.getElementById('agree').disabled=false;});
const feed=document.getElementById('feed');let n=0;
const more=()=>{for(let i=0;i<10;i++){n++;const li=document.createElement('li');const b=document.createElement('button');b.textContent='項目 '+n;b.onclick=()=>{document.getElementById('opened').textContent=b.textContent;};li.appendChild(b);feed.appendChild(li);}};
more();
feed.addEventListener('scroll',()=>{if(n<40&&feed.scrollTop+feed.clientHeight>=feed.scrollHeight-2)setTimeout(more,200);});
window.state=()=>({dot:document.getElementById('dot').textContent,agree:!document.getElementById('agree').disabled,opened:document.getElementById('opened').textContent});
</script></body></html>`;

const run = (page, step, filesDir, emit = () => undefined) => execWebStep(page, Step.parse(step), 4000, 0, emit, async () => undefined, filesDir);

async function withPage(fn, { record = false } = {}) {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 600 } });
    const recorded = [];
    if (record) {
      await ctx.exposeBinding('__echoRecord', (_s, raw) => recorded.push(raw));
      await ctx.addInitScript(RECORDER_JS);
      await ctx.addInitScript('window.__echoEnabled = true;');
    }
    await ctx.route('http://fixture.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    const page = await ctx.newPage();
    await page.goto('http://fixture.test/');
    await fn(page, recorded, ctx);
  } finally {
    await browser.close();
  }
}

test('再生: 操作の手は、一覧を送って 2 ページ目以降の行も押せる', async () => {
  await withPage(async (page) => {
    await run(page, { action: 'click', role: 'button', name: '項目 27', exact: true, describe: '「項目 27」を押す' });
    assert.equal((await page.evaluate(() => window.state())).opened, '項目 27');
  });
});

test('再生: 位置付きのクリック・なぞる・領域を端まで送る', async () => {
  await withPage(async (page) => {
    await run(page, { action: 'click', selector: '#pad', at: { x: 0.8, y: 0.5 }, describe: '描くところの右を押す' });
    assert.equal((await page.evaluate(() => window.state())).dot, '右');
    await run(page, { action: 'scroll', selector: '#terms', describe: '規約を最後まで送る' });
    assert.equal((await page.evaluate(() => window.state())).agree, true);
    const blank = await page.locator('#pad').screenshot({ scale: 'css' });
    await run(page, { action: 'draw', selector: '#pad', path: [{ x: 0.1, y: 0.2 }, { x: 0.9, y: 0.8 }], describe: '描くところの上をなぞる' });
    assert.notDeepEqual(await page.locator('#pad').screenshot({ scale: 'css' }), blank, '線が描かれる');
  });
});

test('再生: 見た目の確認は、基準が無ければ作って通り、同じなら通り、違えば落ちる', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-looks-'));
  const filesDir = path.join(root, 'files');
  const looks = { action: 'expectLooks', selector: '#pad', baseline: 'pad.png', describe: '描くところが基準と同じ見た目' };
  const draw = { action: 'draw', selector: '#pad', path: [{ x: 0.1, y: 0.2 }, { x: 0.9, y: 0.8 }], describe: 'なぞる' };
  await withPage(async (page) => {
    await run(page, draw);
    const logs = [];
    await run(page, looks, filesDir, (e) => logs.push(e));
    assert.ok(fs.existsSync(path.join(root, 'looks', 'pad.png')));
    assert.match(logs.map((l) => l.message).join('\n'), /基準.*保存/);
    await run(page, looks, filesDir);
  });
  await withPage(async (page) => {
    await run(page, draw);
    await run(page, looks, filesDir);
    await run(page, { ...draw, path: [{ x: 0.1, y: 0.8 }, { x: 0.9, y: 0.2 }] });
    await assert.rejects(run(page, looks, filesDir), /見た目が基準/);
  });
});

test('記録: 面のクリックは at 付き、押したまま動かすと draw、領域を端まで送ると scroll。そのまま再生できる', async () => {
  await withPage(
    async (page, recorded, ctx) => {
      const pad = await page.locator('#pad').boundingBox();
      await page.mouse.click(pad.x + pad.width * 0.25, pad.y + pad.height * 0.5);
      await page.mouse.move(pad.x + 30, pad.y + 30);
      await page.mouse.down();
      for (let i = 1; i <= 15; i++) await page.mouse.move(pad.x + 30 + i * 15, pad.y + 30 + i * 5);
      await page.mouse.up();
      await page.locator('#terms').evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(200);
      // ページ全体のスクロールは手にしない
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(200);
      assert.deepEqual(recorded.map((r) => r.action), ['click', 'draw', 'scroll'], JSON.stringify(recorded));
      const [click, draw, scroll] = recorded;
      assert.ok(Math.abs(click.at.x - 0.25) < 0.02 && Math.abs(click.at.y - 0.5) < 0.02, JSON.stringify(click.at));
      assert.ok(draw.path.length >= 2 && draw.path.length <= 41);
      assert.equal(scroll.to, 'end');
      for (const r of recorded) assert.equal(Step.safeParse(r).success, true, JSON.stringify(r));
      const want = await page.evaluate(() => window.state());
      const wantPad = await page.locator('#pad').screenshot({ scale: 'css' });

      // 再生したページの手も記録されるので、記録した列を写してから回す
      const steps = [...recorded];
      const page2 = await ctx.newPage();
      await page2.goto('http://fixture.test/');
      for (const r of steps) await run(page2, r);
      assert.deepEqual(await page2.evaluate(() => window.state()), want);
      const { compareLooks } = await import('@gnosis-echo/core');
      assert.equal(compareLooks(await page2.locator('#pad').screenshot({ scale: 'css' }), wantPad, 0.05).ok, true, '同じ線が描かれる');
    },
    { record: true },
  );
});
