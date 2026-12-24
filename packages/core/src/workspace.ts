import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  CaseResult,
  DEFAULT_ACCOUNT,
  FlatTest,
  FlowNode,
  ProjectConfig,
  assertProjectFormat,
  parseProjectFile,
  PROJECT_FORMAT,
  Reference,
  RunManifest,
  StepRecord,
} from './schema';
import { referenceLocalPath } from './refs';
import { readLocalTarget } from './local-target';
import { writeYamlKeeping } from './yaml-keep';

export type NodeEntry =
  | { ok: true; node: FlowNode }
  | { ok: false; file: string; error: string };

/** 導出された木。ノード実体と、子への参照（idの昇順）。 */
export type TreeNode = { node: FlowNode; children: TreeNode[] };

export type Tree = {
  /** from の無いノード（複数可＝森）。 */
  roots: TreeNode[];
  /** 読めなかったファイル・存在しない from・循環。UIはこれを表示するが落ちない。 */
  problems: string[];
};

export type ProjectEntry =
  | { ok: true; id: string; name: string; baseUrl: string }
  | { ok: false; id: string; error: string };


/**
 * project.yaml に書く形。Web は一番上の baseUrl の形で書く（target の形を読めない古い版の仲間が開けなくなるので、読める版が行き渡るまで）。
 * ただし今のファイルが target の形で書いてあれば、その形のまま
 */
function projectFileShape(config: ProjectConfig, raw: unknown): Record<string, unknown> {
  const { baseUrl, target, ...rest } = config;
  if (target.kind !== 'web') return { target, ...rest };
  const r = (raw ?? {}) as { target?: unknown; baseUrl?: unknown };
  if (!r.target) return { baseUrl, ...rest };
  return { ...(r.baseUrl !== undefined ? { baseUrl } : {}), target, ...rest };
}

/**
 * プロジェクト = テスト対象サービス1つと、そのテスト・実行記録が入る箱。
 *
 *   <dir>/project.yaml              対象の定義（name / target / browser 等）
 *   <dir>/cases/<id>.yaml           テストの木のノード（= 共有する資産）
 *   <dir>/runs/<runId>/manifest.json
 *   <dir>/runs/<runId>/<caseId>/    video.webm / trace.zip / steps.jsonl / steps/*.png
 *
 * 制約「テスト資産は持ち出し可能な独立したファイルとして扱う」に従い、
 * 真実は常にこのファイル群。DBは置かない。木構造・テスト一覧は
 * ファイルには保存せず、全ファイル走査から導出する。
 */
export class Project {
  /**
   * @param opts.runsDir 実行の証拠（録画・trace・スクショ）の置き場を root/runs 以外にする。
   *   記録 DB の導入後は userData/evidence/<プロジェクトの鍵>/ を指す（証拠は資産ではなく
   *   この PC の状態なので、リポジトリの中に置かない）。無指定は従来どおり root/runs。
   */
  constructor(
    readonly root: string,
    private readonly opts: { runsDir?: string } = {},
  ) {}

  get id(): string {
    return path.basename(this.root);
  }
  get casesDir(): string {
    return path.join(this.root, 'cases');
  }
  get runsDir(): string {
    return this.opts.runsDir ?? path.join(this.root, 'runs');
  }
  /** 従来の置き場（root/runs）。旧データの取り込みにだけ使う。 */
  get legacyRunsDir(): string {
    return path.join(this.root, 'runs');
  }
  /** upload ステップが使うファイル置き場。cases/ と同じく持ち運ぶ「資産」。 */
  get filesDir(): string {
    return path.join(this.root, 'files');
  }
  /** expectLooks の基準の写しの置き場。files/ と同じく持ち運ぶ資産。 */
  get looksDir(): string {
    return path.join(this.root, 'looks');
  }
  get configPath(): string {
    return path.join(this.root, 'project.yaml');
  }

  /**
   * 参照（対象サービスのソース・ドキュメント）を読みに行けるローカルの実体。
   * local はその場所（相対はプロジェクト起点）、git は cache の clone 先、web は null。
   */
  resolveReferencePath(ref: Reference): string | null {
    return referenceLocalPath(ref, this.root);
  }

  /**
   * 設定。baseUrl は、このブランチ（フォルダ）に手元だけの上書き（`_local/targets.json`、local-target.ts）が
   * あればそちら。実行・探検・アプリの中のブラウザ・CLI が全部これを読むので、上書きは全部に効く。
   * ファイルに書いてある値そのものは readProjectConfig()
   */
  readConfig(): ProjectConfig {
    const config = this.readProjectConfig();
    const local = readLocalTarget(this.root);
    return local && config.target.kind === 'web' ? { ...config, baseUrl: local, target: { kind: 'web', baseUrl: local } } : config;
  }

