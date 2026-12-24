import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLanguageSetting, preferredLanguages, resolveLang } from './language.ts';

test('resolveLang: 決めてあればそれ、無ければ OS のいちばん好みの言語が日本語なら日本語・それ以外は英語', () => {
  assert.equal(resolveLang('en', ['ja-JP']), 'en');
  assert.equal(resolveLang('ja', ['en-US']), 'ja');
  assert.equal(resolveLang('system', ['ja-JP', 'en-US']), 'ja');
  assert.equal(resolveLang(undefined, ['ja']), 'ja');
  assert.equal(resolveLang(undefined, ['en-US', 'ja-JP']), 'en');
  assert.equal(resolveLang(undefined, ['fr-FR']), 'en');
  assert.equal(resolveLang(undefined, []), 'en');
});

test('isLanguageSetting: 3 つの値だけを通す', () => {
  for (const v of ['system', 'ja', 'en']) assert.ok(isLanguageSetting(v));
  for (const v of ['jp', '', null, 1]) assert.ok(!isLanguageSetting(v));
});

test('preferredLanguages: 起動の --lang があれば OS の言語より先に見る（英語の OS でも --lang=ja なら日本語）', () => {
  assert.equal(resolveLang('system', preferredLanguages('ja', ['en-US'])), 'ja');
  assert.equal(resolveLang(undefined, preferredLanguages('en', ['ja-JP'])), 'en');
  assert.equal(resolveLang(undefined, preferredLanguages('', ['ja-JP'])), 'ja');
  assert.equal(resolveLang('en', preferredLanguages('ja', ['ja-JP'])), 'en'); // 設定で決めてあればそちら
});
