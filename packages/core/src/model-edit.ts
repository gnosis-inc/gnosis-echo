import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { t } from './i18n';
import type { Step } from './schema';
import {
  deleteScreen,
  findHand,
  findScreen,
  loadModel,
  newModelId,
  ScreenKind,
  writeScreen,
  type ModelControl,
  type ModelHand,
  type ModelScreen,
} from './model';
import { handTitleOf } from './model-explore';
import { controlStep } from './site-map';
import { screenPathKey } from './shot-diff';
import type { Project } from './workspace';

/**
 * 人が遷移図を直す（設計: Notion「設計: 遷移図を人が編集できるようにする」）。
 *
 * - 画面を足す・直す（題・パス・種類・開始画面）・消す。消すと、その画面へ来る移動も消え、操作は行き先だけ外れる
 * - 画面と画面を線（移動）でつなぐ。押すものは、出る画面の要素のうち行き先のパスへのリンク。無ければ行き先の URL を開く
 * - 移動の行き先・押すものを付け替える
 * - 箱の位置（model/layout.yaml。プロジェクトと一緒に共有する）
 */

const now = () => new Date().toISOString();

/** 人が打ったパスを遷移図の形に（前後の空白を落とし、先頭に / を付ける。クエリ・末尾の / は落とす） */
export function normalizeScreenPath(input: string): string {
  const s = input.trim();
  if (!s) throw new Error(t('画面のパスを書いてください'));
  return screenPathKey(s.startsWith('/') ? s : `/${s}`);
}

function load(project: Project) {
  return loadModel(project).model;
}

function needScreen(model: { screens: ModelScreen[] }, id: string): ModelScreen {
  const screen = findScreen(model, id);
  if (!screen) throw new Error(t('画面「{id}」が遷移図にありません', { id }));
  return screen;
}

/** 画面を足す。遷移図に画面が無ければ開始画面にする */
export function addScreen(project: Project, input: { title: string; path: string; kind?: ScreenKind }, opts: { newId?: () => string } = {}): ModelScreen {
  const model = load(project);
  const title = input.title.trim();
  if (!title) throw new Error(t('画面の名前を書いてください'));
  const kind = input.kind ? ScreenKind.parse(input.kind) : undefined;
  const screen: ModelScreen = {
    id: opts.newId?.() ?? newModelId('screen'),
    title,
    path: normalizeScreenPath(input.path),
    ...(kind && kind !== 'page' ? { kind } : {}),
    ...(model.screens.length === 0 ? { start: true } : {}),
    origin: { by: 'human', at: now() },
    hands: [],
  };
  if (findScreen(model, screen.id) || findHand(model, screen.id)) throw new Error(t('id「{id}」は既に遷移図にあります', { id: screen.id }));
  writeScreen(project, screen);
  return screen;
}

export type ScreenPatch = { title?: string; path?: string; kind?: ScreenKind; start?: true };

/** 画面の題・パス・種類を直す。start: true ならこの画面を開始画面にする（前の開始画面は外す） */
export function updateScreen(project: Project, id: string, patch: ScreenPatch): ModelScreen {
  const model = load(project);
  const screen = needScreen(model, id);
  if (patch.title !== undefined) {
    const title = patch.title.trim();
    if (!title) throw new Error(t('画面の名前を書いてください'));
    screen.title = title;
  }
  if (patch.path !== undefined) screen.path = normalizeScreenPath(patch.path);
  if (patch.kind !== undefined) {
    const kind = ScreenKind.parse(patch.kind);
    if (kind === 'page') delete screen.kind;
    else screen.kind = kind;
  }
  if (patch.start === true && !screen.start) {
    for (const other of model.screens) {
      if (!other.start || other.id === id) continue;
      delete other.start;
      writeScreen(project, other);
    }
    screen.start = true;
  }
  writeScreen(project, screen);
  return screen;
}

/**
 * 画面を消す。その画面へ来る移動も消し、操作は行き先だけ外す（中身は人や AI が書いたものなので残す）。
 * 開始画面は、ほかに画面がある間は消せない（先に別の画面を開始画面にする）
 */
export function removeScreen(project: Project, id: string): { removedHands: string[]; detachedHands: string[] } {
  const model = load(project);
  const screen = needScreen(model, id);
  if (screen.start && model.screens.length > 1) throw new Error(t('開始画面は消せません。先に別の画面を開始画面にしてください'));
  const removedHands: string[] = [];
  const detachedHands: string[] = [];
  for (const other of model.screens) {
    if (other.id === id) continue;
    let changed = false;
    other.hands = other.hands.flatMap((h) => {
      if (h.to !== id) return [h];
      changed = true;
      if (h.kind === 'move') {
        removedHands.push(h.id);
        return [];
      }
      detachedHands.push(h.id);
      const { to: _drop, ...rest } = h;
      return [rest as ModelHand];
    });
    if (changed) writeScreen(project, other);
  }
  deleteScreen(project, id);
  const layout = readLayout(project);
  if (layout[id]) {
    delete layout[id];
    writeLayout(project, layout);
  }
  return { removedHands, detachedHands };
}

