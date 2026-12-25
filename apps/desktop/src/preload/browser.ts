import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import { RECORDER_JS } from '@gnosis-echo/core/recorder-script';
import { restoreIndexedDB, type StorageIndexedDB } from '@gnosis-echo/core/indexed-db';
import { VERIFY_JS } from './verify-script';
import { DATA_JS } from './data-script';
import { LOGIN_FORM_JS } from '@gnosis-echo/core/login-form-script';
import { installAudit } from './audit-script';
import { installPasskeyGuard } from './passkey-script';
import { installPageFirstKey } from './bookmark-key';

/**
 * アプリの中のブラウザ（対象サービスのページ）に入れる preload。
 *
 * - 対象のページは信頼できない入力。echo の API は一切見せない。ページの世界に置くのは
 *   echo だと名乗る印（window.__gnosisEcho = true）だけ。ここで動くのは隔離された世界で、ページのスクリプトからは触れない
 * - 人の操作を記録スクリプト（ランナーの記録モードと同じもの）で捕まえ、main に流す
 * - 保存してあったログイン状態の localStorage と IndexedDB を、ページのスクリプトより先に入れる
 * - パスキーを作る・使う前に人の確認を挟む（ページの世界に入れるのはこれだけ。passkey-script）
 */
type RecorderWindow = Window & {
  __echoRecord?: (raw: unknown, meta?: { ok?: boolean; filePath?: string; secretValue?: string; otp?: boolean; typed?: boolean; box?: { index: number; total: number } }) => void;
  __echoFilePath?: (file: File) => string;
  __echoSecretCapture?: boolean;
  __echoEnabled?: boolean;
  __echoAssert?: boolean;
  __echoVerifyState?: (state: { kind: string | null; count: number }) => void;
  __echoLoginScan?: () => { pw: boolean; pwHidden?: boolean; user: boolean; code: boolean };
  __echoLoginSubmit?: (payload: unknown) => void;
};

// ⌘D・⇧⌘S はどのフレームでも見る（埋め込みの画面に焦点があっても受けられるように）。ほかの仕組みは最上位のフレームだけ
installPageFirstKey({ letter: 'd', shift: false }, () => ipcRenderer.send('browser:bookmark-key'));
installPageFirstKey({ letter: 's', shift: true }, () => ipcRenderer.send('browser:issue-key'));
if (window.top === window) mainFrame();