  /** project.yaml に書いてある設定そのもの（手元の上書きを当てない。設定画面の編集・保存はこちら） */
  readProjectConfig(): ProjectConfig {
    if (fs.existsSync(this.configPath)) {
      const raw = YAML.parse(fs.readFileSync(this.configPath, 'utf8'));
      return parseProjectFile(raw, this.id);
    }
    // 旧レイアウト互換: config.yaml（name なし）を読む
    const legacy = path.join(this.root, 'config.yaml');
    const raw = YAML.parse(fs.readFileSync(legacy, 'utf8'));
    return ProjectConfig.parse({ name: this.id, ...(raw ?? {}) });
  }

  /** 形式の版だけを確かめる（設定を読まずにファイルを書き換える入口の手前で）。無いのは古いレイアウトなので通し、読めないものは版が分からないので止める */
  checkFormat(): void {
    if (!fs.existsSync(this.configPath)) return;
    assertProjectFormat(YAML.parse(fs.readFileSync(this.configPath, 'utf8')));
  }

  /** このブランチだけの対象 URL（手元の上書き）。無ければ null */
  localBaseUrl(): string | null {
    return readLocalTarget(this.root);
  }

  /**
   * project.yaml を書く。今のファイルがあれば、変わった項目だけを書き換える（人が書いたコメント・並び・書いていない既定値をそのまま残す）
   */
  writeConfig(config: ProjectConfig): void {
    fs.mkdirSync(this.root, { recursive: true });
    const next = ProjectConfig.parse(config);
    writeYamlKeeping(this.configPath, { format: PROJECT_FORMAT, ...projectFileShape(next, undefined) }, (raw) => [projectFileShape(parseProjectFile(raw, this.id), raw), projectFileShape(next, raw)]);
  }

  nodePath(nodeId: string): string {
    return path.join(this.casesDir, `${nodeId}.yaml`);
  }

  /**
   * ツリーモデル以前のファイル（status フィールド持ち・test 無し）は
   * 「ルートかつテスト」だったので、読み込み時にその意味へ写像する。
   */
  private parseNode(raw: unknown): FlowNode {
    if (raw && typeof raw === 'object') {
      const r = raw as Record<string, unknown>;
      // 旧名 cleanup → finally（改名互換。読み込み時に写像し、次の保存で新名になる）
      if (r.cleanup !== undefined && r['finally'] === undefined) {
        r['finally'] = r.cleanup;
        delete r.cleanup;
      }
      if (typeof r.status === 'string' && r.test === undefined && r.from === undefined) {
        return FlowNode.parse({ ...r, test: true });
      }
    }
    return FlowNode.parse(raw);
  }

  readNode(nodeId: string): FlowNode {
    const raw = YAML.parse(fs.readFileSync(this.nodePath(nodeId), 'utf8'));
    return this.parseNode(raw);
  }

  writeNode(node: FlowNode): void {
    const parsed = FlowNode.parse(node);
    fs.mkdirSync(this.casesDir, { recursive: true });
    // 空の finally は書かない（使わないノードのファイルを汚さない）
    const out: Record<string, unknown> = { ...parsed };
    if (parsed.finally.length === 0) delete out.finally;
    fs.writeFileSync(this.nodePath(parsed.id), YAML.stringify(out), 'utf8');
  }

  /**
   * UIからのノード作成。id は自動採番（n-0001 形式）。
   * steps 無し＝「構造だけ先に描く」、steps 付き＝記録モード等のドラフト保存。
   */
  createNode(input: {
    from?: string;
    title: string;
    test: boolean;
    pos?: { x: number; y: number };
    /** 実行アカウント。ルートに付けるのが基本。 */
    as?: string;
    steps?: unknown[];
    /** 必ず実行されるルート（成否に問わず最後に実行）。 */
    finally?: unknown[];
    /** 並列実行で単独で走らせる */
    exclusive?: boolean;
  }): FlowNode {
    if (input.from && !fs.existsSync(this.nodePath(input.from))) {
      throw new Error(t('親ノード "{id}" が存在しません', { id: input.from }));
    }
    const used = this.listNodes()
      .flatMap((e) => (e.ok ? [e.node.id] : []))
      .flatMap((id) => {
        const m = /^n-(\d+)$/.exec(id);
        return m ? [Number(m[1])] : [];
      });
    const id = `n-${String((used.length ? Math.max(...used) : 0) + 1).padStart(4, '0')}`;
    const node = FlowNode.parse({
      id,
      title: input.title,
      from: input.from,
      test: input.test,
      pos: input.pos,
      as: input.as || undefined,
      steps: input.steps ?? [],
      finally: input.finally ?? [],
      ...(input.exclusive ? { exclusive: true } : {}),
    });
    this.writeNode(node);
    return node;
  }

