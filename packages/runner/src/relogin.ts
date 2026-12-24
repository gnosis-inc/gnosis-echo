import fs from 'node:fs';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';
import {
  LOGIN_FORM_JS,
  appUserDataDir,
  contextScreen,
  emptyStorageState,
  envLoginFor,
  type EnvCookie,
  parseTotp,
  loginAutoOf,
  loginFillOf,
  loginKeychain,
  readLoginSecrets,
  readSavedLogin,
  readStorageState,
  runLoginFlow,
  scanLoginPage,
  totpKeyFor,
  urlLooksLikeLogin,
  withLoginFrom,
  writeStorageState,
  type LoginFill,
  type LoginPage,
  type LoginSecretStore,
  type OpenConfig,
  type StorageState,
} from '@gnosis-echo/core';
import { clerkSignInFor } from './clerk-sign-in';
import { isLoginWall } from './drivers/web';
import { newEchoContext } from './echo-context';
import { t } from './i18n';

const engines = { chromium, firefox, webkit };
/** 送ったあと、ログイン画面でなくなるのを待つ上限 */
const SETTLE_MS = 15_000;
/** ログイン画面でなくなってから、そのままか確かめるまで（途中の画面で「できた」としない） */
const STABLE_MS = 1_500;
/** ページへの 1 回の問い合わせの上限 */
const EVALUATE_MS = 5_000;
/** ログインし直せなかったあと、同じ保存したログインで試し直さない間（古いパスワードで対象の失敗回数を減らし続けない） */
const FAILED_HOLD_MS = 30 * 60_000;

/** skipped = 保存したログインが無い・自動が切ってある。valid = 切れていなかった。held = 少し前にログインし直せなかったので試さなかった */
export type ReloginResult = { kind: 'skipped' } | { kind: 'valid' } | { kind: 'held' } | { kind: 'relogged' } | { kind: 'failed'; reason: string };

export type ReloginDeps = {
  /** 認証アプリの鍵の置き場（アプリの userData） */
  dir?: string;
  /** 保存したログインと鍵の値の置き場（テストでは偽物） */
  store?: LoginSecretStore;
  /** 途中でやめる（実行の中止） */
  cancelled?: () => boolean;
  /**
   * 切れているかを確かめる画面（基準の URL からの path か、同じサイトの URL）。無ければ /。
   * トップが公開で中だけログインが要るサイトでは、ログイン画面になった画面で確かめないと「切れていない」に見える
   */
  checkAt?: string;
  /**
   * ログイン画面に当たったと分かっている（タスクの節の途中の壁）。checkAt がログイン画面でなくても（公開の画面）、保存したログインの
   * ログイン画面（loginUrl）を開いて、そこでもログイン画面なら入り直す（ログインできていれば、ふつうはログイン画面から送り返される）
   */
  walled?: boolean;
};

const originOf = (url: string): string | null => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
};

function loginPageOf(page: Page): LoginPage {
  return {
    closed: () => page.isClosed(),
    loading: () => false,
    url: () => page.url(),
    // 移動の途中は実行の文脈が消えて投げる（null にして、流れが少し待って見直す）。
    // ページが関数を差し替えて返事をしないこともあるので、問い合わせごとに上限で打ち切る（ランナーを止めない）
    evaluate: <T>(code: string) => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), EVALUATE_MS)));
      const ask = page.evaluate(code).then((r) => r as T).catch(() => null);
      return Promise.race([ask, late]).finally(() => clearTimeout(timer));
    },
  };
}

const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/**
 * 送ったあとの行き先が落ち着くのを待つ。in = ログイン画面でなくなって、少し待ってもそのまま（途中の画面で決めない）。
 * code = 2 段階認証のコードの画面（パスワードの欄は無い）。wall = まだログイン画面
 */
async function settled(page: Page, baseUrl: string, storageState: string): Promise<'in' | 'code' | 'wall'> {
  // コードの画面は URL・パスワードの欄でログイン画面と分からないことがある（/mfa など）ので、コードの欄も見る
  const codeScreen = async () => {
    const scan = await scanLoginPage(loginPageOf(page));
    return Boolean(scan?.code && !scan.pw);
  };
  const off = async () => !(await isLoginWall(page, baseUrl, storageState)) && !(await codeScreen());
  for (const until = Date.now() + SETTLE_MS; ; ) {
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    if (await off()) {
      await page.waitForTimeout(STABLE_MS).catch(() => undefined);
      if (await off()) return 'in';
    }
    if (await codeScreen()) return 'code';
    if (Date.now() > until || page.isClosed()) return 'wall';
    await page.waitForTimeout(500).catch(() => undefined);
  }
}

