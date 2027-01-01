import type { Download, Page } from 'playwright';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  Step,
  TaskObserved,
  TaskReason,
  taskResultOf,
  type FlatStep,
  type PlanUnit,
  type Project,
  type StepRecord,
  type TaskMove,
  type TaskReply,
  type TaskLast,
  type TaskFile,
  type TaskTurn,
  type TaskView,
} from '@gnosis-echo/core';
import { ambiguity, durableTarget, grabRef, refLine } from './locate';
import { settlePage } from '../snapshot';
import { cleanError, resolveLocator } from './web';
import { t } from '../i18n';
import { shootAppPage } from './app-views';
import type { AppViews, Rect } from './app-views';

/**
 * タスクの節（目的と役柄だけを書き、AI が利用者として触る。#1002、設計: Notion「AI にタスクを頼み…」2・3 章）。
 *
 * 考えるのは親（アプリ）の AI、手を起こすのはここ。毎回いまの画面を親に見せて次の 1 手（act / zoom / wait / finish / give-up）を
 * もらい、手は普通の手と同じ runStep で起こす（録画・スクショ・通信が今のテストと同じに残る）。時間・手数・同じ所を回るの上限はここで、
 * AI の量（トークン）の上限は親で見る。終わったら親に終わり方を渡し、感想・詰まった所・審判の判断をもらう。
 * 対象のサイトの外へ出たら、その画面は AI に見せず、手も起こさず、元の画面へ戻す（利用者が書いたリンクの先で AI が動かないように）。
 * 前の回との比べもここでする（アプリと CLI で同じ結果になるように、過去の記録を読める側で）
 */

/** AI が起こせる手。goto（URL を打って飛ぶ）は利用者にできないので start だけ。人を待つ手・確かめる手は AI の手ではない */
const AI_ACTIONS = new Set(['click', 'fill', 'press', 'select', 'upload', 'hover', 'scroll', 'drag']);

/**
 * ブラウザの戻る・進む・再読み込み（要素を指さない）。テストに書ける手（Step）ではなく、タスクの節の AI だけの手。
 * 記録には手の種類 back / forward / reload で残り、起こすのは graph の runStep（taskNav）
 */
export const TASK_NAV_ACTIONS = ['back', 'forward', 'reload'] as const;
export type TaskNavStep = { action: (typeof TASK_NAV_ACTIONS)[number]; describe: string };
export const isTaskNav = (step: { action: string }): step is TaskNavStep => (TASK_NAV_ACTIONS as readonly string[]).includes(step.action);

/**
 * 戻る・進む・再読み込みを起こす。戻る・進む先が無くても失敗にしない（同じ URL のまま画面だけ戻るサイト = history.pushState が
 * あるので、URL では先の有無を決められない。何も変わらなければ AI が画面で分かり、続ければ同じ所を回るで止まる）
 */
export async function taskNav(page: Page, step: TaskNavStep, timeoutMs: number): Promise<void> {
  const opts = { timeout: timeoutMs, waitUntil: 'domcontentloaded' as const };
  if (step.action === 'reload') await page.reload(opts);
  else if (step.action === 'back') await page.goBack(opts);
  else await page.goForward(opts);
}
/** 同じ画面で同じ手をこの回数起こしたら、同じ所を回っているとみなす */
const SAME_LIMIT = 3;
/** 1 回の wait で待つ上限（秒） */
const WAIT_MAX_S = 60;
/** 前の回と比べる数・探す実行の数 */
const PAST_MAX = 5;
const PAST_SCAN = 50;
/** 終わりの見立てで読めないとき、落ち着くのを待って聞き直す回数 */
const WALL_RETRIES = 2;
/** 読めないまま続いた回り（撮り直し）がこの数で、画面を読めないとして止める（ログインの壁とは言わない） */
const UNREADABLE_LIMIT = 10;

export type AskTask = (turn: TaskTurn) => Promise<TaskReply>;

export type TaskRun = {
  unit: PlanUnit;
  /** いま操作しているタブ */
  page: () => Promise<Page>;
  /** 対象の基準の URL。この origin と、節の始まりに居た origin が「対象のサイト」（どちらも無ければ見分けない） */
  baseUrl?: string;
  /** サイトで縛らない（Electron のアプリが対象。http の画面と file: の画面を行き来するのが普通） */
  anySite?: boolean;
  /** 親に次の手を聞く口。無ければ（--task-agent が無い）AI につながらない */
  ask?: AskTask;
  /** 手を 1 つ起こして記録する（失敗ならエラー文）。AI の手は extra に by: 'ai' と why を付け、on = 確かめたタブでだけ起こす */
  runStep: (flat: FlatStep, extra?: Pick<StepRecord, 'by' | 'why' | 'screen'>, on?: Page) => Promise<string | undefined>;
  /**
   * ログイン画面か。'unknown' = 読めない（遷移の途中・固まった）。読めない画面は AI に送らないが、ログインの壁として止めもしない
   * （落ち着くのを待って見立て直す。#1120）。true / false だけを返してもよい
   */
  isWall: (page: Page) => Promise<boolean | 'unknown'>;
  /**
   * ログインが切れたとき、保存したログインで入り直してこのブラウザに読み直す（できたら true）。節の中で 1 回だけ呼ぶ。
   * 無ければ（保存したログインが無い・アプリが対象）入り直さない。入り直す間も AI には画面を送らない。
   * at = 切れているかを確かめる画面（AI が最後に見た画面。トップが公開のサイトでも切れたと分かるように）
   */
  relogin?: (at: string) => Promise<boolean>;
  cancelled: () => boolean;
  /** 通った画面の名前（遷移図の画面に当たればその名前、無ければ path） */
  screenName: (url: string) => string;
  /** 同じ節の前の回の結果（新しい順） */
  past: () => Array<{ runId: string; at: string; task: TaskObserved }>;
  stepTimeoutMs: number;
  /**
   * AI が秘密の欄（パスワード・認証コード・秘密の値）に打った値を覚えさせる口。以後の記録・知らせ・AI に送るものから伏せる
   * （メールのコードを伏せるのと同じ仕組み）。短い値（SECRET_MIN 未満）は渡さない（「1」を全部伏せると画面が読めない）
   */
  keepSecret?: (value: string) => void;
  /**
   * 節の間にブラウザで始まったダウンロードを受け取って置き、中身を読む（普通の download の手と同じ置き場）。
   * 無ければ受け取らない（審判にも渡さない）
   */
  saveDownload?: (download: Download, keep: () => boolean) => Promise<{ name: string; bytes: number; content: { kind?: string; text?: string; error?: string } }>;
  /** 終わりに受け取り途中のダウンロードを待つ上限（テスト用。無ければ 30 秒） */
  filesWaitMs?: number;
  /** 画面の一部を拡大して撮る（JPEG の base64） */
  zoom: (page: Page, box: { x: number; y: number; w: number; h: number }) => Promise<string>;
  /**
   * Electron のアプリ: 窓に重ねて見えているページ（echo のタブ。#1139）。あれば、その中身も窓と同じ 1 枚の画面として見せ
   * （スクショは重ね、読み取りは見出し付きで足す）、AI がその中の要素（ref が v1e12 の形）を指したらそのページで手を起こす
   */
  views?: AppViews;
  /** 前の回と比べる鍵を作る元（{{値}} を入れる前の節。無ければ unit）。値は実行ごとに変わるので鍵に入れない */
  template?: PlanUnit;
  /** AI が作るものの名前の頭（echo-test-<実行ごとの符号>）。テストの後始末が echo-test-{{token}} で指す */
  namePrefix?: string;
  /** 親が履歴を持つための、この節の実行 1 回の名前 */
  session: string;
  now?: () => number;
};

