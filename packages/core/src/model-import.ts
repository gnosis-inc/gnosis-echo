import { t } from './i18n';
import fs from 'node:fs';
import { DEFAULT_ACCOUNT, type FlowNode, type Step } from './schema';
import { findScreen, handKindOf, loadModel, newModelId, startScreen, writeScreen, type ModelHand, type ModelScreen } from './model';
import { findScreenLike, screenKindOf, toModelControl, type IdGen } from './model-explore';
import { readModelLocal, writeModelLocal, writeShot, type ModelLocal } from './model-local';
import type { SiteMapState } from './site-map';
import { listTestGraphs, writeTestGraph } from './test-graph';
import type { Project, TreeNode } from './workspace';

/**
 * 今ある操作（`cases/` の木）を遷移図の手に移し替える。
 *
 * ランナーの --import-cases が木を順に再生し、各操作の前後の画面（探検と同じ形の捕捉）を持ってくる。ここはそれを受けて:
 * - 前の画面を遷移図に当て（無ければ足し）、その画面から出る手にする。データを変える語を含まなければ移動、含めば操作。
 *   行き先は後の画面。後の画面が無い（途中で止まった）か、同じ画面に戻るなら操作にする
 * - 再生できなかった操作は「遷移図に載せられなかった操作」として、開始画面から始まる操作（根からの手の列ごと）で残す
 *   （origin.note に理由）
 * - 手の id は元の操作の id をそのまま使う（テストの use が壊れない）。重なるときだけ新しい id にして use を付け替える
 * - 移した操作のファイルは消す（git に残っているので戻せる）
 */

export type ImportObservation = {
  /** 操作（cases/ のノード）の id */
  id: string;
  account: string;
  /** 操作を始める前の画面（再生して辿り着けたもの）。無ければ再生できなかった */
  before: SiteMapState | null;
  /** 開始画面（/ を開いた直後）を before として撮ったか */
  beforeIsStart?: boolean;
  /** 操作を走らせた後の画面。手が途中で止まれば無い */
  after: SiteMapState | null;
  error?: string;
};

export type ImportSummary = {
  placed: Array<{ id: string; hand: string; from: string; to?: string; kind: 'move' | 'op'; note?: string }>;
  unplaced: Array<{ id: string; hand: string; reason: string }>;
  screensAdded: Array<{ id: string; title: string; path: string }>;
  /** use を付け替えたテスト */
  retargeted: Array<{ test: string; from: string; to: string }>;
  problems: string[];
};

