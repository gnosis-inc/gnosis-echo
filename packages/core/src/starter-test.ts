/**
 * 新しいテスト先に最初から置くテスト（#1435）。何も書かなくても、入口の画面で
 * 押せるものが手前の要素に覆われていないか・文字同士が重なっていないかを確かめる（手は expectNoOverlap）。
 * 置くのはプロジェクトを初めて作るとき（repo.ts の initProject）だけ。既にあるテスト・既にあるプロジェクトには足さない
 */
import fs from 'node:fs';
import { t } from './i18n';
import { readTestGraph, testGraphPath, TestGraph, writeTestGraph } from './test-graph';
import type { Project } from './workspace';

export const STARTER_TEST_ID = 'page-layout';

/** 初期テストの中身。app = Electron のアプリ（起動した窓が入口なので goto を書かない） */
export function starterTestGraph(app = false): TestGraph {
  const check = {
    confirms: t('画面の崩れ'),
    steps: [{ action: 'expectNoOverlap' as const, describe: t('押せないボタンや重なった文字がない') }],
  };
  return TestGraph.parse({
    id: STARTER_TEST_ID,
    title: t('入口の画面で、押せないボタンや文字の重なりがない'),
    purpose: t('テストを書いていない場所でも、手前の要素に覆われて押せないボタン・リンクと、重なって読めない文字を見つける'),
    features: [t('画面の崩れ')],
    nodes: app
      ? [{ id: 'layout', after: [], check: { ...check, waiver: t('起動したアプリの最初の画面をそのまま確かめる（前に操作が無い）') } }]
      : [
          { id: 'open', after: [], steps: [{ action: 'goto', describe: t('テスト先の入口を開く'), path: '' }] },
          { id: 'layout', after: ['open'], check: { ...check, causedBy: 'open' } },
        ],
  });
}

/** 初期テストを置く。同じ名前のファイルがあれば何もしない。置いたら true */
export function writeStarterTest(project: Project): boolean {
  if (fs.existsSync(testGraphPath(project, STARTER_TEST_ID))) return false;
  writeTestGraph(project, starterTestGraph());
  return true;
}

/**
 * テスト先を Electron のアプリに切り替えたとき、初期テストが置いたときのまま（人が手を入れていない）なら
 * アプリ用の形（goto 無し）に書き換える。書き換えたら true
 */
export function adaptStarterTestForApp(project: Project): boolean {
  if (!fs.existsSync(testGraphPath(project, STARTER_TEST_ID))) return false;
  let now: TestGraph;
  try {
    now = readTestGraph(project, STARTER_TEST_ID);
  } catch {
    return false;
  }
  if (JSON.stringify(now) !== JSON.stringify(starterTestGraph())) return false;
  fs.rmSync(testGraphPath(project, STARTER_TEST_ID));
  writeTestGraph(project, starterTestGraph(true));
  return true;
}
