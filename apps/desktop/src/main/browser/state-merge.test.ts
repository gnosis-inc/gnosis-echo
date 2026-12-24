// `npm test -w @gnosis-echo/desktop`。同じ保存ファイルを使う 2 つのブラウザの書き戻し（#1346 段 3）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StorageCookie, StorageState } from '@gnosis-echo/core';
import { mergeStorageState } from './state-merge.ts';

const c = (name: string, value: string): StorageCookie => ({ name, value, domain: 'x.test', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' });
const st = (...cookies: StorageCookie[]): StorageState => ({ cookies, origins: [] });
const names = (s: StorageState) => s.cookies.map((x) => `${x.name}=${x.value}`).sort();

test('ほかのブラウザが入れ直したログインを、変えていない古いブラウザが上書きしない', () => {
  const base = st(c('sid', 'old'));
  const mine = st(c('sid', 'old'));
  const theirs = st(c('sid', 'new'));
  assert.deepEqual(names(mergeStorageState(base, mine, theirs)), ['sid=new']);
});

test('自分が変えた Cookie は書く・自分が消した Cookie は消す。ほかのブラウザが足したものは残す', () => {
  const base = st(c('sid', 'a'), c('pref', '1'));
  const mine = st(c('sid', 'b'));
  const theirs = st(c('sid', 'a'), c('pref', '1'), c('lang', 'ja'));
  assert.deepEqual(names(mergeStorageState(base, mine, theirs)), ['lang=ja', 'sid=b']);
});

test('ほかのブラウザが消した Cookie は、自分が変えていなければ戻さない', () => {
  const base = st(c('sid', 'a'), c('tmp', 'x'));
  const mine = st(c('sid', 'a'), c('tmp', 'x'));
  const theirs = st(c('sid', 'a'));
  assert.deepEqual(names(mergeStorageState(base, mine, theirs)), ['sid=a']);
});

test('origin（localStorage・IndexedDB）も、自分が変えたものだけを書く', () => {
  const o = (origin: string, v: string) => ({ origin, localStorage: [{ name: 'k', value: v }] });
  const merged = mergeStorageState({ cookies: [], origins: [o('https://a.test', '1')] }, { cookies: [], origins: [o('https://a.test', '1'), o('https://b.test', 'm')] }, { cookies: [], origins: [o('https://a.test', '2')] });
  assert.deepEqual(merged.origins.map((x) => `${x.origin}=${x.localStorage[0]?.value}`).sort(), ['https://a.test=2', 'https://b.test=m']);
});

test('古いブラウザが表示の設定を 1 つ変えても、同じ origin のほかのキー（新しいトークン）は上書きしない', () => {
  const o = (items: Record<string, string>) => ({ cookies: [], origins: [{ origin: 'https://a.test', localStorage: Object.entries(items).map(([name, value]) => ({ name, value })) }] });
  const merged = mergeStorageState(o({ token: 'old', theme: 'light' }), o({ token: 'old', theme: 'dark' }), o({ token: 'new', theme: 'light' }));
  assert.deepEqual(merged.origins[0]?.localStorage.map((x) => `${x.name}=${x.value}`).sort(), ['theme=dark', 'token=new']);
});

test('古いブラウザが何度書き戻しても、ほかのブラウザの新しいログインに戻さない（元は混ぜる前の自分の状態）', () => {
  // browser-host の writeBackNow と同じ順: 元 = 前回の自分の書き出し、書いたら元を今の書き出しにする
  let file = st(c('sid', 'old'), c('theme', 'light'));
  let ownBase = file;
  const save = (exported: StorageState) => {
    file = mergeStorageState(ownBase, exported, file);
    ownBase = exported;
  };
  file = st(c('sid', 'new'), c('theme', 'light')); // 別のブランチのブラウザがログインし直した
  save(st(c('sid', 'old'), c('theme', 'light')));
  assert.deepEqual(names(file), ['sid=new', 'theme=light']);
  save(st(c('sid', 'old'), c('theme', 'dark'))); // 2 回目: 表示の設定だけ変えた
  assert.deepEqual(names(file), ['sid=new', 'theme=dark']);
  save(st(c('sid', 'old'), c('theme', 'dark'))); // 3 回目: 何も変えていない
  assert.deepEqual(names(file), ['sid=new', 'theme=dark']);
});