export function importCases(
  project: Project,
  observations: ImportObservation[],
  opts: { now?: string; newId?: IdGen; deleteCases?: boolean } = {},
): ImportSummary {
  const now = opts.now ?? new Date().toISOString();
  const newId = opts.newId ?? newModelId;
  const { model } = loadModel(project);
  const locals = new Map<string, ModelLocal>();
  const localOf = (account: string) => {
    let l = locals.get(account);
    if (!l) {
      l = readModelLocal(project.root, account);
      locals.set(account, l);
    }
    return l;
  };
  const touched = new Set<string>();
  const shots: Record<string, string> = {};
  const screensAdded: ImportSummary['screensAdded'] = [];
  const usedIds = () => new Set([...model.screens.map((s) => s.id), ...model.screens.flatMap((s) => s.hands.map((h) => h.id))]);

  const placeScreen = (cap: SiteMapState, account: string, from: string, isStart: boolean): ModelScreen => {
    const sig = cap.signature ?? `${cap.path}\n`;
    let screen = findScreenLike(model, cap.path, sig, cap.fingerprint);
    if (isStart) {
      const start = startScreen(model);
      if (start) screen = start;
    }
    if (!screen) {
      const kind = screenKindOf(cap.ariaExcerpt, false);
      screen = {
        id: newId('screen'),
        title: cap.title,
        path: cap.path,
        ...(kind !== 'page' ? { kind } : {}),
        ...(isStart && !startScreen(model) ? { start: true } : {}),
        signature: sig,
        controls: cap.controls.map(toModelControl),
        origin: { by: 'import', at: now, from },
        hands: [],
      };
      if (account !== DEFAULT_ACCOUNT) screen.accounts = [account];
      model.screens.push(screen);
      screensAdded.push({ id: screen.id, title: screen.title, path: screen.path });
    } else if (screen.accounts && !screen.accounts.includes(account) && account !== DEFAULT_ACCOUNT) {
      screen.accounts.push(account);
    }
    touched.add(screen.id);
    const local = localOf(account);
    if (!local.screens[screen.id]) {
      local.screens[screen.id] = { url: cap.url, depth: isStart ? 0 : 1, ariaExcerpt: cap.ariaExcerpt, storage: cap.storage, seenAt: now };
    }
    if (cap.shot && !shots[screen.id]) shots[screen.id] = cap.shot;
    return screen;
  };

  const ensureStart = (): ModelScreen => {
    const start = startScreen(model);
    if (start) return start;
    const s: ModelScreen = { id: newId('screen'), title: t('トップ'), path: '/', start: true, origin: { by: 'import', at: now }, hands: [] };
    model.screens.push(s);
    screensAdded.push({ id: s.id, title: s.title, path: s.path });
    touched.add(s.id);
    return s;
  };

  const handId = (nodeId: string): string => (usedIds().has(nodeId) ? newId('hand') : nodeId);

  const summary: ImportSummary = { placed: [], unplaced: [], screensAdded, retargeted: [], problems: [] };
  const renamed = new Map<string, string>();

  for (const o of observations) {
    let node: FlowNode;
    try {
      node = project.readNode(o.id);
    } catch (e) {
      summary.problems.push(t('{id}: 読み込めません — {error}', { id: o.id, error: e instanceof Error ? e.message : String(e) }));
      continue;
    }
    const accounts = o.account !== DEFAULT_ACCOUNT ? { accounts: [o.account] } : {};
    const id = handId(node.id);
    if (id !== node.id) renamed.set(node.id, id);
    if (o.before) {
      const from = placeScreen(o.before, o.account, node.id, !!o.beforeIsStart);
      const to = o.after ? placeScreen(o.after, o.account, node.id, false) : undefined;
      const kind = handKindOf({ steps: node.steps, from: from.id, to: to?.id, makes: node.makes, cleanup: node.finally, exclusive: node.exclusive });
      const note = o.error ? t('再生が途中で止まった: {error}', { error: o.error }) : undefined;
      const hand: ModelHand = {
        id,
        kind,
        title: node.title,
        ...(to ? { to: to.id } : {}),
        steps: node.steps.length > 0 ? node.steps : [{ action: 'goto', path: from.path, describe: t('{name} を開く', { name: from.title }) } as Step],
        ...accounts,
        ...(kind === 'op' && node.makes ? { makes: node.makes } : {}),
        ...(kind === 'op' && node.finally.length > 0 ? { cleanup: node.finally } : {}),
        ...(kind === 'op' && node.exclusive ? { exclusive: true } : {}),
        origin: { by: 'import', at: now, from: node.id, ...(note ? { note } : {}) },
      };
      from.hands.push(hand);
      touched.add(from.id);
      summary.placed.push({ id: node.id, hand: id, from: from.id, ...(to ? { to: to.id } : {}), kind, ...(note ? { note } : {}) });
    } else {
      // 再生できなかった: 開始画面から始まる操作として、根からの手の列ごと残す
      const start = ensureStart();
      const reason = o.error ?? t('再生できなかった');
      let flat;
      try {
        flat = project.flattenTest(node.id);
      } catch (e) {
        summary.problems.push(t('{id}: 根まで辿れません — {error}', { id: node.id, error: e instanceof Error ? e.message : String(e) }));
        continue;
      }
      const hand: ModelHand = {
        id,
        kind: 'op',
        title: node.title,
        steps: flat.steps.length > 0 ? flat.steps.map((f) => f.step) : [{ action: 'goto', path: '/', describe: t('トップを開く') } as Step],
        ...accounts,
        ...(node.makes ? { makes: node.makes } : {}),
        ...(flat.finally.length > 0 ? { cleanup: flat.finally.map((f) => f.step) } : {}),
        ...(flat.exclusive ? { exclusive: true } : {}),
        origin: { by: 'import', at: now, from: node.id, note: t('遷移図に載せられなかった操作（{reason}）。開始画面から始まる手の列のまま', { reason }) },
      };
      start.hands.push(hand);
      touched.add(start.id);
      summary.unplaced.push({ id: node.id, hand: id, reason });
    }
  }

  // ---- 書く ----
  for (const sid of touched) {
    const s = findScreen(model, sid);
    if (s) writeScreen(project, s);
  }
  for (const l of locals.values()) writeModelLocal(project.root, l);
  for (const [sid, shot] of Object.entries(shots)) writeShot(project.root, sid, shot);

  // id が変わった操作を指すテストの use を付け替える
  if (renamed.size > 0) {
    for (const e of listTestGraphs(project)) {
      if (!e.ok) continue;
      let changed = false;
      for (const n of e.graph.nodes) {
        if (n.use && renamed.has(n.use)) {
          summary.retargeted.push({ test: e.graph.id, from: n.use, to: renamed.get(n.use)! });
          n.use = renamed.get(n.use)!;
          changed = true;
        }
      }
      if (changed) writeTestGraph(project, e.graph);
    }
  }

  // 移した操作のファイルは消す（git に残っている）
  if (opts.deleteCases !== false) {
    for (const o of observations) fs.rmSync(project.nodePath(o.id), { force: true });
    if (fs.existsSync(project.casesDir) && fs.readdirSync(project.casesDir).length === 0) fs.rmSync(project.casesDir, { recursive: true, force: true });
  }

  summary.problems.push(...loadModel(project).problems);
  return summary;
}

/** まだ遷移図に移していない操作（cases/ のノード）の id。木として有効なものだけ、親から順に */
export function casesToImport(project: Project): string[] {
  const ids: string[] = [];
  const walk = (t: TreeNode) => {
    ids.push(t.node.id);
    t.children.forEach(walk);
  };
  project.buildTree().roots.forEach(walk);
  return ids;
}

/** 木を根から葉への道に分ける（再生の単位。道ごとに新しいブラウザで根から再生する） */
export function casePaths(project: Project): Array<{ account: string; ids: string[] }> {
  const out: Array<{ account: string; ids: string[] }> = [];
  const walk = (t: TreeNode, trail: string[]) => {
    const here = [...trail, t.node.id];
    if (t.children.length === 0) {
      let account = DEFAULT_ACCOUNT;
      try {
        account = project.flattenTest(t.node.id).account ?? DEFAULT_ACCOUNT;
      } catch {
        /* 根まで辿れない木は buildTree が弾いている */
      }
      out.push({ account, ids: here });
      return;
    }
    for (const c of t.children) walk(c, here);
  };
  for (const r of project.buildTree().roots) walk(r, []);
  return out;
}

/** 道の中で操作の値（makes）を順に決める（移し替えの再生用。符号は呼び出し側が決める） */
export function chainValues(project: Project, ids: string[], token: string): Record<string, string> {
  const values: Record<string, string> = { token };
  for (const id of ids) {
    const n = project.readNode(id);
    for (const [name, tpl] of Object.entries(n.makes ?? {})) values[name] = tpl.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (all, k: string) => (k in values ? values[k] : all));
  }
  return values;
}

