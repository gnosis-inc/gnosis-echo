import fs from 'node:fs';
import { gotoWithMailGuard, type MailGuard } from '../mail-guard';
import { isWebDestination, mailOAuth, echoMailGrants, readRealFile, realFileIn } from '@gnosis-echo/core';
import path from 'node:path';
import { failureView } from './failure-view';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import type { CaseResult, DropTarget, Inbox, InPoint, Step, StepRecord } from '@gnosis-echo/core';
import {
  LOOKS_TOLERANCE,
  SECRET_ENV_PREFIX,
  cleanupChainOf,
  compareLooks,
  readLoginMeta,
  resolveSecretFor,
  sameLocation,
  testHandlesLogin,
  urlLooksLikeLogin,
  contextScreen,
  screenSize,
} from '@gnosis-echo/core';
import { CANCELLED_MESSAGE, type DriverArgs, type TargetDriver } from '../driver';
import { TabTracker } from './tabs';
import { DownloadBox, excerpt, type ReceivedFile } from './downloads';
import { execRequest } from './request';
import { readToEnd, untilWithMore } from './lazy-list';
import { compareLabel, compareNumbers, numberOf, numberQuery, parseNumber, takeFromUrl, takeValue, waitMessage, type InboxMessage } from '@gnosis-echo/core';
import { loadedState, saveStateBack, testStartState } from './session-sync';
import { resolveGoto } from './echo-tab';
import { BrowserStuckError, OPEN_MS, RESPOND_MS, isStuck, openResponsive, quietly, responds, stepCeilingMs, withDeadline } from './guard';
import { newEchoContext } from '../echo-context';
import { t } from '../i18n';
import { scrubTrace } from '../trace-scrub';
import { checkState } from './state-checks';
import { judgeReadable } from './readable';
import { layoutFailure, layoutSkippedText, scanLayout, type LayoutScan } from './layout-check';
import { runAiCheck, verdictError, TEXT_MAX, type JudgeCheck, type Observed, type PastText } from './ai-check';
import { renderPdfPage, type PdfPageShot } from '../pdf-look';

export const engines = { chromium, firefox, webkit };

/**
 * 要素の指定。role+name を第一候補にしているのは、制約「動的に変化するUI」に対して
 * CSSセレクタよりアクセシビリティ由来の指定の方が壊れにくいため。
 * （同じ理由で、将来LLMに渡す画面情報も DOM ではなく ariaSnapshot を使う）
 */
export function resolveLocator(page: Page, step: Step): Locator {
  const loc = locatorFor(page, step as Extract<Step, { selector?: string }>);
  if (!loc) throw new Error(t('ステップ "{describe}" に要素の指定がありません（selector / role+name / text のいずれかが必要）', { describe: step.describe }));
  return loc;
}

/** 要素の指定（selector / role+name / text）から Locator を作る。指定が無ければ null。drag の落とす先（to）にも使う */
export function locatorFor(page: Page, s: DropTarget): Locator | null {
  if (s.selector) return page.locator(s.selector);
  if (s.role && s.name) return page.getByRole(s.role, { name: s.name, exact: s.exact });
  if (s.role) return page.getByRole(s.role);
  if (s.text) return page.getByText(s.text, { exact: s.exact });
  return null;
}

/** Playwright のエラーには色付けのANSIが混ざる。レビュー画面にそのまま出すと読めない。 */
export function cleanError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  // eslint-disable-next-line no-control-regex
  return raw.replace(/\[[0-9;]*m/g, '').trim();
}

/** ログインで打つパスワード欄（new-password を持つ欄は除く。大文字小文字は問わない） */
const LOGIN_PASSWORD = 'input[type="password" i]:not([autocomplete~="new-password" i])';

/** ログイン画面の見立て。unknown = 読めない（遷移の途中・閉じた・固まった）。送らない理由にはなるが、ログイン画面とは限らない */
export type LoginWallState = 'wall' | 'clear' | 'unknown';

/**
 * いまの画面がログイン画面か（3 つの答え）。
 * 前にログインを頼んだ時の画面と同じ場所か、URL がログイン画面らしいか、パスワード欄が見えているか、のいずれかで wall。
 * autocomplete に new-password を持つパスワード欄（新しいパスワード・API キーなど、ログインで打たない秘密の欄）は数えない。
 * ログインの欄は current-password か無印で、パスワードを変える画面も current-password の欄があるので wall のまま。
 * off は数える（ログインの欄に off を付けるサイトが多いため）
 * どれでもないが読めないフレームがあった・時間内に終わらなかったなら unknown
 */
export async function loginWallOf(page: Page, baseUrl: string, storageState?: string): Promise<LoginWallState> {
  if (page.isClosed()) return 'unknown';
  const url = page.url();
  const learned = storageState ? readLoginMeta(storageState).loginUrl : undefined;
  if (learned && sameLocation(url, learned)) return 'wall';
  if (urlLooksLikeLogin(url, baseUrl)) return 'wall';
  // count() / isVisible() には上限が無く、フレームの実行文脈が来るまで待つ。描画が止まったタブに
  // 聞くと永久に戻ってこないので、パスワード欄の見立ては全体に上限を付ける
  const scan = async (): Promise<LoginWallState> => {
    let unreadable = false;
    for (const frame of page.frames()) {
      try {
        const fields = frame.locator(LOGIN_PASSWORD);
        const n = Math.min(await fields.count(), 5);
        for (let i = 0; i < n; i++) {
          if (await fields.nth(i).isVisible()) return 'wall';
        }
      } catch {
        // 遷移中のフレーム等。ほかのフレームにパスワード欄があれば wall
        unreadable = true;
      }
    }
    return unreadable ? 'unknown' : 'clear';
  };
  return withDeadline(scan(), RESPOND_MS, () => t('ログイン画面の見立てが終わりません')).catch((): LoginWallState => 'unknown');
}

/**
 * いまの画面がログイン画面か（はい / いいえ）。読めないときは requireReadable で決める:
 * 外部送信前（requireReadable）は「ログイン画面」と扱い送らない。既存の保存・依頼の見立ては「違う」
 */
export async function isLoginWall(page: Page, baseUrl: string, storageState?: string, requireReadable = false): Promise<boolean> {
  const state = await loginWallOf(page, baseUrl, storageState);
  return state === 'wall' || (state === 'unknown' && requireReadable);
}

/** 対象要素の位置（ビューポートに対する%）。UI がスクショの上にマーカーを描くための実データ。 */
export type TargetBox = { x: number; y: number; w: number; h: number };

/**
 * 対象要素の bounding box を%で取る。取れなくてもステップは失敗させない
 * （マーカーはあくまで補助情報。メニュー項目のようにすぐ消える要素では取れないことがある）。
 * Electron の窓など viewport を決めていないページは viewportSize() が null なので、窓の内側の大きさで割る
 */
export async function captureBox(
  page: Page,
  locator: ReturnType<Page['locator']>,
  timeout = 2000,
): Promise<TargetBox | undefined> {
  try {
    const b = await locator.boundingBox({ timeout });
    const vp = page.viewportSize() ?? (await page.evaluate<{ width: number; height: number }>('({ width: innerWidth, height: innerHeight })'));
    if (!b || !vp.width || !vp.height) return undefined;
    const pct = (v: number, total: number) => Math.round((v / total) * 1000) / 10;
    return { x: pct(b.x, vp.width), y: pct(b.y, vp.height), w: pct(b.width, vp.width), h: pct(b.height, vp.height) };
  } catch {
    return undefined;
  }
}

/**
 * 1ステップの実行。通常実行（WebDriver.run）と記録モードの経路再生の両方から使う。
 * 戻り値は対象要素の位置（取れた場合のみ）。record.target に保存され、
 * ストーリーボード UI がスクショ上に「押した場所 / 確かめた場所」を描くのに使う。
 */
const UPLOAD_MIME: Record<string, string> = {
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/**
 * 走らせる前に名札と揃えられなかったファイル（files/ からの相対 → 理由）。このファイルを上げる upload は落とす
 * （古い版や手直しした本体のまま通さない）。ランナーは 1 回の実行で 1 つのプロセスなので、ここに置く
 */
const blockedUploads = new Map<string, string>();
export function blockUploads(failed: Array<{ rel: string; reason: string }>): void {
  for (const f of failed) blockedUploads.set(f.rel, f.reason);
}

/** 上げるファイル。名前を変えるときは中身を読んで別名で渡す */
/**
 * looks/ の中の基準のファイル。looks/ の外を指す名前と、looks/ 自体・途中のフォルダ・ファイルがリンクのときは断る
 * （取り込んだリポジトリのリンクをたどって、外のファイルを読んだり外に書いたりしない）
 */
export function looksFile(looksDir: string, rel: string): string {
  const base = path.resolve(looksDir);
  const abs = path.resolve(base, rel);
  if (!abs.startsWith(base + path.sep)) throw new Error(t('baseline は looks/ の中を指してください: {baseline}', { baseline: rel }));
  let cur = base;
  for (const part of ['', ...path.relative(base, abs).split(path.sep)]) {
    cur = path.join(cur, part);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) throw new Error(t('looks/ の中のリンクは使えません: {baseline}', { baseline: rel }));
  }
  return abs;
}

