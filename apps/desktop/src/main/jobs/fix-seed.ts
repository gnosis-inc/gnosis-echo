import { bindStep, fillValues, findHand, loadModel, planHand, planTest, resolveValues, type Project, type Step, type StepRecord } from '@gnosis-echo/core';
import { t } from '../i18n.ts';

/**
 * テストの実行結果から「直す仕事」の材料を作る。
 *
 * 止まった手の記録（sourceNode = 節の key）から節を当て、節の手の列の中でどの遷移図の手（行き方の移動か、使った操作か）の
 * 何手目で止まったかを求める。直す仕事はその手（遷移図の手）の手順を書き換える案を作る。
 * - prefix: 開始画面を開いた後、その手の直前まで走らせる手（同じアカウントの前の節と、この節の行き方）。値は仕事の符号で埋める
 * - oldSteps / oldFinally: 手の手順と後始末（値を埋めた形）。案は detemplate で {{値}} に戻してから手に書く
 */
export type TestFixSeed = {
  handId: string;
  handTitle: string;
  screenId: string;
  screenTitle: string;
  accountId: string;
  exclusive: boolean;
  prefix: Step[];
  oldSteps: Step[];
  oldFinally: Step[];
  failedIndex: number;
  error: string;
  values: Record<string, string>;
};

const TOKEN_RE = /echo-test-[A-Za-z0-9]+-/g;
const norm = (s: string) => s.replace(TOKEN_RE, 'echo-test-#-');

export function fixSeedForTest(project: Project, testId: string, records: StepRecord[], token: string): TestFixSeed {
  // テストの実行か、操作 1 件だけの実行（id は手の id）か
  const { plan, problems } = findHand(loadModel(project).model, testId) ? planHand(project, testId) : planTest(project, testId);
  if (!plan || problems.length > 0) throw new Error(t('テスト「{id}」は直すところがあります: {problems}', { id: testId, problems: problems.join(' / ') }));
  const failed = records.find((r) => r.status === 'failed');
  if (!failed) throw new Error(t('失敗したステップが見つかりません'));
  if (failed.phase) throw new Error(t('後始末の手で止まっています。後始末は遷移図の操作の cleanup を手で直してください'));
  const unit = plan.units.find((u) => u.key === failed.sourceNode);
  if (!unit) throw new Error(t('止まった手がテストのどの節か分かりません。再実行してから試してください'));
  const mine = records.filter((r) => r.sourceNode === unit.key && !r.phase).sort((a, b) => a.index - b.index);
  const k = mine.findIndex((r) => r.index === failed.index);
  const flatStep = unit.steps[k];
  const values = resolveValues(plan, token);
  // 記録の文は値を埋めた形。計画の文も埋めてから、符号を揃えて比べる
  if (!flatStep || norm(fillValues(flatStep.step.describe, values)) !== norm(failed.describe)) {
    throw new Error(t('テストや遷移図が実行時から変わっているため、対応する手を特定できません。再実行してから試してください'));
  }
  const model = plan.model ?? loadModel(project).model;
  const hit = findHand(model, flatStep.sourceNode);
  if (!hit) throw new Error(t('止まった手「{step}」は遷移図の手ではありません（節に直に書いた手）。テストのファイルを直してください', { step: flatStep.step.describe }));
  const firstOfHand = unit.steps.findIndex((f) => f.sourceNode === hit.hand.id);
  const bind = (steps: Step[]) => steps.map((st) => bindStep(st, values));
  const before = plan.units.slice(0, plan.units.indexOf(unit)).filter((u) => u.account === unit.account);
  const prefix = bind([...before.flatMap((u) => u.steps.map((f) => f.step)), ...unit.steps.slice(0, firstOfHand).map((f) => f.step)]);
  return {
    handId: hit.hand.id,
    handTitle: hit.hand.title,
    screenId: hit.screen.id,
    screenTitle: hit.screen.title,
    accountId: unit.account,
    exclusive: !!plan.exclusive || !!hit.hand.exclusive,
    prefix,
    oldSteps: bind(hit.hand.steps),
    oldFinally: bind(hit.hand.cleanup ?? []),
    failedIndex: k - firstOfHand,
    error: failed.error ?? t('(エラーメッセージなし)'),
    values,
  };
}

/** 値を埋めた手を、{{値}} の形に戻す（長い文字から。符号は {{token}} に） */
export function detemplate(steps: Step[], values: Record<string, string>): Step[] {
  const names = Object.entries(values)
    .filter(([n]) => n !== 'token')
    .sort((a, b) => b[1].length - a[1].length);
  const token = values.token;
  return steps.map((st) => {
    const out: Record<string, unknown> = { ...st };
    for (const [key, v] of Object.entries(out)) {
      if (typeof v !== 'string' || key === 'action' || key === 'valueFrom' || key === 'role') continue;
      let t = v;
      for (const [name, text] of names) if (text) t = t.split(text).join(`{{${name}}}`);
      if (token) t = t.split(`echo-test-${token}-`).join('echo-test-{{token}}-');
      out[key] = t;
    }
    return out as Step;
  });
}