function mainFrame(): void {
  // echo からのアクセスだと名乗る（サイト側が GTM のトリガーの例外などで計測から外せるように）。ページのスクリプトより先に置く
  try {
    contextBridge.exposeInMainWorld('__gnosisEcho', true);
  } catch {
    // contextIsolation でないページ（無いはず）では置けない
  }

  const w = window as RecorderWindow;
  // 見えるパスワード欄が出た・消えたを main に知らせる（自動ログインを流す・ログインできたかを見立てる合図）。
  // SPA には URL も読み込みも変わらずにログイン画面を出し入れするものがあるので、DOM の変化から見る（下の watchLoginScreen）
  const LOGIN_SCREEN_SETTLE_MS = 300;
  type LoginScreenKind = 'pw' | 'user' | 'code' | false;
  let loginScreen: LoginScreenKind | null = null;
  let loginScreenTimer: ReturnType<typeof setTimeout> | null = null;
  const passwordVisible = () => Array.from(document.querySelectorAll('input[type=password]')).some((e) => e.getClientRects().length > 0);
  // 見えているログインの欄の種類（パスワード・ユーザー名だけの画面・2 段階認証のコード）。無ければ false。
  // 種類が変わったときも知らせる（ユーザー名の画面 → パスワードの画面のように、ログイン画面のまま欄だけ替わるサイトがある）。
  // フォームの見立てが入らなかったページはパスワード欄だけで見る
  const loginFieldsVisible = (): LoginScreenKind => {
    const scan = w.__echoLoginScan;
    if (typeof scan !== 'function') return passwordVisible() ? 'pw' : false;
    try {
      const s = scan();
      return s.pw && !s.pwHidden ? 'pw' : s.code ? 'code' : s.user || s.pwHidden ? 'user' : false;
    } catch {
      return passwordVisible() ? 'pw' : false;
    }
  };
  const setLoginScreen = (shown: LoginScreenKind) => {
    if (shown === loginScreen) return;
    loginScreen = shown;
    ipcRenderer.send('browser:login-screen', shown);
  };
  const checkLoginScreen = () => {
    loginScreenTimer = null;
    setLoginScreen(loginFieldsVisible());
  };
  // 手を送るその時にパスワード欄が見えていたかを true / false で添える（DOM 通知よりも新しい判定）。
  // 知らせの間合いより速く打たれて消えても、出ていたことにしておけば消えたときに知らせが出る
  w.__echoRecord = (raw: unknown, meta?: { ok?: boolean; filePath?: string; secretValue?: string; otp?: boolean; typed?: boolean; box?: { index: number; total: number } }) => {
    const onLogin = passwordVisible();
    if (onLogin && !loginScreen) setLoginScreen('pw');
    ipcRenderer.send('browser:step', raw, { ...meta, loginScreen: onLogin });
  };
  // 人が送ったログインのフォーム（ユーザー名・パスワード）。main がログインできたかを見てから保存する（login-form-script）
  w.__echoLoginSubmit = (payload: unknown) => ipcRenderer.send('browser:login-submit', payload);
  // 人がファイル選択で選んだファイルの実体パス（main が files/ に写す）。ページの作った File には '' が返る
  w.__echoFilePath = (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  };
  w.__echoEnabled = true;
  // パスワード欄の値は手に書かず、main に別に渡す（main がキーチェーンに入れて参照名にする）
  w.__echoSecretCapture = true;
  w.__echoAssert = false;
  // 「要素を見る」の道具の on/off（main が枠の頭のアイコンに映す）
  w.__echoVerifyState = (state) => ipcRenderer.send('browser:verify', state);

  try {
    if (/^https?:$/.test(location.protocol)) {
      const seed = ipcRenderer.sendSync('browser:seed', location.origin) as { localStorage: Array<{ name: string; value: string }>; indexedDB: StorageIndexedDB[] } | null;
      if (seed) {
        for (const { name, value } of seed.localStorage) {
          if (localStorage.getItem(name) === null) localStorage.setItem(name, value);
        }
        // ページの open より先に作り始める（作り終えるまでページの open は待たされる）
        if (seed.indexedDB.length > 0) restoreIndexedDB(indexedDB, seed.indexedDB);
      }
    }
  } catch {
    // file: や about:blank では localStorage が無い
  }

  // パスキーの包みは先に入れる（下の文字列の評価がページの決まりで止められても、パスキーは使えるように）
  try {
    if (/^https?:$/.test(location.protocol)) installPasskeyGuard();
  } catch {
    // パスキーを補えなくても、ほかは動かす
  }

  // 文字列のスクリプトを隔離された世界で評価する。Trusted Types を求めるページ（Google のログインなど）では
  // 文字列の eval が止められるので、止められた分は webFrame から同じ世界に入れる（ページの決まりは掛からない。
  // 読み込みと非同期になるので順番どおりまとめて流す）。TrustedScript を eval に渡すのは効かない（隔離された世界では評価されずそのまま返る）
  const PRELOAD_WORLD_ID = 999;
  const blocked: string[] = [];
  const evaluate = (js: string) => {
    if (blocked.length > 0) {
      blocked.push(js);
      return;
    }
    try {
      (0, eval)(js);
    } catch {
      blocked.push(js);
    }
  };
  // アクセシビリティの簡易監査（__echoTarget を使うので記録スクリプトの後）
  const audit = () => {
    try {
      installAudit();
    } catch {
      // 記録スクリプトが入らなかったページ
    }
  };

  // 記録スクリプトは文字列（ランナーは addInitScript で入れる）
  evaluate(RECORDER_JS);
  // ログインのフォームの見分け・人の送信を拾う・echo が入れる（保存したログイン）
  evaluate(LOGIN_FORM_JS);
  // 「要素を見る」の道具（記録スクリプトの __echoTarget を使うので後）
  evaluate(VERIFY_JS);
  // テストデータ投入（入力欄を集める・値を入れる。値は main が決める）
  evaluate(DATA_JS);
  if (blocked.length === 0) audit();
  else {
    webFrame.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, blocked.map((code) => ({ code }))).then(audit, (e: unknown) => {
      console.warn('[gnosis-echo] このページでは記録の道具を入れられませんでした', e);
    });
  }

  const watchLoginScreen = () => {
    if (!/^https?:$/.test(location.protocol)) return;
    checkLoginScreen();
    new MutationObserver(() => {
      loginScreenTimer ??= setTimeout(checkLoginScreen, LOGIN_SCREEN_SETTLE_MS);
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'type'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchLoginScreen, { once: true });
  else watchLoginScreen();
}