  updateNode(
    nodeId: string,
    patch: {
      title?: string;
      test?: boolean;
      pos?: { x: number; y: number };
      /** 実行アカウント。null で解除（既定に戻す）。 */
      as?: string | null;
      /** ステップの編集（差し替え・削除）。全量置き換えで、zod が検証する。 */
      steps?: unknown[];
      /** 必ず実行のステップ（全量置き換え）。AI の直した案を採るとき */
      finally?: unknown[];
    },
  ): FlowNode {
    const node = this.readNode(nodeId);
    const { as: asPatch, ...rest } = patch;
    const merged: Record<string, unknown> = { ...node, ...rest };
    if (asPatch === null) delete merged.as;
    else if (asPatch !== undefined) merged.as = asPatch;
    const next = FlowNode.parse(merged);
    this.writeNode(next);
    return next;
  }

  /** 経路のアカウントを解決する（root まで遡り、最も葉に近い as。無ければ default）。 */
  accountOf(nodeId: string): string {
    return this.flattenTest(nodeId).account ?? DEFAULT_ACCOUNT;
  }

  /** 子がいるノードは消せない（枝ごと失う事故を防ぐ。まず子から消してもらう）。 */
  deleteNode(nodeId: string): void {
    const children = this.listNodes().flatMap((e) =>
      e.ok && e.node.from === nodeId ? [e.node.id] : [],
    );
    if (children.length > 0) {
      throw new Error(t('子ノード（{ids}）があるため削除できません。先に子を削除してください', { ids: children.join(', ') }));
    }
    fs.rmSync(this.nodePath(nodeId));
  }

  /**
   * まとめて消す。選んだ中に子ごと含まれていれば親も消せる（子だけ残るのは deleteNode と同じく拒む）。
   * 先に全部確かめてから葉の側から消すので、途中で止まって半端に残ることはない。
   */
  deleteNodes(nodeIds: string[]): void {
    const ids = new Set(nodeIds);
    const nodes = this.listNodes().flatMap((e) => (e.ok ? [e.node] : []));
    for (const id of ids) {
      if (!fs.existsSync(this.nodePath(id))) throw new Error(t('ノード "{id}" が存在しません', { id }));
    }
    const left = nodes.filter((n) => n.from && ids.has(n.from) && !ids.has(n.id)).map((n) => n.id);
    if (left.length > 0) {
      throw new Error(t('子ノード（{ids}）が選ばれていないため削除できません。子も一緒に選んでください', { ids: left.join(', ') }));
    }
    const parent = new Map(nodes.map((n) => [n.id, n.from]));
    const depth = (id: string): number => {
      let d = 0;
      for (let p = parent.get(id); p; p = parent.get(p)) d++;
      return d;
    };
    for (const id of [...ids].sort((a, b) => depth(b) - depth(a))) fs.rmSync(this.nodePath(id));
  }

  /**
   * 手で書いた YAML が壊れていてもUIを落とさないため、
   * 読めなかったノードは例外にせず error として返す。
   */
  listNodes(): NodeEntry[] {
    if (!fs.existsSync(this.casesDir)) return [];
    return fs
      .readdirSync(this.casesDir)
      .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
      .sort()
      .map((f) => {
        try {
          const raw = YAML.parse(fs.readFileSync(path.join(this.casesDir, f), 'utf8'));
          return { ok: true as const, node: this.parseNode(raw) };
        } catch (e) {
          return { ok: false as const, file: f, error: e instanceof Error ? e.message : String(e) };
        }
      });
  }

