import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPipPopout, isSidePopout, popoutRect } from './side-popout.ts';

test('isSidePopout: about:blank で echo-side-<数字> の窓だけ開かせる', () => {
  assert.equal(isSidePopout('about:blank', 'echo-side-1'), true);
  assert.equal(isSidePopout('about:blank', 'echo-side-1793771692926'), true);
});

test('isSidePopout: 中身か名前が少しでも違えば開かせない', () => {
  for (const [url, name] of [
    ['https://example.com', 'echo-side-1'],
    ['about:blank#x', 'echo-side-1'],
    ['about:blank?x', 'echo-side-1'],
    ['about:srcdoc', 'echo-side-1'],
    ['', 'echo-side-1'],
    ['about:blank', 'echo-side-1x'],
    ['about:blank', 'echo-side-'],
    ['about:blank', 'echo-side'],
    ['about:blank', ''],
    ['about:blank', 'xecho-side-1'],
    ['about:blank', 'echo-side-1\n'],
    ['about:blank', '_blank'],
  ]) {
    assert.equal(isSidePopout(url, name), false, `${url} ${JSON.stringify(name)}`);
  }
});

test('popoutRect: features から場所を読む。そろわなければ null', () => {
  assert.deepEqual(popoutRect('popup=yes,left=-1200,top=40,width=380,height=900'), { x: -1200, y: 40, width: 380, height: 900 });
  assert.equal(popoutRect('popup=yes,width=380,height=900'), null);
  assert.equal(popoutRect('left=x,top=0,width=1,height=1'), null);
  assert.equal(popoutRect(''), null);
});

test('isPipPopout: about:blank で echo-pip-<数字> の窓だけ。右の欄の名前とは混ざらない', () => {
  assert.equal(isPipPopout('about:blank', 'echo-pip-1793771692926'), true);
  for (const [url, name] of [
    ['https://example.com', 'echo-pip-1'],
    ['about:blank#x', 'echo-pip-1'],
    ['about:blank', 'echo-side-1'],
    ['about:blank', 'echo-pip-'],
    ['about:blank', 'echo-pip-1\n'],
  ]) {
    assert.equal(isPipPopout(url, name), false, `${url} ${JSON.stringify(name)}`);
  }
  assert.equal(isSidePopout('about:blank', 'echo-pip-1'), false);
});
