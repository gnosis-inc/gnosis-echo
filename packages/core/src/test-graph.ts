import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { DEFAULT_ACCOUNT, Step, WebUrl, type FlatStep } from './schema';
import { allowsAccount, findHand, findScreen, loadModel, routeTo, screenMarks, withoutLocalInsights, type Model, type ScreenMark, type StateReset } from './model';
import type { Project } from './workspace';
import { DEVICE_IDS, type Device } from './device';
import { normalizeTags } from './test-tags';
import { t } from './i18n';
import { writeYamlKeeping } from './yaml-keep';

/**
 * テスト = 操作と確認を、順序と前後関係のある DAG でつないだもの（設計: Notion「テストを「操作の地図を辿るルート」にする設計」）。
 *
 * - 操作: 1 人のアカウントとして 1 つのことをやり切る手の列。`cases/` のノード（今までの木）がそのまま操作として読める
 * - 確認: 前の操作が作った・変えたものを名指しして、期待どおりかを見る。値（`{{chat}}`）か原因の操作（causedBy）を持つ
 * - 値: 操作が作ったものの名前。後ろの操作・確認へ `{{名前}}` で渡す。`{{token}}` は実行ごとの符号
 * - 枝の中に枝: 節は別のテストを use できる（展開して 1 本の DAG にする）
 *
 * 置き場所は `tests/<id>.yaml`。1 本のテストは 1 回の実行で、アカウントごとのブラウザを開いたまま持ち回り、
 * DAG の順に 1 節ずつ走らせる（ランナー側）。ここは型・読み書き・整合の検査・実行順への展開・結果の集計だけ。
 */

const Id = z.string().regex(/^[A-Za-z0-9._-]+$/, t('id は英数字と . _ - のみ'));
const ValueName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, t('値の名前は英字・数字・_ のみ'));

export const TestCheck = z.object({
  /** どの機能を確かめるか（テストの features のどれか） */
  confirms: z.string().min(1),
  /** 確認の手（expect… を 1 つ以上。そこへ行くための手を前に置いてもよい） */
  steps: z.array(Step).min(1),
  /** この確認が見る変化を起こした操作（節の id）。効き目の確認は、この操作の前に同じ確認をして落ちることを見る */
  causedBy: z.string().optional(),
  /** 対になる確認（「無い → 有る」の「有る」側）。否定の確認はこれか causedBy を持つ */
  pairOf: z.string().optional(),
  /** 効き目を確かめられない理由（前の状態に戻れない等）。人が認めたときだけ書く */
  waiver: z.string().min(1).optional(),
});
export type TestCheck = z.infer<typeof TestCheck>;

/** タスクの節の止める条件の既定と上限（設計: Notion「AI にタスクを頼み、やってみた結果と感想をもらうテスト」2 章） */
export const TASK_LIMITS = {
  default: { minutes: 10, actions: 50, tokens: 2_000_000 },
  max: { minutes: 60, actions: 300, tokens: 10_000_000 },
} as const;

/**
 * タスク = 手順を書かず、目的と利用者の役柄だけを書く節。AI がその人として画面を触り、できた / できなかったと
 * 手数・時間・詰まった所・感想を返す（動かすのはランナー、考えるのはアプリの AI）。
 */
export const TestTask = z.object({
  /** 終わりの状態が分かる 1〜2 文（「〜になっている」で書く） */
  goal: z.string().trim().min(1),
  /** 誰が・何を知っていて・何を知らないか。AI はこの人として振る舞い、感想もこの人の言葉で書く */
  persona: z.string().trim().min(1),
  /** 終わりの見分け方（無ければ goal から判断する） */
  done: z.string().trim().min(1).optional(),
  /** 最初に開く所（/settings のような相対か URL）。無ければ前の節の続きの画面 */
  start: z.string().trim().min(1).optional(),
  /** 止める条件（無ければ TASK_LIMITS.default） */
  limits: z
    .object({
      minutes: z.number().positive().max(TASK_LIMITS.max.minutes).optional(),
      actions: z.number().int().positive().max(TASK_LIMITS.max.actions).optional(),
      tokens: z.number().int().positive().max(TASK_LIMITS.max.tokens).optional(),
    })
    .strict()
    .optional(),
  /** どの機能を確かめるか（テストの features のどれか）。書くと、その機能の結果に「できた / できなかった」が入る */
  confirms: z.string().min(1).optional(),
});
export type TestTask = z.infer<typeof TestTask>;

export const TestGraphNode = z
  .object({
    id: Id,
    title: z.string().optional(),
    /** この節の前に終わっていなければならない節 */
    after: z.array(z.string()).default([]),
    /** 誰として（project.yaml の accounts の id）。無ければ use した操作の as → 前の節 → 既定 */
    as: Id.optional(),
    /**
     * どの端末で（pc か端末の名前）。無ければ前の節の端末（アカウントが替わったら引き継がない）→ 実行の端末。
     * 全部の節が端末を決めているテストは、テストの devices に依らず 1 回だけ走る
     */
    on: z.enum(DEVICE_IDS).optional(),
    /** 遷移図の手（model/）か、別のテスト（tests/）か、操作（cases/ のノード。移し替えまでの古い形）を使う */
    use: Id.optional(),
    /**
     * common = echo 共通のセッション（どのプロジェクトでも使うメール・チャット等のログイン状態）で開いたブラウザで走る。
     * 対象のアカウントのブラウザとは別。外に届いたもの（メール・通知）を画面で確かめる節。goto は絶対 URL で書く
     */
    in: z.literal('common').optional(),
    /** その場に書いた操作の手 */
    steps: z.array(Step).optional(),
    check: TestCheck.optional(),
    /** 目的と役柄だけを書き、AI が利用者として触る節 */
    task: TestTask.optional(),
    /** この節が作る値（名前 → 型紙）。use した操作の makes に足される */
    makes: z.record(ValueName, z.string().min(1)).optional(),
    /** この節で作ったものを消す手。本編の成否に関わらず、作った節の分だけ逆順に走る */
    cleanup: z.array(Step).optional(),
    /**
     * この節が始まる画面（遷移図の画面 id）。書けば前に行き方を足し、その画面と目印を節の前提（計画の needs）にする（#986）。
     * 無ければ前の節が終わった画面。use の節は手の置かれた画面から始まるので書かない
     */
    from: Id.optional(),
  })
  .superRefine((n, ctx) => {
    const kinds = [n.use !== undefined, n.steps !== undefined, n.check !== undefined, n.task !== undefined].filter(Boolean).length;
    if (kinds !== 1) ctx.addIssue({ code: 'custom', message: t('節 {id}: use・steps・check・task のどれか 1 つだけを書く', { id: n.id }) });
    if (n.from && n.use) ctx.addIssue({ code: 'custom', message: t('節 {id}: use の節は手の置かれた画面から始まるので、from は書かない', { id: n.id }) });
    // タスクの節は AI が task.start を開いてから始める。from の行き方の後で開き直すと、from の画面（開いたメニュー等）が消える
    if (n.from && n.task?.start) ctx.addIssue({ code: 'custom', message: t('節 {id}: task.start と from は一緒に書けません（どちらか 1 つで始まる画面を決める）', { id: n.id }) });
    if (n.from && n.in === 'common') ctx.addIssue({ code: 'custom', message: t('節 {id}: in: common の節に from は書けません（遷移図は対象のサービスの画面）', { id: n.id }) });
  });
export type TestGraphNode = z.infer<typeof TestGraphNode>;