/** 基準が無かったときに今の見た目を置く。置く間に何か（リンクなど）が作られていたら書かない */
function writeNewLooks(abs: string, png: Uint8Array): void {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, png, { flag: 'wx' });
}

function uploadPayload(abs: string, as?: string): string | { name: string; mimeType: string; buffer: Buffer } {
  if (!as) return abs;
  return { name: as, mimeType: UPLOAD_MIME[path.extname(as).toLowerCase()] ?? 'application/octet-stream', buffer: readRealFile(abs) };
}

/**
 * goto の行き先。テスト先の中身（テスト・遷移図の画面の path）は信頼できないので、Web の対象では http(s) と about:blank だけ開く。
 * file: などを開かせると手元のフォルダ一覧・ファイルの中身を take で読み、request で外へ送れてしまう（#1366）。
 * context.route は file: に当たらないので、ここで断る。Electron のアプリが対象（anyScheme）なら今までどおり
 */
function gotoDestination(page: Page, target: string, extra: Pick<StepExtra, 'anyScheme' | 'baseUrl'>): string {
  const dest = resolveGoto(page, target);
  if (extra.anyScheme) return dest;
  let abs: string | null = /^[a-z][a-z0-9+.-]*:/i.test(dest) ? dest : null;
  if (!abs) {
    // 相対はコンテキストの基準（http(s) に限っている）か対象の URL で解く。解けなければブラウザの基準に任せる
    for (const base of [extra.baseUrl, page.url()]) {
      try {
        if (base) { abs = new URL(dest, base).href; break; }
      } catch { /* 次の基準で */ }
    }
  }
  if (abs && !isWebDestination(abs)) throw new Error(t('goto で開けるのは http(s) の URL だけです（{path}）', { path: target.split(/[?#]/)[0] }));
  return dest;
}

export type StepExtra = {
  inboxes?: Inbox[];
  /** テスト 1 件が始まった時刻。expectMessage はこれより後に届いたものだけを見る（無ければ 10 分前から） */
  since?: Date;
  /** take で取り出した値（後ろの手の {{名前}} に入る） */
  onTook?: (name: string, value: string, allowedOrigins?: string[]) => void;
  mailGuard?: MailGuard;
  /** valueFrom で入れる秘密の値（入れる前に知らせる。呼ぶ側が記録・trace から消す） */
  onSecret?: (value: string) => void;
  /** request を送った結果（証跡に残す） */
  onRequest?: (r: { method: string; url: string; status: number }) => void;
  /** request の相対 URL を解く基準（対象の baseUrl） */
  baseUrl?: string;
  /** goto で http(s) 以外も開く（Electron のアプリが対象。自分の file: の画面を持つのが普通） */
  anyScheme?: boolean;
  /** expectMessage で合ったもの（証跡に件名・宛先・本文の頭を残す） */
  onMessage?: (m: InboxMessage) => void;
  isCancelled?: () => boolean;
  /** expectAi: 親の AI に判断を頼む口（無ければ失敗）・同じ手の過去の文字（新しい順）・読んだ文字と判断の受け取り口 */
  judgeCheck?: JudgeCheck;
  past?: PastText[];
  onObserved?: (o: Observed) => void;
  /** この手のコマの写しを、ページでなくこの画像にする（expectDownload で見た PDF のページ） */
  onShot?: (png: Buffer) => void;
};

/**
 * ダウンロードした PDF の見た目を確かめる（#1183）。ページを画像にして、コマの写しにしてから（落ちても何を見たかが分かる）
 * looks は基準の写しと比べ、points は AI に見てもらう
 */
async function checkPdfLooks(
  step: Extract<Step, { action: 'expectDownload' }>,
  file: ReceivedFile,
  timeoutMs: number,
  filesDir: string | undefined,
  emit: DriverArgs['emit'],
  index: number,
  extra: StepExtra,
): Promise<void> {
  const bytes = new Uint8Array(fs.readFileSync(file.abs));
  // 中身で見分ける（文字を読めなかった PDF も、見た目は確かめられる）。%PDF- は頭の 1KB のどこかにある
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) {
    throw new Error(t('見た目（looks / points）を確かめられるのは PDF だけです（受け取ったのは「{name}」）', { name: file.name }));
  }
  if (step.points && !extra.judgeCheck) {
    throw new Error(t('points（AI に見てもらうこと）は AI に頼む口のある実行だけで動きます。アプリの中か、アプリを起動したまま CLI から実行してください'));
  }
  if (step.looks !== undefined && !filesDir) throw new Error(t('このモードでは見た目の確認ができません（基準の写しの置き場がありません）'));
  let shot: PdfPageShot;
  try {
    shot = await renderPdfPage(bytes, { page: step.pdfPage, area: step.area, jpeg: Boolean(step.points), timeoutMs });
  } catch (e) {
    throw new Error(t('「{name}」のページを画像にできませんでした: {error}', { name: file.name, error: e instanceof Error ? e.message : String(e) }));
  }
  extra.onShot?.(shot.png);
  const where = t('「{name}」の {page} ページ目', { name: file.name, page: shot.page });
  if (step.looks !== undefined) {
    const abs = looksFile(path.join(path.dirname(filesDir!), 'looks'), step.looks);
    if (!fs.existsSync(abs)) {
      writeNewLooks(abs, shot.png);
      emit({ type: 'log', message: t('見た目の基準が無かったので、いまの見た目を looks/{baseline} に保存しました', { baseline: step.looks }) });
    } else {
      const r = compareLooks(shot.png, fs.readFileSync(abs), step.tolerance);
      if (r.size) {
        throw new Error(t('{where}の大きさが基準と違います（基準 {baseline}、いま {current}。pdfPage・area か PDF の紙の大きさが変わった）', { where, baseline: r.size.baseline.join('×'), current: r.size.current.join('×') }));
      }
      if (!r.ok) {
        throw new Error(
          t('{where}の見た目が基準（looks/{baseline}）と {diff}% 違います（許すのは {max}% まで）', {
            where,
            baseline: step.looks,
            diff: Math.round(r.ratio * 1000) / 10,
            max: Math.round((step.tolerance ?? LOOKS_TOLERANCE) * 1000) / 10,
          }),
        );
      }
    }
  }
  if (step.points) {
    // データで中身が変わる PDF でも使えるように、過去の実行の文字とは比べない
    const text = shot.text.length > TEXT_MAX ? `${shot.text.slice(0, TEXT_MAX)}\n[…${shot.text.length - TEXT_MAX}]` : shot.text;
    const v = await extra.judgeCheck!({ index, describe: step.describe, points: step.points, text: `[${where}]\n${text}`, past: [], ...(shot.jpeg ? { shot: shot.jpeg.toString('base64') } : {}) });
    extra.onObserved?.({
      text,
      compared: [],
      ...(v.by ? { by: v.by } : {}),
      ...(v.points.length ? { points: v.points } : {}),
      ...(v.error ? { error: v.error } : {}),
    });
    const error = verdictError(v);
    if (error) throw new Error(error);
  }
}

export async function execWebStep(
  page: Page,
  step: Step,
  defaultTimeoutMs: number,
  index: number,
  emit: DriverArgs['emit'],
  waitForUser: DriverArgs['waitForUser'],
  /** upload の file を解決する基準。無ければ upload は失敗する（記録・スナップショット時）。 */
  filesDir?: string,
  /** awaitUserInput の値の受け取り口。無い経路（記録・スナップショット）では失敗する。 */
  waitForInput?: DriverArgs['waitForInput'],
  /** download で受け取ったファイルの置き場（テスト1件で1つ）。無ければその場限りで受け取る。 */
  downloads: DownloadBox = new DownloadBox(),
  /** 受信口と、取り出した値・届いたものの受け取り口（expectMessage・take）。無い経路では expectMessage は失敗する */
  extra: StepExtra = {},
): Promise<TargetBox | undefined> {
  // ステップ固有の上限（LLM の応答待ち等）があればそちらを優先する。
  const timeoutMs = step.timeoutMs ?? defaultTimeoutMs;
  const hasTarget = (s: Step): boolean => {
    const t = s as Extract<Step, { selector?: string }>;
    return Boolean(t.selector || t.role || t.text);
  };

  /**
   * 操作する要素を出す。見つからなければ一覧を送って続きを出させる（下まで送ると続きを読み込む一覧の 2 ページ目以降の行。
   * 確認の手と同じ lazy-list.ts）。出れば本来の待ち時間、出なければ短い最終確認だけにする（待ちを二重にしない）
   */
  const reveal = async (locator: Locator): Promise<number> =>
    (await untilWithMore(page, () => null, () => locator.isVisible(), timeoutMs)) ? timeoutMs : 2000;

  if (extra.mailGuard?.contains(step) && step.action !== 'request') {
    const destination = step.action === 'goto' ? resolveGoto(page, step.path) : page.url();
    extra.mailGuard.assert(step, destination);
    // Non-input actions never receive raw mail values through another frame.
    if (hasTarget(step) && step.action !== 'fill') {
      const handle = await resolveLocator(page, step).first().elementHandle({ timeout: timeoutMs });
      try { extra.mailGuard.assert(step, await handle.evaluate(() => (globalThis as unknown as { location: { origin: string } }).location.origin)); }
      finally { await handle.dispose(); }
    }
  }
  switch (step.action) {
    case 'goto': {
      const dest = gotoDestination(page, step.path, extra);
      if (extra.mailGuard?.contains(step.path)) { await gotoWithMailGuard(page, dest, extra.mailGuard, timeoutMs); return undefined; }
      await page.goto(dest, { timeout: timeoutMs, waitUntil: 'domcontentloaded' });
      return undefined;
    }

    // 再読み込み・戻る・進む（#1181）。待ち方は goto と同じ。戻る先が無くても失敗にしない
    // （同じ文書のまま URL だけ変わる画面では、戻れたかを返り値で決められない。着いた先は後ろの手で確かめる）
    case 'reload':
      await page.reload({ timeout: timeoutMs, waitUntil: 'domcontentloaded' });
      return undefined;
    case 'goBack':
      await page.goBack({ timeout: timeoutMs, waitUntil: 'domcontentloaded' });
      return undefined;
    case 'goForward':
      await page.goForward({ timeout: timeoutMs, waitUntil: 'domcontentloaded' });
      return undefined;

    // 別窓を閉じて開いた元のタブへ戻る（#1406）。戻り先は TabTracker が決める（残っているうち最後に開いたタブ）。
    // タブが 1 つだけなら閉じない（閉じるとブラウザごと終わり、後ろの手も後始末も走らない）
    case 'closeTab': {
      const open = page.context().pages().filter((p) => !p.isClosed());
      if (open.length < 2) throw new Error(t('閉じて戻るタブがありません（開いているタブはこの 1 つだけです）'));
      await page.close();
      return undefined;
    }

    case 'click': {
      // クリックで消える要素（メニュー項目等）があるので、位置は押す前に取る。
      // 要素が現れないケースで待ちを二重にしないため、現れなければ reveal が短い最終確認の時間を返す（エラー文は click のものを出す）。
      // 位置が取れたかでは待ちを縮めない（取れなくても押せることがある。前は Electron の窓で毎回 2 秒になり、遅い初回起動で落ちた）
      const locator = resolveLocator(page, step).first();
      const wait = await reveal(locator);
      const box = await captureBox(page, locator, wait);
      // button: right は右クリック（contextmenu が出る）、middle はホイールクリック（#1464）。省略は左。double はダブルクリック
      const opts = { timeout: wait, ...(step.button ? { button: step.button } : {}), ...(step.at ? { position: await positionIn(locator, step.at, wait) } : {}) };
      await (step.double ? locator.dblclick(opts) : locator.click(opts));
      return box;
    }

    case 'fill': {
      // valueFrom は OS キーチェーン（無ければ環境変数 GNOSIS_ECHO_SECRET_<名前>）から解決する。
      // 値はここでしか触らず、イベント・steps.jsonl には一切載せない
      // （ステップ自体が値を持たないので、証跡に混ざる余地が構造的に無い）。
      const locator = resolveLocator(page, step).first();
      if (step.valueFrom) {
        // 秘密は「使えるページ」の要素にだけ入れる。要素が入っているフレームの origin で確かめ、
        // 確かめたその要素に入れる（確かめた後に別のページへ移っていたら要素が外れて入らない）。
        // 受け取ったテストや AI が書いた手で、罠のページ・埋め込まれた別サイトに打たせないため
        const handle = await locator.elementHandle({ timeout: await reveal(locator) });
        try {
          const at = await handle.evaluate(() => (globalThis as unknown as { location: { origin: string } }).location.origin);
          const secret = resolveSecretFor(step.valueFrom, at);
          if (!secret) {
            throw new Error(
              t('秘密 "{name}" が見つかりません。`gnosis-echo secret set {name}` で登録するか、環境変数 {env} を設定してください', {
                name: step.valueFrom,
                env: `${SECRET_ENV_PREFIX}${step.valueFrom}`,
              }),
            );
          }
          extra.onSecret?.(secret.value);
          await handle.fill(secret.value, { timeout: timeoutMs });
        } finally {
          await handle.dispose();
        }
        return captureBox(page, locator);
      }
      if (step.value === undefined) {
        throw new Error(t('fill に value も valueFrom もありません'));
      }
      if (extra.mailGuard?.contains(step.value)) {
        // Use the same element after checking its frame, as with stored secrets.
        const handle = await locator.elementHandle({ timeout: await reveal(locator) });
        try { extra.mailGuard.assert(step.value, await handle.evaluate(() => (globalThis as unknown as { location: { origin: string } }).location.origin)); await handle.fill(step.value, { timeout: timeoutMs }); }
        finally { await handle.dispose(); }
      } else await locator.fill(step.value, { timeout: await reveal(locator) });
      return captureBox(page, locator);
    }

    case 'press':
      if (extra.mailGuard?.contains(step.key)) throw new Error('Use fill for an extracted mail value');
      if (hasTarget(step)) {
        const locator = resolveLocator(page, step).first();
        await locator.press(step.key, { timeout: await reveal(locator) });
        return captureBox(page, locator);
      }
      await page.keyboard.press(step.key);
      return undefined;

    case 'select': {
      if (extra.mailGuard?.contains(step.value)) throw new Error('Use fill for an extracted mail value');
      const locator = resolveLocator(page, step).first();
      const wait = await reveal(locator);
      // 表示ラベルで選べなければ value 属性で試す（人は画面の文字で書くことが多い）。
      try {
        await locator.selectOption({ label: step.value }, { timeout: wait });
      } catch {
        await locator.selectOption({ value: step.value }, { timeout: Math.min(timeoutMs, 3000) });
      }
      return captureBox(page, locator);
    }

    case 'upload': {
      if (extra.mailGuard?.contains(step)) throw new Error('Mail values cannot be used as upload filenames');
      if (!filesDir) throw new Error(t('このモードではファイル選択を再生できません'));
      const abs = path.resolve(filesDir, step.file);
      // files/ の外を指す相対パスは資産として持ち運べないので拒否する。
      if (!abs.startsWith(path.resolve(filesDir) + path.sep)) {
        throw new Error(t('file はプロジェクトの files/ 配下を指してください: {file}', { file: step.file }));
      }
      const blocked = blockedUploads.get(path.relative(filesDir, abs).split(path.sep).join('/'));
      if (blocked) throw new Error(t('files/{file} は名札と揃っていないので上げません（{reason}）', { file: step.file, reason: blocked }));
      // files/ はテスト先の中身（信頼できない）。リンクで外（秘密鍵など）を指していないかを実体で確かめる（#1366）
      const real = realFileIn(filesDir, path.relative(filesDir, abs));
      if ('problem' in real) {
        if (real.problem === 'outside') throw new Error(t('file はプロジェクトの files/ 配下を指してください: {file}', { file: step.file }));
        if (fs.existsSync(`${abs}.dvc`)) throw new Error(t('files/{file} は名札だけで、本体を置き場から取れていません（理由は実行の記録の最初にあります）', { file: step.file }));
        throw new Error(t('ファイルが見つかりません: files/{file}（プロジェクトの files/ に置いてください）', { file: step.file }));
      }
      // 中を指すリンクは実体の名前で上がらないよう、書いた名前で渡す
      const payload = uploadPayload(real.path, step.uploadAs ?? (path.basename(real.path) !== path.basename(abs) ? path.basename(abs) : undefined));
      if (hasTarget(step)) {
        const locator = resolveLocator(page, step).first();
        // 指定先が <input type=file> ならそのまま。ボタン等なら、それを押して開くファイル選択を横取りする。
        // ランナーは DOM 型を持たないので、ブラウザ側で文字列に落として判定する
        const isFileInput = await locator
          .evaluate((el) => {
            const e = el as unknown as { tagName?: string; type?: string };
            return e.tagName === 'INPUT' && String(e.type).toLowerCase() === 'file';
          })
          .catch(() => false);
        if (isFileInput) {
          await locator.setInputFiles(payload, { timeout: timeoutMs });
        } else {
          // click より先に filechooser 待ちが timeout で reject すると、その瞬間は誰も
          // await しておらず unhandled rejection で**ランナーごと死ぬ**（実際に起きた）。
          // 先に catch を握って、エラーは値として受け取り自分のタイミングで投げる。
          const chooserSafe: Promise<unknown> = page
            .waitForEvent('filechooser', { timeout: timeoutMs })
            .catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))));
          await locator.click({ timeout: timeoutMs });
          const chooser = await chooserSafe;
          if (chooser instanceof Error) {
            // ファイル選択が開かなかった。モーダル内の file input に入れる UI かもしれないので
            // ページ上のファイル入力へのフォールバックを試す
            const input = page.locator('input[type=file]').first();
            if ((await input.count()) > 0) {
              await input.setInputFiles(payload, { timeout: timeoutMs });
            } else {
              throw new Error(
                t('クリックしましたがファイル選択が開きませんでした（{error}）。アップロードの入り口（ボタンかファイル入力）を指定し直してください', {
                  error: chooser.message.split('\n')[0],
                }),
              );
            }
          } else {
            await (chooser as { setFiles: (f: typeof payload) => Promise<void> }).setFiles(payload);
          }
        }
      } else {
        // 指定が無ければページ上の（隠れているものも含む）最初のファイル入力に入れる
        await page.locator('input[type=file]').first().setInputFiles(payload, { timeout: timeoutMs });
      }
      return undefined;
    }

    case 'hover': {
      const locator = resolveLocator(page, step).first();
      const wait = await reveal(locator);
      const box = await captureBox(page, locator, wait);
      await locator.hover({ timeout: wait, ...(step.at ? { position: await positionIn(locator, step.at, wait) } : {}) });
      return box;
    }

    case 'drag': {
      const source = resolveLocator(page, step).first();
      const dest = locatorFor(page, step.to)?.first();
      if (!dest) throw new Error(t('drag に落とす先（to）の要素の指定がありません'));
      const wait = await reveal(source);
      const box = await captureBox(page, source, wait);
      await dragByMouse(page, source, dest, step.edge, wait);
      return box;
    }

    case 'draw': {
      const locator = resolveLocator(page, step).first();
      const wait = await reveal(locator);
      const box = await captureBox(page, locator, wait);
      await drawOn(page, locator, step.path, wait);
      return box;
    }

    case 'scroll': {
      if (!hasTarget(step)) {
        await page.evaluate(scrollBy, { to: step.by === undefined ? (step.to ?? 'end') : null, by: step.by ?? 0 });
        return undefined;
      }
      const locator = resolveLocator(page, step).first();
      const wait = await reveal(locator);
      const box = await captureBox(page, locator, wait);
      await locator.evaluate(scrollBy, { to: step.by === undefined ? (step.to ?? 'end') : null, by: step.by ?? 0 }, { timeout: wait });
      // 送った先で何か起きる（続きの読み込み・同意ボタンが押せるようになる）のを少し待つ
      await page.waitForTimeout(300);
      return box;
    }

    case 'download': {
      const locator = resolveLocator(page, step).first();
      const wait = await reveal(locator);
      const box = await captureBox(page, locator, wait);
      await downloads.receive(page, locator, wait);
      return box;
    }

    // 一覧が下まで送ると続きを読み込む作りだと、読み込み済みの分しか DOM に無い。
    // 見つからなければ一覧を送って続きを出させ、「無い」は終わりまで読んでから言う（lazy-list.ts）
    case 'expectVisible': {
      const locator = resolveLocator(page, step).first();
      const deadline = Date.now() + timeoutMs;
      if (!(await untilWithMore(page, () => null, () => locator.isVisible(), timeoutMs))) {
        throw new Error(t('「{target}」が {s} 秒待っても見えませんでした', { target: describeTarget(step), s: Math.round(timeoutMs / 1000) }));
      }
      // readable / framed: 人の目に見えるか（readable.ts）。消えていく・描き終わる途中もあるので、残りの時間の間くり返し見る
      if (step.readable || step.framed) {
        let why: string | null = null;
        await pollUntil(
          async () => (why = await judgeReadable(page, locator, step)) === null,
          Math.max(0, deadline - Date.now()),
          () => t('「{target}」は人の目に見えません: {why}', { target: describeTarget(step), why: why ?? t('要素が見つかりません') }),
        );
      }
      return captureBox(page, locator);
    }

    // 画面全体の崩れ（layout-check.ts）。描き終わる途中の重なりで落ちないよう、時間切れまで見直して最後に残ったものを出す
    case 'expectNoOverlap': {
      let last: LayoutScan | null = null;
      await pollUntil(
        async () => (last = await scanLayout(page)).issues.length === 0,
        timeoutMs,
        () => layoutFailure(page.url(), last?.issues ?? []),
      );
      // 上限を超えて見なかったものは、通っても黙らない（見ていない所があると記録に残す）
      const skippedNote = last ? layoutSkippedText((last as LayoutScan).skipped) : null;
      if (skippedNote) emit({ type: 'log', message: skippedNote });
      return undefined;
    }

    case 'expectHidden': {
      const locator = resolveLocator(page, step).first();
      const deadline = Date.now() + timeoutMs;
      // appearFirst: 出てから消えるのを待つ（送った直後でまだ出ていない「停止」等）。一覧は送らない。
      // 出る・消えるは 1 つの締め切りを分け合う（2 回 timeoutMs を使うと stepCeilingMs を越えて「固まった」扱いになる）
      if (step.appearFirst) {
        const s = Math.round(timeoutMs / 1000);
        // 時間切れだけを言い換える。指定の誤り（不正なセレクタ等）は元の理由のまま出す
        const timedOut = (e: unknown) => e instanceof Error && e.name === 'TimeoutError';
        try {
          await locator.waitFor({ state: 'visible', timeout: timeoutMs });
        } catch (e) {
          if (!timedOut(e)) throw e;
          throw new Error(
            t('「{target}」が {s} 秒待っても一度も出てきませんでした（処理が始まっていないか、一瞬で終わって見逃した可能性があります）', { target: describeTarget(step), s }),
          );
        }
        try {
          await locator.waitFor({ state: 'hidden', timeout: Math.max(1, deadline - Date.now()) });
        } catch (e) {
          if (!timedOut(e)) throw e;
          // 出たことは確かめた（時間切れの延長では、残りの「消える」だけを待つ）
          throw Object.assign(new Error(t('「{target}」は出ましたが、{s} 秒待っても消えませんでした', { target: describeTarget(step), s })), { appeared: true });
        }
        return undefined;
      }
      // 始めに見えていたものは、消えるのを待つ確認（ダイアログが閉じる・読み込み中が消える）。一覧を読む必要は無い
      if (await locator.isVisible().catch(() => false)) {
        await locator.waitFor({ state: 'hidden', timeout: timeoutMs });
        return undefined;
      }
      const seen = await readToEnd(page, () => locator.isVisible(), deadline);
      // 見た直後に出たもの（遅れて出た帯・読み込み中）は、始めに見えていたものと同じく消えるのを待つ
      if (seen === 'appeared') {
        await locator.waitFor({ state: 'hidden', timeout: Math.max(1, deadline - Date.now()) });
        return undefined;
      }
      if (seen === 'found') throw new Error(t('一覧を下まで読み込むと「{target}」が出てきました', { target: describeTarget(step) }));
      if (seen === 'unfinished') {
        throw new Error(
          t('一覧を終わりまで読み込めず、「{target}」が無いとは言い切れません。検索や絞り込みで一覧を狭めてから確かめてください', { target: describeTarget(step) }),
        );
      }
      return undefined;
    }

    case 'expectText': {
      const locator = resolveLocator(page, step).first();
      // take があるときは、取り出す部分が出るまで待つ（contains を省いた合計欄など、先に空の枠が出る画面）
      const has = async () => {
        const text = (await locator.textContent({ timeout: 1000 })) ?? '';
        return text.includes(step.contains) && (!step.take || takeValue(text, step.take) !== null);
      };
      const scope = step.selector ? () => locator : () => null;
      if (!(await untilWithMore(page, scope, has, timeoutMs))) {
        throw new Error(t('テキスト "{text}" が見つかりませんでした', { text: step.contains }));
      }
      if (step.take) {
        const text = (await locator.textContent({ timeout: 1000 })) ?? '';
        const v = takeValue(text, step.take);
        if (v === null) throw new Error(t('「{target}」の文字から {pattern} に合う部分が見つかりません（値「{name}」）', { target: describeTarget(step), pattern: step.take.pattern, name: step.take.name }));
        extra.onTook?.(step.take.name, v);
      }
      return captureBox(page, locator);
    }

    // 押せる・値・属性・件数。満たされるまで待ち、時間切れは期待と実際を並べて失敗にする（state-checks.ts）
    case 'expectEnabled':
    case 'expectDisabled':
    case 'expectValue':
    case 'expectAttribute':
    case 'expectCount': {
      const all = resolveLocator(page, step);
      await checkState(all, step, describeTarget(step), timeoutMs);
      return captureBox(page, all.first());
    }

    case 'expectNumber': {
      const q = numberQuery(step);
      if (!q) throw new Error(t('比べる相手（equals / lessThan など）が 1 つ必要です'));
      const locator = resolveLocator(page, step);
      const want = numberOf(q.to);
      if (want === null) throw new Error(t('比べる相手「{value}」を数として読めません（取り出す手が前にあるか確かめてください）', { value: String(q.to) }));
      let last = '';
      await pollUntil(
        async () => {
          const count = await locator.count();
          if (count === 0) {
            last = t('「{target}」が画面にありません', { target: describeTarget(step) });
            return false;
          }
          if (!step.sum && count > 1) {
            last = t('「{target}」が {n} 個当たりました。1 つに絞るか、足すなら sum: true を付けてください', { target: describeTarget(step), n: count });
            return false;
          }
          const texts = await locator.allTextContents();
          const nums = texts.map((x) => parseNumber(x, step.pattern));
          const bad = nums.findIndex((x) => x === null);
          if (bad >= 0) {
            last = t('{n} 番目の文字から数を読めません', { n: bad + 1 });
            return false;
          }
          const got = (nums as number[]).reduce((a, b) => a + b, 0);
          last = t('読んだ数 {got}（{n} 件{sum}）が「{want} {op}」になりません', { got, n: nums.length, sum: step.sum ? t('の和') : '', want, op: compareLabel(q.op) });
          return compareNumbers(got, q.op, want, step.within);
        },
        timeoutMs,
        () => last,
      );
      return captureBox(page, locator.first());
    }

    case 'expectAi': {
      // 対象を省けばページ全体の文字を読む
      const locator = (hasTarget(step) ? resolveLocator(page, step) : page.locator('body')).first();
      await runAiCheck(page, step, index, timeoutMs, locator, extra.judgeCheck, extra.past ?? [], (o) => extra.onObserved?.(o));
      return hasTarget(step) ? captureBox(page, locator) : undefined;
    }

    case 'request':
      await execRequest(step, (u) => {
        const r = resolveGoto(page, u);
        return /^[a-z][a-z0-9+.-]*:/i.test(r) || !extra.baseUrl ? r : new URL(r, extra.baseUrl).toString();
      }, timeoutMs, (name, value, origins) => extra.onTook?.(name, value, origins), extra.isCancelled, (dest) => extra.mailGuard?.assert(step, dest), (r) => extra.onRequest?.(r));
      return undefined;

    case 'expectMessage': {
      const inbox = (extra.inboxes ?? []).find((b) => b.id === step.inbox);
      if (!inbox) {
        const ids = (extra.inboxes ?? []).map((b) => b.id);
        throw new Error(
          t('受信口「{inbox}」が project.yaml の inboxes にありません', { inbox: step.inbox }) + (ids.length ? t('（あるのは {ids}）', { ids: ids.join(', ') }) : ''),
        );
      }
      const since = extra.since ?? new Date(Date.now() - 10 * 60_000);
      const m = await waitMessage(inbox, step, since, timeoutMs, extra.isCancelled, { projectRoot: filesDir ? path.dirname(filesDir) : undefined });
      extra.onMessage?.(m);
      if (step.take) {
        const v = takeValue(`${m.subject}\n${m.text}`, step.take);
        if (v === null) throw new Error(t('届いた「{subject}」の本文に {pattern} に合う部分がありません（値「{name}」）', { subject: '[mail]', pattern: '[pattern]', name: step.take.name }));
        // 有料のメール（Gmail・Microsoft・echo-mail）から取った値は、人が接続のときに確かめたサイトにだけ入れる
        const root = filesDir ? path.dirname(filesDir) : '';
        const origins = inbox.kind === 'gmail' || (inbox.kind === 'imap' && inbox.oauth)
          ? mailOAuth.allowedOrigins(inbox, root) : inbox.kind === 'echo-mail' ? echoMailGrants.allowedOrigins(inbox, root) : undefined;
        extra.onTook?.(step.take.name, v, origins);
      }
      return undefined;
    }

    case 'expectLooks': {
      const locator = resolveLocator(page, step).first();
      if (!(await untilWithMore(page, () => null, () => locator.isVisible(), timeoutMs))) {
        throw new Error(t('「{target}」が {s} 秒待っても見えませんでした', { target: describeTarget(step), s: Math.round(timeoutMs / 1000) }));
      }
      await locator.scrollIntoViewIfNeeded({ timeout: timeoutMs }).catch(() => undefined);
      // 描き終わり（キャンバスのアニメーション・遅れて届く画像）を少し待ってから撮る。大きさは CSS の px（端末の倍率に依らない）
      await page.waitForTimeout(300);
      const current = await locator.screenshot({ scale: 'css', animations: 'disabled', timeout: timeoutMs });
      if (!filesDir) throw new Error(t('このモードでは見た目の確認ができません（基準の写しの置き場がありません）'));
      // 基準の置き場は files/ の隣の looks/（Project.looksDir と同じ）
      const abs = looksFile(path.join(path.dirname(filesDir), 'looks'), step.baseline);
      if (!fs.existsSync(abs)) {
        writeNewLooks(abs, current);
        emit({ type: 'log', message: t('見た目の基準が無かったので、いまの見た目を looks/{baseline} に保存しました', { baseline: step.baseline }) });
        return captureBox(page, locator);
      }
      const r = compareLooks(current, fs.readFileSync(abs), step.tolerance);
      if (r.size) {
        throw new Error(t('「{target}」の大きさが基準と違います（基準 {baseline}、いま {current}）', { target: describeTarget(step), baseline: r.size.baseline.join('×'), current: r.size.current.join('×') }));
      }
      if (!r.ok) {
        throw new Error(
          t('「{target}」の見た目が基準（looks/{baseline}）と {diff}% 違います（許すのは {max}% まで）', {
            target: describeTarget(step),
            baseline: step.baseline,
            diff: Math.round(r.ratio * 1000) / 10,
            max: Math.round((step.tolerance ?? LOOKS_TOLERANCE) * 1000) / 10,
          }),
        );
      }
      return captureBox(page, locator);
    }

    case 'expectUrl': {
      const { contains, take } = step;
      // take があるときは、取り出せるまで待つ（保存の後で /items/new → /items/42 に変わる画面）
      await pollUntil(
        async () => (contains === undefined || page.url().includes(contains)) && (!take || takeFromUrl(page.url(), take) !== null),
        timeoutMs,
        () =>
          contains !== undefined && !page.url().includes(contains)
            ? t('URL に "{text}" が含まれていません（現在: {url}）', { text: contains, url: page.url() })
            : t('URL から値「{name}」を取り出せません（{how}、現在: {url}）', { name: take!.name, how: take!.query ? `query: ${take!.query}` : `pattern: ${take!.pattern}`, url: page.url() }),
      );
      if (take) extra.onTook?.(take.name, takeFromUrl(page.url(), take)!);
      return undefined;
    }

    case 'expectDownload': {
      const file = downloads.last;
      if (!file) throw new Error(t('確かめるファイルがありません（先に「ダウンロード」のステップでファイルを受け取ってください）'));
      if (step.fileName && !file.name.includes(step.fileName)) {
        throw new Error(t('ファイル名に "{text}" が含まれていません（受け取ったのは「{name}」）', { text: step.fileName, name: file.name }));
      }
      if (file.bytes === 0) throw new Error(t('「{name}」は空のファイルでした', { name: file.name }));
      // 「無い」だけでは、見出しだけの表やログイン画面の HTML が届いても通るので、期待した中身の確認と組にする
      if (step.notContains !== undefined && step.contains === undefined) {
        throw new Error(t('notContains は、届いて欲しい中身を書く contains と一緒に使ってください'));
      }
      if (step.contains !== undefined || step.notContains !== undefined) {
        const { text, error } = file.content;
        if (text === undefined) throw new Error(t('「{name}」の中身を確かめられません: {error}', { name: file.name, error: error ?? t('読めませんでした') }));
        const normalized = text.normalize('NFC');
        if (step.contains !== undefined && !normalized.includes(step.contains.normalize('NFC'))) {
          throw new Error(
            `${t('「{name}」の中身に "{text}" が含まれていません', { name: file.name, text: step.contains })}\n${t('（中身の冒頭: {excerpt}）', { excerpt: excerpt(text) })}`,
          );
        }
        if (step.notContains !== undefined && file.content.incomplete) {
          throw new Error(t('「{name}」の中身を確かめられません: {error}', { name: file.name, error: t('読めなかった部分があり、含まれていないとは言えません') }));
        }
        if (step.notContains !== undefined && normalized.includes(step.notContains.normalize('NFC'))) {
          throw new Error(t('「{name}」の中身に、含まれてはいけない "{text}" が含まれています', { name: file.name, text: step.notContains }));
        }
      }
      if (step.looks !== undefined || step.points !== undefined) await checkPdfLooks(step, file, timeoutMs, filesDir, emit, index, extra);
      return undefined;
    }

    case 'awaitUser':
      // 制約「最初期はパスワードなどの入力はユーザーに任せる」。
      // ブラウザを開いたまま止め、利用者が手で操作したらUIから続行してもらう。
      emit({ type: 'await:user', index, message: step.message });
      await waitForUser(page);
      return undefined;

    case 'awaitUserInput': {
      // 2段階認証のワンタイムコードのように、事前に用意できない値を人から受け取る。
      // 秘密と同じ扱いで、受け取った値はイベントにも記録にも出さない。
      if (!waitForInput) {
        throw new Error(t('この経路では awaitUserInput を扱えません（値の受け取り口が無い）'));
      }
      emit({ type: 'await:input', index, prompt: step.prompt, timeoutMs: step.timeoutMs });
      const value = await waitForInput(step.timeoutMs);
      if (!value) throw new Error(t('入力を受け取れませんでした（時間切れか空の値）'));
      const locator = resolveLocator(page, step).first();
      await locator.fill(value, { timeout: timeoutMs });
      return captureBox(page, locator);
    }
  }
  return undefined;
}

