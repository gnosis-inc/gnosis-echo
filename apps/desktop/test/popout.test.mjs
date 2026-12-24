// 右の欄を別窓に出すときの、窓の位置と大きさのテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePopoutBounds, popoutFeatures } from '../out-test/popout.js';

test('覚えた位置と大きさを読む', () => {
  assert.deepEqual(parsePopoutBounds('{"x":10.4,"y":-20,"width":400,"height":700}'), { x: 10, y: -20, width: 400, height: 700 });
});

test('壊れた・小さすぎる値は読まない（既定の場所に開く）', () => {
  assert.equal(parsePopoutBounds(null), null);
  assert.equal(parsePopoutBounds(''), null);
  assert.equal(parsePopoutBounds('{'), null);
  assert.equal(parsePopoutBounds('null'), null);
  assert.equal(parsePopoutBounds('{"x":0,"y":0,"width":"400","height":700}'), null);
  assert.equal(parsePopoutBounds('{"x":0,"y":0,"width":100,"height":700}'), null);
});

test('覚えた場所があればそこに開く', () => {
  assert.equal(
    popoutFeatures({ x: 5, y: 6, width: 400, height: 500 }, { x: 0, y: 0, width: 1440, height: 900 }, 380),
    'popup=yes,left=5,top=6,width=400,height=500',
  );
});

test('無ければ元の窓の右端に、欄の幅で開く', () => {
  assert.equal(popoutFeatures(null, { x: 100, y: 50, width: 1440, height: 900 }, 380), 'popup=yes,left=1160,top=50,width=380,height=900');
  // 狭すぎる欄の幅は最小に広げる
  assert.equal(popoutFeatures(null, { x: 0, y: 0, width: 1000, height: 800 }, 100), 'popup=yes,left=720,top=0,width=280,height=800');
});
