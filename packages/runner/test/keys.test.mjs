// キー操作の記録。人が押したキーのうち、ページが使ったもの（候補の ↓・「/」で検索・⌘K・Escape）だけを press にし、
// 入力欄の中のカーソル移動・Tab で次へ・ページのスクロールは手にしないこと。記録した手をそのまま再生できること。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { Step } from '@gnosis-echo/core';
import { execWebStep } from '../dist/drivers/web.js';
import { RECORDER_JS } from '../dist/record.js';

const run = (page, step) => execWebStep(page, step, 3000, 0, () => undefined, async () => undefined);

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>body{height:3000px}.on{background:#cdf}</style></head><body>
<label>名前 <input id="name"></label>
<label>市 <input id="city" role="combobox" aria-expanded="false"></label>
<ul id="opts" role="listbox"><li role="option">札幌</li><li role="option">仙台</li><li role="option">福岡</li></ul>
<p id="picked"></p>
<label>検索 <input id="q"></label>
<div id="dlg" role="dialog" aria-label="コマンド" hidden>コマンドパレット</div>
<script>
const opts=[...document.querySelectorAll('[role=option]')];let at=-1;
const city=document.getElementById('city');
city.addEventListener('keydown',e=>{
  if(e.key==='ArrowDown'){e.preventDefault();at=Math.min(at+1,opts.length-1);opts.forEach((o,i)=>o.classList.toggle('on',i===at));}
  if(e.key==='Enter'&&at>=0){e.preventDefault();city.value=opts[at].textContent;document.getElementById('picked').textContent='選んだ: '+city.value;}
});
document.addEventListener('keydown',e=>{
  const typing=/INPUT|TEXTAREA/.test(document.activeElement.tagName);
  if(e.key==='/'&&!typing){e.preventDefault();document.getElementById('q').focus();}
  if(e.key==='k'&&(e.metaKey||e.ctrlKey)){e.preventDefault();document.getElementById('dlg').hidden=false;}
  if(e.key==='Escape'){document.getElementById('dlg').hidden=true;}
});
window.state=()=>({picked:document.getElementById('picked').textContent,dlg:!document.getElementById('dlg').hidden,focus:document.activeElement.id});
</script></body></html>`;

async function withRecorder(fn) {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    const recorded = [];
    await ctx.exposeBinding('__echoRecord', (_s, raw) => recorded.push(raw));
    await ctx.addInitScript(RECORDER_JS);
    await ctx.addInitScript('window.__echoEnabled = true;');
    await ctx.route('http://fixture.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    const page = await ctx.newPage();
    await page.goto('http://fixture.test/');
    await fn(page, recorded, ctx);
  } finally {
    await browser.close();
  }
}

const settle = (page) => page.waitForTimeout(150);

test('記録: 入力欄の中の文字・矢印・Tab・全選択と、ページのスクロールは手にしない', async () => {
  await withRecorder(async (page, recorded) => {
    await page.click('#name');
    await page.keyboard.type('山田');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Tab');
    await page.click('body', { position: { x: 600, y: 600 } });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('PageDown');
    await settle(page);
    assert.deepEqual(
      recorded.filter((r) => r.action !== 'click').map((r) => [r.action, r.value ?? r.key]),
      [['fill', '山田']],
      JSON.stringify(recorded),
    );
  });
});

test('記録: ページが使ったキー（候補の ↓ と Enter・「/」・⌘K・Escape）を press にし、そのまま再生できる', async () => {
  await withRecorder(async (page, recorded, ctx) => {
    await page.click('#city');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.click('body', { position: { x: 600, y: 600 } });
    await page.keyboard.press('/');
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.press('Escape');
    await settle(page);
    const keys = recorded.filter((r) => r.action === 'press');
    assert.deepEqual(
      keys.map((r) => [r.key, r.role ?? null, r.name ?? null]),
      [
        ['ArrowDown', 'combobox', '市'],
        ['ArrowDown', 'combobox', '市'],
        ['Enter', 'combobox', '市'],
        ['/', null, null],
        ['ControlOrMeta+k', 'textbox', '検索'],
        ['Escape', 'textbox', '検索'],
      ],
      JSON.stringify(recorded),
    );
    for (const r of recorded) assert.equal(Step.safeParse(r).success, true, JSON.stringify(r));
    assert.match(keys[4].describe, /(⌘|Ctrl)\+k を押す/);
    const want = await page.evaluate(() => window.state());
    assert.deepEqual(want, { picked: '選んだ: 仙台', dlg: false, focus: 'q' });

    // 記録した手（クリックは除く。キーだけで同じ状態になる）を新しいページで再生する
    const page2 = await ctx.newPage();
    await page2.goto('http://fixture.test/');
    for (const r of recorded.filter((x) => x.action === 'press')) await run(page2, r);
    assert.deepEqual(await page2.evaluate(() => window.state()), want);
  });
});

test('記録: 入力欄で Escape を押すと、打った値を先に fill にしてから press', async () => {
  await withRecorder(async (page, recorded) => {
    await page.click('#q');
    await page.keyboard.type('予約');
    await page.keyboard.press('Escape');
    await page.click('body', { position: { x: 600, y: 600 } });
    await settle(page);
    assert.deepEqual(
      recorded.filter((r) => r.action !== 'click').map((r) => [r.action, r.value ?? r.key]),
      [['fill', '予約'], ['press', 'Escape']],
      '後から来る change で同じ fill をもう一度記録しない',
    );
  });
});