  /** 木構造の導出。from の逆引きで子を求め、存在しない親・循環は problems に載せる。 */
  buildTree(): Tree {
    const entries = this.listNodes();
    const problems = entries
      .filter((e): e is { ok: false; file: string; error: string } => !e.ok)
      .map((e) => t('{id}: 読み込めません — {error}', { id: e.file, error: e.error }));

    const nodes = entries
      .filter((e): e is { ok: true; node: FlowNode } => e.ok)
      .map((e) => e.node);
    const byId = new Map(nodes.map((n) => [n.id, n]));

    // 循環検出: from を辿ってルートに到達できないノードを弾く。
    const reachesRoot = new Map<string, boolean>();
    const resolves = (id: string, trail: Set<string>): boolean => {
      const cached = reachesRoot.get(id);
      if (cached !== undefined) return cached;
      if (trail.has(id)) return false; // 循環
      const node = byId.get(id);
      if (!node) return false;
      if (!node.from) {
        reachesRoot.set(id, true);
        return true;
      }
      trail.add(id);
      const ok = resolves(node.from, trail);
      trail.delete(id);
      reachesRoot.set(id, ok);
      return ok;
    };

    const valid = new Map<string, FlowNode>();
    for (const n of nodes) {
      if (n.from && !byId.has(n.from)) {
        problems.push(t('{id}: 親 "{parent}" が存在しません', { id: n.id, parent: String(n.from) }));
        continue;
      }
      if (!resolves(n.id, new Set())) {
        problems.push(t('{id}: 親をたどってもルートに到達できません（循環参照）', { id: n.id }));
        continue;
      }
      valid.set(n.id, n);
    }

    const build = (node: FlowNode): TreeNode => ({
      node,
      children: [...valid.values()]
        .filter((c) => c.from === node.id)
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(build),
    });

    const roots = [...valid.values()]
      .filter((n) => !n.from)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(build);

    return { roots, problems };
  }

  /** 実行対象のテスト一覧（test: true のノード、木として有効なもののみ）。 */
  testNodeIds(): string[] {
    const ids: string[] = [];
    const walk = (t: TreeNode) => {
      if (t.node.test) ids.push(t.node.id);
      t.children.forEach(walk);
    };
    this.buildTree().roots.forEach(walk);
    return ids;
  }

