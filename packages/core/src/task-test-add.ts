import fs from 'node:fs';
import crypto from 'node:crypto';
import type { Project } from './workspace';
import { TestTask, deleteTestGraph, planTest, testsDir, writeTestGraph } from './test-graph';
import { normalizeTags } from './test-tags';
import { t } from './i18n';

/** 画面と会話の AI から、タスクの節 1 つだけのテストを足す入力 */
export type TaskTestInput = {
  goal: string;
  persona: string;
  /** 最初に開く所（/settings のような相対か URL）。無ければテスト先のトップ */
  start?: string;
  /** 題。無ければ「タスク: 目的の頭 40 字」 */
  title?: string;
  limits?: { minutes?: number; actions?: number; tokens?: number };
  tags?: string[];
};

const shortOf = (text: string, max = 40) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** 使われていない id（task-<6 文字>）を決める */
function freeId(project: Project): string {
  for (let i = 0; i < 20; i++) {
    const id = `task-${crypto.randomBytes(4).toString('hex').slice(0, 6)}`;
    if (!fs.existsSync(`${testsDir(project)}/${id}.yaml`)) return id;
  }
  throw new Error(t('テストの id を決められませんでした'));
}

/**
 * タスクの節 1 つだけのテストを検査して保存する（#1002 の続き）。入力を空白で整え、形が合わない・planTest が直すところを
 * 出すときは書かずに理由を投げる（画面にも会話の AI にもそのまま返せる文）。保存したテストの id と題を返す
 */
export function addTaskTest(project: Project, input: TaskTestInput): { id: string; title: string } {
  const parsed = TestTask.safeParse({
    goal: input.goal,
    persona: input.persona,
    start: input.start?.trim() || '/',
    ...(input.limits && Object.keys(input.limits).length ? { limits: input.limits } : {}),
  });
  if (!parsed.success) {
    const names: Record<string, string> = { goal: t('目的'), persona: t('役柄'), start: t('始める画面'), limits: t('上限') };
    throw new Error(parsed.error.issues.map((i) => `${names[String(i.path[0])] ?? String(i.path.join('.'))}: ${i.message}`).join('\n'));
  }
  const tags = normalizeTags(input.tags ?? []);
  if (tags.issues.length) throw new Error(tags.issues.join('\n'));
  const task = parsed.data;
  const id = freeId(project);
  const title = input.title?.trim() || t('タスク: {goal}', { goal: shortOf(task.goal) });
  writeTestGraph(project, {
    id,
    title,
    purpose: task.goal,
    // 機能は題と同じ名前 1 つ。タスクの節がその機能の「できた / できなかった」を決める（確認の節を別に足さなくてよい）
    features: [title],
    nodes: [{ id: 'try', after: [], task: { ...task, confirms: title } }],
    ...(tags.tags.length ? { tags: tags.tags } : {}),
  });
  const { plan, problems } = planTest(project, id);
  if (!plan || problems.length > 0) {
    deleteTestGraph(project, id);
    throw new Error(`${t('テストの形に直すところがあります（保存していません）:')}\n${problems.map((m) => `- ${m}`).join('\n')}`);
  }
  return { id, title };
}
