import fs from 'node:fs';
import type { BrowserContext, Page } from 'playwright';
import { emptyStorageState, isLoginEntry, loginOnly, readStorageState, sameStorageState, withLoginFrom, writeStorageState, type StorageState } from '@gnosis-echo/core';
import { CLOSE_MS, withDeadline } from './guard';
import { t } from '../i18n';

/**
 * ブラウザを開くときに読み込んだ保存済みログイン状態（storageState）の出どころ。
 * 閉じるときに「その後に保存が書き直されていないか」を見るために、読み込んだ時点の更新時刻を持つ。
 */
export type LoadedState = { path: string; mtimeMs: number };

/**
 * テストのブラウザに持ち込む中身。保存済みログイン状態のうちログインに要るものだけ（core の loginOnly）。
 * 画面の覚え（検索語・開いたフォルダなど）は持ち込まず、どのテストも同じ出発点から始める。無い・開けなければ undefined
 */
export function testStartState(storageState: string | undefined): StorageState | undefined {
  const state = storageState ? readStorageState(storageState) : null;
  return state ? loginOnly(state) : undefined;
}

/** 保存済みログイン状態を読み込んで開くときに呼ぶ。無ければ undefined（保存から開いていない） */
export function loadedState(storageState: string | undefined): LoadedState | undefined {
  if (!storageState) return undefined;
  try {
    return { path: storageState, mtimeMs: fs.statSync(storageState).mtimeMs };
  } catch {
    return undefined;
  }
}

export type SaveBackArgs = {
  context: BrowserContext;
  loaded: LoadedState | undefined;
  /** 状態を見るタブ（省略ならいちばん後ろの開いているタブ） */
  page?: Page;
  /** いまの画面がログイン画面か */
  isWall: (page: Page) => Promise<boolean>;
  log?: (message: string) => void;
};

/**
 * ブラウザを閉じる前に、いまのログイン状態を保存へ書き戻す。書き戻すのはログインに要るもの（Cookie・IndexedDB・
 * ログインらしい localStorage）だけで、画面の覚えは保存の値のまま残す（core の withLoginFrom。次のテストに持ち越さない）。
 *
 * 対象サービスは使っている間にセッションの中身を変える（テナントの選択をサーバー側のセッションに書く、
 * トークンを回し直す等）。保存がログインした時のままだと、次に保存から開いたブラウザはサーバー側と食い違い、
 * 何もしていないのにログイン画面へ送られる。最後に使ったブラウザの状態に保存を合わせておく。
 *
 * 書き戻さないとき:
 * - 保存から開いていない
 * - 開いた後に保存が書き直された（ログインし直した方が新しい）、または消された
 * - いまの画面がログイン画面（ログアウトした・切れた状態を保存しない）
 * - ブラウザが返事をしない（上限つきで諦める）
 */
export async function saveStateBack({ context, loaded, page, isWall, log = () => undefined }: SaveBackArgs): Promise<'saved' | 'unchanged' | 'skipped'> {
  if (!loaded) return 'skipped';
  try {
    const open = context.pages().filter((p) => !p.isClosed());
    const target = page && !page.isClosed() ? page : open[open.length - 1];
    if (!target) return 'skipped';
    if (fs.statSync(loaded.path).mtimeMs !== loaded.mtimeMs) return 'skipped';
    if (await isWall(target)) return 'skipped';
    const state = (await withDeadline(context.storageState({ indexedDB: true }), CLOSE_MS, () => t('ログイン状態の読み出しが終わりません'))) as StorageState;
    const prev = readStorageState(loaded.path);
    const next = withLoginFrom(prev ?? emptyStorageState(), state);
    if (prev && sameStorageState(prev, next)) return 'unchanged';
    // 暗号化して、途中まで書いたファイルを読まれないよう別名で書いてから置き換える
    writeStorageState(loaded.path, next);
    // 同じ保存から開いた別のブラウザ（同じアカウントの別の端末）も、この後で書き戻せるように
    loaded.mtimeMs = fs.statSync(loaded.path).mtimeMs;
    log(t('ログイン状態の変化を保存に書き戻しました'));
    return 'saved';
  } catch (e) {
    log(t('ログイン状態の書き戻しに失敗: {error}', { error: e instanceof Error ? e.message : String(e) }));
    return 'skipped';
  }
}

/** echo のタブで走るテストが、始めに外した画面の覚え（そのタブのテスト先の localStorage のうちログインに要らないもの） */
export type PageMemory = { origin: string; entries: Array<{ name: string; value: string }> };

function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * echo のタブ（人と同じセッション。ずっと残る）でテストを始める前に、テスト先の画面の覚えを外して読み込み直す。
 * 外した分は終わりに restorePageMemory で人の値へ戻す。タブがテスト先にいなければ何もしない（undefined）
 */
export async function setAsidePageMemory(page: Page, baseUrl: string | undefined, log: (message: string) => void = () => undefined): Promise<PageMemory | undefined> {
  const origin = baseUrl ? originOf(baseUrl) : null;
  if (!origin) return undefined;
  await page.waitForLoadState('domcontentloaded', { timeout: CLOSE_MS }).catch(() => undefined);
  if (originOf(page.url()) !== origin) return undefined;
  try {
    const all = await withDeadline(page.evaluate(() => Object.keys(localStorage).map((name) => ({ name, value: localStorage.getItem(name) ?? '' }))), CLOSE_MS, () => t('ページが返事をしません'));
    const entries = all.filter((e) => !isLoginEntry(e.name, e.value));
    if (entries.length === 0) return { origin, entries };
    await withDeadline(page.evaluate((names) => names.forEach((n) => localStorage.removeItem(n)), entries.map((e) => e.name)), CLOSE_MS, () => t('ページが返事をしません'));
    await page.reload({ timeout: CLOSE_MS * 3 }).catch(() => undefined);
    log(t('前の画面の覚え（{count} 件）を外して始めます。終わったら戻します', { count: entries.length }));
    return { origin, entries };
  } catch (e) {
    log(t('画面の覚えを外せませんでした（{error}）', { error: e instanceof Error ? e.message : String(e) }));
    return undefined;
  }
}

/** テストの終わりに、テスト先の画面の覚えを始める前の値へ戻す（テストが作った画面の覚えは消す。ログインに要るものは触らない） */
export async function restorePageMemory(context: BrowserContext, memory: PageMemory | undefined, log: (message: string) => void = () => undefined): Promise<void> {
  if (!memory) return;
  const page = context.pages().find((p) => !p.isClosed() && originOf(p.url()) === memory.origin);
  if (!page) {
    log(t('テスト先のタブが無いので、画面の覚えを戻せませんでした'));
    return;
  }
  try {
    const now = await withDeadline(page.evaluate(() => Object.keys(localStorage).map((name) => ({ name, value: localStorage.getItem(name) ?? '' }))), CLOSE_MS, () => t('ページが返事をしません'));
    const drop = now.filter((e) => !isLoginEntry(e.name, e.value)).map((e) => e.name);
    await withDeadline(
      page.evaluate(
        ({ drop, put }) => {
          for (const n of drop) localStorage.removeItem(n);
          for (const e of put) localStorage.setItem(e.name, e.value);
        },
        { drop, put: memory.entries },
      ),
      CLOSE_MS,
      () => t('ページが返事をしません'),
    );
  } catch (e) {
    log(t('画面の覚えを戻せませんでした（{error}）', { error: e instanceof Error ? e.message : String(e) }));
  }
}
