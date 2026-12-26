import fs from 'node:fs';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from 'playwright';
import {
  MAP_GRACE_MS,
  fingerprintSource,
  isUnsafeControl,
  screenFingerprint,
  similarScreens,
  type RunnerEvent,
  type Step,
  type SiteMapControl,
  type SiteMapState,
  type OpenConfig,
  type RunnerCommand,
  contextScreen,
} from '@gnosis-echo/core';
import { execWebStep, isLoginWall, startLiveFrames } from './drivers/web';
import { loadedState, saveStateBack } from './drivers/session-sync';
import { newEchoContext } from './echo-context';
import { t } from './i18n';

const engines = { chromium, firefox, webkit };

export type MapArgs = {
  config: OpenConfig;
  emit: (event: RunnerEvent) => void;
  storageState?: string;
  /** 開始画面からの深さの上限（既定 2） */
  maxDepth?: number;
  /** 時間の上限（既定 4 分） */
  budgetMs?: number;
  /** 画面の状態の件数の上限（既定 60） */
  maxStates?: number;
  /**
   * この手の列を走らせた先の画面から探検する（仕事が「この画面から先だけ」を頼んだとき）。
   * 起点の状態は viaSteps にこの手を持ち、その先の状態は起点からの操作の列（via）を持つ
   */
  prefix?: Step[];
  filesDir?: string;
  /** 親からのコマンド（map:live で画面を映す・やめる） */
  onCommand?: (h: (cmd: RunnerCommand) => void) => void;
};

/**
 * 探検モード。対象サービスを裏のブラウザで巡り、「画面の状態」と「そこへ至る操作」の地図を作る。
 *
 * - 押すのはリンク・タブ・メニューを開くボタン・名前の無いアイコンボタンまで。削除・送信・保存など
 *   サーバに変更を起こしうる語を持つものと、入力欄は触らない（core の UNSAFE_CONTROL_WORDS）
 * - 節は URL ではなく指紋（URL のパス + 役割と名前の行）。メニューやモーダルが開けば別の状態
 * - 開いたら Esc で閉じる。閉じられなければ元の URL を開き直す
 * - 深さ・時間・件数の上限で止まる（partial）。headless だが、親が map:live を頼んでいる間は画面を map:frame で流す
 *   （echo-browser の左の欄「AI」で人が見る）。押す前に map:act で何を押すかを知らせる
 * - 画面ごとにクッキー・localStorage・sessionStorage も持つ（開発用の情報）
 */
