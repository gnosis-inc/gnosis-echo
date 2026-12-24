// 翻訳部品のように、shadow root 内の slot fallback に文字があるボタンを含む操作対象。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { RECORDER_JS } from '../dist/record.js';
import { locatorFor } from '../dist/drivers/web.js';

async function withPage(fn) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const recorded = [];
    await page.exposeFunction('__echoRecord', (step) => recorded.push(step));
    await page.setContent(`
      <button id="ordinary">普通のボタン</button>
      <x-button><button id="line"><x-message></x-message></button></x-button>
      <x-panel></x-panel>
      <span id="caption">外の名前</span>
      <script>
        customElements.define('x-message', class extends HTMLElement {
          connectedCallback() { this.attachShadow({mode:'open'}).innerHTML = '<slot name="render">LINEでログイン</slot>'; }
        });
        customElements.define('x-button', class extends HTMLElement {
          connectedCallback() { this.attachShadow({mode:'open'}).innerHTML = '<slot></slot>'; }
        });
        customElements.define('x-panel', class extends HTMLElement {
          connectedCallback() {
            this.attachShadow({mode:'open'}).innerHTML =
              '<span id="caption">内側の名前</span>' +
              '<button id="nested" aria-labelledby="caption"><span>内側</span></button>' +
              '<label for="field">内側の入力</label><input id="field">' +
              '<x-inner></x-inner>';
          }
        });
        customElements.define('x-inner', class extends HTMLElement {
          connectedCallback() {
            this.attachShadow({mode:'open'}).innerHTML = '<button id="deep"><span>深いボタン</span></button>';
          }
        });
        document.addEventListener('click', () => window.clicked = (window.clicked || 0) + 1);
      </script>`);
    await page.evaluate(RECORDER_JS);
    await page.evaluate(() => { window.__echoEnabled = true; });
    await fn(page, recorded);
  } finally {
    await browser.close();
  }
}

const target = (page, selector) => page.locator(selector).evaluate((el) => window.__echoTarget(el));
const findId = (page, t) => page.evaluate((t) => window.__echoFind(t)?.id, t);

test('翻訳部品の fallback の文字を読み、名前で記録・探索・再生できる', async () => {
  await withPage(async (page, recorded) => {
    const t = await target(page, '#line');
    assert.deepEqual(t.target, { role: 'button', name: 'LINEでログイン' });
    assert.match(await page.evaluate(() => window.__echoOutline()), /- button "LINEでログイン"/);
    assert.equal(await findId(page, t.target), 'line');
    // 実際の文字（shadow root 内の slot）の上を人が押す。
    await page.getByRole('button', { name: 'LINEでログイン', exact: true }).click();
    await page.waitForFunction(() => window.clicked === 1);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].name, 'LINEでログイン');
    assert.match(recorded[0].describe, /LINEでログイン/);
    await page.evaluate(() => { window.__echoEnabled = false; });
    await locatorFor(page, recorded[0]).click();
    assert.equal(await page.evaluate(() => window.clicked), 2);

    // 言語が後から変わっても、古い名前をキャッシュしない。
    await page.locator('x-message').evaluate((el) => { el.shadowRoot.querySelector('slot').textContent = 'Log in with LINE'; });
    assert.equal((await target(page, '#line')).name, 'Log in with LINE');
    assert.equal(await findId(page, { role: 'button', name: 'LINEでログイン', exact: true }), undefined);
  });
});