export type TaskOutcome = { status: 'passed' | 'failed'; error?: string; observed?: TaskObserved; interrupted?: boolean };

/** 手と画面の作り（文字を落とした読み取り）から決まる印。同じ印が SAME_LIMIT 回で、同じ所を回っている */
function structureOf(aria: string): string {
  return crypto
    .createHash('sha1')
    .update(aria.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\[ref=[^\]]+\]/g, '').replace(/\d+/g, '#'))
    .digest('hex');
}

/** 窓に重ねて見えているページ 1 つ。tag は読み取りの ref の頭（v1・v2…、下から上の順） */
type Layer = { tag: string; page: Page; rect: Rect; clip: Rect; scale: number };
/** いまの画面と、その中に重ねて見えているページ */
type Seen = { view: TaskView; layers: Layer[] };

const jpeg = (p: Page) => p.screenshot({ type: 'jpeg', quality: 60, timeout: 10_000 }).then((b) => b.toString('base64'), () => undefined);
const snapshot = (p: Page) => p.locator('body').ariaSnapshot({ mode: 'ai', boxes: true, timeout: 10_000 }).catch(() => '');
const BOX = /\[box=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)\]/g;
const REF = /\[ref=([^\]]+)\]/g;
const px = (n: number) => String(Math.round(n));

const meets = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const indentOf = (l: string) => l.length - l.trimStart().length;

/**
 * 重ねたページの読み取りを、窓の読み取りの形に直す: ref の頭に tag を付け、box を窓の中の位置にし、
 * 「窓に重ねたページ n: 題」の見出しの下に字下げする（どの枠の中か AI に分かるように）。
 * view が親・窓の端で切り取られていたら、ページの表示範囲の中で切り取られて見えない要素は、中身ごと外す
 * （人に見えない所を AI に見せない。表示範囲の外 = スクロールの先は、窓の読み取りと同じく残す）
 */
export function layerAria(aria: string, layer: { tag: string; rect: Rect; clip?: Rect; scale: number }, n: number, title: string): string {
  const { rect, scale } = layer;
  const clip = layer.clip ?? rect;
  const head = `- document ${JSON.stringify(t('窓に重ねたページ {n}: {title}', { n, title: title || '-' }))} [box=${px(clip.x)},${px(clip.y)},${px(clip.width)},${px(clip.height)}]:`;
  const body: string[] = [];
  /** この字下げより深い行は、外した要素の中身 */
  let skipDeeper = -1;
  for (const l of aria.split('\n')) {
    if (!l.trim()) continue;
    if (skipDeeper >= 0 && indentOf(l) > skipDeeper) continue;
    skipDeeper = -1;
    const m = /\[box=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)\]/.exec(l);
    if (m) {
      const at = { x: rect.x + Number(m[1]) * scale, y: rect.y + Number(m[2]) * scale, width: Number(m[3]) * scale, height: Number(m[4]) * scale };
      if (meets(at, rect) && !meets(at, clip)) {
        skipDeeper = indentOf(l);
        continue;
      }
    }
    body.push(
      `  ${l
        .replace(REF, (_m, ref: string) => `[ref=${layer.tag}${ref}]`)
        .replace(BOX, (_m, x: string, y: string, w: string, h: string) => `[box=${px(rect.x + Number(x) * scale)},${px(rect.y + Number(y) * scale)},${px(Number(w) * scale)},${px(Number(h) * scale)}]`)}`,
    );
  }
  return [head, ...body].join('\n');
}

/** ref の頭の tag（v1e12 → v1 と e12）。窓の要素の ref（e12・f1e3）は null */
export function layerRef(ref: string): { tag: string; ref: string } | null {
  const m = /^(v\d+)([a-z].*)$/i.exec(ref);
  return m ? { tag: m[1], ref: m[2] } : null;
}

