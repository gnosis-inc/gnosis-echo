import { t } from './i18n';
import type { LoginFill } from './saved-login';

/**
 * 保存したログインを入れる流れ（saved-login）。アプリの中のブラウザ（desktop）と CLI の実行（runner の Playwright）で同じものを使う。
 * 操作の順番は覚えていないので、画面を見てそのとき出ている欄に入れる:
 * - パスワード欄があれば、ユーザー名とパスワードを入れて送る（ユーザー名だけの画面なら、ユーザー名を入れて送り、次のパスワードの画面を待つ）
 * - 2 段階認証のコードの欄が出たら、認証アプリの鍵があればコードを作って入れて送る。無ければそこで人に渡す（handed）
 * - 送ったあとログイン画面でなくなったら終わり（できたかは呼ぶ側が見立てる）
 * 欄の見分けと入れる・送るはページの中の login-form-script（LOGIN_FORM_JS）。入れる直前にページの中でも origin を確かめる
 */

/** ページ（Electron の WebContents・Playwright の Page）を流れから使う形。evaluate は失敗したら null */
export type LoginPage = {
  closed: () => boolean;
  loading: () => boolean;
  url: () => string;
  evaluate: <T>(code: string) => Promise<T | null>;
};

/** 欄が出るまで・送った先の画面が変わるまで待つ上限（入れるたびに延ばす） */
const IDLE_MS = 15_000;
/** 全体の上限 */
const TOTAL_MS = 90_000;
const POLL_MS = 250;
/** 入れてから送るまで（ページが値を受け取るのを待つ） */
const BEFORE_PRESS_MS = 300;
/** 送ってから次を見るまで */
const AFTER_PRESS_MS = 800;
/** パスワードを送ってから、まだパスワード欄が出ていれば弾かれたとみなすまで */
const BOUNCED_MS = 5_000;
/** メールのコードを待つ上限（この間は流れを時間切れにしない） */
const MAIL_WAIT_MS = 120_000;

/** pwHidden = パスワード欄はあるが、パスワード管理ソフト向けの隠しの欄だけ（ユーザー名だけの画面）。pwEmpty = そのパスワード欄が空か（値は読まない） */
export type LoginScan = { pw: boolean; pwHidden?: boolean; pwEmpty?: boolean; signup: boolean; user: boolean; userWeak: boolean; code: boolean };
/** handed = その origin のページのコードの欄から先は人に渡した。why = メールのコードを入れられなかったわけ */
/**
 * back-to-login = コードだけ入れる流れ（パスワードを持たない）が、ID とパスワードの画面に戻された（切れたセッションのコードの画面・コードが通らなかった）。
 * 呼ぶ側は人に渡さず、保存したログインで最初から入れ直してよい
 */
export type AutofillResult = { kind: 'done' } | { kind: 'handed'; origin: string; why?: string } | { kind: 'failed'; reason: string } | { kind: 'back-to-login' };

/** メールのコードの取り出し口（desktop の mail-code-login）。R = 取れなかったわけ */
export type LoginMailCode<R extends string = string> = {
  get: (cancelled: () => boolean) => Promise<{ ok: true; code: string } | { ok: false; reason: R }>;
  typed: () => void;
  rejected: () => void;
};