  /**
   * テストノードを根まで辿って平坦化する。実行の意味論は「定義の共有・実行は独立」:
   * 木は編集・可視化のモデルであり、実行時は毎回この経路全体をクリーンに実行する。
   */
  flattenTest(nodeId: string): FlatTest {
    const chain: FlowNode[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined = nodeId;
    while (cursor) {
      if (seen.has(cursor)) throw new Error(t('循環参照: {path}', { path: `${[...seen].join(' → ')} → ${cursor}` }));
      seen.add(cursor);
      const node: FlowNode = this.readNode(cursor);
      chain.unshift(node);
      cursor = node.from;
    }
    const leaf = chain[chain.length - 1];
    return {
      id: leaf.id,
      title: leaf.title,
      target: leaf.target,
      baseUrl: chain.map((n) => n.baseUrl).filter(Boolean).pop(),
      account: chain.map((n) => n.as).filter(Boolean).pop(),
      steps: chain.flatMap((n) =>
        n.steps.map((step) => ({ step, sourceNode: n.id, sourceTitle: n.title })),
      ),
      // 必ず実行ルートは「作った順の逆」= 葉→根。親（ログイン等）の分は最後に走る
      finally: [...chain]
        .reverse()
        .flatMap((n) => n.finally.map((step) => ({ step, sourceNode: n.id, sourceTitle: n.title }))),
      ...(chain.some((n) => n.exclusive) ? { exclusive: true } : {}),
    };
  }

  // ---- 実行結果 ----

  runDir(runId: string): string {
    return path.join(this.runsDir, runId);
  }

  caseResultDir(runId: string, caseId: string): string {
    return path.join(this.runDir(runId), caseId);
  }

  writeManifest(manifest: RunManifest): void {
    const dir = this.runDir(manifest.runId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify(RunManifest.parse(manifest), null, 2),
      'utf8',
    );
  }

  /** 新しい順。 */
  listRuns(): RunManifest[] {
    if (!fs.existsSync(this.runsDir)) return [];
    return fs
      .readdirSync(this.runsDir)
      .sort()
      .reverse()
      .flatMap((runId) => {
        const p = path.join(this.runsDir, runId, 'manifest.json');
        if (!fs.existsSync(p)) return [];
        try {
          return [RunManifest.parse(JSON.parse(fs.readFileSync(p, 'utf8')))];
        } catch {
          return [];
        }
      });
  }

  readCaseResult(runId: string, caseId: string): CaseResult | null {
    const p = path.join(this.caseResultDir(runId, caseId), 'result.json');
    if (!fs.existsSync(p)) return null;
    try {
      return CaseResult.parse(JSON.parse(fs.readFileSync(p, 'utf8')));
    } catch {
      return null;
    }
  }

  readStepRecords(runId: string, caseId: string): StepRecord[] {
    const p = path.join(this.caseResultDir(runId, caseId), 'steps.jsonl');
    if (!fs.existsSync(p)) return [];
    return fs
      .readFileSync(p, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .flatMap((l) => {
        try {
          return [StepRecord.parse(JSON.parse(l))];
        } catch {
          return [];
        }
      });
  }
}

/**
 * ワークスペース = プロジェクトの入れ物。
 *
 *   <root>/projects/<projectId>/   各プロジェクト（対象サービス1つ + そのテスト・実行記録）
 *
 * プロジェクト一覧はディレクトリ走査から導出し、一覧ファイルは持たない。
 */
export class Workspace {
  constructor(readonly root: string) {}

  get projectsDir(): string {
    return path.join(this.root, 'projects');
  }

  /**
   * 雛形を作る。旧レイアウト（ルート直下に cases/）が見つかったら
   * projects/default/ へ一度だけ自動移行する。
   */
  ensure(): void {
    const legacyCases = path.join(this.root, 'cases');
    if (!fs.existsSync(this.projectsDir) && fs.existsSync(legacyCases)) {
      const dest = path.join(this.projectsDir, 'default');
      fs.mkdirSync(dest, { recursive: true });
      fs.renameSync(legacyCases, path.join(dest, 'cases'));
      const legacyRuns = path.join(this.root, 'runs');
      if (fs.existsSync(legacyRuns)) fs.renameSync(legacyRuns, path.join(dest, 'runs'));
      const legacyConfig = path.join(this.root, 'config.yaml');
      if (fs.existsSync(legacyConfig)) {
        const raw = (YAML.parse(fs.readFileSync(legacyConfig, 'utf8')) ?? {}) as Record<
          string,
          unknown
        >;
        let name = 'default';
        try {
          if (typeof raw.baseUrl === 'string') name = new URL(raw.baseUrl).host;
        } catch {
          /* baseUrl が壊れていても移行は続ける */
        }
        new Project(dest).writeConfig(ProjectConfig.parse({ name, ...raw }));
        fs.rmSync(legacyConfig);
      }
    }
    fs.mkdirSync(this.projectsDir, { recursive: true });
  }

  project(projectId: string): Project {
    return new Project(path.join(this.projectsDir, projectId));
  }

  listProjects(): ProjectEntry[] {
    if (!fs.existsSync(this.projectsDir)) return [];
    return fs
      .readdirSync(this.projectsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .map((id) => {
        try {
          const config = this.project(id).readConfig();
          return { ok: true as const, id, name: config.name, baseUrl: config.baseUrl };
        } catch (e) {
          return { ok: false as const, id, error: e instanceof Error ? e.message : String(e) };
        }
      });
  }

  /** UIからのプロジェクト作成。名前が slug にできればそれを id に、無理なら p-0001 形式。 */
  createProject(input: { name: string; baseUrl: string }): ProjectEntry {
    const slug = input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    let id = slug;
    if (!id || fs.existsSync(path.join(this.projectsDir, id))) {
      const used = this.listProjects().flatMap((e) => {
        const m = /^p-(\d+)$/.exec(e.id);
        return m ? [Number(m[1])] : [];
      });
      id = `p-${String((used.length ? Math.max(...used) : 0) + 1).padStart(4, '0')}`;
    }
    const project = this.project(id);
    project.writeConfig(ProjectConfig.parse({ name: input.name, baseUrl: input.baseUrl }));
    fs.mkdirSync(project.casesDir, { recursive: true });
    return { ok: true, id, name: input.name, baseUrl: input.baseUrl };
  }
}

/** runs/ をソートしたときに時系列になるよう、先頭を辞書順=時刻順にする。 */
export function newRunId(now: Date = new Date()): string {
  const iso = now.toISOString().replace(/[:.]/g, '-').replace('Z', '');
  return `${iso}Z`;
}

/**
 * 並列実行で単独で走らせるか。印（exclusive）があるか、印が無くても「必ず実行」で後片付けをするのに
 * 作るものの名前が固有でない（echo-test- で始まらない）テスト。後者は同時に走ると同じ名前のものを作って消し合う。
 */
export function runsAlone(flat: FlatTest): boolean {
  if (flat.exclusive) return true;
  if (flat.finally.length === 0) return false;
  const values = flat.steps.map((s) => (s.step as { value?: unknown }).value).filter((v): v is string => typeof v === 'string');
  return !values.some((v) => v.includes('echo-test-'));
}
