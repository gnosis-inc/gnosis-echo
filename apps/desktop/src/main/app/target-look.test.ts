import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTargetLook } from './target-look.ts';

test('cleanTargetLook: 見た目の値だけを保存できる形にする', () => {
  assert.deepEqual(cleanTargetLook({ hue: 90.4, gray: true, text: ' STG ', band: '#E5484D' }), { hue: 90, gray: true, text: 'STG', band: '#e5484d' });
  assert.deepEqual(cleanTargetLook({ image: 'data:image/png;base64,iVBORw0KGgo=' }), { image: 'data:image/png;base64,iVBORw0KGgo=' });
});

test('cleanTargetLook: 何も変えていなければ消す', () => {
  assert.equal(cleanTargetLook({}), undefined);
  assert.equal(cleanTargetLook({ hue: 0, gray: false, text: '  ' }), undefined);
  assert.equal(cleanTargetLook(null), undefined);
  assert.equal(cleanTargetLook('x'), undefined);
});

test('cleanTargetLook: 形の合わない値は落とす', () => {
  assert.equal(cleanTargetLook({ image: 'https://example.com/a.png' }), undefined);
  assert.equal(cleanTargetLook({ image: 'data:text/html;base64,PGI+' }), undefined);
  assert.equal(cleanTargetLook({ image: `data:image/png;base64,${'A'.repeat(400 * 1024)}` }), undefined);
  assert.deepEqual(cleanTargetLook({ hue: 999 }), { hue: 180 });
  assert.equal(cleanTargetLook({ hue: Number.NaN }), undefined);
  // 帯の色は文字があるときだけ・#rrggbb だけ
  assert.equal(cleanTargetLook({ band: '#ff0000' }), undefined);
  assert.deepEqual(cleanTargetLook({ text: 'DEV', band: 'red;background:url(x)' }), { text: 'DEV' });
});

test('cleanTargetLook: 文字は 4 文字まで・制御文字は抜く', () => {
  assert.deepEqual(cleanTargetLook({ text: 'staging' }), { text: 'stag' });
  assert.deepEqual(cleanTargetLook({ text: '検証\u200b環境です' }), { text: '検証環境' });
  assert.deepEqual(cleanTargetLook({ text: '👍🏽ab' }), { text: '👍🏽ab' });
});