/** 確かめる相手を人の言葉で（エラー文用） */
/** 掴む・落とす先の要素の中の点（ビューポート基準の px）。edge はその端から 1/5 内側 */
async function pointIn(locator: Locator, edge: DragEdge | undefined, timeoutMs: number, what: string): Promise<{ x: number; y: number }> {
  await locator.waitFor({ state: 'visible', timeout: timeoutMs });
  await locator.scrollIntoViewIfNeeded({ timeout: timeoutMs }).catch(() => undefined);
  const b = await locator.boundingBox({ timeout: timeoutMs });
  if (!b || b.width === 0 || b.height === 0) throw new Error(t('{what}の位置が取れません（画面に大きさを持って描かれていない）', { what }));
  const inset = (len: number) => Math.min(len / 5, 8);
  return {
    x: edge === 'left' ? b.x + inset(b.width) : edge === 'right' ? b.x + b.width - inset(b.width) : b.x + b.width / 2,
    y: edge === 'top' ? b.y + inset(b.height) : edge === 'bottom' ? b.y + b.height - inset(b.height) : b.y + b.height / 2,
  };
}

export type DragEdge = 'top' | 'bottom' | 'left' | 'right';

/** 要素の中の位置（割合）を、要素の左上からの px に（Playwright の position） */
async function positionIn(locator: Locator, at: InPoint, timeoutMs: number): Promise<{ x: number; y: number }> {
  const b = await locator.boundingBox({ timeout: timeoutMs });
  if (!b || b.width === 0 || b.height === 0) throw new Error(t('要素の位置が取れません（画面に大きさを持って描かれていない）'));
  // 端ちょうど（1）は要素の外になるので、内側に寄せる
  return { x: Math.min(at.x * b.width, b.width - 1), y: Math.min(at.y * b.height, b.height - 1) };
}