export async function mapSite({ config, emit, storageState, maxDepth = 2, budgetMs = 8 * 60_000, maxStates = 80, prefix, filesDir, onCommand }: MapArgs): Promise<void> {
  const baseUrl = config.baseUrl;
  const origin = new URL(baseUrl).origin;
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  let browser: Browser | undefined;
  const states = new Map<string, SiteMapState>();
  const byFingerprint = new Map<string, string>();
  /** 似た画面の判定用（状態 id → パスと指紋の素材） */
  const sources = new Map<string, { path: string; source: string }>();
  /** 同じ URL の中での深さ（別の URL に移ると 0 から数え直す） */
  const localDepth = new Map<string, number>();
  /** 押した後に同じサイトの新しいタブで開いた URL（管理画面などを別タブで開くアプリがある） */
  let popupUrl: string | null = null;
  let edges = 0;
  const queue: string[] = [];
  let partial = false;

  const progress = () => emit({ type: 'map:progress', states: states.size, edges, queued: queue.length, elapsedMs: elapsed() });
  let doneSent = false;
  const done = (partial: boolean, loginWall = false) => {
    doneSent = true;
    emit({ type: 'map:done', partial, loginWall, elapsedMs: elapsed() });
  };
  // 見張り: ブラウザが固まっても、上限 + 猶予で途中までの地図を返して終わる（後片付けで固まったときも）
  const watchdog = setTimeout(() => {
    if (!doneSent) done(true);
    process.exit(0);
  }, budgetMs + MAP_GRACE_MS);
  watchdog.unref();

  let context: BrowserContext | undefined;
  const loaded = loadedState(storageState);
  try {
    browser = await engines[config.browser].launch({ headless: true });
    context = await newEchoContext(browser, {
      ...contextScreen(config),
      baseURL: baseUrl,
      storageState: storageState && fs.existsSync(storageState) ? storageState : undefined,
    }, config);
    const page = await context.newPage();
    // 新しいタブは閉じる。同じサイトなら URL を覚えておき、元のタブでその URL を開いて地図に入れる
    //（「管理者画面を開く ↗」のように別タブで開く画面を取りこぼさないため）
    context.on('page', (p) => {
      if (p === page) return;
      void (async () => {
        await p.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => undefined);
        try {
          if (new URL(p.url()).origin === origin) popupUrl = p.url();
        } catch {
          /* about:blank 等 */
        }
        await p.close().catch(() => undefined);
      })();
    });
    page.on('dialog', (d) => void d.dismiss().catch(() => undefined));
    // 画面を映す（親が頼んでいる間だけ）。探検はこの 1 枚のタブだけで動く
    liveFrames(config, emit, onCommand).follow(page);

    /** 起点の画面へ行く（開始画面を開き、起点の手の列があれば走らせる） */
    // 戻るときは、起点の手の列が無ければ開始画面の URL（リダイレクト後）をそのまま開く（従来どおり）
    let rootUrl = '/';
    const toRoot = async () => {
      await page.goto(rootUrl, { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' });
      await settle(page, config.stepTimeoutMs);
      for (let i = 0; i < (prefix ?? []).length; i++) {
        await execWebStep(page, prefix![i], config.stepTimeoutMs, i, () => undefined, () => Promise.reject(new Error(t('探検では人を待てません'))), filesDir);
        await settle(page, Math.min(config.stepTimeoutMs, 8_000));
      }
    };
    try {
      await toRoot();
    } catch (e) {
      emit({ type: 'log', message: t('起点の画面へ行けませんでした: {error}', { error: String(e) }) });
      done(true);
      return;
    }
    if (await isLoginWall(page, baseUrl, storageState)) {
      done(false, true);
      return;
    }

    // 起点の深さ（全体の地図に混ぜたときの並び用）。探検の深さの上限は起点から数える
    const rootDepth = prefix ? prefix.filter((st) => st.action !== 'goto').length : 0;
    const root = await capture(page, context, rootDepth, [], origin);
    if (prefix && prefix.length > 0) root.viaSteps = prefix;
    else rootUrl = root.url;
    localDepth.set(root.id, 0);
    states.set(root.id, root);
    byFingerprint.set(root.fingerprint, root.id);
    sources.set(root.id, { path: root.path, source: fingerprintSource(root.path, root.ariaExcerpt) });
    emit({ type: 'map:state', state: root });
    queue.push(root.id);
    progress();

    // 止められた（SIGTERM で Playwright がブラウザを閉じた）ら、残りの候補を 1 つずつ飛ばさずに打ち切る
    const gone = () => page.isClosed() || !browser?.isConnected();
    while (queue.length > 0) {
      if (gone()) {
        partial = true;
        break;
      }
      if (elapsed() > budgetMs || states.size >= maxStates) {
        partial = true;
        break;
      }
      const fromId = queue.shift()!;
      const from = states.get(fromId)!;
      // 深さは「同じ URL の中で何段押したか」で数える。別の URL の画面（管理画面など）に移ったら数え直し、
      // そこからまた探検する（全体の深さはレイアウト用に持つ。上限は 2 倍まで）
      if ((localDepth.get(from.id) ?? from.depth - rootDepth) >= maxDepth || from.depth - rootDepth >= maxDepth * 2) continue;

      // この状態で押す候補（上限あり。リンクは href が新しいものを優先）
      const seenHref = new Set<string>();
      const seenShape = new Set<string>();
      const candidates: SiteMapControl[] = [];
      for (const c of from.controls) {
        if (isUnsafeControl(c)) {
          emit({ type: 'map:skipped', stateId: from.id, control: c, reason: t('変更を起こしうる操作') });
          continue;
        }
        if (c.href) {
          if (seenHref.has(c.href)) continue;
          seenHref.add(c.href);
        }
        // 同じ役割・同じ名前の要素（フォルダごとの「メニューを開く」など）は 1 つだけ押す。
        // 名前の無いものは、位置の番号を落とした selector の形で同じとみなす
        const shape = c.name ? `${c.role}|${c.name}` : `${c.role}|${c.selector.replace(/:nth-of-type\(\d+\)/g, '')}`;
        if (seenShape.has(shape)) continue;
        seenShape.add(shape);
        candidates.push(c);
      }
      // メニューの中の項目と、開くボタンを先に押す（アプリの別の画面への入口になりやすい）
      const weight = (c: SiteMapControl) => (c.role === 'menuitem' ? 0 : c.opens ? 1 : c.href ? 2 : 3);
      candidates.sort((a, b) => weight(a) - weight(b));
      let complete = true;
      for (const control of candidates.slice(0, 25)) {
        if (gone()) {
          complete = false;
          break;
        }
        if (elapsed() > budgetMs || states.size >= maxStates) {
          partial = true;
          complete = false;
          break;
        }
        // 既に知っている画面へのリンクなら押さずに辺だけ記録する
        if (control.href) {
          const known = [...states.values()].find((s) => s.via.length === 0 && s.path === control.href);
          if (known) {
            emit({ type: 'map:edge', edge: { from: from.id, to: known.id, control } });
            edges++;
            continue;
          }
        }
        // 元の状態に戻ってから押す
        if (!(await reach(page, from, toRoot, sources.get(from.id), config.stepTimeoutMs))) {
          emit({ type: 'map:skipped', stateId: from.id, control, reason: t('この画面に戻れなかった') });
          continue;
        }
        let moved = false;
        popupUrl = null;
        emit({ type: 'map:act', stateId: from.id, control });
        try {
          await clickControl(page, control);
          moved = true;
        } catch {
          emit({ type: 'map:skipped', stateId: from.id, control, reason: t('押せなかった') });
          continue;
        }
        if (!moved) continue;
        await settle(page, Math.min(config.stepTimeoutMs, 8_000));
        if (page.isClosed()) break;
        // 別タブで開いた同じサイトの画面は、元のタブでその URL を開いて記録する（行き方は「URL を直接開く」）
        await new Promise((r) => setTimeout(r, 300));
        if (popupUrl) {
          const u = popupUrl;
          popupUrl = null;
          await page.goto(u, { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' }).catch(() => undefined);
          await settle(page, Math.min(config.stepTimeoutMs, 8_000));
        }
        if (new URL(page.url()).origin !== origin) {
          emit({ type: 'map:skipped', stateId: from.id, control, reason: t('別のサイトへ出た') });
          await page.goto(from.url, { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' }).catch(() => undefined);
          continue;
        }
        if (await isLoginWall(page, baseUrl, storageState)) {
          emit({ type: 'map:skipped', stateId: from.id, control, reason: t('ログイン画面に出た') });
          continue;
        }
        const pathname = new URL(page.url()).pathname;
        const aria = await readAria(page);
        const src = fingerprintSource(pathname, aria);
        const fp = hash(src);
        if (fp === from.fingerprint) continue; // 何も変わらなかった
        // 同じ指紋、または「ほぼ同じ画面」（選んだテナント・フォルダの名前が違うだけ）は既にある箱へ
        let existing = byFingerprint.get(fp);
        if (!existing) {
          for (const [id, s] of sources) {
            if (similarScreens(s, { path: pathname, source: src })) {
              existing = id;
              break;
            }
          }
        }
        if (existing === from.id) continue;
        if (existing) {
          emit({ type: 'map:edge', edge: { from: from.id, to: existing, control } });
          edges++;
          continue;
        }
        // 新しい状態。URL が変わっていれば直接開ける画面、変わっていなければ親の上に開いた状態（メニュー・モーダル）
        // 行き方は開始画面からの操作の列で持つ（URL を開き直しても同じ画面にならないアプリがある。
        // テナントを選んだ後でしか / の中身が出ないアプリがある）
        const via = [...from.via, { fromId: from.id, control }];
        const state = await capture(page, context, from.depth + 1, via, origin, { aria, fingerprint: fp });
        states.set(state.id, state);
        byFingerprint.set(fp, state.id);
        sources.set(state.id, { path: pathname, source: src });
        localDepth.set(state.id, pathname !== from.path ? 0 : (localDepth.get(from.id) ?? from.depth - rootDepth) + 1);
        emit({ type: 'map:state', state });
        emit({ type: 'map:edge', edge: { from: from.id, to: state.id, control } });
        edges++;
        // 別の URL の画面（管理画面など）は先に探検する（同じ画面のメニューより、新しい画面の方が地図として価値が高い）
        if (pathname !== from.path) queue.unshift(state.id);
        else queue.push(state.id);
        progress();
      }
      // この状態の候補を試し終えた（閉じて開き直す途中で切れたら complete ではない）
      emit({ type: 'map:expanded', stateId: from.id, complete: complete && !page.isClosed() });
    }
    // 止められて最後の画面を試し終えていないときも、途中まで
    if (queue.length > 0 || gone()) partial = true;
    done(partial);
  } finally {
    // 閉じる前に、いまのログイン状態を保存へ書き戻す（探検がテナントの選択などでセッションの中身を変えていても、次に開くブラウザが続きから始まる）
    if (context) await saveStateBack({ context, loaded, isWall: (p) => isLoginWall(p, baseUrl, storageState), log: (message) => emit({ type: 'log', message }) });
    await browser?.close().catch(() => undefined);
    clearTimeout(watchdog);
  }
}

const hash = screenFingerprint;

/** 画面が落ち着くまで待つ（本文が描かれ、読み取りが 1 秒増えなくなるまで。上限あり）。 */
export async function settle(page: Page, timeoutMs: number): Promise<void> {
  await page
    .waitForFunction('(document.body && document.body.innerText || "").trim().length > 0', undefined, { timeout: timeoutMs })
    .catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => undefined);
  let last = -1;
  let stableSince = Date.now();
  const deadline = Date.now() + 6_000;
  for (;;) {
    const n = await page.evaluate('document.body ? document.body.innerText.length : 0').catch(() => 0);
    const now = Date.now();
    if (n !== last) {
      last = n as number;
      stableSince = now;
    }
    if (now - stableSince >= 800 || now >= deadline) break;
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function readAria(page: Page): Promise<string> {
  return page
    .locator('body')
    .ariaSnapshot()
    .catch(() => '');
}

/** 状態へ戻る: URL を開き、メニュー・モーダルの状態なら親からの操作を再生する。戻れたか。 */
async function reach(
  page: Page,
  state: SiteMapState,
  toRoot: () => Promise<void>,
  source: { path: string; source: string } | undefined,
  timeoutMs: number,
): Promise<boolean> {
  const here = async () => {
    const pathname = new URL(page.url()).pathname;
    const src = fingerprintSource(pathname, await readAria(page));
    return hash(src) === state.fingerprint || (source ? similarScreens(source, { path: pathname, source: src }) : false);
  };
  try {
    // いまの画面の上に何か開いているかもしれないので、Esc で閉じてから確かめる（開き直すより速い）
    await page.keyboard.press('Escape').catch(() => undefined);
    await page.keyboard.press('Escape').catch(() => undefined);
    await settle(page, 3_000);
    if (await here()) return true;
    // 起点の画面から操作の列を辿り直す
    await toRoot();
    for (const v of state.via) {
      await clickControl(page, v.control);
      await settle(page, 5_000);
    }
    // 別タブで開く画面は、辿った後に URL を開く
    if (new URL(page.url()).pathname !== state.path) {
      await page.goto(state.url, { timeout: timeoutMs, waitUntil: 'domcontentloaded' });
      await settle(page, timeoutMs);
    }
    // 辿り直した後は確かめない（一覧の件数や読み込み順で読み取りが少しずつ変わり、厳密に一致しないため）
    return true;
  } catch {
    return false;
  }
}

/**
 * 要素を押す。名前があれば役割と名前で探す（メニューやダイアログの中は開くたびに作り直され、位置の selector がずれる）。
 * 見つからなければ selector で押す。
 */
async function clickControl(page: Page, c: SiteMapControl): Promise<void> {
  if (c.name) {
    const byRole = page.getByRole(c.role as Parameters<Page['getByRole']>[0], { name: c.name, exact: true }).first();
    try {
      await byRole.click({ timeout: 4_000 });
      return;
    } catch {
      /* 役割の付け方が違う等。selector で押し直す */
    }
  }
  await page.locator(c.selector).first().click({ timeout: 4_000 });
}

/** いまの画面を 1 つの状態として記録する（読み取り・写し・要素・ストレージ）。 */
export async function capture(
  page: Page,
  context: BrowserContext,
  depth: number,
  via: SiteMapState['via'],
  origin: string,
  pre?: { aria: string; fingerprint: string },
): Promise<SiteMapState> {
  const url = page.url();
  const pathname = new URL(url).pathname;
  const aria = pre?.aria ?? (await readAria(page));
  const signature = fingerprintSource(pathname, aria);
  const fingerprint = pre?.fingerprint ?? hash(signature);
  // 画面の名前: 文書のタイトルはアプリ全体で同じ（サービス名だけ）ことが多いので、
  // 見出し → 選ばれているタブ → パス の順で、その画面らしい名前を付ける
  const docTitle = (await page.title().catch(() => '')) || '';
  const heading = /^\s*- heading "([^"]+)"/m.exec(aria)?.[1];
  const tab = /^\s*- tab "([^"]+)"[^\n]*\[selected\]/m.exec(aria)?.[1];
  let title = heading ?? (tab ? t('{tab} タブ', { tab }) : pathname === '/' ? docTitle || t('トップ') : pathname);
  if (via.length > 0) {
    // 同じ URL の上に開いた状態（メニュー・ダイアログ）は、開いた操作の名前で呼ぶ
    const last = via[via.length - 1].control;
    const kind = /^- dialog\b/m.test(aria) ? 'ダイアログ' : /^- menu\b|^\s+- menuitem\b/m.test(aria) ? 'メニュー' : '状態';
    const base = /^\s*- heading "([^"]+)"/m.exec(aria)?.[1];
    title = `${last.name ? `「${last.name}」` : '名前の無いボタン'}を押した${kind}${base && kind !== 'メニュー' ? `（${base}）` : ''}`;
  }
  const shot = await page
    // ページ全体を撮る（見えている範囲だけだと、下の方のボタンの「ここを押した」が写しの外に出る）
    .screenshot({ type: 'jpeg', quality: 45, fullPage: true })
    .then((b) => b.toString('base64'))
    .catch(() => undefined);
  const controls = await collectControls(page, origin);
  const cookies = await context.cookies().catch(() => []);
  const storage = await page
    .evaluate(`(() => {
      const read = (s) => { const o = {}; try { for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = String(s.getItem(k)).slice(0, 2000); } } catch {} return o; };
      return { localStorage: read(window.localStorage), sessionStorage: read(window.sessionStorage) };
    })()`)
    .catch(() => ({ localStorage: {}, sessionStorage: {} }));
  return {
    id: `${fingerprint}`,
    url,
    path: pathname,
    title,
    depth,
    fingerprint,
    signature,
    ariaExcerpt: aria.slice(0, 6_000),
    shot,
    controls,
    via,
    storage: {
      cookies: cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expires, httpOnly: c.httpOnly, secure: c.secure })),
      ...(storage as { localStorage: Record<string, string>; sessionStorage: Record<string, string> }),
    },
  };
}