/** ログインし直せなかった印（<account>.relogin.json）。保存したログインを保存し直す（savedAt が変わる）か、時間がたつまで試さない */
const failedPath = (storageState: string) => storageState.replace(/\.json$/, '') + '.relogin.json';

function heldAfterFailure(storageState: string, now = Date.now()): boolean {
  try {
    const v = JSON.parse(fs.readFileSync(failedPath(storageState), 'utf8')) as { failedAt?: number; savedAt?: string };
    return typeof v.failedAt === 'number' && now - v.failedAt < FAILED_HOLD_MS && v.savedAt === readSavedLogin(storageState)?.savedAt;
  } catch {
    return false;
  }
}

function markFailure(storageState: string, failed: boolean): void {
  try {
    if (failed) fs.writeFileSync(failedPath(storageState), JSON.stringify({ failedAt: Date.now(), savedAt: readSavedLogin(storageState)?.savedAt }), 'utf8');
    else fs.rmSync(failedPath(storageState), { force: true });
  } catch {
    // 印を書けなくても実行は止めない
  }
}

const mtimeOf = (file: string): number | null => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
};

/**
 * ログインし直す元。env = CI の環境変数（GNOSIS_ECHO_ACCOUNT_<アカウント>_*、#1073）、saved = アプリで保存したログイン。
 * 環境変数があればそちらを使う（CI には保存が無い）。--clerk でその場でサインインするアカウントはここではしない
 */
type ReloginSource =
  | { kind: 'saved'; origins: string[]; loginUrl?: string }
  | { kind: 'env'; origins: string[]; username?: string; password: string; totp?: string; loginUrl?: string; cookies?: EnvCookie[] };

function sourceOf(storageState: string, account?: string): ReloginSource | null {
  if (account !== undefined) {
    const env = envLoginFor(account);
    if (env) {
      if (!env.password || clerkSignInFor(account)) return null;
      return { kind: 'env', origins: env.origins, password: env.password, ...(env.username ? { username: env.username } : {}), ...(env.totp ? { totp: env.totp } : {}), ...(env.loginUrl ? { loginUrl: env.loginUrl } : {}), ...(env.cookies ? { cookies: env.cookies } : {}) };
    }
  }
  const saved = readSavedLogin(storageState);
  return saved && loginAutoOf(storageState) ? { kind: 'saved', origins: [saved.origin], ...(saved.loginUrl ? { loginUrl: saved.loginUrl } : {}) } : null;
}

/** 保存したログインがあって自動が入っているか、環境変数で値を渡したか（ファイルと環境変数を見るだけ。キーチェーンは読まない） */
export function mayRelogin(storageState: string, account?: string): boolean {
  return sourceOf(storageState, account) !== null;
}

/**
 * 保存したログイン状態が切れていたら、保存したログイン（自動が入のもの）でログインし直し、ログイン状態を保存し直す（CLI の run・look。#942）。
 * アプリの中のブラウザの自動ログインと同じ規則: ユーザー名・パスワードは保存した origin のページにだけ入れ、2 段階認証のコードは
 * 中央の置き場の鍵（ログインする人の ID の鍵か、このアカウントで選んだ鍵）から作って鍵のサイトにだけ入れる。
 * 人には聞かない（鍵が無いコードの欄・通らないときは失敗）。パスワード・コードはログにも結果にも出さない
 */
export async function reloginIfExpired(browser: Browser, config: OpenConfig, storageState: string, deps: ReloginDeps = {}, account?: string): Promise<ReloginResult> {
  const source = sourceOf(storageState, account);
  if (!source) return { kind: 'skipped' };
  // 環境変数のときの置き場はその実行だけの一時のもので、同じ実行の前のテストのログイン状態が残っている。
  // ログインし直しは持ち込まずに新しく入るので、先に消す（拒否・通信失敗のとき、前のテストの状態で走らせない。#1116）
  if (source.kind === 'env') clearEnvState(storageState);
  const r = await relogin(browser, config, storageState, deps, source);
  // 失敗の印は保存したログインのときだけ（CI の環境変数は毎回新しい環境で、印は保存したログインの時刻に結びつく）
  if (source.kind === 'saved' && r.kind === 'failed' && r.tried) markFailure(storageState, true);
  if (source.kind === 'saved' && r.kind === 'relogged') markFailure(storageState, false);
  return r.kind === 'failed' ? { kind: 'failed', reason: r.reason } : r;
}