/**
 * 要素の上をなぞる。押す → 点を順に（間は細かく刻んで）動かす → 離す。描画は動きの細かさで線の滑らかさが決まり、
 * つまみ・範囲選択は掴みの閾値があるので、ドラッグと同じく人の速さで動かす
 */
export async function drawOn(page: Page, locator: Locator, path: InPoint[], timeoutMs: number): Promise<void> {
  await locator.waitFor({ state: 'visible', timeout: timeoutMs });
  await locator.scrollIntoViewIfNeeded({ timeout: timeoutMs }).catch(() => undefined);
  const b = await locator.boundingBox({ timeout: timeoutMs });
  if (!b || b.width === 0 || b.height === 0) throw new Error(t('なぞる要素の位置が取れません（画面に大きさを持って描かれていない）'));
  const at = (p: InPoint) => ({ x: b.x + Math.min(p.x * b.width, b.width - 1), y: b.y + Math.min(p.y * b.height, b.height - 1) });
  const pts = path.map(at);
  await page.mouse.move(pts[0].x, pts[0].y);
  await page.mouse.down();
  try {
    for (let i = 1; i < pts.length; i++) {
      const from = pts[i - 1];
      const to = pts[i];
      const n = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 6));
      for (let k = 1; k <= n; k++) {
        await page.mouse.move(from.x + ((to.x - from.x) * k) / n, from.y + ((to.y - from.y) * k) / n);
        if (k % 4 === 0) await page.waitForTimeout(8);
      }
    }
    await page.waitForTimeout(60);
  } finally {
    await page.mouse.up();
  }
  await page.waitForTimeout(200);
}

