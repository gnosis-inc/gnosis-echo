/**
 * テストを表の列（番号・機能・ロール・内容・新機能・流すテスト）に読み替える（ファイルは持たない）。
 *
 * ここは tests/ の読み替えだけで、テスト ↔ 画面の対応（check-screens.ts）と PR の確認の「関係するテスト」・リリース候補が使う。
 * 判定（済・未・修正…）は持たない（2026-11-09 検証表をやめた。表は各自のエクセルで管理し、echo はその中のテストだけ）。
 */
import type { Project } from './workspace';
import { listTestGraphs, tagsOf, type TestGraph } from './test-graph';
import { t } from './i18n';

/** 新機能の印のタグ */
export const NEW_TAG = 'new';

/** テスト 1 本を表の列に読み替えたもの */
export type CheckItem = {
  /** テストの id */
  id: string;
  /** 表の番号。"3-1" や "①" のこともあるので文字のまま（数で書いてあっても文字にそろえる）。無ければ空（並びは後ろ） */
  number: string;
  /** 機能（features を「 / 」でつなぐ） */
  feature: string;
  /** 節が「誰として」動くか（節の as と、use で呼ぶテストの as。重複なし） */
  as: string[];
  /** 内容（確かめること）= テストの題 */
  content: string;
  /** 新機能の印 = タグ new */
  newFeature: boolean;
  /** 人が確定した通る画面（tests/<id>.yaml の screens）。節のあるテストが通る画面は route から求める（check-screens.ts） */
  screens: string[];
  /** 流すテスト（自分自身） */
  tests: string[];
};

export type CheckEntry = { ok: true; item: CheckItem } | { ok: false; file: string; error: string };

/**
 * 節の「誰として」（as）を、use で呼ぶ別のテストの分までたどって集める。
 * たどる先は tests（守りを通して読めたテストだけ）。ここで tests/ を読み直さない（参照先が特殊なファイルでも止まらない）。
 * 遷移図の手のアカウントや既定のアカウントはここでは分からないので入れない（それは実行の計画が決める）
 */
export function accountsOf(graph: TestGraph, tests: ReadonlyMap<string, TestGraph>, seen = new Set<string>()): string[] {
  if (seen.has(graph.id)) return [];
  seen.add(graph.id);
  const out: string[] = [];
  for (const n of graph.nodes) {
    if (n.as) out.push(n.as);
    const child = n.use && !n.steps && !n.check ? tests.get(n.use) : undefined;
    if (child) out.push(...accountsOf(child, tests, seen));
  }
  return [...new Set(out)];
}

/** テスト 1 本を表の列に。tests は守りを通して読めたテスト（use で呼ぶ先の as を引くため。無ければ節の as だけ） */
export function checkItemOf(graph: TestGraph, tests: ReadonlyMap<string, TestGraph> = new Map()): CheckItem {
  const as = accountsOf(graph, tests);
  return {
    id: graph.id,
    number: graph.number === undefined ? '' : String(graph.number),
    feature: graph.features.join(' / '),
    as,
    content: graph.title,
    newFeature: tagsOf(graph).includes(NEW_TAG),
    screens: graph.screens ?? [],
    tests: [graph.id],
  };
}

/**
 * テストを表の列に読み替えた一覧。読めないテストは壊れた 1 件として返す（画面を落とさない。理由に手元のパスは入れない）。
 * tests/ のリンク・特殊なファイル・大きすぎるファイルは読まない（guard。実行の読み取りとは別で、実行の範囲は変えない）。
 * 同じ id を名乗るファイルが複数あれば、どれも行にせず壊れた件として出す（画面の対応はテストの id に付くので、別のファイルが横取りしない）
 */
export function listChecks(project: Project): CheckEntry[] {
  const entries = listTestGraphs(project, { guard: true });
  const files = new Map<string, string[]>();
  const tests = new Map<string, TestGraph>();
  for (const e of entries) {
    if (!e.ok) continue;
    files.set(e.graph.id, [...(files.get(e.graph.id) ?? []), e.file ?? `${e.graph.id}.yaml`]);
    tests.set(e.graph.id, e.graph);
  }
  return entries.flatMap((e): CheckEntry[] => {
    if (!e.ok) return [e];
    const dup = files.get(e.graph.id) ?? [];
    if (dup.length > 1) {
      return [{ ok: false, file: e.file ?? `${e.graph.id}.yaml`, error: t('テストの id {id} が複数のファイルにあります（{files}）。読みません', { id: e.graph.id, files: dup.join(', ') }) }];
    }
    return [{ ok: true, item: checkItemOf(e.graph, tests) }];
  });
}

/** 番号の自然順（数字は数として比べる: "2" < "10"、"3-1" < "3-2"）。番号の無い行は後ろ。同じなら id */
export function sortChecks<T extends Pick<CheckItem, 'id' | 'number'>>(items: readonly T[]): T[] {
  const cmp = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
  return [...items].sort((a, b) => {
    if ((a.number === '') !== (b.number === '')) return a.number === '' ? 1 : -1;
    return cmp.compare(a.number, b.number) || cmp.compare(a.id, b.id);
  });
}