test('入れ子の open root を読み、同じ root のラベルを使ってクリックと確認を記録する', async () => {
  await withPage(async (page, recorded) => {
    const outline = await page.evaluate(() => window.__echoOutline());
    assert.match(outline, /- button "内側の名前"/);
    assert.match(outline, /- button "深いボタン"/);
    assert.match(outline, /- textbox "内側の入力"/);
    assert.equal(await findId(page, { role: 'button', name: '内側の名前', exact: true }), 'nested');
    assert.equal(await findId(page, { role: 'button', name: '深いボタン', exact: true }), 'deep');
    assert.equal(await findId(page, { selector: '#deep' }), 'deep');
    assert.equal(await findId(page, { selector: '[' }), undefined);
    await page.locator('#deep span').click();
    await page.waitForFunction(() => window.clicked === 1);
    assert.equal(recorded[0].name, '深いボタン');
    await page.evaluate(() => { window.__echoAssert = true; });
    await page.locator('#nested span').click();
    assert.equal(recorded[1].action, 'expectVisible');
    assert.equal(recorded[1].name, '内側の名前');
    assert.equal(await page.evaluate(() => window.clicked), 1, '確認中はページの動作を起こさない');
    await locatorFor(page, recorded[0]).click();
    assert.equal((await target(page, '#ordinary')).name, '普通のボタン');
  });
});

test('slot は割り当てた文字を一度だけ使い、非表示の文字や未使用の fallback は名前に混ぜない', async () => {
  await withPage(async (page) => {
    await page.locator('#line').evaluate((el) => {
      el.innerHTML = '<x-message><span slot="render">割り当てた名前</span><span>割り当てなし</span></x-message>';
      el.querySelector('x-message').shadowRoot.innerHTML = '<span aria-hidden="true">飾り</span><span style="display:none">非表示</span><slot name="render">使わない名前</slot>';
    });
    const t = await target(page, '#line');
    assert.equal(t.name, '割り当てた名前');
    assert.equal(await findId(page, t.target), 'line');
    assert.equal(await locatorFor(page, t.target).count(), 1, 'Playwright と同じ名前で指せる');
  });
});

test('名前のないボタンも host ごとの指し先で記録し、ほかの root の同じ id と区別する', async () => {
  await withPage(async (page, recorded) => {
    await page.evaluate(() => {
      for (const id of ['one', 'two']) {
        const host = document.createElement('x-unnamed');
        host.id = id;
        host.attachShadow({ mode: 'open' }).innerHTML = '<button id="same">&nbsp;</button><button>&nbsp;</button><button>&nbsp;</button>';
        document.body.append(host);
      }
    });
    const t = await target(page, '#two #same');
    assert.deepEqual(t.target, { selector: '#two >> #same' });
    assert.equal(await page.evaluate((t) => window.__echoFind(t).getRootNode().host.id, t.target), 'two');
    assert.equal(await locatorFor(page, t.target).count(), 1);
    const sibling = await target(page, '#two button:nth-of-type(3)');
    assert.deepEqual(sibling.target, { selector: '#two >> button:nth-of-type(3)' });
    assert.equal(await locatorFor(page, sibling.target).count(), 1);
    assert.equal(await page.evaluate((t) => window.__echoFind(t).getRootNode().host.id, sibling.target), 'two');
    await locatorFor(page, t.target).click();
    await page.waitForFunction(() => window.clicked === 1);
    assert.deepEqual(recorded[0].selector, t.target.selector);
  });
});

test('shadow 内のブロック間の空白も Playwright のボタン名とそろう', async () => {
  await withPage(async (page) => {
    await page.locator('x-message').evaluate((el) => { el.shadowRoot.innerHTML = '<div>保存</div><div>下書き</div>'; });
    const t = await target(page, '#line');
    assert.equal(t.name, '保存 下書き');
    assert.equal(await locatorFor(page, t.target).count(), 1);
    assert.equal(await findId(page, t.target), 'line');
  });
});

test('shadow の無い要素は前と同じ文字で名前を付け、探す（見た目の大文字化を混ぜない）', async () => {
  await withPage(async (page, recorded) => {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend',
        '<span id="upper" style="text-transform:uppercase">Save</span>' +
        '<label for="email" style="text-transform:uppercase">Email</label><input id="email">');
    });
    assert.equal(await findId(page, { text: 'Save', exact: true }), 'upper');
    const t = await target(page, '#email');
    assert.deepEqual(t.target, { role: 'textbox', name: 'Email' });
    assert.equal(await findId(page, t.target), 'email');
    assert.equal(await locatorFor(page, t.target).count(), 1, 'Playwright と同じ名前で指せる');
    assert.equal(recorded.length, 0);
  });
});