/** tried = パスワードかコードを送った（失敗の印を付けて、続けて試さない） */
async function relogin(browser: Browser, config: OpenConfig, storageState: string, deps: ReloginDeps, source: ReloginSource): Promise<Exclude<ReloginResult, { kind: 'failed' }> | { kind: 'failed'; reason: string; tried?: boolean }> {
  const baseUrl = config.baseUrl;
  // 開いたときの保存の時刻（ログインし直している間にアプリが保存し直した・消したら書き戻さない）
  const loadedAt = mtimeOf(storageState);
  // 環境変数のときは保存を持ち込まない（保存に別の人が入っていても、その人として「切れていない」にしない。#1087）
  const saved = loadedAt !== null && source.kind === 'saved';
  const context = await newEchoContext(browser, { ...contextScreen(config), baseURL: baseUrl, storageState: saved ? storageState : undefined }, config);
  try {
    // ログインの欄の見分け（アプリの中のブラウザと同じもの）。このブラウザはログインし直すためだけに開き、終われば閉じる
    await context.addInitScript(LOGIN_FORM_JS);
    // 環境変数の _COOKIES は、値を入れてよいページ（_ORIGIN）にだけ先に入れる（端末・テナントを Cookie で覚えるサービス用）
    if (source.kind === 'env' && source.cookies?.length) {
      await context.addCookies(source.origins.flatMap((url) => source.cookies!.map((c) => ({ name: c.name, value: c.value, url, sameSite: 'Lax' as const }))));
    }
    const page = await context.newPage();
    const settle = async () => {
      // 画面側でログインを確かめてから送り返すサービスがあるので、通信が落ち着くまで少し待つ
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    };
    // 着いた先がコードの画面（/mfa など。URL とパスワードの欄では分からない）でもログインしていない
    const loggedOut = async () => {
      await settle();
      const scan0 = await scanLoginPage(loginPageOf(page));
      return (await isLoginWall(page, baseUrl, storageState)) || Boolean(scan0?.code && !scan0.pw);
    };
    // 環境変数の _LOGIN_URL があればそこを開く。トップが公開のページで、奥で初めてログインを求めるサービス用（#1087）
    const envEntry = source.kind === 'env' ? source.loginUrl : undefined;
    await page.goto(envEntry ?? deps.checkAt ?? '/', { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' }).catch(() => undefined);
    let out: boolean;
    if (envEntry) {
      // _LOGIN_URL を指したときは、ログインの欄が出ていればログイン画面とみなす（URL の形では分からないページ用）
      await settle();
      const scan0 = await scanLoginPage(loginPageOf(page));
      out = Boolean(scan0 && (scan0.pw || scan0.user || scan0.code)) || (await loggedOut());
    } else out = await loggedOut();
    // ログイン画面に当たったと分かっている（タスクの節の途中の壁）なら、保存したログインのログイン画面でも確かめる（#1095）
    const loginUrl = source.kind === 'saved' ? source.loginUrl : undefined;
    if (!out && deps.walled && loginUrl) {
      await page.goto(loginUrl, { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' }).catch(() => undefined);
      out = await loggedOut();
    }
    if (!out) return { kind: 'valid' };
    if (source.kind === 'saved' && heldAfterFailure(storageState)) return { kind: 'held' };
    // 転送先・偽のログイン画面には入れない（保存した origin・環境変数の _ORIGIN のページだけ）
    const at = originOf(page.url());
    if (!at || !source.origins.includes(at)) {
      return { kind: 'failed', reason: source.kind === 'env' ? t('ログイン画面のサイトが値を入れてよいページにありません（{site}）', { site: at ?? page.url() }) : t('ログイン画面のサイトが保存したログインと違います（{site}）', { site: at ?? page.url() }) };
    }
    const origin = at;
    const store = deps.store ?? loginKeychain;
    const secrets = source.kind === 'env' ? { password: source.password, ...(source.username ? { username: source.username } : {}) } : readLoginSecrets(storageState, store);
    if (!secrets?.password) return { kind: 'failed', reason: t('保存したログインの値を読めません') };
    const envTotp = source.kind === 'env' && source.totp ? parseTotp(source.totp) : null;
    if (source.kind === 'env' && source.totp && !envTotp) return { kind: 'failed', reason: t('認証アプリの鍵を読めません（base32 か otpauth:// の URL を渡す）') };
    const code = envTotp ? { params: envTotp, origins: source.origins } : source.kind === 'env' ? null : totpKeyFor(deps.dir ?? appUserDataDir(), origin, { bind: storageState, user: secrets.username }, store);
    // 入れたコードの数（通らなかったコードを入れ直さない。試行の回数を減らさない）
    let codes = 0;
    const counted = (f: LoginFill): LoginFill => (f.code ? { ...f, code: { wait: f.code.wait, make: () => (codes++, f.code!.make()) } } : f);
    const run = (fill: LoginFill) =>
      runLoginFlow(
        () => (page.isClosed() ? null : loginPageOf(page)),
        {
          origin,
          codeOrigins: code ? code.origins : [],
          fill: counted(fill),
          weakUser: (url) => urlLooksLikeLogin(url, baseUrl),
          onLogin: async (p) => {
            if (urlLooksLikeLogin(p.url(), baseUrl)) return true;
            const scan = await scanLoginPage(p);
            return scan ? scan.pw || scan.user || scan.code : null;
          },
        },
        deps.cancelled ?? (() => false),
      );
    let result = await run(loginFillOf(secrets, code?.params));
    for (let round = 0; ; round++) {
      if (result.kind === 'handed') return { kind: 'failed', tried: true, reason: t('2 段階認証のコードの欄で止まりました（このログインで使う認証アプリの鍵が決まりません。アプリでログインに使う ID で鍵を登録するか、一度「コードを入れる」を押してください）') };
      if (result.kind === 'failed') return { kind: 'failed', tried: true, reason: result.reason };
      if (result.kind === 'back-to-login')
        return { kind: 'failed', tried: true, reason: codes > 0 ? t('認証コードを入れてもログイン画面に戻されました（{path}）', { path: pathOf(page.url()) }) : t('コードの画面からログイン画面に戻されました（{path}）', { path: pathOf(page.url()) }) };
      const at = await settled(page, baseUrl, storageState);
      if (at === 'in') break;
      // 送ったあと途中の画面（読み込み中など）で一度ログイン画面でなくなり、そのあとコードの画面が出た。
      // アプリの中のブラウザがコードの画面に着いてから入れるのと同じく、コードだけ入れる（ID・パスワードは入れ直さない）
      if (at !== 'code' || round > 0 || codes > 0) return { kind: 'failed', tried: true, reason: t('入れて送ってもログイン画面のままです（{path}）', { path: pathOf(page.url()) }) };
      result = await run(loginFillOf({}, code?.params));
    }
    // 保存し直す（暗号化。画面の覚えは前の保存の値のまま。テストの終わりの書き戻しと同じ）
    const state = (await context.storageState({ indexedDB: true })) as StorageState;
    if (mtimeOf(storageState) !== loadedAt) return { kind: 'failed', reason: t('ログインし直している間に保存が変わったので、書き戻しませんでした') };
    writeStorageState(storageState, withLoginFrom((saved ? readStorageState(storageState) : null) ?? emptyStorageState(), state));
    return { kind: 'relogged' };
  } catch (e) {
    return { kind: 'failed', reason: e instanceof Error ? e.message : String(e) };
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** 環境変数のアカウントの一時のログイン状態を消す（CLI がその実行だけの置き場に作ったもの。アプリの保存は CLI が渡さない） */
function clearEnvState(storageState: string): void {
  try {
    fs.rmSync(storageState, { force: true });
  } catch {
    // 消せなくても続ける（書き戻しの時刻の確かめで、残った状態の上には書かない）
  }
}

export type ReloginAllOptions = {
  /**
   * テストが自分でログインする（ログイン画面・サインアウトを試す。testHandlesLogin）。環境変数のアカウントは先回りしてログインせず、
   * 前のテストの一時の状態も消して、ログインしていない状態で始める（--clerk が handlesLogin でサインインしないのと同じ。#1116）
   */
  handlesLogin?: boolean;
};

/**
 * 走らせる前に、使うアカウントの切れたログイン状態をログインし直す（runner の --relogin。CLI だけが付ける）。
 * 保存したログイン（自動が入）を持つアカウントが無ければブラウザも開かない。結果は 1 行ずつ log に出す（値は出さない）
 */
export async function reloginAll(config: OpenConfig, storages: Record<string, string>, log: (message: string) => void, options: ReloginAllOptions = {}): Promise<void> {
  let targets = Object.entries(storages).filter(([account, p]) => mayRelogin(p, account));
  if (options.handlesLogin) {
    for (const [account, p] of targets) if (sourceOf(p, account)?.kind === 'env') clearEnvState(p);
    targets = targets.filter(([account, p]) => sourceOf(p, account)?.kind !== 'env');
  }
  if (targets.length === 0 || (config.target && config.target.kind !== 'web')) return;
  const browser = await engines[config.browser].launch({ headless: true });
  try {
    for (const [account, storageState] of targets) {
      const r = await reloginIfExpired(browser, config, storageState, {}, account);
      if (r.kind === 'relogged') log(envLoginFor(account)?.password ? t('環境変数の値でログインしました（{account}）', { account }) : t('保存したログインでログインし直しました（{account}）', { account }));
      else if (r.kind === 'held') log(t('少し前に保存したログインでログインし直せなかったので、今回は試しませんでした（{account}）', { account }));
      else if (r.kind === 'failed') log(envLoginFor(account)?.password ? t('環境変数の値でログインできませんでした（{account}）: {reason}', { account, reason: r.reason }) : t('保存したログインでログインし直せませんでした（{account}）: {reason}', { account, reason: r.reason }));
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
}