/** スクロールする（ブラウザの中で走る）。el が無ければページ。to = 端・先頭、無ければ by px 送る */
function scrollBy(el: unknown, arg?: { to: 'end' | 'start' | null; by: number }): void {
  const w = globalThis as any;
  const a = (arg ?? el) as { to: 'end' | 'start' | null; by: number };
  // 指した要素がスクロールしないなら、いちばん近いスクロールする親（記録では中の文字で指されることがある）
  const scrolls = (x: any) =>
    x.scrollHeight > x.clientHeight + 2 && /(auto|scroll|overlay)/.test(w.getComputedStyle(x).overflowY);
  let target = arg ? (el as any) : w.document.scrollingElement;
  if (arg) {
    while (target && target !== w.document.body && !scrolls(target)) target = target.parentElement;
    if (!target || target === w.document.body) target = w.document.scrollingElement;
  }
  if (a.to === 'end') target.scrollTop = target.scrollHeight;
  else if (a.to === 'start') target.scrollTop = 0;
  else target.scrollTop += a.by;
}

/**
 * 要素を掴んで別の要素へ落とす。マウスを押したまま小刻みに動かし、間を置く。
 *
 * Playwright の dragTo（押す → 1 回動かす → 離す）では、ポインターのイベントで作られた並び替え
 * （dnd-kit の PointerSensor、react-beautiful-dnd 系）が「掴んだ」と判定しない（距離の閾値と、
 * 動きの回数・間隔を見ている）。合成の DragEvent は HTML5 の DnD にしか効かない。
 * 人と同じ動き（押す → 少し動かして掴ませる → 落とす先まで十数回に分けて動かす → 止まる → 離す）なら
 * HTML5 の DnD（chromium / firefox / webkit とも）・SortableJS・dnd-kit・hello-pangea/dnd の全部で動いた
 * （2026-10-24 実測。test/drag.test.mjs に同じ作りの fixture がある）。
 *
 * 落とす先の位置は掴んだ直後に 1 回だけ測る。並び替え UI は通り過ぎた項目をずらすので、
 * 着いてから測り直して寄せると元に戻ってしまう。
 */
