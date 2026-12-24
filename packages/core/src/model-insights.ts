import { t, tc } from './i18n';
import { findHand, findScreen, loadModel, newModelId, writeScreen, writeScreensLocalFirst, ModelInsight, type Model, type ModelHand, type ModelScreen } from './model';
import type { Project } from './workspace';

/**
 * 気づきの読み書き（設計: Notion「気づきを遷移図に付ける」）。
 *
 * 気づきは遷移図の画面か手に付ける（`model/screens/<画面 id>.yaml` の `insights:`）。画面の要素の話は画面に付けて target で指す。
 * どこにも付かない全体の話だけを note（notes.ts）に残す。
 * 安全の決まりは note と同じ: AI が書いた許可は人が確かめるまで渡さない。危険操作は、その画面に行く前から渡す。
 */

export const INSIGHT_KIND_LABEL: Record<ModelInsight['kind'], string> = { danger: t('危険操作'), design: t('作成時の気づき'), run: t('実行時の注意'), security: t('セキュリティ') };

/** 気づきと、その付け先 */
export type PlacedInsight = { insight: ModelInsight; screen: ModelScreen; hand?: ModelHand };

/** 付け先: 画面か手の id */
type Owner = { screen: ModelScreen; hand?: ModelHand; list: ModelInsight[] };

function ownerOf(model: Model, id: string): Owner | undefined {
  const screen = findScreen(model, id);
  if (screen) return { screen, list: (screen.insights ??= []) };
  const hit = findHand(model, id);
  if (hit) return { screen: hit.screen, hand: hit.hand, list: (hit.hand.insights ??= []) };
  return undefined;
}

/** 気づきを持つ画面・手（id から） */
function findInsight(model: Model, id: string): (PlacedInsight & { list: ModelInsight[] }) | undefined {
  for (const screen of model.screens) {
    const s = screen.insights?.find((i) => i.id === id);
    if (s) return { insight: s, screen, list: screen.insights as ModelInsight[] };
    for (const hand of screen.hands) {
      const h = hand.insights?.find((i) => i.id === id);
      if (h) return { insight: h, screen, hand, list: hand.insights as ModelInsight[] };
    }
  }
  return undefined;
}

/** 空になった insights は書かない（YAML に `insights: []` を残さない） */
function tidy(screen: ModelScreen): void {
  if (screen.insights?.length === 0) delete screen.insights;
  for (const h of screen.hands) if (h.insights?.length === 0) delete h.insights;
}

/** 見出しがエラー文の写しか（何が分かったかが読めない見出しは断る） */
export function insightTitleProblem(title: string): string | null {
  const s = title.trim();
  if (!s) return t('見出しが空です');
  if (/locator\.|Timeout|exceeded|Error:/i.test(s)) return t('見出しにエラー文を書かない。分かった事実を一行で書き、エラー文は本文の根拠に回す');
  if (s.length > 120) return t('見出しは 120 文字まで。詳しいことは本文に書く');
  return null;
}

export type NewInsight = {
  /** 付け先（画面 id か手の id） */
  on: string;
  kind: ModelInsight['kind'];
  effect: ModelInsight['effect'];
  title: string;
  body?: string;
  target?: ModelInsight['target'];
  account?: string;
  source: ModelInsight['source'];
  /** 書き直す気づきの id（同じ付け先の似た気づき） */
  replaces?: string;
};

/**
 * 気づきを付けて画面のファイルを書く。同じ付け先に同じ見出し・同じ要素の気づきがあれば、足さずに書き直す。
 * AI が書いた許可は unconfirmed で始まる。replaces が別の付け先の気づきなら、元から外して付け直す
 */