export type LoginFlow<R extends string = string> = {
  /** 保存したログインの origin（ユーザー名・パスワードはこのページにだけ入れる） */
  origin: string;
  /** 2 段階認証のコードを入れてよいページの origin（totpOriginsFor） */
  codeOrigins: string[];
  fill: LoginFill;
  /** ユーザー名だけの画面とみなす弱い見立て（autocomplete で名乗っていない欄）も使ってよいか（URL がログインらしいとき） */
  weakUser: (url: string) => boolean;
  /** いまログイン画面か（URL の語・ログインの欄） */
  onLogin: (page: LoginPage) => Promise<boolean | null>;
  /** 認証アプリの鍵が無いとき、コードを結びつけた受信口から取る（origin のページにだけ入れる）。無ければ人に渡す */
  mailCode?: LoginMailCode<R> | null;
  /** メールのコードを待ち始めた・入れた（帯に出す） */
  onMail?: (phase: 'waiting' | 'typed') => void;
  /** メールのコードを入れられなかったわけの文 */
  mailWhy?: (reason: R | 'rejected' | 'moved') => string;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** いまの画面のログインの欄（値は読まない）。読み込み中・道具が入っていないページは null */
export async function scanLoginPage(page: LoginPage): Promise<LoginScan | null> {
  if (page.closed() || page.loading()) return null;
  const r = await page.evaluate<LoginScan | null>('typeof window.__echoLoginScan === "function" ? window.__echoLoginScan() : null');
  return r && typeof r === 'object' ? r : null;
}

/**
 * 保存したログインにユーザー名が無いとき、まだ流し始めないか。ユーザー名の無いログインで入れられるのは、
 * 見えるパスワード欄（隠しの欄でない）かコードの欄が出ている画面だけ。それ以外（ユーザー名だけの画面・
 * パスワード管理ソフト向けの隠しの欄だけの画面・欄がまだ描かれていない画面・読めない画面）では始めない:
 * 入れるものが無いまま待って「できなかった」にせず、人がユーザー名を送ってパスワードの画面が出るのを待つ
 * （Clerk のような、画面が 2 枚に分かれたログイン）。ユーザー名がある・パスワードが無いときは false（今までどおり）
 */
export function waitsForHumanUser(scan: LoginScan | null, fill: { username?: string; password?: string }): boolean {
  if (fill.username || !fill.password) return false;
  return !scan || !((scan.pw && !scan.pwHidden) || scan.code);
}

type FillKind = 'login' | 'user' | 'code';

async function fillIn(wc: LoginPage, kind: FillKind, value: Record<string, string | undefined>, origin: string): Promise<string> {
  const r = await wc.evaluate<string>(`window.__echoLoginFill(${JSON.stringify(kind)}, ${JSON.stringify(value)}, ${JSON.stringify(origin)})`);
  return typeof r === 'string' ? r : 'none';
}

/** 送る。送信のボタンが無効の間は少し待つ */
async function press(wc: () => LoginPage | null, kind: FillKind, cancelled: () => boolean): Promise<void> {
  for (const until = Date.now() + 5_000; Date.now() < until && !cancelled(); ) {
    const w = wc();
    if (!w || w.closed()) return;
    const r = await w.evaluate<string>(`window.__echoLoginPress(${JSON.stringify(kind)})`);
    if (r !== 'wait') return;
    await sleep(POLL_MS);
  }
}

export async function runLoginFlow<R extends string>(wc: () => LoginPage | null, flow: LoginFlow<R>, cancelled: () => boolean): Promise<AutofillResult> {
  // pwHidden = パスワードを入れたのは隠しの欄だけ（見える欄にはまだ入れていない）
  const did = { user: false, pw: false, pwHidden: false, code: false, mail: false };
  let pwAt = 0;
  let mailAt = 0;
  let idleUntil = Date.now() + IDLE_MS;
  let until = Date.now() + TOTAL_MS;
  const sent = () => did.pw || did.code;
  const acted = () => {
    idleUntil = Date.now() + IDLE_MS;
  };
  for (;;) {
    if (cancelled()) return { kind: 'failed', reason: t('やめました') };
    const w = wc();
    if (!w || w.closed()) return { kind: 'failed', reason: t('ブラウザが閉じました') };
    if (Date.now() > idleUntil || Date.now() > until) return sent() ? { kind: 'done' } : { kind: 'failed', reason: t('ログインの欄が見つかりませんでした') };
    const scan = await scanLoginPage(w);
    const url = w.closed() ? '' : w.url();
    const page = originOf(url);
    if (!scan || !page) {
      await sleep(POLL_MS);
      continue;
    }
    // メールのコードを入れたのに、まだコードの欄・ログインの画面のまま: 通らなかった。入れ直さず人に渡す
    if (did.mail && (scan.code || (scan.pw && !scan.signup)) && Date.now() - mailAt > BOUNCED_MS) {
      flow.mailCode?.rejected();
      return { kind: 'handed', origin: page, why: flow.mailWhy?.('rejected') };
    }
    // コードだけ入れる流れ（パスワードを持たない）が、ID・パスワードの画面に戻された: 入れられる欄は出ないので、待たずに返す
    // （待つ間、保存したログインで入れ直す自動ログインを止めてしまう）。ID を先に聞く画面（ユーザー名だけ）も同じ
    // メールのコードを入れたあとは上の判定（通らなかった後始末をして人に渡す）に任せる
    if (!flow.fill.password && !did.mail && !scan.code && ((scan.pw && !scan.signup) || scan.user)) return { kind: 'back-to-login' };
    // ユーザー名を持たずに、隠しのパスワード欄だけのユーザー名の画面に来た: パスワードだけ入れて送っても通らない。人が送るのを待つ
    if (scan.pw && scan.pwHidden && !flow.fill.username && !did.pw) {
      await sleep(POLL_MS);
      continue;
    }
    if (scan.pw && !scan.signup) {
      // 隠しの欄に入れたパスワードを受け取らず、改めてパスワードの画面を出すサイトがある: 空の見える欄が出たら、そこに 1 回だけ入れる
      const again = did.pwHidden && !scan.pwHidden && scan.pwEmpty === true;
      if (did.pw && !again) {
        // 送ったのにまたパスワードの画面: 弾かれた（パスワードが違う・時間切れ）
        if (Date.now() - pwAt > BOUNCED_MS) return { kind: 'failed', reason: t('パスワードを送ってもログイン画面のままです（保存したパスワードが古いかもしれません）') };
      } else if (page === flow.origin && flow.fill.password) {
        const r = await fillIn(w, 'login', { username: flow.fill.username, password: flow.fill.password }, flow.origin);
        if (r === 'ok') {
          await sleep(BEFORE_PRESS_MS);
          await press(wc, 'login', cancelled);
          did.pw = true;
          did.pwHidden = !again && scan.pwHidden === true;
          pwAt = Date.now();
          acted();
          await sleep(AFTER_PRESS_MS);
          continue;
        }
        if (r !== 'wait' && r !== 'origin') return { kind: 'failed', reason: t('ユーザー名とパスワードを入れられませんでした') };
      }
      await sleep(POLL_MS);
      continue;
    }
    if (scan.code) {
      if (!did.code && !(flow.fill.code && flow.codeOrigins.includes(page)) && flow.mailCode && page === flow.origin) {
        // 鍵は無いが受信口を結びつけてある: 届いたメールから取って 1 回だけ入れる。待つ間は流れを時間切れにしない
        idleUntil = until = Date.now() + MAIL_WAIT_MS + IDLE_MS;
        flow.onMail?.('waiting');
        const got = await flow.mailCode.get(cancelled);
        const w2 = wc();
        if (!w2 || w2.closed()) return { kind: 'failed', reason: t('ブラウザが閉じました') };
        if (cancelled()) return { kind: 'failed', reason: t('やめました') };
        if (!got.ok) return { kind: 'handed', origin: page, why: flow.mailWhy?.(got.reason) };
        // 入れる直前にページの中でも origin を確かめる（待つ間に移っていたら入れない）
        const r = await fillIn(w2, 'code', { code: got.code }, flow.origin);
        if (r !== 'ok') return { kind: 'handed', origin: originOf(w2.url()) ?? page, why: flow.mailWhy?.('moved') };
        flow.mailCode.typed();
        flow.onMail?.('typed');
        await sleep(BEFORE_PRESS_MS + 300);
        if ((await scanLoginPage(w2))?.code) await press(wc, 'code', cancelled);
        did.code = did.mail = true;
        mailAt = Date.now();
        acted();
        await sleep(AFTER_PRESS_MS);
        continue;
      }
      if (!did.code) {
        // 鍵が無い・鍵のサイトでないページのコードの欄は人に渡す（違うサイトに打たない）
        if (!flow.fill.code || !flow.codeOrigins.includes(page)) return { kind: 'handed', origin: page };
        const wait = flow.fill.code.wait();
        if (wait > 0) {
          // 次の区切りまで待つ（同じコードを続けて使ったときは最大 1 区切り）。待つ間は流れを時間切れにしない
          // コードの欄が消えたら（ログイン画面へ戻された等）待つのをやめて、いまの画面から見直す
          for (const end = Date.now() + wait; Date.now() < end && !cancelled(); ) {
            await sleep(Math.min(POLL_MS, end - Date.now()));
            const now = wc();
            if (!now || now.closed()) break;
            const again = await scanLoginPage(now);
            if (again && !again.code) break;
          }
          acted();
          until = Math.max(until, Date.now() + IDLE_MS);
          continue;
        }
        const made = flow.fill.code.make();
        const r = await fillIn(w, 'code', { code: made.code }, page);
        if (r !== 'ok') made.release();
        if (r === 'mismatch') return { kind: 'handed', origin: page };
        if (r === 'ok') {
          await sleep(BEFORE_PRESS_MS + 300);
          // 最後の桁で自動に送るページもある。まだ欄があるときだけ送る
          if ((await scanLoginPage(w))?.code) await press(wc, 'code', cancelled);
          did.code = true;
          acted();
          await sleep(AFTER_PRESS_MS);
          continue;
        }
      }
      await sleep(POLL_MS);
      continue;
    }
    if ((scan.user || (scan.userWeak && flow.weakUser(url))) && !did.user && !did.pw && page === flow.origin && flow.fill.username) {
      const r = await fillIn(w, 'user', { username: flow.fill.username }, flow.origin);
      if (r === 'ok') {
        await sleep(BEFORE_PRESS_MS);
        await press(wc, 'user', cancelled);
        did.user = true;
        acted();
        await sleep(AFTER_PRESS_MS);
        continue;
      }
    }
    // 送ったあと、ログイン画面でなくなった
    if (sent() && (await flow.onLogin(w)) === false) return { kind: 'done' };
    await sleep(POLL_MS);
  }
}