export const TestGraph = z.object({
  id: Id,
  title: z.string().min(1),
  /** このテストで何を確かめたいか（人が読む 1〜2 文） */
  purpose: z.string().min(1),
  /** 確かめる機能。結果は機能ごとに返す */
  features: z.array(z.string().min(1)).min(1),
  /** 節（1 つ以上） */
  nodes: z.array(TestGraphNode),
  /**
   * このテストを流す端末（pc か端末の名前。並びの順に走る）。無ければ主の端末（project.yaml の devices の先頭）だけ。
   * プロジェクトに端末を足しても、ここに書いたテストしかその端末では流れない（#981）。端末を決めていない節がある
   * テストにだけ効く（全部の節が on なら 1 回だけ）
   */
  devices: z
    .array(z.enum(DEVICE_IDS))
    .min(1)
    .refine((d) => new Set(d).size === d.length, t('同じ端末が 2 回あります'))
    .optional()
    .describe(t('流す端末（pc・"iPhone 15" など）。無ければ主の端末（project.yaml の devices の先頭）だけで流す。全部の節が on を書いたテストには効かず 1 回だけ走る')),
  /** 共有の状態を変えるので、他のテストと同時に走らせない */
  exclusive: z.boolean().optional(),
  baseUrl: WebUrl.optional(),
  /** 検証チームの表の番号（表との突き合わせに使う。「1-1」のような枝番は文字のまま） */
  number: z.union([z.number().int().nonnegative(), z.string().min(1)]).optional(),
  /** 出どころ（表からの取り込みなど）。file はファイルの名前だけ、パスは書かない */
  origin: z
    .object({
      by: z.enum(['import', 'human', 'ai']),
      file: z.string().optional(),
      sheet: z.string().optional(),
      /** 表の行（1 始まり） */
      row: z.number().int().positive().optional(),
      at: z.string(),
    })
    .optional(),
  /** 手で書いた通る画面（遷移図の画面 id。route に足す。check-screens.ts） */
  screens: z.array(Id).optional(),
  /**
   * タグ（グループ = タグ。`run --tag smoke` で選ぶ。project.yaml に名前付きの一覧は持たない）。
   * 形は normalizeTags で決める（読むときに整え、合わないものは落として注意に出す。テストは走らせられる）。
   * 手で書いた YAML の書き間違い（`tags: smoke`・`tags: [123]`・`tags: [smoke, 2024]`）でテスト全体が読めなく
   * ならないよう、ここでは緩く受ける: 1 つだけ書いた値は 1 要素の配列に、要素は何でも通して normalizeTags に任せる
   */
  tags: z
    .preprocess((v) => (v === undefined || v === null ? undefined : Array.isArray(v) ? v : [v]), z.array(z.unknown()).optional())
    .describe(t('タグ（英数字と - _ だけ・小文字。run --tag <名> で選ぶ）')),
}).superRefine((g, ctx) => {
  if (g.nodes.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['nodes'], message: t('節が 1 つもありません') });
  }
});
export type TestGraph = z.infer<typeof TestGraph>;

// ---- タグ ----
// タグの形（normalizeTag / normalizeTags / hasAllTags と上限）は test-tags.ts の 1 か所で決める（fs に依らないので画面からも読む）

/** テストの（整えた）タグ。形に合わないものは入らない */
export function tagsOf(graph: Pick<TestGraph, 'tags'>): string[] {
  return normalizeTags(graph.tags).tags;
}

/** 実行順に並べた 1 節（入れ子は展開済み。key は「外の節/中の節」） */
export type PlanUnit = {
  key: string;
  title: string;
  kind: 'op' | 'check' | 'task';
  account: string;
  /** この節を開く端末。無ければ実行の端末（テストを端末ごとに走らせる分） */
  device?: Device;
  after: string[];
  steps: FlatStep[];
  cleanup: FlatStep[];
  makes: Record<string, string>;
  check?: { confirms: string; causedBy?: string; pairOf?: string; waiver?: string; negative: boolean };
  /** タスクの節（steps は空。ランナーが AI に 1 手ずつ頼まれて動かす）。limits は既定で埋めてある */
  task?: Omit<TestTask, 'limits'> & { limits: { minutes: number; actions: number; tokens: number } };
  /** どのテストのどの節から来たか・使った操作 */
  source: { test: string; node: string; op?: string };
  /** 遷移図の手を使った節: 出る画面と行き先の画面（分からなければ to は無い） */
  at?: { from: string; to?: string };
  /** steps の先頭のうち、遷移図から求めた行き方の手の数 */
  route?: number;
  /**
   * この節が始まる前に居るはずの画面と、その目印（#986）。行き方の後・節の手の前の画面を見分けるためのもの。
   * 目印の devices は端末の条件（ランナーが節を開いた端末で絞る）。画面が分からない・目印が選べない節には無い
   */
  needs?: { screen: string; title: string; marks: ScreenMark[] };
};

export type TestPlan = {
  id: string;
  title: string;
  purpose: string;
  /** 確かめる機能（入れ子のテストの機能も含む） */
  features: string[];
  units: PlanUnit[];
  exclusive?: boolean;
  baseUrl?: string;
  /** テストに書いた流す端末（無ければ主の端末だけ。{@link runDevices}） */
  devices?: Device[];
  /** 整えたタグ（形に合わないものは落として warnings に出してある。空なら無し） */
  tags: string[];
  /** 遷移図の手を使ったテストだけ: 行き方を求め直すための遷移図 */
  model?: Model;
};

/** 読めないファイルでも、題名が書いてあれば title に入れる（一覧でファイル名だけ並ばないように） */
export type TestGraphEntry = { ok: true; graph: TestGraph; file?: string } | { ok: false; file: string; error: string; title?: string };