export function addInsight(project: Project, input: NewInsight): PlacedInsight {
  const problem = insightTitleProblem(input.title);
  if (problem) throw new Error(problem);
  const { model } = loadModel(project);
  const owner = ownerOf(model, input.on);
  if (!owner) throw new Error(t('「{on}」は遷移図にありません（画面 s-… か手 h-… の id）', { on: input.on }));
  const sameTarget = (i: ModelInsight) =>
    (i.target?.role ?? '') === (input.target?.role ?? '') &&
    (i.target?.name ?? '') === (input.target?.name ?? '') &&
    (i.target?.selector ?? '') === (input.target?.selector ?? '');
  const old = input.replaces ? findInsight(model, input.replaces) : undefined;
  if (input.replaces && !old) throw new Error(t('書き直す気づき「{id}」が見つかりません', { id: input.replaces }));
  const same = old?.insight ?? owner.list.find((i) => i.title.trim() === input.title.trim() && sameTarget(i) && i.account === input.account);
  const insight = ModelInsight.parse({
    id: same?.id ?? newModelId('insight'),
    kind: input.kind,
    effect: input.effect,
    title: input.title.trim(),
    ...(input.body?.trim() ? { body: input.body.trim() } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(input.account ? { account: input.account } : {}),
    status: input.effect === 'allow' && input.source.by === 'ai' ? 'unconfirmed' : 'active',
    source: input.source,
    at: new Date().toISOString(),
  });
  const touched = new Set<ModelScreen>([owner.screen]);
  if (old && old.list !== owner.list) {
    old.list.splice(old.list.indexOf(old.insight), 1);
    touched.add(old.screen);
  }
  const at = owner.list.findIndex((i) => i.id === insight.id);
  if (at >= 0) owner.list[at] = insight;
  else owner.list.push(insight);
  for (const s of touched) tidy(s);
  // 手元に置く気づき（security）が絡むなら、手元を書けてから共有を書く（書けなければどちらも変えずに投げる）
  if (insight.kind === 'security' || old?.insight.kind === 'security') writeScreensLocalFirst(project, [...touched]);
  else for (const s of touched) writeScreen(project, s);
  return { insight, screen: owner.screen, ...(owner.hand ? { hand: owner.hand } : {}) };
}

/** 人が確かめた（許可の気づきを効かせる・古い印を外す） */
export function confirmInsight(project: Project, id: string): PlacedInsight {
  const { model } = loadModel(project);
  const hit = findInsight(model, id);
  if (!hit) throw new Error(t('気づき「{id}」が見つかりません', { id }));
  hit.insight.status = 'active';
  if (hit.insight.kind === 'security') writeScreensLocalFirst(project, [hit.screen]);
  else writeScreen(project, hit.screen);
  return { insight: hit.insight, screen: hit.screen, ...(hit.hand ? { hand: hit.hand } : {}) };
}

export function deleteInsight(project: Project, id: string): void {
  const { model } = loadModel(project);
  const hit = findInsight(model, id);
  if (!hit) return;
  hit.list.splice(hit.list.indexOf(hit.insight), 1);
  tidy(hit.screen);
  if (hit.insight.kind === 'security') writeScreensLocalFirst(project, [hit.screen]);
  else writeScreen(project, hit.screen);
}

/** 遷移図の気づき全部（画面の順、画面の気づき → 手の気づき） */
export function listInsights(model: Model): PlacedInsight[] {
  const out: PlacedInsight[] = [];
  for (const screen of model.screens) {
    for (const insight of screen.insights ?? []) out.push({ insight, screen });
    for (const hand of screen.hands) for (const insight of hand.insights ?? []) out.push({ insight, screen, hand });
  }
  return out;
}

/** AI に渡してよい気づきか（確かめていない許可は渡さない。アカウント限定は一致するときだけ） */
export function insightForAgents(i: ModelInsight, account?: string): boolean {
  // 受動の確認はこの PC の表示だけ。サイト側の名前や場所を AI や共有用の文へ渡さない。
  if (i.kind === 'security') return false;
  if (i.account && account && i.account !== account) return false;
  if (i.status === 'unconfirmed') return false;
  if (i.effect === 'allow' && i.status !== 'active') return false;
  return true;
}

/** 一行の形（AI・CLI に見せる） */
export function insightLine(i: ModelInsight): string {
  const tags = [INSIGHT_KIND_LABEL[i.kind], ...(i.status === 'stale' ? [t('要確認')] : i.status === 'unconfirmed' ? [t('未確認')] : []), ...(i.account ? [i.account] : [])].join(tc('list', '・'));
  const target = i.target ? `${i.target.role}${i.target.name ? tc('after', '「{v}」', { v: i.target.name }) : ` (${i.target.selector})`}: ` : '';
  return `- [${tags}] ${target}${i.title}${i.body ? ` — ${i.body.replace(/\n+/g, ' ')}` : ''}${t('（{v}）', { v: i.id })}`;
}

/** 画面・手に付いた、渡してよい気づきの行。無ければ空 */
export function insightsText(list: ModelInsight[] | undefined, account?: string): string {
  return (list ?? [])
    .filter((i) => insightForAgents(i, account))
    .map(insightLine)
    .join('\n');
}

/** 危険操作の気づき全部（その画面に行く前から守るので、最初のメッセージに載せる） */
export function dangerInsightsText(model: Model, account?: string): string {
  return listInsights(model)
    .filter((p) => p.insight.kind === 'danger' && insightForAgents(p.insight, account))
    .map((p) => `${insightLine(p.insight)}${t(' — 画面 {id}「{title}」', { id: p.screen.id, title: p.screen.title })}${p.hand ? t('の手 {id}「{title}」', { id: p.hand.id, title: p.hand.title }) : ''}`)
    .join('\n');
}
