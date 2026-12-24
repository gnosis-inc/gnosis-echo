import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restorableState } from './window-state.ts';

const main = { x: 0, y: 25, width: 1512, height: 920 };
const external = { x: 1512, y: -200, width: 2560, height: 1415 };

test('restorableState: 画面に入っていればその位置・大きさ・最大化で戻す', () => {
  assert.deepEqual(restorableState({ x: 1600, y: 0, width: 2000, height: 1200, maximized: true }, [main, external]), {
    x: 1600,
    y: 0,
    width: 2000,
    height: 1200,
    maximized: true,
    fullScreen: false,
  });
});

test('restorableState: 外したディスプレイの上にあった位置は使わない', () => {
  assert.equal(restorableState({ x: 1600, y: 0, width: 2000, height: 1200 }, [main]), null);
});

test('restorableState: 少しはみ出しているだけなら戻す', () => {
  assert.ok(restorableState({ x: 1300, y: 100, width: 1000, height: 800 }, [main]));
});

test('restorableState: 壊れた値・無い値は null', () => {
  assert.equal(restorableState(undefined, [main]), null);
  assert.equal(restorableState({ x: 'a', y: 0, width: 10, height: 10 }, [main]), null);
  assert.equal(restorableState({ x: 0, y: 0, width: Number.NaN, height: 10 }, [main]), null);
});

test('restorableState: 小さすぎる大きさは下限まで広げる', () => {
  const s = restorableState({ x: 10, y: 30, width: 50, height: 20 }, [main]);
  assert.equal(s?.width, 400);
  assert.equal(s?.height, 300);
});