/**
 * 画面の操作できる要素を集める。名前（aria-label / 中の文字 / title / 画像の alt）と、
 * 指定に使える CSS セレクタ（data-testid → id → aria-label → 位置）を付ける。見えているものだけ。
 */
async function collectControls(page: Page, origin: string): Promise<SiteMapControl[]> {
  const raw = (await page
    .evaluate(
      `((origin) => {
      const sel = 'a[href], button, [role=button], [role=link], [role=tab], [role=menuitem], [aria-haspopup], summary';
      const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
      const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/["\\\\]/g, '\\\\$&'));
      const unique = (s) => { try { return document.querySelectorAll(s).length === 1; } catch { return false; } };
      const stableId = (id) => id && !/\\d{3,}/.test(id) && !/^radix-|_r_|:r[0-9a-z]+:/.test(id);
      const cssPath = (el) => {
        const tid = el.getAttribute('data-testid'); if (tid && unique('[data-testid="' + esc(tid) + '"]')) return '[data-testid="' + esc(tid) + '"]';
        if (stableId(el.id) && unique('#' + esc(el.id))) return '#' + esc(el.id);
        const al = el.getAttribute('aria-label'); if (al && unique(el.tagName.toLowerCase() + '[aria-label="' + esc(al) + '"]')) return el.tagName.toLowerCase() + '[aria-label="' + esc(al) + '"]';
        const parts = []; let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.body) {
          let part = cur.tagName.toLowerCase();
          if (stableId(cur.id)) { parts.unshift('#' + esc(cur.id)); break; }
          const parent = cur.parentElement; if (!parent) break;
          const sib = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
          if (sib.length > 1) part += ':nth-of-type(' + (sib.indexOf(cur) + 1) + ')';
          parts.unshift(part); cur = parent;
          if (parts.length >= 6) break;
        }
        return parts.join(' > ');
      };
      const nameOf = (el) => {
        const al = el.getAttribute('aria-label'); if (al) return al.trim();
        const lb = el.getAttribute('aria-labelledby'); if (lb) { const t = lb.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').trim(); if (t) return t; }
        const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim(); if (txt) return txt.slice(0, 60);
        const title = el.getAttribute('title'); if (title) return title.trim();
        const img = el.querySelector('img[alt]'); if (img && img.getAttribute('alt')) return img.getAttribute('alt').trim();
        const svgt = el.querySelector('svg title'); if (svgt && svgt.textContent) return svgt.textContent.trim();
        return '';
      };
      const out = [];
      for (const el of document.querySelectorAll(sel)) {
        if (out.length >= 60) break;
        if (!visible(el)) continue;
        if (el.closest('[aria-hidden="true"]')) continue;
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'summary' ? 'button' : 'button');
        let href;
        if (tag === 'a') {
          const h = el.getAttribute('href') || '';
          if (!h || h.startsWith('#') || /^(mailto|tel|javascript):/i.test(h) || el.hasAttribute('download')) continue;
          try { const u = new URL(h, location.href); if (u.origin !== origin) continue; href = u.pathname; } catch { continue; }
        }
        const opens = el.hasAttribute('aria-haspopup') || el.hasAttribute('aria-expanded') || tag === 'summary';
        const r = el.getBoundingClientRect();
        // 写しはページ全体なので、スクロールぶんを足してページ基準にする（固定表示の要素は写しの上端に描かれるので足さない）
        let fixed = false;
        for (let a = el; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).position === 'fixed') { fixed = true; break; }
        const sx = fixed ? 0 : window.scrollX, sy = fixed ? 0 : window.scrollY;
        const box = { x: Math.round(r.left + sx), y: Math.round(r.top + sy), w: Math.round(r.width), h: Math.round(r.height) };
        out.push({ role, name: nameOf(el), selector: cssPath(el), href, opens, box });
      }
      return out;
    })(${JSON.stringify(origin)})`,
    )
    .catch(() => [])) as SiteMapControl[];
  return raw.map((c) => ({ ...c, href: c.href || undefined, opens: c.opens || undefined }));
}