async function look(page: Page, stepTimeoutMs: number, shot: boolean, views?: AppViews): Promise<Seen> {
  await settlePage(page, { stepTimeoutMs }, 6_000).catch(() => undefined);
  const shoot = views ? shootAppPage : jpeg;
  const shown = views ? await views.shown().catch(() => []) : [];
  const layers: Layer[] = shown.map((v, i) => ({ tag: `v${i + 1}`, ...v }));
  // 重ねたページも落ち着くのを少し待つ（窓より短く。見えているのはふつう 1 枚）
  await Promise.all(layers.map((l) => settlePage(l.page, { stepTimeoutMs }, 3_000).catch(() => undefined)));
  const [aria, image, parts] = await Promise.all([
    snapshot(page),
    shot ? shoot(page) : Promise.resolve(undefined),
    Promise.all(layers.map(async (l) => ({ aria: await snapshot(l.page), title: await l.page.title().catch(() => ''), shot: shot ? await shoot(l.page) : undefined }))),
  ]);
  // 重ねたページを先に置く（上限で切るときは窓の側から落ちる。AI が見たいのは大抵タブの中）
  const all = [...parts.map((p, i) => layerAria(p.aria, layers[i], i + 1, p.title)), aria].filter(Boolean).join('\n');
  const drawn = parts.flatMap((p, i) => (p.shot ? [{ shot: p.shot, rect: layers[i].rect, clip: layers[i].clip }] : []));
  const composed = image && views && drawn.length ? await views.compose(image, drawn).catch(() => image) : image;
  const tabs = await Promise.all(page.context().pages().map(async (p) => ({ url: p.url(), title: await p.title().catch(() => ''), current: p === page })));
  return { view: { url: page.url(), title: await page.title().catch(() => ''), aria: all, ...(composed ? { shot: composed } : {}), tabs }, layers };
}

/** 拡大する所（窓の座標）が重ねたページの上なら、そのページとページの中の座標（上に重なったものを先に見る） */
function zoomTarget(page: Page, layers: Layer[], box: { x: number; y: number; w: number; h: number }): { page: Page; box: { x: number; y: number; w: number; h: number } } {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  // 見えている所（clip）で当てる。切り取られて見えない所を拡大しても、そのページは撮らない
  const hit = [...layers].reverse().find((l) => !l.page.isClosed() && cx >= l.clip.x && cy >= l.clip.y && cx < l.clip.x + l.clip.width && cy < l.clip.y + l.clip.height);
  if (!hit) return { page, box };
  return { page: hit.page, box: { x: (box.x - hit.rect.x) / hit.scale, y: (box.y - hit.rect.y) / hit.scale, w: box.w / hit.scale, h: box.h / hit.scale } };
}