export async function dragByMouse(page: Page, source: Locator, dest: Locator, edge: DragEdge | undefined, timeoutMs: number): Promise<void> {
  const s = await pointIn(source, undefined, timeoutMs, t('掴む要素'));
  // 落とす先が無いのに掴むと、離した時に元の場所へ戻るだけで済むが、先に無いと分かるなら掴まない
  await dest.waitFor({ state: 'visible', timeout: timeoutMs });
  await page.mouse.move(s.x, s.y);
  await page.mouse.down();
  try {
    // 少し動かして「掴んだ」と判定させる（閾値は数 px〜8px のものが多い）
    await page.mouse.move(s.x + 3, s.y + 3);
    await page.waitForTimeout(60);
    await page.mouse.move(s.x + 10, s.y + 10);
    await page.waitForTimeout(60);
    const d = await pointIn(dest, edge, timeoutMs, t('落とす先'));
    const from = { x: s.x + 10, y: s.y + 10 };
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(from.x + ((d.x - from.x) * i) / steps, from.y + ((d.y - from.y) * i) / steps);
      await page.waitForTimeout(16);
    }
    // 着いてから少し止まる（落とす先の強調・差し込み位置の計算は動きが止まってから決まるものがある）
    await page.waitForTimeout(150);
  } finally {
    await page.mouse.up();
  }
  // 落とした後の動き（戻る・詰めるアニメーション）が終わるのを少し待つ。確定は後ろの確認の手が待つ
  await page.waitForTimeout(300);
}

function describeTarget(step: Step): string {
  const tg = step as Extract<Step, { selector?: string }>;
  return tg.text ?? tg.name ?? tg.selector ?? step.describe ?? t('対象');
}