/** 線の押すもの: 出る画面の要素を押す（via.control）か、行き先の URL を開く（'goto'） */
export type MoveVia = { control: ModelControl } | 'goto';

function gotoStep(to: ModelScreen): Step {
  return { action: 'goto', describe: t('{name} を開く', { name: to.path }), path: to.path };
}

/** 出る画面の要素のうち、行き先のパスへのリンク（無ければ undefined） */
export function linkTo(from: ModelScreen, to: ModelScreen): ModelControl | undefined {
  const target = screenPathKey(to.path);
  return (from.controls ?? []).find((c) => c.href !== undefined && screenPathKey(c.href) === target);
}

function moveSteps(to: ModelScreen, via: MoveVia): Step[] {
  if (via === 'goto') return [gotoStep(to)];
  const c = via.control;
  if (!c.role || (!c.name && !c.selector)) throw new Error(t('名前も selector も無い要素は押せません'));
  return [controlStep({ role: c.role, name: c.name, selector: c.selector ?? '' })];
}

/** 画面 from から画面 to へ移動の線を引く。押すものを渡さなければ、行き先へのリンクか、行き先の URL を開く */
export function connectScreens(project: Project, fromId: string, toId: string, opts: { via?: MoveVia; title?: string; newId?: () => string } = {}): { screen: ModelScreen; hand: ModelHand } {
  if (fromId === toId) throw new Error(t('同じ画面には線を引けません'));
  const model = load(project);
  const from = needScreen(model, fromId);
  const to = needScreen(model, toId);
  const link = linkTo(from, to);
  const via: MoveVia = opts.via ?? (link ? { control: link } : 'goto');
  const hand: ModelHand = {
    id: opts.newId?.() ?? newModelId('hand'),
    kind: 'move',
    title: opts.title?.trim() || (via === 'goto' ? t('{title} へ', { title: to.title }) : handTitleOf(via.control)),
    to: to.id,
    steps: moveSteps(to, via),
    origin: { by: 'human', at: now() },
  };
  if (findHand(model, hand.id) || findScreen(model, hand.id)) throw new Error(t('id「{id}」は既に遷移図にあります', { id: hand.id }));
  from.hands.push(hand);
  writeScreen(project, from);
  return { screen: from, hand };
}

/**
 * 移動の行き先・押すものを付け替える。行き先だけ変えて、手が「URL を開く」1 手なら、開く URL も新しい行き先にする。
 * 操作（データを変える手）は手順を人が書いたものなので、ここでは付け替えない
 */
export function updateMove(project: Project, handId: string, patch: { to?: string; via?: MoveVia }): { screen: ModelScreen; hand: ModelHand } {
  const model = load(project);
  const hit = findHand(model, handId);
  if (!hit) throw new Error(t('手「{id}」が遷移図にありません', { id: handId }));
  const { screen, hand } = hit;
  if (hand.kind !== 'move') throw new Error(t('行き先と押すものを付け替えられるのは移動だけです'));
  const toId = patch.to ?? hand.to!;
  if (toId === screen.id) throw new Error(t('同じ画面には線を引けません'));
  const to = needScreen(model, toId);
  let steps = hand.steps;
  if (patch.via) steps = moveSteps(to, patch.via);
  else if (patch.to && steps.length === 1 && steps[0].action === 'goto') steps = [gotoStep(to)];
  const next: ModelHand = { ...hand, to: to.id, steps };
  delete next.stale;
  screen.hands = screen.hands.map((h) => (h.id === handId ? next : h));
  writeScreen(project, screen);
  return { screen, hand: next };
}

// ---- 箱の位置（model/layout.yaml）----

const Point = z.object({ x: z.number().finite(), y: z.number().finite() });
const LayoutFile = z.object({ screens: z.record(z.string(), Point).default({}) });
export type ScreenLayout = Record<string, { x: number; y: number }>;

function layoutPath(project: Project): string {
  return path.join(project.root, 'model', 'layout.yaml');
}

/** 人が並べた箱の位置（画面 id → 左上）。無い・壊れていれば {}（自動で並べる） */
export function readLayout(project: Project): ScreenLayout {
  try {
    const parsed = LayoutFile.safeParse(YAML.parse(fs.readFileSync(layoutPath(project), 'utf8')) ?? {});
    return parsed.success ? parsed.data.screens : {};
  } catch {
    return {};
  }
}

/** 箱の位置を書く。空なら消す（自動の並べ方に戻す）。位置は整数に丸める（差分を小さくする） */
export function writeLayout(project: Project, layout: ScreenLayout): void {
  const file = layoutPath(project);
  const screens = Object.fromEntries(
    Object.entries(layout)
      .filter(([id]) => /^[A-Za-z0-9._-]+$/.test(id))
      .map(([id, p]) => [id, Point.parse({ x: Math.round(p.x), y: Math.round(p.y) })] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  if (Object.keys(screens).length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, YAML.stringify({ screens }), 'utf8');
}