test('属性値の中の「 >> 」は区切りにせず、そのまま探す', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<button data-testid="a >> b" id="arrow">&nbsp;</button>');
      const host = document.createElement('x-arrow');
      host.id = 'arrowhost';
      host.attachShadow({ mode: 'open' }).innerHTML = '<button data-testid="c >> d" id="inner-arrow">&nbsp;</button>';
      document.body.append(host);
    });
    assert.equal(await findId(page, { selector: '[data-testid="a >> b"]' }), 'arrow');
    const t = await target(page, '#inner-arrow');
    assert.equal(await findId(page, t.target), 'inner-arrow');
    assert.equal(await findId(page, { selector: '#arrowhost >> [data-testid="c >> d"]' }), 'inner-arrow');
  });
});

test('名前の無い要素は前と同じく自身の id を data-testid より先に使い、testid の引用符は escape する', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend',
        '<button id="both" data-testid="tid">&nbsp;</button><div data-testid=\'a"b\'><button>&nbsp;</button></div>');
    });
    assert.deepEqual((await target(page, '#both')).target, { selector: '#both' });
    const quoted = await target(page, '[data-testid=\'a"b\'] button');
    assert.equal(await page.evaluate((t) => window.__echoFind(t)?.tagName, quoted.target), 'BUTTON');
    assert.equal(await locatorFor(page, quoted.target).count(), 1);
  });
});

test('slot に入れた文字は、部品の中の枠ではなく置かれた木のリンク・文字を記録する', async () => {
  await withPage(async (page, recorded) => {
    await page.evaluate(() => {
      const define = (name, html) => customElements.define(name, class extends HTMLElement {
        connectedCallback() { if (!this.shadowRoot) this.attachShadow({ mode: 'open' }).innerHTML = html; }
      });
      define('x-dialog', '<div role="dialog" style="padding:40px"><slot></slot></div>');
      define('x-card', '<div role="group"><slot></slot></div>');
      define('x-btn', '<button id="shadow-btn"><slot></slot></button>');
      document.body.insertAdjacentHTML('beforeend',
        '<x-dialog><div><span id="note">注意の文</span></div></x-dialog>' +
        '<a href="#" id="lnk" onclick="return false"><x-card><span id="card">カードの文</span></x-card></a>' +
        '<x-btn><span id="slotted">中で押す</span></x-btn>' +
        '<x-btn><div><span id="slotted-deep">奥で押す</span></div></x-btn>');
    });
    await page.locator('#note').click();
    await page.locator('#card').click();
    await page.locator('#slotted').click();
    await page.locator('#slotted-deep').click();
    await page.waitForFunction(() => window.clicked === 4);
    assert.notEqual(recorded[0].role, 'dialog');
    assert.equal(recorded[0].text, '注意の文');
    assert.equal(await findId(page, { text: '注意の文', exact: true }), 'note');
    assert.deepEqual([recorded[1].role, recorded[1].name], ['link', 'カードの文']);
    assert.deepEqual([recorded[2].role, recorded[2].name], ['button', '中で押す']);
    assert.deepEqual([recorded[3].role, recorded[3].name], ['button', '奥で押す']);
  });
});

test('非表示の参照ラベルは shadow 部品を含んでも文字を名前に使う', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      customElements.define('x-empty', class extends HTMLElement {
        connectedCallback() { if (!this.shadowRoot) this.attachShadow({ mode: 'open' }); }
      });
      document.body.insertAdjacentHTML('beforeend', '<span id="hid" hidden>保存<x-empty></x-empty></span><button id="hb" aria-labelledby="hid"></button>');
    });
    assert.equal((await target(page, '#hb')).name, '保存');
  });
});