async function pollUntil(
  check: () => Promise<boolean>,
  timeoutMs: number,
  onTimeout: () => string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  for (;;) {
    try {
      if (await check()) return;
    } catch (e) {
      lastError = e;
    }
    if (Date.now() >= deadline) {
      throw new Error(onTimeout() + (lastError ? `\n${t('(直近のエラー: {error})', { error: String(lastError) })}` : ''));
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * 人が映して見る・操作するブラウザ（ログイン・試し走り＝相談）の画面の密度。
 * 1 だと Retina の画面に等倍の画像を引き伸ばすことになり、文字がにじむ。
 * レイアウト（CSS px の大きさ）は変わらないので、テストの見え方には響かない。
 * テストの実行そのもの（録画・trace・スクショ）は 1 のまま（結果と保存の大きさを変えない）。
 */
export const SCREEN_SCALE = 2;

/**
 * 高密度で映すブラウザの起動引数。裏で動かす chromium は、ページの密度（deviceScaleFactor）を
 * 上げてもスクリーンキャストのコマは等倍のまま（止まっている間の補いのスクショだけ高密度になり、
 * 打っている間だけ粗くなる）。起動時に密度を指定すると、コマも高密度で来る。
 */
export function screenLaunchArgs(browser: 'chromium' | 'firefox' | 'webkit'): string[] {
  return browser === 'chromium' ? [`--force-device-scale-factor=${SCREEN_SCALE}`] : [];
}

/**
 * 実況フレームの供給を始め、止める関数を返す。
 * 送りすぎると JSONL/IPC を圧迫するので 5fps 程度に間引く。大きさは既定でページの大きさ（CSS px）まで。
 * 画面に映して操作してもらう用途（ログイン・相談）では opts で細かく・速く・高密度（scale）にする。
 */
export async function startLiveFrames(
  page: Page,
  browser: 'chromium' | 'firefox' | 'webkit',
  onFrame: (jpegBase64: string) => void,
  opts: { minIntervalMs?: number; scale?: number; quality?: number } = {},
): Promise<() => Promise<void>> {
  const MIN_INTERVAL_MS = opts.minIntervalMs ?? 200;
  const quality = opts.quality ?? 70;
  const vp = page.viewportSize() ?? { width: 1280, height: 720 };
  const scale = opts.scale ?? 1;
  let last = 0;
  const push = (data: string) => {
    last = Date.now();
    onFrame(data);
  };

  if (browser === 'chromium') {
    try {
      const cdp = await page.context().newCDPSession(page);
      cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number }) => {
        // ack しないと次のフレームが来ない
        void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
        if (Date.now() - last < MIN_INTERVAL_MS) return;
        push(f.data);
      });
      await cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality,
        maxWidth: Math.round(vp.width * scale),
        maxHeight: Math.round(vp.height * scale),
        everyNthFrame: 1,
      });
      // スクリーンキャストは画面が変化した時しかコマを送らない（特にヘッドレス）。
      // 無変化が続く間は軽いスクショで補い、「止まっているのか動いているのか」を見せ続ける。
      let stopped = false;
      const heartbeat = (async () => {
        while (!stopped && !page.isClosed()) {
          await new Promise((r) => setTimeout(r, 700));
          if (stopped || Date.now() - last < 1500) continue;
          try {
            // caret: 'initial' = 入力中の文字カーソルを消さない（画面越しに操作している時のため）
            // 'device' = 画面の密度のまま（スクリーンキャストのコマと揃える。高密度のときに粗いコマが混ざらない）
            const buf = await page.screenshot({
              type: 'jpeg',
              quality,
              scale: scale > 1 ? 'device' : 'css',
              caret: 'initial',
            });
            push(buf.toString('base64'));
          } catch {
            /* 遷移中など */
          }
        }
      })();
      return async () => {
        stopped = true;
        await heartbeat.catch(() => undefined);
        await cdp.send('Page.stopScreencast').catch(() => undefined);
        await cdp.detach().catch(() => undefined);
      };
    } catch {
      /* CDP が使えなければ下のスクショ方式へ */
    }
  }

  // Firefox / WebKit（または CDP 失敗時）: 定期スクショ。操作と競合しないよう軽めに。
  let stopped = false;
  const tick = async () => {
    while (!stopped && !page.isClosed()) {
      try {
        const buf = await page.screenshot({ type: 'jpeg', quality, scale: scale > 1 ? 'device' : 'css' });
        onFrame(buf.toString('base64'));
      } catch {
        /* ページ遷移中など */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  };
  const loop = tick();
  return async () => {
    stopped = true;
    await loop.catch(() => undefined);
  };
}

export class WebDriver implements TargetDriver {
  readonly kind = 'web';

  async run({
    test,
    config,
    outDir,
    filesDir,
    storageState,
    askLogin,
    screen,
    live = true,
    emit,
    waitForUser,
    waitForInput,
    isCancelled,
    cancellationReason,
    onCancel,
  }: DriverArgs): Promise<CaseResult> {
    const baseUrl = test.baseUrl ?? config.baseUrl;
    const cancelled = () => isCancelled?.() ?? false;
    const stepsDir = path.join(outDir, 'steps');
    fs.mkdirSync(stepsDir, { recursive: true });

    const jsonl = fs.createWriteStream(path.join(outDir, 'steps.jsonl'), { flags: 'w' });
    // 受け取ったファイルは証跡として downloads/ に残す（レビューで中身を開いて見られるように）
    const downloads = new DownloadBox(path.join(outDir, 'downloads'), outDir);
    const records: StepRecord[] = [];
    const startedAt = new Date().toISOString();

    // awaitUser があるケースはブラウザが見えていないと操作できない（親が画面を映して操作を伝えるなら窓は要らない）
    const needsHuman = !screen && test.steps.some((s) => s.step.action === 'awaitUser');
    const headed = config.headed || needsHuman;

    let browser: Browser | undefined;
    let overallStatus: 'passed' | 'failed' = 'passed';
    let finallyFailed = false;
    // ログイン画面で止まった（親が人にログインを頼んでやり直す）。自分でログインするテストは対象外
    const watchLoginWall = Boolean(askLogin) && !testHandlesLogin(test);
    const hadSession = Boolean(storageState && fs.existsSync(storageState));
    const loaded = hadSession ? loadedState(storageState) : undefined;
    let loginWall = false;
    let videoRel: string | undefined;
    let traceRel: string | undefined;
    /** valueFrom で入れた秘密の値（trace から消す） */
    const usedSecrets: string[] = [];
    /** ブラウザが返事をしなくなった。以降は何も頼まない（後始末も）。閉じる処理は上限つき */
    let stuck = false;
    const log = (message: string) => emit({ type: 'log', message });

    try {
      emit({
        type: 'run:start',
        caseId: test.id,
        title: test.title,
        totalSteps: test.steps.length + test.finally.length,
      });

      // ブラウザ・コンテキスト・最初のタブを開き、タブが返事をするのを確かめてから始める。
      // 返事が無ければ閉じて開き直し、それでも駄目なら理由を知らせて失敗で終える（run:end まで流す。
      // 前は起動で落ちると結果も知らせも無いままランナーが終わり、画面は「実行中」のままだった）
      let opened: { context: BrowserContext; firstPage: Page };
      try {
        opened = await openResponsive(
          async (attempt) => {
            if (attempt > 1 && browser) {
              const old = browser;
              browser = undefined;
              await quietly(() => old.close());
            }
            if (!browser?.isConnected()) browser = await engines[config.browser].launch({ headless: !headed, timeout: OPEN_MS / 2 });
            // 保存済みログイン状態があれば読み込む。「毎回クリーンなブラウザ」の原則は保つが、
            // 認証済みという出発点だけは持ち込む（MFA のあるサービスでは他に手が無い）。
            // 画面の覚え（localStorage の検索語など）は持ち込まない（前のテストの続きから始めない。testStartState）
            const context = await newEchoContext(browser, {
              ...contextScreen(config),
              baseURL: baseUrl,
              recordVideo: { dir: outDir, size: screenSize(config) },
              storageState: hadSession ? testStartState(storageState) : undefined,
            }, config);
            await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
            const firstPage = await context.newPage();
            return { context, firstPage };
          },
          (t) => t.firstPage,
          (t) => t.context.close(),
          { what: t('ブラウザ'), log },
        );
      } catch (e) {
        // 開き直しても立ち上がらない。理由を知らせて失敗で終える（下の catch で受ける）
        throw new BrowserStuckError(cancelled() ? (cancellationReason?.() ?? CANCELLED_MESSAGE) : cleanError(e));
      }
      const { context, firstPage } = opened;
      if (hadSession) log(t('保存済みのログイン状態を読み込みました'));

      // 録画はコンテキスト生成と同時に始まる。ここを 0ms 基準にすることで
      // 各ステップの自然言語の判定条件を動画の再生位置に紐づけられる。
      const t0 = Date.now();
      const video = firstPage.video();
      // 新しいタブが開いたらそちらを操作する。写し・ログイン画面の見立ても同じタブで行う
      const tabs = await TabTracker.attach(context, firstPage, config.stepTimeoutMs);
      // 中止: 進行中の操作を打ち切るためにページだけ閉じる（context は残して録画・trace を確定させる）
      onCancel?.(() => tabs.closeAll());

      // 実況用のスクリーンキャスト。UI が「いま裏で何をしているか」を映すためのもので、
      // 失敗してもランは続ける。Chromium は CDP で押し出し、他は間引きスクショで代替。
      // タブが変わったら映す先も変える
      // 実況は補助。CDP が返事をしないときに付き合って本編を止めない（上限つき、失敗は無視）。映す人がいなければ撮らない（#1046）
      const startLive = async (page: Page): Promise<() => Promise<void>> => {
        if (!live) return async () => undefined;
        return withDeadline(
          startLiveFrames(page, config.browser, (data) => emit({ type: 'frame', caseId: test.id, data, tMs: Date.now() - t0, ...page.viewportSize() })),
          OPEN_MS / 6,
          () => t('実況の開始が終わりません'),
        ).catch(() => async () => undefined);
      };
      let livePage = firstPage;
      let stopLive = await startLive(firstPage);
      const followLive = async () => {
        const cur = tabs.peek();
        if (cur === livePage || cur.isClosed()) return;
        await quietly(stopLive);
        livePage = cur;
        stopLive = await startLive(cur);
      };

      let failed = false;
      for (let index = 0; index < test.steps.length; index++) {
        const { step, sourceNode, sourceTitle } = test.steps[index];

        // 前のステップが落ちた後（と中止の後）は実行しない。「どこで壊れたか」を明確にするため。
        if (failed || cancelled()) {
          const rec: StepRecord = {
            index,
            action: step.action,
            describe: step.describe,
            status: 'skipped',
            tStartMs: Date.now() - t0,
            tEndMs: Date.now() - t0,
            sourceNode,
            sourceTitle,
          };
          records.push(rec);
          jsonl.write(JSON.stringify(rec) + '\n');
          emit({ type: 'step:end', record: rec });
          continue;
        }

        emit({ type: 'step:start', index, describe: step.describe, action: step.action });
        const tStartMs = Date.now() - t0;
        let status: StepRecord['status'] = 'passed';
        let error: string | undefined;
        let targetBox: TargetBox | undefined;

        try {
          const run = execWebStep(
            await tabs.current(),
            step,
            config.stepTimeoutMs,
            index,
            emit,
            waitForUser,
            filesDir,
            waitForInput,
            downloads,
            { onSecret: (value) => usedSecrets.push(value) },
          );
          // 人を待つ手に上限は無い。それ以外は、手の待ち上限を大きく超えても戻らないなら固まっている
          const limit = stepCeilingMs(step.action, step.timeoutMs ?? config.stepTimeoutMs);
          targetBox = step.action === 'awaitUser' ? await run : await withDeadline(run, limit, () => t('「{describe}」が {s} 秒たっても終わりません', { describe: step.describe, s: Math.round(limit / 1000) }));
        } catch (e) {
          status = 'failed';
          failed = true;
          overallStatus = 'failed';
          // 中止で打ち切られた操作のエラー文（Target closed 等）は人には無意味なので言い換える
          error = cancelled() ? (cancellationReason?.() ?? CANCELLED_MESSAGE) : cleanError(e);
          if (!cancelled()) {
            // 落ちた理由を見立てる前に、タブが返事をするか確かめる（返事の無いタブに聞くと戻ってこない）
            stuck = isStuck(e) || !(await responds(tabs.peek()));
            if (stuck) {
              error = `${t('ブラウザが応答しなくなりました（{url}）。残りは走らせません', { url: tabs.peek().url() })}\n${error}`;
              log(error.split('\n')[0]);
            } else if (watchLoginWall && (await isLoginWall(tabs.peek(), baseUrl, storageState))) {
              loginWall = true;
              error = `${t('ログイン画面で止まりました（{why}）', { why: hadSession ? t('保存したログインが切れているようです') : t('ログインしていないようです') })}\n${error}`;
            }
          }
        }

        // 成否にかかわらず全ステップのスクショを撮る。
        // 失敗時だけだと「直前まで何が映っていたか」が分からずレビューできない。
        // （応答しなくなったブラウザには頼まない: 戻ってこない）
        const shot = `steps/${String(index).padStart(3, '0')}.png`;
        if (!stuck) {
          try {
            await tabs.peek().screenshot({ path: path.join(outDir, shot) });
          } catch {
            /* ページが閉じている等。スクショ失敗でランを落とさない */
          }
          await followLive();
        }

        const rec: StepRecord = {
          index,
          action: step.action,
          describe: step.describe,
          status,
          tStartMs,
          tEndMs: Date.now() - t0,
          sourceNode,
          sourceTitle,
          screenshot: stuck ? undefined : shot,
          ...(status === 'failed' && !stuck && !cancelled() ? await failureView(tabs.peek()) : {}),
          file: status === 'passed' && step.action === 'download' ? downloads.last?.rel : undefined,
          error,
          target: targetBox,
        };
        records.push(rec);
        jsonl.write(JSON.stringify(rec) + '\n');
        emit({ type: 'step:end', record: rec });
        if (status === 'failed' && loginWall) {
          emit({ type: 'login:wall', reason: hadSession ? 'expired' : 'missing', url: tabs.peek().url() });
        }
      }

      // ---- 必ず実行されるルート（finally）----
      // 本編の成否に問わず実行する。1つ失敗しても、書かれたノードが違う残りは続ける（できる限り最後まで走らせる）。
      // 同じノードの残りは落ちた手の続きなので、待たずに未実行にする（落ちた理由が並ばない・空振りで通らない）。
      // 条件付き意味論: 本編が成功していたのにここが失敗 → テスト失敗（機能が壊れている）。
      // 本編が失敗した後の失敗 → 警告どまり（対象が無い空振りの可能性が高いため）。
      // 中止のときは「必ず実行」も走らせない（人が今すぐ止めたいと言っている）
      // ログイン画面で止まったときも走らせない（ログインしていないので全部空振りして待たせるだけ）
      // ブラウザが応答しなくなったときも走らせない（頼んでも戻ってこない）
      if (test.finally.length > 0 && !cancelled() && !loginWall && !stuck) {
        emit({ type: 'log', message: t('必ず実行のルートを再生します') });
        let stopped: string | undefined;
        for (let i = 0; i < test.finally.length && !stuck; i++) {
          const index = test.steps.length + i;
          const { step, sourceNode, sourceTitle } = test.finally[i];
          const chain = cleanupChainOf(test.finally[i]);
          if (stopped === chain) {
            const at = Date.now() - t0;
            const rec: StepRecord = { index, action: step.action, describe: step.describe, status: 'skipped', tStartMs: at, tEndMs: at, sourceNode, sourceTitle, phase: 'finally' };
            records.push(rec);
            jsonl.write(JSON.stringify(rec) + '\n');
            emit({ type: 'step:end', record: rec });
            continue;
          }
          stopped = undefined;
          emit({ type: 'step:start', index, describe: t('必ず実行: {describe}', { describe: step.describe }), action: step.action });
          const tStartMs = Date.now() - t0;
          let status: StepRecord['status'] = 'passed';
          let error: string | undefined;
          let targetBox: TargetBox | undefined;
          try {
            const run = execWebStep(
              await tabs.current(),
              step,
              config.stepTimeoutMs,
              index,
              emit,
              waitForUser,
              filesDir,
              waitForInput,
              downloads,
              { onSecret: (value) => usedSecrets.push(value) },
            );
            const limit = stepCeilingMs(step.action, step.timeoutMs ?? config.stepTimeoutMs);
            targetBox = step.action === 'awaitUser' ? await run : await withDeadline(run, limit, () => t('「{describe}」が {s} 秒たっても終わりません', { describe: step.describe, s: Math.round(limit / 1000) }));
          } catch (e) {
            status = 'failed';
            finallyFailed = true;
            stopped = chain;
            error = cleanError(e);
            if (!cancelled() && (isStuck(e) || !(await responds(tabs.peek())))) {
              stuck = true;
              error = `${t('ブラウザが応答しなくなりました（{url}）。残りは走らせません', { url: tabs.peek().url() })}\n${error}`;
              log(error.split('\n')[0]);
            }
          }
          const shot = `steps/${String(index).padStart(3, '0')}.png`;
          if (!stuck) {
            try {
              await tabs.peek().screenshot({ path: path.join(outDir, shot) });
            } catch {
              /* ページが閉じている等 */
            }
            await followLive();
          }
          const rec: StepRecord = {
            index,
            action: step.action,
            describe: step.describe,
            status,
            tStartMs,
            tEndMs: Date.now() - t0,
            sourceNode,
            sourceTitle,
            screenshot: stuck ? undefined : shot,
            ...(status === 'failed' && !stuck && !cancelled() ? await failureView(tabs.peek()) : {}),
            file: status === 'passed' && step.action === 'download' ? downloads.last?.rel : undefined,
            error,
            phase: 'finally',
            target: targetBox,
          };
          records.push(rec);
          jsonl.write(JSON.stringify(rec) + '\n');
          emit({ type: 'step:end', record: rec });
        }
        // 本編が成功していたなら、このルートの失敗は機能の失敗としてテストを落とす
        if (finallyFailed && overallStatus === 'passed') overallStatus = 'failed';
      }

      // 閉じる処理はどれも上限つき（固まったブラウザに付き合わない。trace・録画は取れた分だけ）
      await quietly(stopLive);
      await quietly(async () => {
        await context.tracing.stop({ path: path.join(outDir, 'trace.zip') });
        // valueFrom で入れた値は trace に平文で入る。消してから残す（消せなければ trace ごと消す）
        const scrubbed = scrubTrace(path.join(outDir, 'trace.zip'), usedSecrets);
        if (scrubbed === 'kept' || scrubbed === 'scrubbed') traceRel = 'trace.zip';
      });

      // 閉じる前に、いまのログイン状態を保存へ書き戻す（対象がセッションの中身を変えていても、次の実行が続きから始まる）。
      // ログイン画面で止まった・固まった・中止・自分でログインするテスト（別の人になっている）のときは書き戻さない
      if (!loginWall && !stuck && !cancelled() && !testHandlesLogin(test)) {
        await saveStateBack({ context, loaded, page: tabs.peek(), isWall: (p) => isLoginWall(p, baseUrl, storageState), log });
      }
      // video.path() を解決するには先に context を閉じて録画を確定させる必要がある。
      await quietly(() => context.close());
      if (video) {
        try {
          const raw = await withDeadline(video.path(), OPEN_MS / 6, () => t('録画の確定が終わりません'));
          const dest = path.join(outDir, 'video.webm');
          // Windows では録画の書き手（ffmpeg）が閉じきる前に path() が返り、掴まれたまま（EBUSY）のことがある。少し待って移し直す
          for (let i = 0; ; i++) {
            try { fs.renameSync(raw, dest); break; } catch (e) {
              if (i >= 10 || !['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
              await new Promise((r) => setTimeout(r, 200));
            }
          }
          videoRel = 'video.webm';
        } catch (e) {
          log(t('録画の保存に失敗: {error}', { error: String(e) }));
        }
      }
      // 新しいタブにも録画が付くが、結果として見せるのは最初のタブの分だけ。残りは容量を食うだけなので消す
      for (const f of fs.readdirSync(outDir)) {
        // 掴まれていて消せなくても結果は書く（残るのは容量だけ。消せずにランナーごと落ちていた #1273）
        if (f.endsWith('.webm') && f !== 'video.webm') {
          try { fs.rmSync(path.join(outDir, f), { force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { log(t('録画の保存に失敗: {error}', { error: String(e) })); }
        }
      }
    } catch (e) {
      // ブラウザが立ち上がらなかった（開き直しても駄目）。失敗として結果を書き、run:end まで流す
      if (!isStuck(e)) throw e;
      overallStatus = 'failed';
      log(e.message);
    } finally {
      // 固まったブラウザは閉じるのも戻ってこない。上限で諦めても、プロセスの終了で Playwright が道連れにする
      if (browser) await quietly(() => browser!.close());
      await new Promise<void>((resolve) => jsonl.end(resolve));
    }

    const result: CaseResult = {
      caseId: test.id,
      title: test.title,
      status: overallStatus,
      startedAt,
      finishedAt: new Date().toISOString(),
      video: videoRel,
      trace: traceRel,
      steps: records,
      finallyFailed: finallyFailed || undefined,
    };
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
    return result;
  }
}
