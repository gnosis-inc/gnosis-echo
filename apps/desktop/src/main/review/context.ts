import { t } from '../i18n.ts';
import { Project, DEFAULT_ACCOUNT, graphHasTask, loadModel, readModelLocal, modelToText, screenDetail, listTestGraphs, planTest, listHistoryDays, readHistory, groupHistory, historyForAi, notesForAgents, notesToText } from '@gnosis-echo/core';

export function reviewContext(root: string, account = DEFAULT_ACCOUNT) {
  const project = new Project(root), config = project.readConfig(), { model } = loadModel(project);
  const local = readModelLocal(root, account);
  const tests = listTestGraphs(project).flatMap((entry) => entry.ok ? [{ id: entry.graph.id, title: entry.graph.title, purpose: entry.graph.purpose, features: entry.graph.features, screens: entry.graph.nodes.flatMap((n) => n.use ? [n.use] : []), problems: [
    ...planTest(project, entry.graph.id).problems,
    // 確認で流すテストは AI が選ぶ。タスクの節は人が選んだときだけなので、ここでは流せないものとして見せる
    ...(graphHasTask(project, entry.graph) ? [t('タスクの節があるテストは、人が選んだときだけ流します')] : []),
  ] }] : []);
  const history = listHistoryDays(root).slice(0, 3).reverse().flatMap((day) => groupHistory(readHistory(root, day).filter((r) => r.account === account)).slice(-5).map((section) => historyForAi(section, config.baseUrl).text)).join('\n').slice(-20_000);
  // Never serialize ModelLocal: it contains cookies and storage values. Use the existing AI projection.
  return {
    baseUrl: config.baseUrl, account,
    screens: model.screens.map((s) => ({ id: s.id, name: s.title, path: s.path })),
    map: modelToText(model, local, account, 30_000), history,
    notes: notesToText(notesForAgents(root)).slice(0, 12_000),
    tests,
    detail: (id: string) => {
      const screen = model.screens.find((s) => s.id === id);
      return screen ? screenDetail(model, local, screen, account) : '';
    },
  };
}
export type ReviewContext = ReturnType<typeof reviewContext>;
