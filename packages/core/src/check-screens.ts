import type { Project } from './workspace';
import { findHand, type Model } from './model';
import { listTestGraphs, planTest, type TestPlan } from './test-graph';
import { listChecks } from './checks';
import type { CaseResult } from './schema';

/**
 * テストと、遷移図の画面の対応（設計: Notion「検証表：変更ごとの確認がリリース前の表を埋める」9 章の段階 4・12 章）。
 *
 * - テストの通る画面は、そのテストの route（遷移図の上で通る画面）から読むたびに求める。保存しない（テストを直せば追従する）
 * - tests/<id>.yaml の screens（手で書いた通る画面）があれば、それも足す
 * - 行そのもの（番号・機能・内容…）は checks.ts が tests/ から読み替える
 */

// ---- テストの通る画面 ----

/** テストが遷移図の上で通る道（通る順）。failed は最後の実行で落ちた節の手・画面 */
export type TestRoute = { screens: string[]; hands: string[]; failedHands: string[]; failedScreens: string[] };

/** 展開したテストが遷移図の上で通る道。行き方の手（steps の先頭 route 個の sourceNode）と、節が使った手・出る画面・行き先。遷移図を通らなければ無し */
export function testRouteOnModel(model: Model, plan: Pick<TestPlan, 'units'> | null, last?: Pick<CaseResult, 'units'>): TestRoute | undefined {
  if (!plan) return undefined;
  const r: TestRoute = { screens: [], hands: [], failedHands: [], failedScreens: [] };
  const add = (list: string[], id: string | undefined) => {
    if (id && !list.includes(id)) list.push(id);
  };
  const addHand = (id: string) => {
    const f = findHand(model, id);
    if (!f) return false;
    add(r.screens, f.screen.id);
    add(r.hands, f.hand.id);
    add(r.screens, f.hand.to);
    return true;
  };
  for (const u of plan.units) {
    for (const s of u.steps.slice(0, u.route ?? 0)) {
      // 行き方の先頭は開始画面を開く手（sourceNode は画面の id）
      if (!addHand(s.sourceNode) && model.screens.some((sc) => sc.id === s.sourceNode)) add(r.screens, s.sourceNode);
    }
    add(r.screens, u.at?.from);
    if (u.source.op) addHand(u.source.op);
    add(r.screens, u.at?.to);
    if (last?.units?.some((x) => x.key === u.key && x.status === 'failed')) {
      if (u.source.op && findHand(model, u.source.op)) add(r.failedHands, u.source.op);
      add(r.failedScreens, u.at?.to ?? u.at?.from);
    }
  }
  return r.screens.length > 0 ? r : undefined;
}

/** テストごとの通る画面（テスト id → 画面 id の列）。読めない・遷移図を通らないテストは入らない。tests/ は守りを通して読む */
export function testRouteScreens(project: Project, model: Model): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of listTestGraphs(project, { guard: true })) {
    if (!e.ok) continue;
    const { plan } = planTest(project, e.graph.id);
    const route = testRouteOnModel(plan?.model ?? model, plan);
    if (route) out.set(e.graph.id, route.screens);
  }
  return out;
}

// ---- 行 ↔ 画面 ----

/** 対応を求めるのに要る行の形（checks.ts の CheckItem はこれを満たす）。tests = 流すテスト（節のあるテストは自分自身）、screens = 人が確定した画面 */
export type CheckLinkItem = { id: string; content: string; tests?: string[]; screens?: string[] };

/** 対応に使う行。number・feature は表示の材料 */
export type CheckLinkRow = CheckLinkItem & { number?: string; feature?: string };

/** テスト（listChecks。tests/ の守りを通したテストだけ）を、対応に要る欄だけにする。tests/ をここで読み直さない */
export function checkLinkItems(project: Project): CheckLinkRow[] {
  return listChecks(project).flatMap((e) =>
    e.ok
      ? [
          {
            id: e.item.id,
            content: e.item.content,
            tests: e.item.tests,
            screens: e.item.screens,
            ...(e.item.number ? { number: e.item.number } : {}),
            ...(e.item.feature ? { feature: e.item.feature } : {}),
          },
        ]
      : [],
  );
}

/** 行の通る画面 1 つ。by: human = 人が確定した（テストの screens）、route = テストの route から。tests はその画面を通すテスト */
export type CheckScreenLink = { id: string; by: 'route' | 'human'; tests: string[] };

/** 行の通る画面（人が確定したものが先、次にテストの route から。同じ画面は 1 つにして human を優先） */
export function screensOfItem(item: CheckLinkItem, routes: ReadonlyMap<string, readonly string[]>): CheckScreenLink[] {
  const out: CheckScreenLink[] = [];
  const find = (id: string) => out.find((s) => s.id === id);
  for (const id of item.screens ?? []) if (!find(id)) out.push({ id, by: 'human', tests: [] });
  for (const test of item.tests ?? []) {
    for (const id of routes.get(test) ?? []) {
      const hit = find(id);
      if (hit) {
        if (!hit.tests.includes(test)) hit.tests.push(test);
      } else out.push({ id, by: 'route', tests: [test] });
    }
  }
  return out;
}

/** その画面を通る行（右の欄「この画面」）。by は行がその画面を通る理由 */
export function itemsForScreen<T extends CheckLinkItem>(items: readonly T[], routes: ReadonlyMap<string, readonly string[]>, screenId: string): Array<{ item: T; by: 'route' | 'human'; tests: string[] }> {
  const out: Array<{ item: T; by: 'route' | 'human'; tests: string[] }> = [];
  for (const item of items) {
    const hit = screensOfItem(item, routes).find((s) => s.id === screenId);
    if (hit) out.push({ item, by: hit.by, tests: hit.tests });
  }
  return out;
}
