import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { RECORDER_JS } from '@gnosis-echo/core';
import { highlightSnapshotScript } from './change-highlights.ts';

test('live highlight boxes follow the real element without intercepting input, and expire on replacement or navigation', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    // Capture the otherwise closed shadow root for assertions only.
    await page.addInitScript(() => {
      const original = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(init) { const root = original.call(this, init); (window as any).testShadow = root; return root; };
    });
    await page.goto('about:blank');
    await page.setContent('<style>body{height:1800px}button{margin-top:350px}</style><input type="password" value="private-password"><input autocomplete="one-time-code" value="123456"><input aria-label="Name" value="private-input"><div contenteditable>private-editable</div><button id="save" onclick="this.dataset.clicked=1">Save preferences</button>');
    await page.evaluate(RECORDER_JS);
    const snapshot = await page.evaluate(highlightSnapshotScript('first')) as { elements: Array<{ id: number; name: string }> };
    assert.ok(!JSON.stringify(snapshot).includes('private-'));
    assert.ok(!JSON.stringify(snapshot).includes('123456'));
    const save = snapshot.elements.find((e: { name: string }) => e.name === 'Save preferences');
    assert.ok(save);
    const paint = (token: string) => page.evaluate(({ token, id }) => (window as any).__echoChangePaint(token, [id]), { token, id: save.id });
    assert.deepEqual(await paint('first'), [save.id]);
    const boxes = () => page.evaluate(() => { const s = (window as any).testShadow; return [...s.children].map((e: any) => ({ top: e.getBoundingClientRect().top, number: e.textContent })); });
    const initial = await boxes(); assert.equal(initial[0].number, '1');
    await page.evaluate(() => scrollTo(0, 150));
    await page.waitForFunction(top => (window as any).testShadow.firstElementChild.getBoundingClientRect().top < top, initial[0].top);
    const button = await page.locator('#save').boundingBox();
    assert.ok(Math.abs((await boxes())[0].top - button!.y) < 1);
    await page.locator('#save').click();
    assert.equal(await page.locator('#save').getAttribute('data-clicked'), '1');
    await page.locator('#save').evaluate(el => el.replaceWith(el.cloneNode(true)));
    await page.waitForFunction(() => !(window as any).testShadow.childElementCount);
    await page.evaluate(highlightSnapshotScript('second'));
    assert.deepEqual(await paint('first'), [], 'old document/snapshot tokens cannot draw');
    await paint('second');
    await page.evaluate(() => (window as any).__echoChangeClear('first'));
    assert.ok((await boxes()).length, 'a late clear must not erase newer highlights');
    await page.evaluate(() => { location.hash = 'different-page'; });
    await page.waitForFunction(() => !(window as any).testShadow.host.isConnected);
  } finally { await browser.close(); }
});

test('same-URL panel and dialog changes invalidate even an empty result, but input, scrolling and overlays do not', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<style>body{height:1600px}</style><button id="open" onclick="panel.hidden=!panel.hidden">Filters</button><input aria-label="Search"><p id="counter">1</p><section id="panel" hidden><button id="amount">Amount</button></section><dialog><button id="close">Close</button></dialog>');
    await page.evaluate(RECORDER_JS);
    const snapshot = await page.evaluate(highlightSnapshotScript('panel')) as { elements: Array<{ id: number; name: string }> };
    const state = () => page.evaluate(() => (window as any).__echoChangeState?.('panel'));
    assert.ok(!snapshot.elements.some(e => e.name === 'Amount'));
    await page.evaluate(() => (window as any).__echoChangePaint('panel', []));
    await page.locator('input').fill('private search');
    await page.evaluate(() => { scrollTo(0, 40); document.querySelector('#counter')!.textContent = '2'; });
    assert.equal((await state()).changed, false);
    await page.locator('#open').click();
    assert.deepEqual(await state(), { located: [], changed: true, settled: false });
    await page.waitForFunction(() => (window as any).__echoChangeState('panel').settled);
    const expanded = await page.evaluate(highlightSnapshotScript('panel')) as typeof snapshot;
    const amount = expanded.elements.find(e => e.name === 'Amount')!;
    assert.ok(amount);
    await page.evaluate(id => (window as any).__echoChangePaint('panel', [id]), amount.id);
    assert.deepEqual((await state()).located, [amount.id]);
    assert.equal((await state()).changed, false, 'the overlay must not invalidate itself');
    await page.locator('#amount').evaluate(el => el.replaceWith(el.cloneNode(true)));
    assert.equal((await state()).changed, true, 'identically named replacement controls need new DOM references');
    assert.deepEqual((await state()).located, [], 'old highlights disappear as soon as a change is detected');
    await page.evaluate(highlightSnapshotScript('panel'));
    await page.locator('#open').click();
    assert.equal((await state()).changed, true, 'closing the panel also invalidates');
    await page.evaluate(highlightSnapshotScript('panel'));
    await page.locator('dialog').evaluate(el => (el as HTMLDialogElement).showModal());
    assert.equal((await state()).changed, true, 'same-URL dialogs are detected');
    await page.evaluate(() => (window as any).__echoChangeClear('panel'));
    assert.equal(await state(), undefined, 'leaving or hiding stops snapshot monitoring');
  } finally { await browser.close(); }
});
