// drag（掴んで別の要素へ落とす）の確認。作りの違う並び替え UI 3 種で、同じ手が効くことを見る。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';
import { Step } from '@gnosis-echo/core';

const CSS = `<style>ul{list-style:none;padding:0;width:200px}li{padding:12px;margin:6px 0;background:#eef;border:1px solid #99c;user-select:none}
.zone{margin-top:24px;width:200px;min-height:40px;border:2px dashed #999;padding:8px}</style>`;
const ITEMS = ['りんご', 'みかん', 'ぶどう', 'バナナ'];
const LIST = `<ul id="list" role="list">${ITEMS.map((i) => `<li role="listitem" draggable="true">${i}</li>`).join('')}</ul>`;
const ORDER = `window.order=()=>[...document.querySelectorAll('#list li')].map(l=>l.textContent).join(',');`;

/** HTML5 の DnD（dragstart / dragover / drop）。dragover で通った位置に差し込む。ドロップ領域つき */
const HTML5 = `<!doctype html><html><head><meta charset="utf-8">${CSS}</head><body>${LIST}<div class="zone" id="zone">ここに落とす</div><script>
let dragging=null;const list=document.getElementById('list');
list.addEventListener('dragstart',e=>{dragging=e.target;e.dataTransfer.setData('text/plain',e.target.textContent);});
list.addEventListener('dragover',e=>{e.preventDefault();const li=e.target.closest('li');if(!li||li===dragging)return;const r=li.getBoundingClientRect();list.insertBefore(dragging,e.clientY>r.top+r.height/2?li.nextSibling:li);});
list.addEventListener('drop',e=>e.preventDefault());
const zone=document.getElementById('zone');zone.addEventListener('dragover',e=>e.preventDefault());
zone.addEventListener('drop',e=>{e.preventDefault();zone.textContent='落ちた: '+e.dataTransfer.getData('text/plain');});
${ORDER}</script></body></html>`;

/**
 * ポインターのイベントで作った並び替え（dnd-kit 風）。pointerdown から 8px 動くまで掴まない。
 * 掴んだ要素は transform で付いてくる。離した時に、中心がどの項目に最も近いかで差し込む
 */
const POINTER = `<!doctype html><html><head><meta charset="utf-8">${CSS}</head><body>${LIST.replace(/ draggable="true"/g, '')}<script>
const list=document.getElementById('list');let st=null;
list.addEventListener('pointerdown',e=>{const li=e.target.closest('li');if(!li)return;st={li,x:e.clientX,y:e.clientY,on:false};});
document.addEventListener('pointermove',e=>{if(!st)return;const dx=e.clientX-st.x,dy=e.clientY-st.y;
 if(!st.on){if(Math.hypot(dx,dy)<8)return;st.on=true;st.li.style.position='relative';st.li.style.zIndex=10;}
 st.li.style.transform='translate('+dx+'px,'+dy+'px)';});
document.addEventListener('pointerup',e=>{if(!st)return;const s=st;st=null;s.li.style.transform='';s.li.style.position='';if(!s.on)return;
 const me=s.li.getBoundingClientRect();const cy=me.top+me.height/2+(e.clientY-s.y);
 const others=[...list.querySelectorAll('li')].filter(l=>l!==s.li);let best=null,bd=1e9;
 for(const l of others){const r=l.getBoundingClientRect();const d=Math.abs(r.top+r.height/2-cy);if(d<bd){bd=d;best=l;}}
 if(!best)return;const r=best.getBoundingClientRect();list.insertBefore(s.li,cy>r.top+r.height/2?best.nextSibling:best);});
${ORDER}</script></body></html>`;

/**
 * マウスのイベントで作った並び替え（react-beautiful-dnd 風）。mousedown から 5px 動くまで掴まない。
 * mouseup の後、落ちるアニメーション（300ms）が終わってから並びを確定する
 */
const MOUSE = `<!doctype html><html><head><meta charset="utf-8">${CSS}</head><body>${LIST.replace(/ draggable="true"/g, '')}<script>
const list=document.getElementById('list');let st=null;
list.addEventListener('mousedown',e=>{if(e.button!==0)return;const li=e.target.closest('li');if(!li)return;e.preventDefault();st={li,x:e.clientX,y:e.clientY,on:false,last:null};});
window.addEventListener('mousemove',e=>{if(!st)return;if(!st.on){if(Math.hypot(e.clientX-st.x,e.clientY-st.y)<5)return;st.on=true;}
 st.last={x:e.clientX,y:e.clientY};st.li.style.transform='translate('+(e.clientX-st.x)+'px,'+(e.clientY-st.y)+'px)';});
window.addEventListener('mouseup',()=>{if(!st)return;const s=st;st=null;if(!s.on||!s.last)return;
 const me=s.li.getBoundingClientRect();const cy=me.top+me.height/2;
 const others=[...list.querySelectorAll('li')].filter(l=>l!==s.li);let best=null,bd=1e9;
 for(const l of others){const r=l.getBoundingClientRect();const d=Math.abs(r.top+r.height/2-cy);if(d<bd){bd=d;best=l;}}
 setTimeout(()=>{s.li.style.transform='';if(!best)return;const r=best.getBoundingClientRect();list.insertBefore(s.li,cy>r.top+r.height/2?best.nextSibling:best);},300);});
${ORDER}</script></body></html>`;

async function withPage(html, fn) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    await fn(page);
  } finally {
    await browser.close();
  }
}

const drag = (from, to, extra = {}) => ({ action: 'drag', describe: `「${from}」を「${to}」へ動かす`, text: from, exact: true, to: { text: to, exact: true }, ...extra });
const run = (page, step) => execWebStep(page, step, 3000, 0, () => undefined, async () => undefined);

