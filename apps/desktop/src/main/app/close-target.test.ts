import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeTarget, neighborTarget } from './close-target.ts';

function run(dir: string, current: string | null, open: string[], over: Partial<Parameters<typeof closeTarget>[1]> = {}) {
  const log: string[] = [];
  const go = () => closeTarget(dir, {
    current, open, order: ['/a', '/b', '/c'],
    assertCanClose: () => {},
    switchTo: (d) => log.push(`switch:${d}`),
    closeProject: () => log.push('project'),
    closeBrowsers: () => log.push('browsers'),
    ...over,
  });
  return { go, log };
}

test('前に出していないテスト先は、そのブラウザだけ閉じる', () => {
  const { go, log } = run('/b', '/a', ['/a', '/b']);
  assert.equal(go(), false);
  assert.deepEqual(log, ['browsers']);
});

test('前に出しているテスト先は、隣へ移ってから閉じる', () => {
  const { go, log } = run('/b', '/b', ['/c', '/b', '/a']);
  assert.equal(go(), true);
  assert.deepEqual(log, ['switch:/c', 'browsers']);
});

test('ほかに開いているテスト先が無ければ、テスト先の無い画面にする（タブが無くても閉じられる）', () => {
  const { go, log } = run('/b', '/b', []);
  assert.equal(go(), true);
  assert.deepEqual(log, ['project']);
});

test('AI が動いている・隣を開けないときは、理由を返して何も閉じない', () => {
  const busy = run('/b', '/b', ['/a', '/b'], { assertCanClose: () => { throw new Error('busy'); } });
  assert.throws(busy.go, /busy/);
  assert.deepEqual(busy.log, []);
  const broken = run('/b', '/b', ['/a', '/b'], { switchTo: () => { throw new Error('unreadable'); } });
  assert.throws(broken.go, /unreadable/);
  assert.deepEqual(broken.log, []);
});

test('もう閉じているテスト先は何もしない', () => {
  const { go, log } = run('/c', '/a', ['/a']);
  assert.equal(go(), false);
  assert.deepEqual(log, []);
});

test('隣は左の欄の並びで次、無ければ前。一覧に無いテスト先は後ろ', () => {
  assert.equal(neighborTarget('/a', ['/x', '/b'], ['/a', '/b']), '/b');
  assert.equal(neighborTarget('/b', ['/a', '/b'], ['/a', '/b']), '/a');
  assert.equal(neighborTarget('/b', ['/x', '/a'], ['/a', '/b']), '/x');
  assert.equal(neighborTarget('/a', ['/a'], ['/a']), null);
});
