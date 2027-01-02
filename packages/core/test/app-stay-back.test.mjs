// 起動したアプリを mac で前に出さない部品（APP_STAY_BACK。ランナーと echo アプリのフックが差し込む #1810）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP_STAY_BACK } from '../dist/electron-app.js';

/** 偽の app に部品を当てる。calls は OS に届いた頼み */
function load(platform, ready = true) {
  const calls = [];
  let onReady = () => undefined;
  const app = {
    isReady: () => ready,
    once: (_e, fn) => (onReady = fn),
    setActivationPolicy: (p) => calls.push(p),
    dock: { show: () => (calls.push('dock.show'), Promise.resolve()), hide: () => calls.push('dock.hide') },
  };
  const stayBack = new Function('app', 'process', `${APP_STAY_BACK}; return stayBack;`)(app, { platform });
  const becomeReady = () => ((ready = true), onReady());
  return { app, calls, stayBack, becomeReady };
}

test('前に出さない間は、アプリが自分で出直す頼みも通さない', async () => {
  const { app, calls, stayBack } = load('darwin');
  stayBack(true);
  app.setActivationPolicy('regular');
  await app.dock.show();
  app.dock.hide();
  assert.deepEqual(calls, ['prohibited']);
});

test('準備の前は accessory にとどめ、準備ができたら前に出られなくする（先に prohibited にすると窓が描かれない #1822）', () => {
  const { calls, stayBack, becomeReady } = load('darwin', false);
  stayBack(true);
  assert.deepEqual(calls, ['accessory']);
  becomeReady();
  assert.deepEqual(calls, ['accessory', 'prohibited']);
});

test('「窓で触る」に替えたら、アプリが最後に頼んだ種類に戻し、頼みも通す', () => {
  const { app, calls, stayBack } = load('darwin');
  stayBack(true);
  stayBack(false);
  app.setActivationPolicy('accessory');
  stayBack(true);
  stayBack(false);
  assert.deepEqual(calls, ['prohibited', 'regular', 'accessory', 'prohibited', 'accessory']);
});

test('mac 以外では何もしない', () => {
  const { app, calls, stayBack } = load('win32');
  stayBack(true);
  app.dock.hide();
  assert.deepEqual(calls, ['dock.hide']);
});
