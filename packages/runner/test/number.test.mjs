// expectNumber（画面の数を読んで比べる）。一覧の各行の和 = 合計欄、take で取った値との比較
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';
import { Step, fillValues } from '@gnosis-echo/core';

const page = (total) => `<!doctype html><meta charset="utf-8"><table>
<tr><td class="amt">¥1,200</td></tr><tr><td class="amt">3,400円</td></tr><tr><td class="amt">７,７００</td></tr></table>
<p id="total">合計 ${total}</p><p class="one">1件</p>`;

async function withPage(html, fn) {
  const b = await chromium.launch();
  try {
    const p = await b.newPage();
    await p.setContent(html);
    await fn(p);
  } finally {
    await b.close();
  }
}
const run = (p, raw, values = {}) => {
  const step = Step.parse(raw);
  const bound = { ...step };
  for (const [k, v] of Object.entries(bound)) if (typeof v === 'string' && k !== 'action') bound[k] = fillValues(v, values);
  const took = {};
  return execWebStep(p, bound, 1500, 0, () => undefined, undefined, undefined, undefined, undefined, { onTook: (n, v) => (took[n] = v) }).then(() => took);
};

test('各行の和が合計欄と等しい（take で取った値と比べる）', async () => {
  await withPage(page('¥12,300'), async (p) => {
    const took = await run(p, { action: 'expectText', describe: 'd', selector: '#total', take: { name: 'total', pattern: '[¥\\d,]+' } });
    assert.equal(took.total, '¥12,300');
    await run(p, { action: 'expectNumber', describe: 'd', selector: '.amt', sum: true, equals: '{{total}}' }, took);
  });
});

test('和が合わなければ読んだ数つきで失敗する', async () => {
  await withPage(page('¥12,400'), async (p) => {
    await assert.rejects(
      run(p, { action: 'expectNumber', describe: 'd', selector: '.amt', sum: true, equals: '¥12,400' }),
      /12300（3 件の和）が「12400 と等しい」/,
    );
  });
});

test('大小・sum なしで複数当たれば失敗・数が無ければ失敗', async () => {
  await withPage(page('x'), async (p) => {
    await run(p, { action: 'expectNumber', describe: 'd', selector: '.amt', sum: true, lessThan: 12301 });
    await run(p, { action: 'expectNumber', describe: 'd', selector: '.amt', sum: true, greaterOrEqual: 12300 });
    await run(p, { action: 'expectNumber', describe: 'd', selector: '.one', equals: 1 });
    await assert.rejects(run(p, { action: 'expectNumber', describe: 'd', selector: '.amt', equals: 1200 }), /3 個当たりました/);
    await assert.rejects(run(p, { action: 'expectNumber', describe: 'd', selector: '#total', equals: 1 }), /数を読めません/);
  });
});

test('take を contains 無しで使うと、取り出す部分が出るまで待つ', async () => {
  await withPage('<p id="total">読み込み中</p><script>setTimeout(()=>{document.getElementById("total").textContent="合計 ¥5,000"},400)</script>', async (p) => {
    const took = await run(p, { action: 'expectText', describe: 'd', selector: '#total', take: { name: 'total', pattern: '[¥\\d,]+' } });
    assert.equal(took.total, '¥5,000');
  });
});
