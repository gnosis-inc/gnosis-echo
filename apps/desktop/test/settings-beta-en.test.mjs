// 英語の画面での「実験的機能」とベータの札（#1736）。言語は読み込みの始めに 1 度決まる（変えると echo が再起動する）ので、
// 日本語の settings-search.test.mjs とは別のファイルで、先に英語にしてから読む。
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.echo = { lang: 'en' };
const { SECTION_LABEL, SETTINGS_TABS, isBetaTab, searchSettings, tabLabel } = await import('../out-test/settings-search.js');
const { t } = await import('../out-test/i18n.js');

test('英語の画面: プロンプトは Experimental のまとまりに Prompts として並び、札は Beta', () => {
  const beta = SETTINGS_TABS.filter((x) => isBetaTab(x.key));
  assert.deepEqual(beta.map((x) => [SECTION_LABEL[x.section], x.label]), [['Experimental', 'Prompts']]);
  assert.equal(tabLabel('prompts'), 'Prompts');
  assert.equal(t('ベータ'), 'Beta');
});

test('英語の画面: experimental・beta でプロンプトを探せる', () => {
  for (const query of ['experimental', 'beta']) assert.ok(searchSettings(query).countByTab.prompts, query);
});