/** http(s) と、その中で作られた blob: の origin。about:blank・data: などは無し（どのサイトのものか分からない） */
function originOf(url: string | undefined): string | undefined {
  if (!url || !/^(blob:)?https?:/i.test(url)) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * ログイン画面か（wall / clear / unknown）。読めないときは retries 回まで、ページの遷移が落ち着くのを待って聞き直す。
 * 見立て自体が投げたら unknown（ログイン画面とも違うとも言えない。送らない）
 */
async function wallOf(r: Pick<TaskRun, 'isWall' | 'cancelled' | 'stepTimeoutMs'>, page: Page, retries = 0): Promise<'wall' | 'clear' | 'unknown'> {
  for (let i = 0; ; i++) {
    const w = await r.isWall(page).then((x) => (x === 'unknown' ? x : x ? 'wall' : 'clear'), () => 'unknown' as const);
    if (w !== 'unknown' || i >= retries || r.cancelled() || page.isClosed()) return w;
    await sleep(300);
    await settlePage(page, { stepTimeoutMs: r.stepTimeoutMs }, 6_000).catch(() => undefined);
  }
}

/** 伏せ字（メールのコードを伏せるのと同じ） */
const REDACTED = '[redacted]';
/** これ以上の長さの秘密の値は、手の文だけでなく以後の記録・画面の読み取り・エラー文からも伏せる */
const SECRET_MIN = 4;

/**
 * 秘密の欄か（人の記録が値を手に書かない欄と同じ決まり: core recorder-script の otpField / パスワード欄、
 * 通信の一覧で伏せる名前 net-rules の SECRET_FIELD）。ページの中で評価する
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- ページの中で評価する（runner は DOM の型を持たない） */
function secretInput(el: any): boolean {
  if (!el || el.nodeType !== 1) return false;
  const tag = String(el.tagName).toLowerCase();
  if (tag === 'input' && String(el.type).toLowerCase() === 'password') return true;
  const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
  if (/one-time-code|current-password|new-password/.test(ac)) return true;
  const labels = el.labels ? Array.from(el.labels as ArrayLike<any>).map((l) => l.textContent || '').join(' ') : '';
  const hint = [el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder'), labels].join(' ').toLowerCase();
  if (/otp|totp|mfa|2fa|one.?time|passcode|auth.?code|security.?code|ワンタイム|認証コード|確認コード|検証コード|セキュリティコード|passw|パスワード|暗証|secret|token|credential|api[-_ ]?key|private[-_ ]?key/.test(hint)) return true;
  // 1 桁ずつに分かれたコードの欄（同じフォームに 1 桁の欄が 4 つ以上）
  const home = el.closest('form') || el.parentElement;
  return tag === 'input' && el.maxLength === 1 && !!home && Array.from(home.querySelectorAll('input') as ArrayLike<any>).filter((x) => x.maxLength === 1).length >= 4;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** 文の中の値を伏せ字に（空の値・空の文はそのまま） */
const hide = (text: string, value: string): string => (value && text ? text.split(value).join(REDACTED) : text);

/** 審判に渡すファイルの数と、中身の頭の長さ。受け取るのは SAVE_MAX まで（一括の出力も証拠に残す） */
const FILES_MAX = 10;
const SAVE_MAX = 50;
const FILE_TEXT_MAX = 2_000;
/** 終わりに、受け取り途中のダウンロードを待つ上限 */
const FILES_WAIT_MS = 30_000;

type FileWatch = { stop: () => void; done: () => Promise<TaskFile[]> };

/**
 * 節の間にブラウザ（いまのタブと、これから開くタブ）で始まったダウンロードを受け取る。受け取りは始まった順に 1 つずつ
 * （同じ名前が重ならない・いちばん新しい受け取り = 最後に始まったもの、後ろの expectDownload が見る）。
 * stop で見張りをやめ、まだ受け取り始めていないものは受け取らない。done は受け取り終えたものを返し、待ち切れなかったものは理由つき。
 * 審判に渡すのは名前・種類・大きさ・中身の頭だけ
 */
function watchDownloads(page: Page, save: NonNullable<TaskRun['saveDownload']>, waitMs = FILES_WAIT_MS): FileWatch {
  const context = page.context();
  const results: Array<TaskFile | undefined> = [];
  const names: string[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  let stopped = false;
  const watched = new Set<Page>();
  const onDownload = (d: Download) => {
    if (stopped || names.length >= SAVE_MAX) return;
    const k = names.push(d.suggestedFilename() || 'download') - 1;
    chain = chain.then(async () => {
      if (stopped) {
        results[k] = { name: names[k], bytes: 0, error: t('節が終わったので受け取りませんでした') };
        return;
      }
      // 節が終わった後に受け取り終えたものは、いちばん新しい受け取りにしない（後ろの節の expectDownload が見るのは後ろの節のもの）
      results[k] = await save(d, () => !stopped).then(
        (f): TaskFile => ({ name: f.name, bytes: f.bytes, ...(f.content.kind ? { kind: f.content.kind } : {}), ...(f.content.text !== undefined ? { text: f.content.text.slice(0, FILE_TEXT_MAX) } : {}), ...(f.content.error ? { error: f.content.error } : {}) }),
        (e: unknown): TaskFile => ({ name: names[k], bytes: 0, error: cleanError(e) }),
      );
    });
  };
  const watch = (p: Page) => {
    if (watched.has(p)) return;
    watched.add(p);
    p.on('download', onDownload);
  };
  for (const p of context.pages()) watch(p);
  context.on('page', watch);
  const unwatch = () => {
    context.off('page', watch);
    for (const p of watched) p.off('download', onDownload);
    watched.clear();
  };
  return {
    stop: () => {
      unwatch();
      stopped = true;
    },
    done: async () => {
      // 新しく始まるものは見ないが、始まっていた分の受け取りは待つ
      unwatch();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([chain, new Promise((r) => (timer = setTimeout(r, waitMs)))]).finally(() => clearTimeout(timer));
      stopped = true;
      const all = names.map((name, k) => results[k] ?? { name, bytes: 0, error: t('{s} 秒待っても受け取りが終わりませんでした', { s: Math.round(waitMs / 1000) }) });
      return all.length > FILES_MAX ? [...all.slice(0, FILES_MAX), { name: t('ほか {n} 件', { n: all.length - FILES_MAX }), bytes: 0, error: t('審判に渡すのは {n} 件まで', { n: FILES_MAX }) }] : all;
    },
  };
}

export async function driveTask(r: TaskRun): Promise<TaskOutcome> {
  const box: { files?: FileWatch } = {};
  try {
    return await drive(r, box);
  } finally {
    // 途中で終わる・投げるときも見張りを外す（同じブラウザの後ろの節で始まったファイルを、この節のものとして受け取らない）
    box.files?.stop();
  }
}

async function drive(r: TaskRun, box: { files?: FileWatch }): Promise<TaskOutcome> {
  const task = r.unit.task!;
  const now = r.now ?? Date.now;
  const began = now();
  const deadline = began + task.limits.minutes * 60_000;
  const hands: Array<{ n: number; describe: string; why: string; ok: boolean; error?: string; screen: string }> = [];
  const path: string[] = [];
  const seen = new Map<string, number>();
  let looks = 0;
  let reason: TaskReason | undefined;
  let note: string | undefined;
  let claim: string | undefined;
  /** AI が終えたと言った（言葉が空でも、できたには審判の肯定が要る） */
  let finished = false;
  let last: TaskLast | undefined;
  let zoom: string | undefined;

  if (task.start) {
    const error = await r.runStep({ step: { action: 'goto', path: task.start, describe: t('最初の画面を開く') }, sourceNode: r.unit.key, sourceTitle: r.unit.title });
    if (error) return { status: 'failed', error };
  }

  const site = new Set([originOf(r.baseUrl), originOf((await r.page()).url())].filter((o): o is string => Boolean(o)));
  // 目的がファイルを落とすことなら、審判は落ちたファイルも見る（画面の「ダウンロードしました」だけで決めない）
  const files = r.saveDownload ? watchDownloads(await r.page(), r.saveDownload, r.filesWaitMs) : undefined;
  box.files = files;
  const offSite = (url: string): boolean => {
    const o = originOf(url);
    // 対象のサイトが分かっていれば、どこのものか分からないページも外として扱う
    return !r.anySite && site.size > 0 && (o === undefined || !site.has(o));
  };
  /** AI に見せた最後の画面（対象のサイトの中）。外へ出たらここへ戻す */
  let safe: { page: Page; url: string } | undefined;
  let asked = false;
  let view: TaskView | undefined;
  /** 読めないまま続いた回り */
  let unreadable = 0;
  /** AI に見せた画面に重ねて見えていたページ（手の ref・拡大の座標をそのページに当てる） */
  let layers: Layer[] = [];
  /** この節で入り直したか（2 回目のログイン画面では止める） */
  let relogged = false;
  /** ログイン画面に着いた: 1 回目なら入り直して AI が最後に見た画面へ戻す（続けるなら true）。止めるなら reason を付けて false */
  const reloginOnce = async (): Promise<boolean> => {
    reason = 'login-wall';
    if (relogged || !r.relogin) return false;
    relogged = true;
    const back = safe && !offSite(safe.url) ? safe.url : (task.start ?? r.baseUrl ?? '/');
    if (!(await r.relogin(back).catch(() => false)) || r.cancelled()) return false;
    // ログイン画面が新しいタブで出たなら閉じて、元のタブで戻す（入力の途中のタブを置いていかない）
    const now = await r.page().catch(() => undefined);
    const home = safe && !safe.page.isClosed() ? safe.page : now;
    if (now && home && now !== home) await now.close().catch(() => undefined);
    const error = await r.runStep({ step: { action: 'goto', path: back, describe: t('ログインし直したので、元の画面に戻す') }, sourceNode: r.unit.key, sourceTitle: r.unit.title }, undefined, home);
    if (error) {
      reason = 'browser';
      note = error.split('\n')[0];
      return false;
    }
    reason = undefined;
    // 直前の手の結果は残し、入り直したことを添える（AI が「押したのに画面が戻った」と迷わない）
    const said = t('ログインが切れたので、echo がログインし直して元の画面に戻しました');
    const add = (before: string | undefined) => (before ? t('{before}。{then}', { before, then: said }) : said);
    last = last ? (last.ok ? { ...last, describe: add(last.describe) } : { ...last, error: add(last.error) }) : { ok: true, describe: said };
    return true;
  };
  for (;;) {
    if (r.cancelled()) return { status: 'failed', error: t('中止しました'), interrupted: true };
    if (now() >= deadline) {
      reason = 'limit-time';
      break;
    }
    // 手数の上限に着いても、いまの画面を見せて「終えた」とは言わせる（終えたかの判断はできる。手はもう起こさない）
    const atLimit = hands.length >= task.limits.actions;
    const page = await r.page();
    const looked = await look(page, r.stepTimeoutMs, true, r.views);
    const current = looked.view;
    looks += 1;
    // ログイン画面では AI の手を起こさない（パスワード・コードを打たせない）。保存したログインで 1 回だけ入り直して続け、
    // 2 回目は止める（別のサイトにあるログイン画面も、戻さずにここで扱う）
    const wall = await wallOf(r, page);
    if (wall === 'wall') {
      if (await reloginOnce()) continue;
      break;
    }
    // 読めない（ページの遷移の途中など）。撮った画面は送らず、手も起こさず、落ち着くのを待って撮り直す（ログインの壁とはしない）。
    // 撮り直すのは、読めた後に撮った画面だけを送るため（読めない間に撮った画面は遷移の前後どちらか分からない）
    if (wall === 'unknown') {
      unreadable += 1;
      if (unreadable >= UNREADABLE_LIMIT) {
        reason = 'browser';
        note = t('画面を読めないまま {n} 回撮り直しました（ページの遷移が終わらない・固まった）', { n: unreadable });
        break;
      }
      await sleep(500);
      continue;
    }
    unreadable = 0;
    if (offSite(current.url)) {
      const back = safe?.url ?? r.baseUrl ?? [...site][0];
      // 新しいタブで出たなら閉じる。元のタブが対象のサイトに残っていれば読み込み直さない（入力の途中を失わない）
      if (safe && page !== safe.page && !safe.page.isClosed()) {
        await page.close().catch(() => undefined);
        if (!offSite(safe.page.url())) {
          last = { ok: false, error: t('別のサイトへは出られません。元の画面に戻しました') };
          continue;
        }
      }
      const error = await r.runStep({ step: { action: 'goto', path: back, describe: t('別のサイトへ出たので、元の画面に戻す') }, sourceNode: r.unit.key, sourceTitle: r.unit.title });
      if (error) {
        reason = 'browser';
        note = error.split('\n')[0];
        break;
      }
      last = { ok: false, error: t('別のサイトへは出られません。元の画面に戻しました') };
      continue;
    }
    view = current;
    layers = looked.layers;
    safe = { page, url: view.url };
    const here = r.screenName(view.url);
    if (path[path.length - 1] !== here) path.push(here);
    if (!r.ask) {
      reason = 'no-ai';
      note = t('AI に頼む口がありません（アプリでこのプロジェクトを開いたまま実行してください）');
      break;
    }
    const reply = await r.ask(
      !asked
        ? { kind: 'start', session: r.session, unit: r.unit.key, task: { goal: task.goal, persona: task.persona, ...(task.done ? { done: task.done } : {}), ...(r.namePrefix ? { namePrefix: r.namePrefix } : {}), limits: task.limits }, view }
        : { kind: 'next', session: r.session, unit: r.unit.key, view, ...(last ? { last } : {}), ...(zoom ? { zoom } : {}) },
    );
    asked = true;
    zoom = undefined;
    last = undefined;
    if (r.cancelled()) return { status: 'failed', error: t('中止しました'), interrupted: true };
    const bad = reply.error ? null : moveProblem(reply.move);
    if (reply.error || bad) {
      reason = reply.reason === 'app-not-running' ? 'app-not-running' : 'no-ai';
      note = reply.error ?? bad!;
      break;
    }
    const move = reply.move as TaskMove;
    // 答えを待つ間に時間が尽きた・手数の上限に着いたなら、終える・あきらめる以外は起こさない
    if (move.kind === 'act' || move.kind === 'zoom' || move.kind === 'wait') {
      if (now() >= deadline) {
        reason = 'limit-time';
        break;
      }
      if (atLimit) {
        reason = 'limit-actions';
        break;
      }
    }
    if (move.kind === 'finish') {
      claim = move.claim;
      finished = true;
      break;
    }
    if (move.kind === 'give-up' || move.kind === 'cannot-set-up') {
      reason = move.kind === 'give-up' ? 'gave-up' : 'cannot-set-up';
      note = move.reason;
      break;
    }
    if (move.kind === 'stop') {
      reason = move.reason;
      note = move.note;
      break;
    }
    // 答えを待つ間に別のサイトへ移っていたら、起こさない・撮らない（次の回りで元の画面に戻す）
    if ((move.kind === 'act' || move.kind === 'zoom') && offSite(page.url())) continue;
    if (move.kind === 'zoom') {
      const at = zoomTarget(page, layers, move.box);
      zoom = await r.zoom(at.page, at.box).catch(() => undefined);
      continue;
    }
    if (move.kind === 'wait') {
      const ms = Math.min(Math.max(0, move.seconds), WAIT_MAX_S) * 1000;
      await sleep(Math.min(ms, Math.max(0, deadline - now())));
      last = { ok: true, describe: t('{s} 秒待った', { s: Math.round(ms / 1000) }) };
      continue;
    }
    // act: 答えを待つ間にログインが切れていたら起こさない（入り直せたら、戻した画面で手を聞き直す）。ref を長持ちする指定に直してから、普通の手として起こす
    // 読めなくなっていたら（答えを待つ間に画面が移り始めた等）起こさない。次の回りで撮り直して聞き直す
    const before = await wallOf(r, page);
    if (before === 'wall') {
      if (await reloginOnce()) continue;
      break;
    }
    if (before === 'unknown') continue;
    const prepared = await prepare(page, view.aria, move.step, layers);
    if ('error' in prepared) {
      // 起こせなかった手は手数に数えない（AI に理由を返して選び直させる）
      last = { ok: false, error: prepared.error };
      continue;
    }
    // 答えを待つ間・手を直す間に別のタブが開いた・外へ移ったなら起こさない（次の回りでその画面を見立て直す）
    if ((await r.page()) !== page || offSite(page.url())) continue;
    // 重ねたページの要素を指した手は、そのページで起こす（閉じていたら起こさず選び直させる）
    const on = prepared.on ?? page;
    if (on.isClosed()) {
      last = { ok: false, error: t('そのページはもう閉じています。画面を見直してください') };
      continue;
    }
    // 秘密の欄に打つ値は、手の文・なぜ から伏せてから記録する（起こす手の値はそのまま）。長い値は以後のどこからも伏せる
    const secret = prepared.secret && prepared.step.action === 'fill' ? (prepared.step.value ?? '') : '';
    if (secret.length >= SECRET_MIN) r.keepSecret?.(secret);
    const step = secret ? ({ ...prepared.step, describe: hide(prepared.step.describe, secret) } as Step) : prepared.step;
    const why = hide(move.why, secret);
    const sig = `${structureOf(view.aria)}|${JSON.stringify({ ...step, describe: undefined })}`;
    const count = (seen.get(sig) ?? 0) + 1;
    seen.set(sig, count);
    const raw = await r.runStep({ step, sourceNode: r.unit.key, sourceTitle: r.unit.title }, { by: 'ai', why, screen: screenLabel(here, view) }, on);
    const error = raw === undefined ? undefined : hide(raw, secret);
    hands.push({ n: hands.length, describe: step.describe, why, ok: !error, ...(error ? { error } : {}), screen: here });
    // 伏せたときは why も返す（親が持つ「これまでの手」の行を、伏せた文に差し替える）
    last = { ok: !error, describe: step.describe, ...(secret ? { why } : {}), ...(error ? { error: error.split('\n')[0] } : {}) };
    if (count >= SAME_LIMIT) {
      reason = 'stuck';
      note = t('同じ画面で「{describe}」を {n} 回起こしました', { describe: step.describe, n: count });
      break;
    }
  }

  // 終わり: 親に終わり方を渡し、感想・詰まった所・審判の判断をもらう。答えが来なくても手の結果は残す
  // 終えたと言ったときは最後の画面を撮り直す。送る前にログイン画面でないかを確かめる（ログイン画面は送らない）
  let finalView = view;
  if (reason !== 'login-wall') {
    const page = await r.page().catch(() => null);
    const wall = page ? await wallOf(r, page, WALL_RETRIES) : 'clear';
    if (wall === 'wall') {
      reason = 'login-wall';
      claim = undefined;
      finished = false;
    } else if (wall === 'unknown' && finished) {
      // 終えたと言った後の画面を読めない（ログイン切れへ移る途中かもしれない）。確かめられないので できた にしない
      reason = 'browser';
      note = t('終えたと言った後の画面を読めませんでした');
      claim = undefined;
      finished = false;
    } else if (page && wall === 'clear' && finished && !offSite(page.url())) {
      const shown = await look(page, r.stepTimeoutMs, true, r.views).then((x) => x.view, () => view);
      // 撮る間に別のサイトへ移っていたら、その画面は送らない
      if (shown && !offSite(shown.url)) finalView = shown;
      looks += 1;
    }
  }
  const downloads = (await files?.done().catch(() => [])) ?? [];
  // ログイン画面で止めたときは画面を AI に送らない（終わりの往復もしない）
  const summary = r.ask && reason !== 'login-wall'
    ? await r.ask({ kind: 'end', session: r.session, unit: r.unit.key, ...(reason ? { reason } : {}), ...(note ? { note } : {}), ...(finished ? { claim: claim || t('（終えたと言った。言葉は無し）') } : {}), ...(finalView ? { view: finalView } : {}), path, hands, ...(downloads.length ? { downloads } : {}) }).catch(
        (e): TaskReply => ({ error: cleanError(e) }),
      )
    : undefined;
  // 終わりの答えを待つ間に中止されたら、普通の結果は残さない（中断。前の回との比べにも入れない）
  if (r.cancelled()) return { status: 'failed', error: t('中止しました'), interrupted: true };
  const s = summary?.summary && !summaryProblem(summary.summary) ? summary.summary : undefined;
  if (finished && !reason) {
    if (!s?.verdict) {
      reason = summary?.reason ?? 'no-ai';
      note = summary?.error ?? t('審判の AI の答えがありません');
    } else if (!s.verdict.ok) {
      reason = 'verifier-rejected';
      note = s.verdict.reason;
    }
  }
  const ms = now() - began;
  const observed: TaskObserved = {
    result: taskResultOf(reason),
    ...(reason ? { reason } : {}),
    ...(note ? { note } : {}),
    actions: hands.length,
    looks,
    ms,
    ai: s?.ai ?? { calls: 0, input: 0, output: 0 },
    path,
    stuck: (s?.stuck ?? []).filter((x) => x.hand >= 0 && x.hand < Math.max(1, hands.length)),
    ...(s?.impression ? { impression: s.impression } : {}),
    ...(s?.verdict ? { verdict: s.verdict } : {}),
    // 比べる鍵: 節・アカウント・目的・役柄・終わりの見分け方・上限（ここで分かる分）＋モデル・指示文（親が知っている分）
    ...(s?.key ? { key: keyOf(r.template ?? r.unit, s.key) } : {}),
  };
  if (observed.key) observed.compared = compare(observed, r.past().filter((p) => p.task.key === observed.key));
  const label = { done: t('できた'), 'not-done': t('できなかった'), 'not-judged': t('判断できなかった') }[observed.result];
  return observed.result === 'done' ? { status: 'passed', observed } : { status: 'failed', error: `${label}${note ? `: ${note}` : ''}`, observed };
}

/** 親の答えの 1 手の形（中身の手の形は prepare で見る）。違えば理由 */
function moveProblem(m: unknown): string | null {
  const v = m as Partial<TaskMove> & Record<string, unknown>;
  const str = (x: unknown) => typeof x === 'string';
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  const ok =
    !!v &&
    typeof v === 'object' &&
    ((v.kind === 'act' && !!v.step && typeof v.step === 'object' && !Array.isArray(v.step) && str((v.step as Record<string, unknown>).action) && str(v.why)) ||
      (v.kind === 'zoom' && !!v.box && typeof v.box === 'object' && ['x', 'y', 'w', 'h'].every((k) => num((v.box as Record<string, unknown>)[k]))) ||
      (v.kind === 'wait' && num(v.seconds) && str(v.why)) ||
      (v.kind === 'finish' && str(v.claim)) ||
      ((v.kind === 'give-up' || v.kind === 'cannot-set-up') && str(v.reason)) ||
      (v.kind === 'stop' && str(v.reason) && TaskReason.safeParse(v.reason).success));
  return ok ? null : t('AI の答えの形が正しくありません');
}

/** end の答えの形。違えば理由（そのときは感想・審判は無しとして扱う） */
function summaryProblem(s: unknown): string | null {
  const v = s as Record<string, unknown>;
  const ai = v?.ai as Record<string, unknown> | undefined;
  const ok =
    !!v &&
    typeof v.key === 'string' &&
    Array.isArray(v.stuck) &&
    !!ai &&
    ['calls', 'input', 'output'].every((k) => typeof ai[k] === 'number') &&
    (v.verdict === undefined || (typeof (v.verdict as Record<string, unknown>).ok === 'boolean' && typeof (v.verdict as Record<string, unknown>).reason === 'string')) &&
    (v.impression === undefined || typeof v.impression === 'string');
  if (!ok) return t('AI の答えの形が正しくありません');
  const parsed = TaskObserved.shape.stuck.safeParse(v.stuck);
  return parsed.success ? null : t('AI の答えの形が正しくありません');
}

/** AI の手を、テストの手の形に直す。ref は長持ちする指定に、起こせない手（goto・確かめる手）は断る */
async function prepare(page: Page, aria: string, raw: Record<string, unknown>, layers: Layer[] = []): Promise<{ step: Step; secret?: boolean; on?: Page } | { error: string }> {
  const action = String(raw.action ?? '');
  if (action === 'goto') return { error: t('URL を打って飛ぶことはできません。画面のリンクやボタンで進んでください') };
  // 戻る・進む・再読み込みは要素を指さない（手の形は種類と文だけ）。窓に重ねたページが見えていれば、そのページの
  // 戻る・進む・再読み込み（ブラウザのタブに当たる。アプリの窓そのものを読み込み直すのは利用者の手ではない）。
  // どれに当てるかは ref に v1 のような印を書けば選べ、無ければいちばん上のページ
  if (isTaskNav({ action })) {
    const describe = typeof raw.describe === 'string' && raw.describe.trim() ? raw.describe.trim() : { back: t('戻る'), forward: t('進む'), reload: t('再読み込みする') }[action as TaskNavStep['action']];
    const tag = typeof raw.ref === 'string' ? /^(v\d+)/i.exec(raw.ref)?.[1]?.toLowerCase() : undefined;
    const open = layers.filter((l) => !l.page.isClosed());
    const layer = tag ? open.find((l) => l.tag === tag) : open[open.length - 1];
    if (tag && !layer) return { error: t('ref「{ref}」の要素がいまの画面にありません（画面が変わった。look で見直して新しい ref を使う）', { ref: String(raw.ref) }) };
    return { step: { action, describe } as unknown as Step, ...(layer ? { on: layer.page } : {}) };
  }
  if (!AI_ACTIONS.has(action)) return { error: t('「{action}」は起こせません（使えるのは {list}）', { action, list: [...AI_ACTIONS, ...TASK_NAV_ACTIONS].join(' / ') }) };
  const holder: Record<string, unknown> = { ...raw };
  // どのタブに起こすかは AI に選ばせない（確かめたタブでだけ起こす）
  delete holder.page;
  /** 手の相手（ref で指した要素）が秘密の欄か */
  let secret = false;
  /** ref で指した要素のあるページ（窓に重ねたページなら、そのページ。無ければ窓） */
  let on: Page | undefined;
  const settle = async (h: Record<string, unknown>, main = false): Promise<string | null> => {
    const ref = typeof h.ref === 'string' && h.ref ? h.ref : undefined;
    delete h.ref;
    if (!ref) return null;
    const inLayer = layerRef(ref);
    const layer = inLayer ? layers.find((l) => l.tag.toLowerCase() === inLayer.tag.toLowerCase()) : undefined;
    if (inLayer && !layer) return t('ref「{ref}」の要素がいまの画面にありません（画面が変わった。look で見直して新しい ref を使う）', { ref });
    const target = layer?.page ?? page;
    // ドラッグで掴む所と落とす先は同じページの中だけ（ページをまたいでは落とせない）
    if (on && on !== target) return t('掴む所と落とす先が別のページです。同じページの中で選んでください');
    on = target;
    const handle = await grabRef(target, inLayer?.ref ?? ref);
    if (typeof handle === 'string') return handle;
    try {
      if (main) secret = await handle.evaluate(secretInput).catch(() => false);
      const resolved = await durableTarget(target, handle, inLayer?.ref ?? ref, refLine(aria, ref));
      if ('error' in resolved) return resolved.error;
      for (const k of ['selector', 'role', 'name', 'text', 'exact']) delete h[k];
      Object.assign(h, resolved.target);
      return null;
    } finally {
      await handle.dispose().catch(() => undefined);
    }
  };
  const bad = await settle(holder, true);
  if (bad) return { error: bad };
  if (holder.to && typeof holder.to === 'object') {
    holder.to = { ...(holder.to as Record<string, unknown>) };
    const badTo = await settle(holder.to as Record<string, unknown>);
    if (badTo) return { error: t('落とす先: {error}', { error: badTo }) };
  }
  const parsed = Step.safeParse(holder);
  if (!parsed.success) return { error: t('手の形が違います: {issues}', { issues: parsed.error.issues.map((x) => `${x.path.join('.') || '-'}: ${x.message}`).join(' / ') }) };
  // 保存した秘密・取り出した値は AI の手では使わない（ログインの壁では止める。値を打たせない）
  if ('valueFrom' in parsed.data && parsed.data.valueFrom) return { error: t('保存した秘密は AI の手では使えません') };
  const where = on ?? page;
  const many = await ambiguity(where, parsed.data);
  if (many) return { error: many };
  // ref でなく role・文字・セレクタで指した入力も、入れる先の要素で秘密の欄かを見る（見られなければ伏せる側に倒す）
  if (!secret && parsed.data.action === 'fill') {
    secret = await resolveLocator(where, parsed.data).first().evaluate(secretInput, undefined, { timeout: 2_000 }).catch(() => true);
  }
  return { step: parsed.data, ...(secret ? { secret: true } : {}), ...(on && on !== page ? { on } : {}) };
}

function keyOf(unit: PlanUnit, parent: string): string {
  const k = unit.task!;
  return crypto.createHash('sha1').update(JSON.stringify([unit.key, unit.account, k.goal, k.persona, k.done ?? null, k.limits, parent])).digest('hex');
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * 前の回と比べる（設計 3 章）。比べるのは同じ鍵（節・目的・役柄・上限・モデル・指示文）の、できた / できなかった回の新しい 5 回。
 * 判断できなかった・中断の回は入れない。真ん中の値は できた回だけで出す
 */
export function compare(now: TaskObserved, past: Array<{ runId: string; at: string; task: TaskObserved }>): TaskObserved['compared'] {
  const judged = past.filter((p) => p.task.result !== 'not-judged').slice(0, PAST_MAX);
  const done = judged.filter((p) => p.task.result === 'done');
  const runs = judged.map((p) => ({ runId: p.runId, at: p.at }));
  if (judged.length === 0) return { runs, slower: false, newStuck: [], past: { done: 0, total: 0 } };
  const med = done.length ? { actions: median(done.map((p) => p.task.actions)), ms: median(done.map((p) => p.task.ms)) } : undefined;
  const slower = Boolean(med && now.result !== 'not-judged' && (now.actions >= med.actions * 1.5 || now.ms >= med.ms * 1.5) && now.actions >= med.actions + 5);
  const before = new Set(judged.flatMap((p) => p.task.stuck.map((s) => s.screen ?? '')));
  const newStuck = [...new Set(now.stuck.map((s) => s.screen ?? '').filter((x) => x && !before.has(x)))];
  const acts = done.map((p) => p.task.actions);
  return {
    runs,
    ...(med ? { median: med } : {}),
    slower,
    newStuck,
    past: { done: done.length, total: judged.length },
    ...(acts.length ? { range: [Math.min(...acts), Math.max(...acts)] as [number, number] } : {}),
  };
}

/** 前の実行（新しい順）で、この節が残した task の結果 */
export function pastTasks(project: Project, runId: string, item: string, unitKey: string): Array<{ runId: string; at: string; task: TaskObserved }> {
  const out: Array<{ runId: string; at: string; task: TaskObserved }> = [];
  let runs: string[];
  try {
    runs = fs.readdirSync(project.runsDir).filter((x) => x !== runId).sort().reverse().slice(0, PAST_SCAN);
  } catch {
    return out;
  }
  for (const id of runs) {
    const res = project.readCaseResult(id, item);
    const u = res?.units?.find((x) => x.key === unitKey && x.kind === 'task');
    if (u?.task) out.push({ runId: id, at: res!.startedAt, task: u.task });
  }
  return out;
}

/**
 * 人が辿るための画面の名前（#1271）。遷移図の画面に当たればその名前（here）、無ければ一番上の見出し、無ければページの題、無ければ path。
 * アプリ（Electron）は URL が変わらないので、見出しで「どの画面か」を伝える
 */
export function screenLabel(here: string, view: Pick<TaskView, 'url' | 'title' | 'aria'>): string {
  let pathname = view.url;
  try { pathname = new URL(view.url).pathname; } catch { /* URL でなければそのまま */ }
  if (here && here !== pathname && here !== view.url) return here.slice(0, 200);
  const heading = /^\s*- heading "([^"]+)"/m.exec(view.aria)?.[1];
  return (heading || view.title || here || pathname).slice(0, 200);
}
