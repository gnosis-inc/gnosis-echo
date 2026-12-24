// チュートリアル: 見ているタブの URL から試すページの節を読む。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TRY_SECTIONS, trySectionOf } from '../out-test/tutorial.js';

test('試すページの # から節を読む（日英とも、# が無ければフォーム）', () => {
  assert.equal(trySectionOf('https://gnosis-echo.com/try/'), 1);
  assert.equal(trySectionOf('https://gnosis-echo.com/try/#form'), 1);
  assert.equal(trySectionOf('https://gnosis-echo.com/en/try/'), 1);
  assert.equal(trySectionOf('https://gnosis-echo.com/try/#login'), 0);
  assert.equal(trySectionOf('https://gnosis-echo.com/en/try/#network'), 5);
  assert.equal(trySectionOf('https://gnosis-echo.com/try/#nothing'), 1);
});

test('別窓のページは「別窓」の節', () => {
  assert.equal(trySectionOf('https://gnosis-echo.com/try/popup/'), TRY_SECTIONS.indexOf('popup'));
  assert.equal(trySectionOf('https://gnosis-echo.com/en/try/popup/'), TRY_SECTIONS.indexOf('popup'));
});

test('試すページでなければ null', () => {
  for (const u of ['https://gnosis-echo.com/', 'https://gnosis-echo.com/help/', 'https://example.com/try/', 'http://gnosis-echo.com/try/', 'about:blank', '', null]) {
    assert.equal(trySectionOf(u), null, String(u));
  }
});

test('節の並びはサイトの試すページと同じ', () => {
  const src = readFileSync(new URL('../../site/src/try-text.mjs', import.meta.url), 'utf8');
  const m = src.match(/TRY_SECTIONS = \[([^\]]*)\]/);
  assert.deepEqual(JSON.parse(`[${m[1].replaceAll("'", '"')}]`), [...TRY_SECTIONS]);
});
