/**
 * 変更（PR・コミット）→ 関係するテスト。
 *
 * PR 確認が出した「影響する画面」を、テスト（tests/）に結ぶ。結び方の根拠を行ごとに残す:
 *   route    その項目が通る画面が、変わった画面（テストの route か、人が付けた screens）
 *   part     画面を変えたファイルが画面の部品（.tsx・.vue・pages/ など）
 *   api      画面を変えたファイルが API・サーバー側。画面への影響は推定
 *   estimate 推定（API 経由・種類の分からないファイル・遷移図に無いページ）
 * 推定は推定のまま、確認先が未特定のファイルは未特定のまま残す（成功件数に入れない）。
 * 項目が無い変わった画面は orphans に出し、「行として足す / 今回は見ない」を人に聞く。
 *
 * 項目の型は構造的に受ける（checks.ts の CheckItem と同じ名前のフィールドだけ使う）。
 */

export type RelatedCheckItem = { id: string; number: string; content: string; screens?: string[]; tests?: string[] };
/** PR 確認が出した変わった画面。file はその画面を変えたと判断したファイル（AI の根拠）。無ければ画面だけ */
export type ChangeScreen = { id: string; name: string; file?: string; reason?: string };
export type RelationEvidenceKind = 'route' | 'part' | 'api' | 'estimate';
export type RelationEvidence = { kind: RelationEvidenceKind; detail: string };
export type RelatedRow = {
  item: RelatedCheckItem;
  /** 結んだ画面の id（変わった画面のうち、この項目が通るもの） */
  screens: string[];
  evidence: RelationEvidence[];
  /** 根拠が推定だけ（API 経由・種類の分からないファイル）。人が「足す」で確かなものにできる */
  estimated: boolean;
};
export type OrphanScreen = ChangeScreen & { suggestion: string };
export type ChangeRelations = { rows: RelatedRow[]; orphans: OrphanScreen[]; unmapped: string[] };
export type ChangedFileKind = 'part' | 'api' | 'test' | 'other';

const PART_EXT = /\.(tsx|jsx|vue|svelte|astro|html|erb|haml|slim|blade\.php|twig|css|scss|sass|less)$/i;
/** 画面の部品のフォルダ（フォルダ名で閉じる。screenshot や uix のような前方一致は部品にしない） */
const PART_DIR = /(^|\/)(?:(?:components?|pages?|views?|screens?|ui|layouts?|templates?|widgets?)\/|app\/(?!api))/i;
const API_DIR = /(^|\/)(api|apis|server|backend|routes?|controllers?|handlers?|graphql|resolvers?|services?|usecases?|domain|repositories|models?|migrations?|db|jobs?|workers?|cmd|internal|pkg)\//i;
const API_EXT = /\.(go|py|rb|php|java|kt|rs|cs|scala|ex|exs|sql|proto|graphql|gql)$/i;
const TEST_FILE = /(^|\/)(__tests__|tests?|spec|e2e|cypress|playwright)\/|\.(test|spec|stories)\.[a-z]+$|_test\.go$/i;
const DOC_FILE = /\.(md|mdx|txt|json|ya?ml|lock|toml|ini|svg|png|jpe?g|gif|ico|webp|woff2?|ttf)$|(^|\/)(docs?|\.github)\//i;

/** 変わったファイルの種類。画面の部品か、API・サーバー側か、テストか */
export function classifyChangedFile(file: string): ChangedFileKind {
  if (TEST_FILE.test(file)) return 'test';
  if (PART_EXT.test(file)) return 'part';
  if (API_EXT.test(file)) return 'api';
  if (PART_DIR.test(file)) return 'part';
  if (API_DIR.test(file)) return 'api';
  return 'other';
}

const baseName = (file: string) => file.split('/').pop()!.replace(/\.[a-z0-9]+$/i, '');
const numberOf = (n: string) => { const m = /\d+/.exec(n); return m ? Number(m[0]) : Number.POSITIVE_INFINITY; };
const byNumber = (a: RelatedCheckItem, b: RelatedCheckItem) => numberOf(a.number) - numberOf(b.number) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id);

/** 画面を変えたファイルからの根拠。部品なら確か、API・不明なら推定 */
export function fileEvidence(file: string | undefined): { evidence: RelationEvidence[]; direct: boolean } {
  if (!file) return { evidence: [], direct: true };
  const kind = classifyChangedFile(file);
  if (kind === 'part') return { evidence: [{ kind: 'part', detail: baseName(file) }], direct: true };
  if (kind === 'api') return { evidence: [{ kind: 'api', detail: baseName(file) }, { kind: 'estimate', detail: file }], direct: false };
  return { evidence: [{ kind: 'estimate', detail: file }], direct: false };
}

export type ScreensOf = (item: RelatedCheckItem) => string[];
/** 既定の「通る画面」: 項目に付いた screens だけ（route から付けるのは段 4 の itemsForScreen を渡す） */
export const itemScreens: ScreensOf = (item) => item.screens ?? [];

