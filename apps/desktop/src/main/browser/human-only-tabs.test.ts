import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdForHuman, humanOnlyMarkerIn, isHumanOnlyTab, noteNavigation } from './human-only-tabs.ts';

test('印を含む URL を読み込むタブだけが人だけのものになり、印を外すと戻る', () => {
  const release = holdForHuman('st4te_abc');
  assert.equal(humanOnlyMarkerIn('https://accounts.google.com/o/oauth2/v2/auth?state=st4te_abc&x=1'), 'st4te_abc');
  assert.equal(humanOnlyMarkerIn('https://accounts.google.com/signin/oauth/consent?continue=https%3A%2F%2Fa%2F%3Fstate%3Dst4te_abc'), 'st4te_abc');
  assert.equal(humanOnlyMarkerIn('https://example.com/'), null);
  noteNavigation('t5', 'https://accounts.google.com/o/oauth2/v2/auth?state=st4te_abc');
  noteNavigation('t6', 'https://example.com/');
  assert.equal(isHumanOnlyTab('t5'), true);
  assert.equal(isHumanOnlyTab('t6'), false);
  assert.equal(isHumanOnlyTab(null), false);
  // 同じ認可の URL を別のタブに開いても守られる
  noteNavigation('t7', 'https://accounts.google.com/o/oauth2/v2/auth?state=st4te_abc');
  assert.equal(isHumanOnlyTab('t7'), true);
  release();
  assert.equal(isHumanOnlyTab('t5'), false);
  assert.equal(isHumanOnlyTab('t7'), false);
  // 外した後の読み込みは守らない
  noteNavigation('t8', 'https://accounts.google.com/o/oauth2/v2/auth?state=st4te_abc');
  assert.equal(isHumanOnlyTab('t8'), false);
});