for (const [name, html] of [['HTML5 DnD', HTML5], ['ポインターのイベント（閾値 8px）', POINTER], ['マウスのイベント（閾値 5px・落ちた後に確定）', MOUSE]]) {
  test(`drag: ${name} で項目を並び替えられる`, async () => {
    await withPage(html, async (page) => {
      assert.equal(await page.evaluate(() => window.order()), 'りんご,みかん,ぶどう,バナナ');
      const box = await run(page, drag('りんご', 'ぶどう'));
      assert.ok(box && box.w > 0, '掴んだ要素の位置が記録される');
      await page.waitForTimeout(400);
      const order = await page.evaluate(() => window.order());
      assert.notEqual(order, 'りんご,みかん,ぶどう,バナナ', `並びが変わる（${name}）`);
      assert.ok(order.indexOf('りんご') > order.indexOf('みかん'), `りんごが下へ動く（${order}）`);
    });
  });
}

test('drag: edge で落とす先の上下を選べる（HTML5 の差し込み位置）', async () => {
  await withPage(HTML5, async (page) => {
    await run(page, drag('バナナ', 'みかん', { edge: 'top' }));
    assert.equal(await page.evaluate(() => window.order()), 'りんご,バナナ,みかん,ぶどう');
    await run(page, drag('バナナ', 'ぶどう', { edge: 'bottom' }));
    assert.equal(await page.evaluate(() => window.order()), 'りんご,みかん,ぶどう,バナナ');
  });
});

test('drag: ドロップ領域に落とせる', async () => {
  await withPage(HTML5, async (page) => {
    await run(page, { action: 'drag', describe: 'みかんを領域へ', text: 'みかん', exact: true, to: { selector: '#zone' } });
    assert.equal(await page.locator('#zone').textContent(), '落ちた: みかん');
  });
});

test('drag: 掴む要素・落とす先が無ければ理由つきで失敗する', async () => {
  await withPage(HTML5, async (page) => {
    await assert.rejects(run(page, drag('メロン', 'ぶどう')), /メロン|waiting for/);
    await assert.rejects(run(page, drag('りんご', 'メロン')), /メロン|waiting for/);
    assert.equal(await page.evaluate(() => window.order()), 'りんご,みかん,ぶどう,バナナ', '失敗しても並びは変わらない');
  });
});

// ---- 記録 ----
// 人のドラッグ（押す → 動かす → 離す）を記録スクリプトが 1 手の drag にすること。
// 並び替え UI は掴んだ要素が付いてくる・項目が逃げるので、離した瞬間の下ではなく掴んだ時点の位置で落とす先を決める
import { RECORDER_JS } from '../dist/record.js';

async function withRecorder(html, fn) {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    const recorded = [];
    await ctx.exposeBinding('__echoRecord', (_s, raw) => recorded.push(raw));
    await ctx.addInitScript(RECORDER_JS);
    await ctx.addInitScript('window.__echoEnabled = true;');
    // setContent は document を作り直して初期化スクリプトの listener が消えるので、URL として返す
    await ctx.route('http://fixture.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    const page = await ctx.newPage();
    await page.goto('http://fixture.test/');
    await fn(page, recorded);
  } finally {
    await browser.close();
  }
}

/** 人のようにゆっくり掴んで動かして離す */
async function humanDrag(page, from, to) {
  const c = async (l) => {
    const b = await l.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const s = await c(from);
  const d = await c(to);
  await page.mouse.move(s.x, s.y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(s.x + ((d.x - s.x) * i) / 20, s.y + ((d.y - s.y) * i) / 20);
    await page.waitForTimeout(20);
  }
  await page.waitForTimeout(100);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

for (const [name, html] of [['HTML5 DnD', HTML5], ['ポインターのイベント', POINTER], ['マウスのイベント', MOUSE]]) {
  test(`記録: ${name} のドラッグが drag 1 手になり、そのまま再生できる`, async () => {
    await withRecorder(html, async (page, recorded) => {
      await humanDrag(page, page.getByText('りんご', { exact: true }), page.getByText('ぶどう', { exact: true }));
      // ドラッグの後の普通のクリックは click のまま
      await page.getByText('バナナ', { exact: true }).click();
      await page.waitForTimeout(100);
      assert.deepEqual(
        recorded.map((r) => r.action),
        ['drag', 'click'],
        `記録: ${JSON.stringify(recorded)}`,
      );
      // listitem は中身を名前にできない role なので、表示文字で指す
      assert.deepEqual({ ...recorded[0], describe: undefined }, { action: 'drag', describe: undefined, text: 'りんご', exact: true, to: { text: 'ぶどう', exact: true } });
      assert.match(recorded[0].describe, /りんご.*ぶどう/);
      assert.equal(Step.safeParse(recorded[0]).success, true);
      // 記録した手を新しいページで再生すると同じ並びになる
      const order = await page.evaluate(() => window.order());
      const page2 = await page.context().newPage();
      await page2.goto('http://fixture.test/');
      await run(page2, recorded[0]);
      await page2.waitForTimeout(400);
      assert.equal(await page2.evaluate(() => window.order()), order);
    });
  });
}

test('記録: ドロップ領域へのドラッグも拾う。動かさずに離せばただの click', async () => {
  await withRecorder(HTML5, async (page, recorded) => {
    await humanDrag(page, page.getByText('みかん', { exact: true }), page.locator('#zone'));
    await page.getByText('りんご', { exact: true }).click();
    await page.waitForTimeout(100);
    assert.deepEqual(recorded.map((r) => r.action), ['drag', 'click']);
    assert.deepEqual(recorded[0].to, { text: 'ここに落とす', exact: true });
  });
});