/**
 * 親が map:live で頼んでいる間だけ、いま追っているタブの画面を map:frame で流す（探検・移し替え）。
 * follow で追うタブを替える（移し替えは道ごとに新しいタブ）
 */
export function liveFrames(config: OpenConfig, emit: (event: RunnerEvent) => void, onCommand?: (h: (cmd: RunnerCommand) => void) => void): { follow: (page: Page) => void } {
  let on = false;
  let page: Page | null = null;
  let stop: (() => Promise<void>) | null = null;
  let chain: Promise<void> = Promise.resolve();
  const sync = () => {
    chain = chain.then(async () => {
      if (stop) {
        const s = stop;
        stop = null;
        await s().catch(() => undefined);
      }
      const p = page;
      if (!on || !p || p.isClosed()) return;
      stop = await startLiveFrames(p, config.browser, (data) => {
        const vp = p.viewportSize() ?? { width: 1280, height: 720 };
        emit({ type: 'map:frame', data, width: vp.width, height: vp.height });
      }).catch(() => null);
    });
  };
  onCommand?.((cmd) => {
    if (cmd.type !== 'map:live' || cmd.on === on) return;
    on = cmd.on;
    sync();
  });
  return {
    follow: (p) => {
      page = p;
      if (on) sync();
    },
  };
}
