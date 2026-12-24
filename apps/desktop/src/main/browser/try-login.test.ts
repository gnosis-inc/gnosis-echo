import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outsideTryLogin } from './try-login.ts';

for (const prefix of ['', '/en']) {
  test(`お試し${prefix}: ログインの節の外へ移ったらログインの中断（送ったログインを保存しない）`, () => {
    const base = `https://gnosis-echo.com${prefix}/try/`;
    assert.equal(outsideTryLogin(`${base}#login`), false, '同じ節で成功したログインは保存できる');
    assert.equal(outsideTryLogin(`${base}#form`), true);
    assert.equal(outsideTryLogin(base), true, '既定のフォームへの移動も中断');
  });
}

test('実サイトの次段・SSO・ほかのページは中断ではない', () => {
  assert.equal(outsideTryLogin('https://id.example.net/challenge'), false);
  assert.equal(outsideTryLogin('https://gnosis-echo.com/account/'), false);
});
