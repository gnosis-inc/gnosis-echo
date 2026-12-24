import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForTotp } from './totp-wait.ts';

function clockAt(start: number) {
  let time = start;
  return { now: () => time, sleep: async (ms: number) => { assert.ok(ms <= 250); time += ms; } };
}

test('待つ時間が 0 なら即入力する', async () => {
  const clock = clockAt(31000);
  await waitForTotp(() => 0, () => {}, clock);
  assert.equal(clock.now(), 31000);
});

test('待つ時間が残る間は待ち、0 になったら入力する', async () => {
  const clock = clockAt(31000);
  await waitForTotp(() => Math.max(0, 60200 - clock.now()), () => {}, clock);
  assert.equal(clock.now(), 60200);
});

test('中止・画面移動は待機中と入力直前に検知する', async () => {
  for (const stopAt of [31000, 31250, 60200]) {
    const clock = clockAt(31000);
    await assert.rejects(waitForTotp(() => Math.max(0, 60200 - clock.now()), () => {
      if (clock.now() >= stopAt) throw new Error('stopped');
    }, clock), /stopped/);
    assert.equal(clock.now(), stopAt);
  }
});

// サイトで拒否された値が残り、送信ボタンに焦点があっても更新できる。
import { chromium } from 'playwright';
import { focusCodeField, CODE_FOCUS_OK } from './totp-qr.ts';

test('更新入力は古いコードを消す（通常欄・分割欄）。無関係な入力は消さない', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const split of [false, true]) {
      await page.setContent(`<input name="username" value="alice"><input type="password" value="password"><input name="zip-code" maxlength="5" value="12345"><form>${split
        ? Array.from({ length: 6 }, () => '<input name="otp" maxlength="1" value="1">').join('')
        : '<input autocomplete="one-time-code" value="111111">'}<button>Submit</button></form>`);
      // 分割欄にも認証用の印を付け、先にある郵便番号欄より優先する。
      if (split) await page.locator('form input').first().evaluate((e) => e.setAttribute('autocomplete', 'one-time-code'));
      await page.locator('button').focus();
      assert.equal(await page.evaluate(focusCodeField(true)), true);
      assert.equal(await page.evaluate(CODE_FOCUS_OK), true);
      assert.deepEqual(await page.locator('form input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)), split ? Array(6).fill('') : ['']);
      assert.equal(await page.inputValue('[name=username]'), 'alice');
      assert.equal(await page.inputValue('[name=zip-code]'), '12345');
      assert.equal(await page.inputValue('[type=password]'), 'password');
    }
  } finally { await browser.close(); }
});
