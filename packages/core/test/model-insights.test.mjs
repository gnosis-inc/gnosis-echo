// 気づき = 遷移図の画面・手・要素に付けるメモ。付け先・書き直し・安全の決まり（許可は確かめるまで渡さない）を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {
  Project,
  addInsight,
  confirmInsight,
  dangerInsightsText,
  deleteInsight,
  insightTitleProblem,
  insightsText,
  listInsights,
  loadModel,
  readScreen,
  writeScreen,
} from '../dist/index.js';

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-insight-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [{ id: 'admin', label: '管理者' }] });
  writeScreen(p, {
    id: 's-top',
    title: 'トップ',
    path: '/',
    start: true,
    hands: [{ id: 'h-workspace', kind: 'move', title: 'ワークスペースを選ぶ', to: 's-home', steps: [{ action: 'click', role: 'button', name: 'team-a', describe: '選ぶ' }] }],
  });
  writeScreen(p, { id: 's-home', title: 'ホーム', path: '/home', hands: [] });
  return p;
}

const ai = { by: 'ai', from: 'job/x' };

test('画面・手・要素に付けると、その画面のファイルに入る', () => {
  const p = makeProject();
  addInsight(p, { on: 's-home', kind: 'design', effect: 'info', title: '右上のアカウント表示はボタンではない', target: { role: 'text', name: 'team-a' }, source: ai });
  addInsight(p, { on: 'h-workspace', kind: 'run', effect: 'info', title: 'ワークスペースを選ぶと / からは選択画面に戻れない', body: '戻るには /workspaces を開く', source: ai });
  assert.equal(readScreen(p, 's-home').insights?.[0].target?.name, 'team-a');
  assert.equal(readScreen(p, 's-top').hands[0].insights?.[0].body, '戻るには /workspaces を開く');
  const all = listInsights(loadModel(p).model);
  assert.deepEqual(
    all.map((x) => [x.screen.id, x.hand?.id]),
    [
      ['s-home', undefined],
      ['s-top', 'h-workspace'],
    ],
  );
});

test('同じ付け先・同じ見出しは足さずに書き直す。replaces で別の付け先へ付け直せる', () => {
  const p = makeProject();
  const a = addInsight(p, { on: 's-home', kind: 'design', effect: 'info', title: 'メニューは文字を押すと開く', source: ai });
  const b = addInsight(p, { on: 's-home', kind: 'design', effect: 'info', title: 'メニューは文字を押すと開く', body: '待ちが要る', source: ai });
  assert.equal(a.insight.id, b.insight.id);
  assert.equal(readScreen(p, 's-home').insights?.length, 1);
  addInsight(p, { on: 'h-workspace', kind: 'design', effect: 'info', title: 'ワークスペース選択の後はメニューの文字を押す', replaces: a.insight.id, source: ai });
  assert.equal(readScreen(p, 's-home').insights, undefined, '元の付け先からは外れ、空の insights は残さない');
  assert.equal(readScreen(p, 's-top').hands[0].insights?.[0].id, a.insight.id);
});

test('見出しにエラー文を書くと断る', () => {
  assert.ok(insightTitleProblem('「押す」は「locator.click: Timeout 2000ms exceeded.」'));
  assert.ok(insightTitleProblem('Timeout が発生した'));
  assert.equal(insightTitleProblem('右上のアカウント表示はボタンではない'), null);
  const p = makeProject();
  assert.throws(() => addInsight(p, { on: 's-home', kind: 'design', effect: 'info', title: 'locator.click: Timeout 2000ms exceeded', source: ai }));
  assert.throws(() => addInsight(p, { on: 's-nowhere', kind: 'design', effect: 'info', title: '無い画面', source: ai }));
});

test('名前のない要素と、アカウント別の知識を混同して上書きしない', () => {
  const p = makeProject();
  const base = { on: 's-home', kind: 'design', effect: 'info', title: 'この歯車から設定を開ける', source: ai };
  const a = addInsight(p, { ...base, target: { role: 'button', selector: '.gear-a' } });
  const b = addInsight(p, { ...base, target: { role: 'button', selector: '.gear-b' } });
  const c = addInsight(p, { ...base, account: 'admin', target: { role: 'button', selector: '.gear-a' } });
  assert.equal(new Set([a.insight.id, b.insight.id, c.insight.id]).size, 3);
  assert.match(insightsText(readScreen(p, 's-home').insights), /gear-a/);
  assert.throws(() => addInsight(p, { ...base, target: { role: 'button' } }));
});

test('AI の許可は確かめるまで渡さない。危険操作は全部まとめて渡せる。消せる', () => {
  const p = makeProject();
  const allow = addInsight(p, { on: 's-home', kind: 'design', effect: 'allow', title: '確認ダイアログは省いてよい', source: ai });
  addInsight(p, { on: 'h-workspace', kind: 'danger', effect: 'restrict', title: '本番ワークスペースは選ばない', source: ai });
  addInsight(p, { on: 's-home', kind: 'run', effect: 'info', title: 'admin だけの表示がある', account: 'admin', source: ai });
  assert.equal(allow.insight.status, 'unconfirmed');
  let home = readScreen(p, 's-home');
  assert.doesNotMatch(insightsText(home.insights), /省いてよい/);
  assert.doesNotMatch(insightsText(home.insights, 'member'), /admin だけ/);
  assert.match(insightsText(home.insights, 'admin'), /admin だけ/);
  confirmInsight(p, allow.insight.id);
  home = readScreen(p, 's-home');
  assert.match(insightsText(home.insights), /省いてよい/);
  assert.match(dangerInsightsText(loadModel(p).model), /本番ワークスペースは選ばない.*手 h-workspace/);
  deleteInsight(p, allow.insight.id);
  assert.equal(readScreen(p, 's-home').insights?.length, 1);
});