/**
 * 変わった画面を項目に結ぶ。
 * @param items    テスト（listChecks）
 * @param screens  PR 確認が出した変わった画面（根拠のファイル付き）
 * @param files    PR で変わったファイル全部。画面に結ばれなかったものが unmapped（テスト・文書は除く）
 * @param screensOf 項目が通る画面を返す（既定は項目の screens）
 */
export function relateChecks(items: RelatedCheckItem[], screens: ChangeScreen[], files: string[] = [], screensOf: ScreensOf = itemScreens): ChangeRelations {
  const rows: RelatedRow[] = [];
  const linked = new Set<string>();
  for (const item of [...items].sort(byNumber)) {
    const passes = new Set(screensOf(item));
    const hit = screens.filter((s) => passes.has(s.id));
    if (hit.length === 0) continue;
    const evidence: RelationEvidence[] = [];
    let direct = false;
    const push = (e: RelationEvidence) => { if (!evidence.some((x) => x.kind === e.kind && x.detail === e.detail)) evidence.push(e); };
    for (const s of hit) {
      linked.add(s.id);
      push({ kind: 'route', detail: s.name });
      const fe = fileEvidence(s.file);
      fe.evidence.forEach(push);
      direct ||= fe.direct;
    }
    // 推定の印は、確かな根拠が 1 つでもあれば要らない
    rows.push({ item, screens: hit.map((s) => s.id), evidence: direct ? evidence.filter((e) => e.kind !== 'estimate') : evidence, estimated: !direct });
  }
  rows.sort((a, b) => Number(a.estimated) - Number(b.estimated) || byNumber(a.item, b.item));
  const orphans: OrphanScreen[] = screens.filter((s) => !linked.has(s.id) && fileEvidence(s.file).direct).map((s) => ({ ...s, suggestion: s.reason ?? '' }));
  // 画面に結ばれなかったコード。テスト・文書・素材・設定は確認先を聞かない。
  // 行に結ばれた画面と、行を足すか聞く画面（orphans）のファイルだけを「結ばれた」と数える。推定だけの画面に項目が無ければ、そのファイルは未特定に残して人に判断を求める
  const asked = new Set(orphans.map((o) => o.id));
  const used = new Set(screens.flatMap((s) => (s.file && (linked.has(s.id) || asked.has(s.id)) ? [s.file] : [])));
  const unmapped = files.filter((f) => !used.has(f) && classifyChangedFile(f) !== 'test' && !DOC_FILE.test(f));
  return { rows, orphans, unmapped: [...new Set(unmapped)] };
}

/** 人の決定を重ねる。added は推定を確かな行に、removed は外す。unmappedLinks はファイル → 項目 id（'none' は関係ない） */
export type RelationDecisions = { rows?: Record<string, 'added' | 'removed'>; unmapped?: Record<string, string>; orphans?: Record<string, 'add' | 'skip'> };
export function applyRelationDecisions(relations: ChangeRelations, items: RelatedCheckItem[], decisions: RelationDecisions): ChangeRelations {
  const rowDecisions = decisions.rows ?? {}, links = decisions.unmapped ?? {}, orphanDecisions = decisions.orphans ?? {};
  // 入力の行は書き換えない（同じ base を 2 回渡す呼び手がいる）。行ごとに写してから決定を重ねる
  let rows = relations.rows.filter((r) => rowDecisions[r.item.id] !== 'removed').map((r) => (rowDecisions[r.item.id] === 'added' ? { ...r, estimated: false, evidence: r.evidence.filter((e) => e.kind !== 'estimate') } : { ...r, evidence: [...r.evidence] }));
  // 結んだ先のテストが消えていたら、そのファイルは未特定に戻す（人が決め直せる）
  const missing = new Set<string>();
  for (const [file, itemId] of Object.entries(links)) {
    // 結んだ行も「外す」で外せる（外した行は dismissed に残り、戻せる）
    if (itemId === 'none' || !relations.unmapped.includes(file) || rowDecisions[itemId] === 'removed') continue;
    const item = items.find((i) => i.id === itemId);
    if (!item) {
      missing.add(file);
      continue;
    }
    const existing = rows.find((r) => r.item.id === itemId);
    const ev: RelationEvidence = { kind: 'part', detail: baseName(file) };
    if (existing) { if (!existing.evidence.some((e) => e.kind === ev.kind && e.detail === ev.detail)) existing.evidence.push(ev); existing.estimated = false; }
    else rows.push({ item, screens: [], evidence: [ev], estimated: false });
  }
  rows = rows.sort((a, b) => Number(a.estimated) - Number(b.estimated) || byNumber(a.item, b.item));
  return {
    rows,
    orphans: relations.orphans.filter((o) => !orphanDecisions[o.id]),
    unmapped: relations.unmapped.filter((f) => !(f in links) || missing.has(f)),
  };
}