const VALUE_RE = /\{\{\s*((?:env|secret)\.[A-Za-z0-9_.-]+|[A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
/** 実行ごとの符号の値の名前 */
export const TOKEN_VALUE = 'token';
/**
 * 環境ごとの値 `{{env.名前}}`（#1072）。環境変数 GNOSIS_ECHO_ENV_<名前> → project.yaml の env の順に読む（run-env.ts）。
 * 秘密は `{{}}` では差し込まない（入力は valueFrom）。`{{secret.名前}}` と書かれていたら検査で valueFrom へ案内する
 */
export const ENV_VALUE_PREFIX = 'env.';
const SECRET_VALUE_PREFIX = 'secret.';
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** 実行の外から入る値（節が作らない）か */
const outsideValue = (name: string) => name.startsWith(ENV_VALUE_PREFIX) || name.startsWith(SECRET_VALUE_PREFIX);

/** in: common の節の「アカウント」（実行は echo 共通のセッションのログイン状態で開く。project.yaml のアカウントとは重ならない名前） */
export const COMMON_ACCOUNT = '@common';
const EXPECT = (s: Step) => s.action.startsWith('expect');

// ---- 読み書き ----

export function testsDir(project: Project): string {
  return path.join(project.root, 'tests');
}

export function testGraphPath(project: Project, id: string): string {
  Id.parse(id);
  return path.join(testsDir(project), `${id}.yaml`);
}

/** テストのファイルを読む。名前付きパイプなどの特殊なファイルは待たずに断る（リンク先の普通のファイルは読む） */
function readTestFileText(file: string): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(t('リンクや特殊なファイルはテストとして読みません'));
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export function readTestGraph(project: Project, id: string): TestGraph {
  return TestGraph.parse(YAML.parse(readTestFileText(testGraphPath(project, id))));
}

/**
 * タスクの節（AI が利用者として触る）のあるテストか。入れ子で使うテストの中も見る。
 * こういうテストは AI の量を使い結果も揺れるので、選ばずに流れる道（ぜんぶ実行・時刻のきっかけの「ぜんぶ」・AI が選ぶ確認）では流さない。
 * タグか id で選んだときだけ流す（#1001 の未決 3）。展開しないので一覧の数だけ呼んでも軽い
 */
export function graphHasTask(project: Project, graph: Pick<TestGraph, 'id' | 'nodes'>, seen = new Set<string>()): boolean {
  seen.add(graph.id);
  return graph.nodes.some((n) => {
    if (n.task) return true;
    if (!n.use || seen.has(n.use) || !fs.existsSync(path.join(testsDir(project), `${n.use}.yaml`))) return false;
    try {
      return graphHasTask(project, readTestGraph(project, n.use), seen);
    } catch {
      // 読めない入れ子は planTest が「直すところ」として出す
      return false;
    }
  });
}

export function writeTestGraph(project: Project, graph: TestGraph): void {
  project.checkFormat();
  const parsed = TestGraph.parse(graph);
  fs.mkdirSync(testsDir(project), { recursive: true });
  // 人が書き足したコメント・並びを残し、変わったところだけ書き換える
  writeYamlKeeping(testGraphPath(project, parsed.id), parsed, (raw) => [TestGraph.parse(raw), parsed]);
}

/**
 * タグだけを付け替える（画面のその場の付け外し）。手で書いた YAML のコメントや並びを残すため、
 * ファイル全体を書き直さず tags の項だけを差し替える。形は normalizeTags で整え、合わない・多すぎるものがあれば書かずに断る。
 * 手で上限を超えて書いたテストも、画面には整えた（上限までの）タグが出るので、× で減らせば上限内で保存できる。整えた結果を返す
 */
export function setTestTags(project: Project, id: string, raw: readonly string[]): string[] {
  const next = normalizeTags(raw);
  if (next.issues.length > 0) throw new Error(next.issues.join('\n'));
  editTestFile(project, id, t('リンク先のテストのタグは変更できません'), t('{id}: テストの形が不正なので、タグを付けられません', { id }), (doc) => {
    if (next.tags.length > 0) {
      const seq = doc.createNode(next.tags);
      seq.flow = true;
      doc.set('tags', seq);
    } else {
      doc.delete('tags');
    }
  });
  return next.tags;
}

/**
 * 流す端末だけを付け替える（画面のテストの詳細で、その場で。#981）。タグと同じく devices の項だけを差し替える。
 * 主の端末だけになるなら項を消す（書かない = 主の端末だけ）。並びは端末の一覧の順にそろえる。そろえた結果を返す
 *（空 = 主の端末だけ）
 */
export function setTestDevices(project: Project, id: string, raw: readonly string[], main: Device): Device[] {
  const unknown = raw.filter((d) => !(DEVICE_IDS as readonly string[]).includes(d));
  if (unknown.length > 0) throw new Error(t('端末 "{device}" はありません。使えるのは {list}', { device: unknown[0], list: DEVICE_IDS.join(', ') }));
  const picked = DEVICE_IDS.filter((d) => raw.includes(d));
  if (raw.length > 0 && picked.length === 0) throw new Error(t('流す端末を 1 つ以上選んでください'));
  const next = picked.length === 0 || (picked.length === 1 && picked[0] === main) ? [] : picked;
  editTestFile(project, id, t('リンク先のテストの端末は変更できません'), t('{id}: テストの形が不正なので、端末を変えられません', { id }), (doc) => {
    if (next.length > 0) {
      const seq = doc.createNode(next);
      seq.flow = true;
      doc.set('devices', seq);
    } else {
      doc.delete('devices');
    }
  });
  return next;
}

/**
 * テストのファイルの一部だけを書き換える（コメントや並びを残す）。受け取ったプロジェクトのリンクを経由して他の保存データを
 * 変えない・ハードリンクで共有している実体を書き換えない。書いた後の中身がテストとして読めなければ書かずに断る
 */
function editTestFile(project: Project, id: string, linkMessage: string, shapeMessage: string, edit: (doc: YAML.Document) => void): void {
  project.checkFormat();
  const file = testGraphPath(project, id);
  const expected = path.join(fs.realpathSync(project.root), 'tests', path.basename(file));
  if (fs.lstatSync(testsDir(project)).isSymbolicLink() || fs.lstatSync(file).isSymbolicLink() || fs.realpathSync(file) !== expected) {
    throw new Error(linkMessage);
  }
  // 元の中身を先に読む（リンクをたどらない・ハードリンクで共有している実体を書き換えない）
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  let stat: fs.Stats;
  let text: string;
  try {
    stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink > 1) throw new Error(linkMessage);
    text = fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  const doc = YAML.parseDocument(text);
  if (!YAML.isMap(doc.contents)) throw new Error(shapeMessage);
  edit(doc);
  writeReplacing(file, Buffer.from(doc.toString(), 'utf8'), stat, linkMessage);
}

/**
 * 同じフォルダの一時ファイルに書き切ってから rename で置き換える（途中で落ちても元の本文が残る）。
 * 一時ファイルは元と同じ権限にし、失敗したら消す。置き換える直前に、元のファイルが読んだときと同じ実体かを確かめる
 */
function writeReplacing(file: string, bytes: Buffer, original: fs.Stats, linkMessage: string): void {
  const mode = original.mode & 0o7777;
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.tmp`);
  let fd: number | null = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), mode);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
      if (written === 0) throw new Error(t('テストを保存できませんでした'));
      offset += written;
    }
    // open の mode は umask で削られるので、元の権限に合わせ直す（Windows では読み取り専用の印だけが効く）
    fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    const now = fs.lstatSync(file);
    if (now.isSymbolicLink() || now.dev !== original.dev || now.ino !== original.ino) throw new Error(linkMessage);
    fs.renameSync(tmp, file);
  } catch (e) {
    if (fd !== null) fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** テスト先にあるタグの一覧（使っている本数の多い順 → 名前順）。付けるときの候補 */
export function listTestTags(project: Project): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const e of listTestGraphs(project)) {
    if (!e.ok) continue;
    for (const tag of tagsOf(e.graph)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function deleteTestGraph(project: Project, id: string): void {
  project.checkFormat();
  fs.rmSync(testGraphPath(project, id), { force: true });
}

/** guard のときのテストのファイルの上限（テストを表の列に読む読み取り。プロジェクトは信頼できない入力なので、終端の無い特殊ファイルやリンクは読まず、大きさも切る） */
export const TEST_FILE_MAX_BYTES = 1024 * 1024;

/**
 * 壊れたファイルは例外にせず error として返す（画面を落とさない）。理由に手元のパスは入れない。
 * guard: true（テストを表の列に読む・画面の対応の読み取り）なら、tests/ 自体のリンク・中のリンク・特殊なファイル・大きすぎるものは読まない。
 * 実行（ぜんぶ実行・CLI run）とテストの一覧は guard 無しで、これまでどおり読める範囲を変えない（守りで実行の範囲を黙って狭めない）
 */
export function listTestGraphs(project: Project, opts: { guard?: boolean } = {}): TestGraphEntry[] {
  const dir = testsDir(project);
  if (!fs.existsSync(dir)) return [];
  if (opts.guard && fs.lstatSync(dir).isSymbolicLink()) return [{ ok: false, file: 'tests', error: t('tests/ がリンクなので読みません') }];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
    .sort()
    .map((f) => {
      let raw: unknown;
      try {
        const abs = path.join(dir, f);
        if (opts.guard) {
          const st = fs.lstatSync(abs);
          if (st.isSymbolicLink() || !st.isFile()) throw new Error(t('リンクや特殊なファイルはテストとして読みません'));
          if (st.size > TEST_FILE_MAX_BYTES) throw new Error(t('{kb} KB は大きすぎます（{max} KB まで）', { kb: Math.ceil(st.size / 1024), max: TEST_FILE_MAX_BYTES / 1024 }));
        }
        raw = YAML.parse(readTestFileText(abs));
        return { ok: true as const, graph: TestGraph.parse(raw), file: f };
      } catch (e) {
        const message = (e instanceof Error ? e.message : String(e)).split(dir).join('tests');
        return { ok: false as const, file: f, ...brokenTestHints(raw, message) };
      }
    });
}

/**
 * 読めなかったテストの題名と理由。題名は書いてあれば出す（ファイル名だけでは何のテストか分からない）。
 * 手で確かめるテスト（manual: true・節なし）は 11/10 に無くなった形なので、長い検査の羅列でなく、することを理由にする
 */
export function brokenTestHints(raw: unknown, error: string): { error: string; title?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error };
  const r = raw as Record<string, unknown>;
  const title = typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 200) : undefined;
  const legacyManual = r.manual === true && (!Array.isArray(r.nodes) || r.nodes.length === 0);
  return {
    error: legacyManual ? t('手で確かめるテスト（manual）の古いファイルです。今の echo では走らせられないので、消すか節を書いてください') : error,
    ...(title ? { title } : {}),
  };
}

// ---- 値 ----

/** 文字の中の `{{名前}}` の名前 */
export function valueNames(text: string): string[] {
  return [...text.matchAll(VALUE_RE)].map((m) => m[1]);
}

function stringsOf(step: Step): string[] {
  return Object.entries(step)
    .filter(([k, v]) => typeof v === 'string' && k !== 'action' && k !== 'valueFrom' && k !== 'role')
    .map(([, v]) => v as string)
    // expectAi の見ること（文字の配列）にも値を書ける
    .concat(step.action === 'expectAi' ? step.points : [])
    // request の headers（文字の値と秘密の prefix）にも値を書ける
    .concat(
      step.action === 'request' && step.headers
        ? Object.values(step.headers).flatMap((v) => (typeof v === 'string' ? [v] : v.prefix === undefined ? [] : [v.prefix]))
        : [],
    );
}

/** 手の中で使っている値の名前 */
export function valuesUsed(steps: Step[]): string[] {
  return [...new Set(steps.flatMap((s) => stringsOf(s).flatMap(valueNames)))];
}

/** 文字の `{{名前}}` を値に置き換える。知らない名前は残す（検査で先に弾く） */
export function fillValues(text: string, values: Record<string, string>): string {
  return text.replace(VALUE_RE, (all, name: string) => (name in values ? values[name] : all));
}

/** 手の文字の値を置き換えた写し */
export function bindStep<S extends Step>(step: S, values: Record<string, string>): S {
  const out: Record<string, unknown> = { ...step };
  for (const [k, v] of Object.entries(out)) {
    if (typeof v === 'string' && k !== 'action' && k !== 'valueFrom' && k !== 'role') out[k] = fillValues(v, values);
  }
  if (step.action === 'expectAi') out.points = step.points.map((p) => fillValues(p, values));
  if (step.action === 'request' && step.headers) {
    out.headers = Object.fromEntries(
      Object.entries(step.headers).map(([k, v]) => [k, typeof v === 'string' ? fillValues(v, values) : v.prefix === undefined ? v : { ...v, prefix: fillValues(v.prefix, values) }]),
    );
  }
  return out as S;
}

/** 実行順に makes を評価して、実行 1 回分の値を決める。outside は実行の外から入る値（`env.名前`。型紙からも使える） */
export function resolveValues(plan: TestPlan, token: string, outside: Record<string, string> = {}): Record<string, string> {
  const values: Record<string, string> = { ...outside, [TOKEN_VALUE]: token };
  for (const u of plan.units) {
    for (const [name, tpl] of Object.entries(u.makes)) values[name] = fillValues(tpl, values);
  }
  return values;
}

// ---- 展開と検査 ----

/**
 * 展開と検査の結果。problems が空のときだけ実行してよい。warnings は走らせられるが直したほうがよいもの
 * （古い形の操作を使っている・人の操作を待つ手に頼っている）で、実行は止めない。
 */
export type PlanResult = { plan: TestPlan | null; problems: string[]; warnings: string[] };

/**
 * テストを実行順の節の列に展開し、整合を検査する。問題があっても投げずに problems に並べる
 * （problems が空のときだけ実行してよい）。
 */
export function planTest(project: Project, id: string): PlanResult {
  let root: TestGraph;
  try {
    root = readTestGraph(project, id);
  } catch (e) {
    return { plan: null, problems: [t('{file}: 読み込めません — {error}', { file: id, error: e instanceof Error ? e.message : String(e) })], warnings: [] };
  }
  return planGraph(project, root);
}

/**
 * 遷移図の操作 1 件だけを走らせる計画（画面の「実行」・CLI の run --op）。節 1 つのテストとして展開するので、
 * 行き方・後始末・値はテストと同じに扱う。結果の id は手の id
 */
export function planHand(project: Project, handId: string): PlanResult {
  const hit = findHand(loadModel(project).model, handId);
  if (!hit) return { plan: null, problems: [t('操作「{id}」が遷移図にありません', { id: handId })], warnings: [] };
  return planGraph(
    project,
    {
      id: handId,
      title: hit.hand.title,
      purpose: t('操作「{title}」を 1 件だけ走らせる', { title: hit.hand.title }),
      features: [t('操作')],
      nodes: [{ id: 'op', use: handId, after: [] }],
      ...(hit.hand.exclusive ? { exclusive: true } : {}),
    },
    { checks: false },
  );
}

/**
 * 読み込んだテストを展開する（ファイルを読まない形。planTest / planHand の中身）。
 * opts.checks を false にすると「機能に確認が無い」を問題にしない（操作 1 件だけの実行）
 */
export function planGraph(project: Project, root: TestGraph, opts: { checks?: boolean } = {}): PlanResult {
  const problems: string[] = [];
  const warnings: string[] = [];
  const config = project.readConfig();
  const accounts = new Set([DEFAULT_ACCOUNT, COMMON_ACCOUNT, ...config.accounts.map((a) => a.id)]);
  const units: PlanUnit[] = [];
  const features = new Set<string>();
  let exclusive = !!root.exclusive;
  // タグは読むときに整え、形に合わないものは落として注意にする（走らせられる。CLI の check・一覧・アプリが同じものを見る）
  const tags = normalizeTags(root.tags);
  for (const p of tags.issues) warnings.push(`${root.id}: ${p}`);
  const loaded = loadModel(project);
  let usesModel = false;

  /**
   * 1 本のテストを展開する。entry = 入口の節が待つ key、返り値 = 出口（後ろが待つ）key。
   * 入れ子の中の after は中の key に、中の入口は外の節の after に、外の節を待つ節は中の出口につなぐ。
   */
  const expand = (
    graph: TestGraph,
    prefix: string,
    entry: string[],
    outerAs: string | undefined,
    outerOn: Device | undefined,
    stack: string[],
  ): string[] => {
    graph.features.forEach((f) => features.add(f));
    if (graph.exclusive) exclusive = true;
    const ids = new Set(graph.nodes.map((n) => n.id));
    if (ids.size !== graph.nodes.length) problems.push(`${graph.id}: ${t('節の id が重なっています')}`);
    const exits = new Map<string, string[]>();
    const accountOf = new Map<string, string>();
    const deviceOf = new Map<string, Device | undefined>();
    for (const n of graph.nodes) {
      for (const a of n.after) if (!ids.has(a)) problems.push(t('{graph}/{node}: after の「{a}」がありません', { graph: graph.id, node: n.id, a }));
    }
    // 宣言の順ではなく after の順に展開する（中の key と出口を先に決めるため）
    for (const n of topo(graph.nodes, (n) => n.after.filter((a) => ids.has(a)), (cyc) => problems.push(`${graph.id}: ${t('節が循環しています（{cyc}）', { cyc })}`))) {
      const key = prefix + n.id;
      const after = n.after.length > 0 ? n.after.flatMap((a) => exits.get(a) ?? []) : entry;
      const from = n.after.find((a) => accountOf.get(a));
      const inherited = (from && accountOf.get(from)) ?? outerAs;
      const inheritedOn = from ? deviceOf.get(from) : outerOn;
      // 端末は同じアカウントが続く間だけ引き継ぐ（as で別の人に替わったら、その人は実行の端末で開く）
      const deviceFor = (account: string): Device | undefined => n.on ?? (account === inherited ? inheritedOn : undefined);
      if (n.task && n.in === 'common') problems.push(t('{graph}/{node}: in: common の節には task を書けません（共通のセッションの状態を AI が自由に変えないため）', { graph: graph.id, node: n.id }));
      if (n.use && n.in === 'common') problems.push(t('{graph}/{node}: in: common は use と一緒に使えません（共通のセッションの節は手をその場に書く）', { graph: graph.id, node: n.id }));
      if (n.use && !n.check && !n.steps) {
        const nestedPath = path.join(testsDir(project), `${n.use}.yaml`);
        if (fs.existsSync(nestedPath)) {
          if (stack.includes(n.use)) {
            problems.push(t('{graph}/{node}: テスト「{use}」を入れ子で使い回して循環しています', { graph: graph.id, node: n.id, use: n.use }));
            exits.set(n.id, after);
            continue;
          }
          let inner: TestGraph;
          try {
            inner = readTestGraph(project, n.use);
          } catch (e) {
            problems.push(t('{graph}/{node}: テスト「{use}」が読み込めません — {error}', { graph: graph.id, node: n.id, use: n.use, error: e instanceof Error ? e.message : String(e) }));
            exits.set(n.id, after);
            continue;
          }
          const out = expand(inner, `${key}/`, after, n.as ?? inherited, deviceFor(n.as ?? inherited ?? DEFAULT_ACCOUNT), [...stack, n.use]);
          exits.set(n.id, out);
          const last = units.find((u) => out.includes(u.key));
          if (last) {
            accountOf.set(n.id, last.account);
            deviceOf.set(n.id, last.device);
          }
          continue;
        }
        const hit = findHand(loaded.model, n.use);
        if (hit) {
          usesModel = true;
          const { screen, hand } = hit;
          if (hand.exclusive) exclusive = true;
          // 誰として: 節の as → 手が 1 つのアカウントだけに開いていればそれ → 前の節 → 手の最初のアカウント → 既定
          const only = hand.accounts && hand.accounts.length === 1 ? hand.accounts[0] : undefined;
          const account = n.as ?? only ?? inherited ?? hand.accounts?.[0] ?? DEFAULT_ACCOUNT;
          const title = n.title ?? hand.title;
          const device = deviceFor(account);
          units.push({
            key,
            title,
            kind: 'op',
            account,
            ...(device ? { device } : {}),
            after,
            steps: hand.steps.map((step) => ({ step, sourceNode: hand.id, sourceTitle: hand.title })),
            // 節に書いた後始末と手の後始末は別の流れ（片方が落ちても、もう片方は片づける）
            cleanup: [
              ...(n.cleanup ?? []).map((step) => ({ step, sourceNode: key, sourceTitle: title, chain: `node:${key}` })),
              ...(hand.cleanup ?? []).map((step) => ({ step, sourceNode: key, sourceTitle: title, chain: `hand:${hand.id}` })),
            ],
            makes: { ...(hand.makes ?? {}), ...(n.makes ?? {}) },
            source: { test: graph.id, node: n.id, op: n.use },
            at: { from: screen.id, ...(hand.to ? { to: hand.to } : {}) },
          });
          accountOf.set(n.id, account);
          deviceOf.set(n.id, device);
          exits.set(n.id, [key]);
          continue;
        }
        let flat;
        try {
          flat = project.flattenTest(n.use);
        } catch (e) {
          // ファイルが無いだけなら理由は要らない（ENOENT の文面は PC の絶対パスを含むので画面に出さない）
          const missing = (e as NodeJS.ErrnoException)?.code === 'ENOENT';
          problems.push(
            missing
              ? t('{graph}/{node}: 操作「{use}」がありません', { graph: graph.id, node: n.id, use: n.use })
              : t('{graph}/{node}: 操作「{use}」を読めません（{error}）', { graph: graph.id, node: n.id, use: n.use, error: e instanceof Error ? e.message : String(e) }),
          );
          exits.set(n.id, after);
          continue;
        }
        const op = project.readNode(n.use);
        warnings.push(t('{graph}/{node}: use の「{use}」は古い形の操作（cases/）です。gnosis-echo model import で遷移図に移し、手の id を use に書く', { graph: graph.id, node: n.id, use: n.use }));
        if (flat.exclusive) exclusive = true;
        const account = n.as ?? flat.account ?? inherited ?? DEFAULT_ACCOUNT;
        const device = deviceFor(account);
        units.push({
          key,
          title: n.title ?? flat.title,
          kind: 'op',
          account,
          ...(device ? { device } : {}),
          after,
          steps: flat.steps,
          cleanup: [...(n.cleanup ?? []).map((step) => ({ step, sourceNode: key, sourceTitle: n.title ?? flat.title, chain: `node:${key}` })), ...flat.finally],
          makes: { ...(op.makes ?? {}), ...(n.makes ?? {}) },
          source: { test: graph.id, node: n.id, op: n.use },
        });
        accountOf.set(n.id, account);
        deviceOf.set(n.id, device);
        exits.set(n.id, [key]);
        continue;
      }
      if (n.in === 'common' && n.as) problems.push(t('{graph}/{node}: in: common の節に as は書けません（共通のセッションは対象のアカウントではない）', { graph: graph.id, node: n.id }));
      const account = n.in === 'common' ? COMMON_ACCOUNT : (n.as ?? inherited ?? DEFAULT_ACCOUNT);
      const device = deviceFor(account);
      const title = n.title ?? (n.check ? t('確認: {feature}', { feature: n.check.confirms }) : n.task ? t('タスク: {goal}', { goal: shortText(n.task.goal) }) : n.id);
      const steps = (n.check?.steps ?? n.steps ?? []).map((step) => ({ step, sourceNode: key, sourceTitle: title }));
      // from を書いた節は、use の節と同じく行き方を前に足す。確かめるだけの節は、終わっても同じ画面に居る
      if (n.from) {
        usesModel = true;
        if (!findScreen(loaded.model, n.from)) problems.push(t('{graph}/{node}: from の画面「{screen}」が遷移図にありません', { graph: graph.id, node: n.id, screen: n.from }));
      }
      const fromAt = n.from ? { from: n.from, ...(!n.task && steps.every((f) => EXPECT(f.step)) ? { to: n.from } : {}) } : undefined;
      units.push({
        key,
        title,
        kind: n.check ? 'check' : n.task ? 'task' : 'op',
        account,
        ...(device ? { device } : {}),
        after,
        steps,
        cleanup: (n.cleanup ?? []).map((step) => ({ step, sourceNode: key, sourceTitle: title })),
        makes: { ...(n.makes ?? {}) },
        ...(n.check
          ? {
              check: {
                confirms: n.check.confirms,
                causedBy: n.check.causedBy ? prefix + n.check.causedBy : undefined,
                pairOf: n.check.pairOf ? prefix + n.check.pairOf : undefined,
                waiver: n.check.waiver,
                negative: n.check.steps.filter(EXPECT).every((s) => s.action === 'expectHidden' && !s.appearFirst),
              },
            }
          : {}),
        ...(n.task ? { task: { ...n.task, limits: { ...TASK_LIMITS.default, ...(n.task.limits ?? {}) } } } : {}),
        source: { test: graph.id, node: n.id },
        ...(fromAt ? { at: fromAt } : {}),
      });
      // 共通のセッションの節の後ろは、その前の人を引き継ぐ（共通のセッションは「誰として」ではない）
      if (account !== COMMON_ACCOUNT) {
        accountOf.set(n.id, account);
        deviceOf.set(n.id, device);
      } else if (from) {
        accountOf.set(n.id, accountOf.get(from)!);
        deviceOf.set(n.id, deviceOf.get(from));
      }
      exits.set(n.id, [key]);
    }
    // 出口 = 誰にも待たれていない節の出口
    const waited = new Set(graph.nodes.flatMap((n) => n.after));
    return graph.nodes.filter((n) => !waited.has(n.id)).flatMap((n) => exits.get(n.id) ?? []);
  };

  expand(root, '', [], undefined, undefined, [root.id]);
  let ordered = topo(units, (u) => u.after, (cyc) => problems.push(`${root.id}: ${t('節が循環しています（{cyc}）', { cyc })}`));
  if (usesModel) {
    problems.push(...loaded.problems.map((p) => t('遷移図: {problem}', { problem: p })));
    ordered = withRoutes(ordered, loaded.model, problems);
  }
  checkPlan(ordered, [...features], root.features, accounts, problems, opts.checks !== false);
  warnings.push(...humanWaits(ordered), ...taskStarts(ordered));
  // アプリが対象なら、ブラウザ用の書き方は走らせる前に断る（端末は再現できず、保存した秘密は渡さない）
  if (config.target.kind === 'electron') {
    for (const d of root.devices ?? []) {
      if (d !== 'pc') problems.push(t('{graph}: Electron のアプリでは流す端末（devices）に {device} を書けません', { graph: root.id, device: d }));
    }
    for (const u of units) {
      if (u.device && u.device !== 'pc') problems.push(t('{node}: Electron のアプリでは端末（on）を指定できません', { node: u.key }));
      if (u.account === COMMON_ACCOUNT) problems.push(t('{node}: Electron のアプリでは共通のセッションを使えません', { node: u.key }));
      for (const { step } of [...u.steps, ...u.cleanup]) {
        if ('valueFrom' in step && step.valueFrom) problems.push(t('{node}: Electron のアプリには保存した秘密を入力できません（{name}）', { node: u.key, name: step.valueFrom }));
        // 本体の窓に固定しているので、閉じると戻る先が無い（#1406）
        if (step.action === 'closeTab') problems.push(t('{node}: Electron のアプリでは closeTab（タブを閉じて戻る）を使えません', { node: u.key }));
      }
    }
  } else {
    // page（アプリの中のどのページで動かすか）は本体の窓に固定する Electron のためのもの。Web は新しいタブを追いかける
    for (const u of units) {
      for (const { step } of [...u.steps, ...u.cleanup]) {
        if (step.page) problems.push(t('{node}: page は Electron のアプリのテストだけで使えます（{page}）', { node: u.key, page: step.page }));
      }
    }
  }
  return {
    plan: {
      id: root.id,
      title: root.title,
      purpose: root.purpose,
      features: [...features],
      units: ordered,
      ...(exclusive ? { exclusive: true } : {}),
      ...(root.baseUrl ? { baseUrl: root.baseUrl } : {}),
      ...(root.devices ? { devices: [...root.devices] } : {}),
      tags: tags.tags,
      // この PC だけの気づきは計画（test show --json・plan.json）に入れない
      ...(usesModel ? { model: withoutLocalInsights(loaded.model) } : {}),
    },
    problems,
    warnings,
  };
}

/**
 * このテストを走らせる端末。全部の節が端末を決めていれば 1 回だけ（undefined の 1 件。走らせるときの端末は主の端末だが、
 * どの節も自分の端末で開く）。端末を決めていない節があれば、only（CLI の --device・「テスト@端末」）→ テストの devices →
 * 主の端末（project.yaml の devices の先頭）だけ。プロジェクトに端末を足しただけでは、どのテストも増えない（#981）
 */
export function runDevices(
  plan: Pick<TestPlan, 'units' | 'devices'>,
  projectDevices: readonly Device[],
  only?: Device,
): Array<Device | undefined> {
  if (!plan.units.some((u) => !u.device)) return [undefined];
  if (only) return [only];
  return plan.devices?.length ? [...plan.devices] : [projectDevices[0] ?? 'pc'];
}

/**
 * 人の操作を待つ手に頼っている節。確認の中なら人の目頼みで自動では何も確かめておらず、操作の中の awaitUser は
 * 人が手でやる分（awaitUserInput は --input で渡せるので操作では言わない）。CLI は --auto-continue が無いと止まる
 */
function humanWaits(units: PlanUnit[]): string[] {
  const out: string[] = [];
  for (const u of units) {
    const waits = u.steps.filter((f) => f.step.action === 'awaitUser' || (u.check && f.step.action === 'awaitUserInput')).length;
    if (waits === 0) continue;
    out.push(
      u.check
        ? `${u.key}: ${t('確認に人の操作を待つ手が {n} 個あります。人が見て進めるだけで自動では確かめていないので、expect… で書く', { n: waits })}`
        : `${u.key}: ${t('人の操作を待つ手（awaitUser）が {n} 個あります。CLI では --auto-continue が無いと進まない', { n: waits })}`,
    );
  }
  return out;
}

/** タスクの節の見出し用に、目的を短くする */
function shortText(text: string, max = 40): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/**
 * 同じブラウザになりうる節か。端末を省いた節は実行の端末で開くので、端末を書いた節とも同じブラウザになりうる
 *（どの端末で走るかは実行で決まる。計画では分からないので、なりうるものは同じとみなす）
 */
function mayShareBrowser(a: PlanUnit, b: PlanUnit): boolean {
  return a.account === b.account && (!a.device || !b.device || a.device === b.device);
}

/** タスクの節の後ろで同じブラウザを使う最初の節。AI がどこで終わったかに頼らないよう、決まった画面から始める */
function afterTask(units: PlanUnit[]): Array<{ task: PlanUnit; next: PlanUnit }> {
  const out: Array<{ task: PlanUnit; next: PlanUnit }> = [];
  units.forEach((u, i) => {
    if (u.kind === 'task') return;
    for (let j = i - 1; j >= 0; j--) {
      const prev = units[j];
      if (!mayShareBrowser(prev, u)) continue;
      if (prev.kind === 'task') {
        out.push({ task: prev, next: u });
        break;
      }
      // 確実に同じブラウザの節（同じアカウントで、端末が同じか両方とも省略）が間にあれば、その節が画面を決め直している。
      // 同じになりうるだけの節（片方だけ端末を省略）は、実行の端末によっては別のブラウザなので、その先も探す
      if ((prev.device ?? '') === (u.device ?? '')) break;
    }
  });
  return out;
}

/** 始まる画面の分からないタスクの節（start も、同じブラウザで前に画面を開く節も無い） */
function taskStarts(units: PlanUnit[]): string[] {
  const out: string[] = [];
  units.forEach((u, i) => {
    if (u.kind !== 'task') return;
    // from の節（u.at）は、計画が行き方を前に足すので始まる画面がある
    if (!u.task?.start && !u.at && !units.slice(0, i).some((p) => mayShareBrowser(p, u))) out.push(`${u.key}: ${t('タスクの節が始まる画面がありません（start を書くか、前に画面を開く節を置く）')}`);
  });
  return out;
}

/**
 * 遷移図の手を使う節の前に、その画面までの行き方（移動の手）を入れる。アカウントごとに、前の節が終わった画面から辿る。
 * 画面を動かす確認・その場の手・古い形の操作の後は、いまの画面が分からないので開始画面から辿る。
 * 前に入れた行き方は外してから入れ直す（節を抜いて流し直すときのため）
 */
/** 戻す手の sourceNode の頭（ランナーが同じブラウザで二度流さないために見る） */
export const RESET_SOURCE = 'reset:';

export function withRoutes(units: PlanUnit[], model: Model, problems: string[] = []): PlanUnit[] {
  return withScreens(withRoutesRaw(units, model, problems), model);
}

/** 押す・入れる手に、相手が載っている画面を付ける（ランナーが「画面を飛ばされた」ときに開き直す先） */
function withScreens(units: PlanUnit[], model: Model): PlanUnit[] {
  const mark = (u: PlanUnit) => (f: FlatStep): FlatStep => {
    const screen = screenOfStep(model, f.step, u.account);
    return screen ? { ...f, screen } : f;
  };
  return units.map((u) => ({ ...u, steps: u.steps.map(mark(u)), cleanup: u.cleanup.map(mark(u)) }));
}

/**
 * 手の相手（役割＋名前）が遷移図で載っている画面。載っている画面の path が 1 つに決まるときだけ。
 * 押す・選ぶ手だけ。名前の無い要素・selector だけ・text だけの手は、別の画面の別のものを指しうるので付けない。
 * 載っている画面がメニュー・ダイアログ（path を開いても出ない）なら付けない。
 * path が値や {{}} を含む画面も、開き直す先にならないので付けない
 */
export function screenOfStep(model: Model, step: Step, account: string): FlatStep['screen'] {
  // 入れる手には付けない: ログイン済みで / がホームに直行したとき、ログイン画面を開き直して入れ直すと再ログイン（確認コードの送信・他の端末の追い出し）になる
  if (step.action !== 'click' && step.action !== 'select') return undefined;
  const { role, name } = step;
  if (!role || !name) return undefined;
  // メニュー・ダイアログは path を開いても出てこないので、開き直す先にしない
  const hits = model.screens.filter(
    (s) => (s.kind ?? 'page') === 'page' && allowsAccount(s.accounts, account) && (s.controls ?? []).some((c) => c.role === role && c.name === name),
  );
  const paths = [...new Set(hits.map((s) => s.path))];
  if (paths.length !== 1) return undefined;
  const path = paths[0];
  // 自分のサイトの中の path だけ（//host・/\host は別のホストへ出る）
  if (!/^\/(?![/\\])/.test(path) || /[{}:*]/.test(path)) return undefined;
  const s = hits[0];
  return { id: s.id, path, title: s.title };
}

function withRoutesRaw(units: PlanUnit[], model: Model, problems: string[] = []): PlanUnit[] {
  const browserOf = (u: PlanUnit) => `${u.account}@${u.device ?? ''}`;
  const route = (start: Map<string, string | undefined>, found: string[]) => routeUnits(units, model, start, found);
  if (!model.resets?.length) return route(new Map(), problems);
  // 使う手が変える状態を集め、戻し方があるものをブラウザごとに最初に流す。戻した先の画面から行き方を辿り直す。
  // 辿り直した行き方が別の状態を変えることがあるので、戻す状態が増えなくなるまで繰り返す
  const resetsOf = new Map<string, StateReset[]>();
  const start = new Map<string, string | undefined>();
  for (let round = 0; round <= model.resets.length; round += 1) {
    let grew = false;
    for (const u of route(start, [])) {
      const browser = browserOf(u);
      const states = new Set(u.steps.flatMap((f) => findHand(model, f.sourceNode)?.hand.changes ?? []));
      const have = resetsOf.get(browser) ?? [];
      const more = model.resets.filter((r) => states.has(r.state) && !have.includes(r) && allowsAccount(r.accounts, u.account));
      if (more.length === 0) continue;
      // 流す順はファイルの順
      const next = model.resets.filter((r) => have.includes(r) || more.includes(r));
      resetsOf.set(browser, next);
      start.set(browser, next[next.length - 1].to);
      grew = true;
    }
    if (!grew) break;
  }
  const seen = new Set<string>();
  return route(start, problems).map((u) => {
    const browser = browserOf(u);
    if (seen.has(browser)) return u;
    seen.add(browser);
    const steps = (resetsOf.get(browser) ?? []).flatMap((r) => r.steps.map((step) => ({ step, sourceNode: `${RESET_SOURCE}${r.state}`, sourceTitle: t('開始状態へ戻す: {state}', { state: r.state }) })));
    return steps.length > 0 ? { ...u, steps: [...steps, ...u.steps], route: steps.length + (u.route ?? 0) } : u;
  });
}

function routeUnits(units: PlanUnit[], model: Model, start: Map<string, string | undefined>, problems: string[]): PlanUnit[] {
  const at = new Map(start);
  return units.map((u) => {
    const own = u.steps.slice(u.route ?? 0);
    // 画面はブラウザごと（アカウント × 端末）に進む
    const browser = `${u.account}@${u.device ?? ''}`;
    // 始まる前に居るはずの画面: 遷移図の手・from の節はその画面、ほかは前の節が終わった画面（分かるときだけ）
    const needs = u.account === COMMON_ACCOUNT ? undefined : needsOf(model, u.at?.from ?? at.get(browser), own);
    const base = { ...u, needs };
    if (!needs) delete base.needs;
    if (u.at) {
      const changes = (u.source.op ? findHand(model, u.source.op)?.hand.changes : undefined) ?? [];
      const route = routeTo(model, at.get(browser), u.at.from, u.account, { avoidChanges: changes, ...(u.device ? { device: u.device } : {}) });
      at.set(browser, u.at.to);
      if (!route) {
        problems.push(`${u.key}: ${t('「{account}」が画面「{screen}」へ行く移動が遷移図にありません', { account: u.account, screen: model.screens.find((s) => s.id === u.at?.from)?.title ?? u.at.from })}`);
        return { ...base, steps: own, route: 0 };
      }
      const changedOnRoute = new Set(route.flatMap((f) => findHand(model, f.sourceNode)?.hand.changes ?? []));
      for (const state of changes.filter((s) => changedOnRoute.has(s))) {
        problems.push(`${u.key}: ${t('行き方で既に「{state}」を変えているので、手「{step}」は二重になる。手を置く画面か行き方を直してください', { state, step: String(u.source.op) })}`);
      }
      return { ...base, steps: [...route, ...own], route: route.length };
    }
    // タスクの節は AI がどこで終わるか分からない
    if (u.kind === 'task' || own.some((f) => !EXPECT(f.step))) at.set(browser, undefined);
    // 前に入れた戻す手は外す（入れ直すときに二重にしない）
    return u.route ? { ...base, steps: own, route: 0 } : base;
  });
}

/** 節の前提の画面と目印。節の確認の手が確かめる要素は目印にしない（製品の不具合が前提の欠けに化けるので） */
function needsOf(model: Model, screenId: string | undefined, own: FlatStep[]): PlanUnit['needs'] {
  const screen = screenId ? findScreen(model, screenId) : undefined;
  if (!screen) return undefined;
  const exclude = own.flatMap(({ step }) => {
    const s = step as { action: string; role?: unknown; name?: unknown };
    return EXPECT(step) && typeof s.role === 'string' && typeof s.name === 'string' ? [{ role: s.role, name: s.name }] : [];
  });
  const marks = screenMarks(model, screen.id, { exclude });
  return marks.length > 0 ? { screen: screen.id, title: screen.title, marks } : undefined;
}

/** 安定した位相順（前後関係が無ければ書いた順）。循環した分は後ろに付けて知らせる */
function topo<T extends { key?: string; id?: string }>(items: T[], deps: (t: T) => string[], cycle: (s: string) => void): T[] {
  const keyOf = (t: T) => (t.key ?? t.id) as string;
  const byKey = new Map(items.map((t) => [keyOf(t), t]));
  const done = new Set<string>();
  const out: T[] = [];
  let progressed = true;
  while (out.length < items.length && progressed) {
    progressed = false;
    for (const t of items) {
      const k = keyOf(t);
      if (done.has(k)) continue;
      if (deps(t).every((d) => done.has(d) || !byKey.has(d))) {
        done.add(k);
        out.push(t);
        progressed = true;
      }
    }
  }
  const rest = items.filter((t) => !done.has(keyOf(t)));
  if (rest.length > 0) {
    cycle(rest.map(keyOf).join(' → '));
    out.push(...rest);
  }
  return out;
}

/** 前にある節（after を辿って届く節） */
function ancestorsOf(units: PlanUnit[]): Map<string, Set<string>> {
  const byKey = new Map(units.map((u) => [u.key, u]));
  const memo = new Map<string, Set<string>>();
  const walk = (key: string, trail: Set<string>): Set<string> => {
    const hit = memo.get(key);
    if (hit) return hit;
    const out = new Set<string>();
    if (trail.has(key)) return out;
    trail.add(key);
    for (const a of byKey.get(key)?.after ?? []) {
      out.add(a);
      walk(a, trail).forEach((x) => out.add(x));
    }
    trail.delete(key);
    memo.set(key, out);
    return out;
  };
  units.forEach((u) => walk(u.key, new Set()));
  return memo;
}

/** 実行の外から入る値（{{env.X}}）の書き方の誤り。秘密を {{}} で差し込もうとしていたら valueFrom へ案内する */
function outsideValueProblems(key: string, name: string): string[] {
  if (name.startsWith(SECRET_VALUE_PREFIX)) {
    // URL・セレクタ・確認の文字に入れた秘密は、開いた先のページ（転送・外部スクリプト）や AI に渡る文から外へ出うる
    return [`${key}: ${t('秘密（{name}）は {{}} では書けません。入力欄に入れる秘密は fill の valueFrom を使う', { name })}`];
  }
  const env = name.slice(ENV_VALUE_PREFIX.length);
  return ENV_NAME_RE.test(env) ? [] : [`${key}: ${t('環境の値「{name}」の名前は英字か _ で始まる英数字と _ だけです', { name })}`];
}

/** テストが使う環境ごとの値の名前（{{env.X}} の X） */
export function envValuesUsed(plan: TestPlan): string[] {
  const names = new Set<string>();
  for (const u of plan.units) {
    const texts = [...valuesUsed([...u.steps, ...u.cleanup].map((f) => f.step)), ...Object.values(u.makes).flatMap(valueNames)];
    if (u.task) texts.push(...[u.task.goal, u.task.persona, u.task.done ?? '', u.task.start ?? ''].flatMap(valueNames));
    texts.filter((n) => n.startsWith(ENV_VALUE_PREFIX)).forEach((n) => names.add(n.slice(ENV_VALUE_PREFIX.length)));
  }
  return [...names].sort();
}

function checkPlan(units: PlanUnit[], features: string[], rootFeatures: string[], accounts: Set<string>, problems: string[], needChecks = true): void {
  const byKey = new Map(units.map((u) => [u.key, u]));
  const anc = ancestorsOf(units);
  const madeBy = new Map<string, string>();
  for (const u of units) {
    for (const name of Object.keys(u.makes)) {
      if (name === TOKEN_VALUE) problems.push(`${u.key}: ${t('「{name}」は実行ごとの符号の名前なので作れません', { name: TOKEN_VALUE })}`);
      else if (madeBy.has(name)) problems.push(`${u.key}: ${t('値「{name}」は {by} でも作っています', { name, by: String(madeBy.get(name)) })}`);
      else madeBy.set(name, u.key);
    }
    // 実行中に取り出す値（expectMessage・expectText の take）も、その節が作る値
    for (const f of u.steps) {
      const take = (f.step as { take?: { name: string } }).take;
      if (!take) continue;
      if (take.name === TOKEN_VALUE) problems.push(`${u.key}: ${t('「{name}」は実行ごとの符号の名前なので取り出し先にできません', { name: TOKEN_VALUE })}`);
      else if (madeBy.has(take.name)) problems.push(`${u.key}: ${t('値「{name}」は {by} でも作っています', { name: take.name, by: String(madeBy.get(take.name)) })}`);
      else madeBy.set(take.name, u.key);
    }
  }
  for (const u of units) {
    if (!accounts.has(u.account)) problems.push(`${u.key}: ${t('アカウント「{account}」が project.yaml にありません', { account: u.account })}`);
    if (u.account === COMMON_ACCOUNT && u.kind === 'task') problems.push(`${u.key}: ${t('共通のセッションでは task を書けません')}`);
    if (u.steps.length === 0 && u.kind !== 'task') problems.push(`${u.key}: ${t('手がありません')}`);
    // 値は、前の節か自分が作ったものだけ使える
    const before = anc.get(u.key) ?? new Set<string>();
    const steps = [...u.steps, ...u.cleanup].map((f) => f.step);
    const taskTexts = u.task ? [u.task.goal, u.task.persona, u.task.done ?? '', u.task.start ?? ''] : [];
    for (const name of [...new Set([...valuesUsed(steps), ...taskTexts.flatMap(valueNames)])]) {
      if (name === TOKEN_VALUE) continue;
      if (outsideValue(name)) {
        problems.push(...outsideValueProblems(u.key, name));
        continue;
      }
      const from = madeBy.get(name);
      if (!from) problems.push(`${u.key}: ${t('値「{name}」をどこも作っていません', { name })}`);
      else if (from !== u.key && !before.has(from)) problems.push(`${u.key}: ${t('値「{name}」は {from} が作りますが、この節より前にありません（after でつなぐ）', { name, from })}`);
    }
    for (const tpl of Object.values(u.makes)) {
      for (const name of valueNames(tpl)) {
        if (name === TOKEN_VALUE) continue;
        if (outsideValue(name)) {
          problems.push(...outsideValueProblems(u.key, name));
          continue;
        }
        const from = madeBy.get(name);
        if (!from || (from !== u.key && !before.has(from))) problems.push(`${u.key}: ${t('値の型紙の「{name}」が前で作られていません', { name })}`);
      }
    }
    if (u.task?.confirms && !features.includes(u.task.confirms)) problems.push(`${u.key}: ${t('確かめる機能「{feature}」がテストの features にありません', { feature: u.task.confirms })}`);
    if (!u.check) continue;
    const c = u.check;
    if (!u.steps.some((f) => EXPECT(f.step))) problems.push(`${u.key}: ${t('確認に確かめる手（expect…）がありません')}`);
    if (!features.includes(c.confirms)) problems.push(`${u.key}: ${t('確かめる機能「{feature}」がテストの features にありません', { feature: c.confirms })}`);
    if (c.causedBy) {
      const cause = byKey.get(c.causedBy);
      if (!cause) problems.push(`${u.key}: ${t('causedBy の「{id}」がありません', { id: c.causedBy })}`);
      else if (cause.kind === 'check') problems.push(`${u.key}: ${t('causedBy は操作の節を指す（「{id}」は確認）', { id: c.causedBy })}`);
      else if (!before.has(c.causedBy)) problems.push(`${u.key}: ${t('causedBy の「{id}」がこの確認より前にありません', { id: c.causedBy })}`);
    }
    if (c.pairOf) {
      const pair = byKey.get(c.pairOf);
      if (!pair?.check) problems.push(`${u.key}: ${t('pairOf の「{id}」は確認の節ではありません', { id: c.pairOf })}`);
      else if (pair.check.negative === c.negative) problems.push(`${u.key}: ${t('pairOf は「無い」と「有る」の対にする')}`);
      else if (pair.check.confirms !== c.confirms) problems.push(`${u.key}: ${t('対になる確認（{id}）と同じ機能を確かめる（「{a}」と「{b}」）', { id: c.pairOf, a: c.confirms, b: pair.check.confirms })}`);
    }
    // 効き目: 肯定は原因の操作、否定は原因か対の肯定。どちらも無ければ理由（waiver）が要る
    if (!c.waiver) {
      if (!c.negative && !c.causedBy) problems.push(`${u.key}: ${t('確認が何の結果かを causedBy で指す（効き目を確かめるため）。確かめられないなら waiver に理由')}`);
      if (c.negative && !c.causedBy && !c.pairOf) problems.push(`${u.key}: ${t('「無い」の確認は、対になる「有る」の確認（pairOf）か原因（causedBy）を持つ')}`);
    }
  }
  // タスクの後ろの節は決まった画面から始める（遷移図の手は行き方を開始画面から辿り直すのでよい）
  for (const { task, next } of afterTask(units)) {
    if (next.at) continue;
    const first = next.steps[0]?.step;
    if (first?.action !== 'goto') problems.push(`${next.key}: ${t('タスクの節（{task}）の後ろなので、最初の手を goto にする（AI がどこで終わったかで結果が揺れないように）', { task: task.key })}`);
  }
  // 機能ごとに確認があること（外のテストの機能だけを数える。入れ子の機能はそのテストの検査で見る）
  for (const f of rootFeatures) {
    if (needChecks && !units.some((u) => (u.check?.confirms ?? u.task?.confirms) === f)) problems.push(t('機能「{feature}」を確かめる確認がありません', { feature: f }));
  }
}

// ---- 結果 ----

/** 節の結果。notRun = 前の節が落ちて走らなかった */
export type UnitStatus = 'passed' | 'failed' | 'notRun';
export type FeatureStatus = 'confirmed' | 'failed' | 'unverified';

/** この節が落ちたら走らせない節（後ろにある節） */
export function downstreamOf(plan: TestPlan, key: string): string[] {
  const anc = ancestorsOf(plan.units);
  return plan.units.filter((u) => anc.get(u.key)?.has(key)).map((u) => u.key);
}

/**
 * 確認の効き目を見る流し直しの節。原因の操作だけを抜いて、その確認までを並べる。
 * 途中の確認は画面を動かす手だけ残し（抜いた操作のせいで手前で落ちないように）、見る確認の確かめる手は待ちを短くする。
 * 「有る」の確認で原因があるものだけ。対象外なら null
 */
export function probeUnits(plan: TestPlan, checkKey: string, expectTimeoutMs = 3000): PlanUnit[] | null {
  const units = probeUnitsRaw(plan, checkKey, expectTimeoutMs);
  // 抜いた操作の後ろは、いる画面が変わるので行き方を求め直す
  return units && plan.model ? withRoutes(units, plan.model) : units;
}

function probeUnitsRaw(plan: TestPlan, checkKey: string, expectTimeoutMs: number): PlanUnit[] | null {
  const at = plan.units.findIndex((u) => u.key === checkKey);
  const c = plan.units[at];
  if (!c?.check || c.check.negative || c.check.waiver || !c.check.causedBy) return null;
  const cause = c.check.causedBy;
  return plan.units
    .slice(0, at + 1)
    .filter((u) => u.key !== cause)
    .map((u) => {
      if (u.key === checkKey) return { ...u, steps: u.steps.map((f) => (f.step.action.startsWith('expect') ? { ...f, step: { ...f.step, timeoutMs: expectTimeoutMs } } : f)) };
      if (u.check) return { ...u, steps: u.steps.filter((f) => !f.step.action.startsWith('expect')) };
      return u;
    });
}

/**
 * 機能ごとの結果。落ちた確認が 1 つでもあれば failed、確認が全部通れば confirmed、
 * それ以外（走らなかった確認がある・確認が無い）は unverified。
 */
export function featureResults(plan: TestPlan, status: Record<string, UnitStatus>): Array<{ feature: string; status: FeatureStatus; checks: string[] }> {
  return plan.features.map((feature) => {
    const checks = plan.units.filter((u) => (u.check?.confirms ?? u.task?.confirms) === feature).map((u) => u.key);
    const st = checks.map((k) => status[k] ?? 'notRun');
    const result: FeatureStatus = st.includes('failed') ? 'failed' : checks.length > 0 && st.every((s) => s === 'passed') ? 'confirmed' : 'unverified';
    return { feature, status: result, checks };
  });
}
