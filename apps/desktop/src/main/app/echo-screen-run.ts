import { dialog, type BrowserWindow } from 'electron';
import type { AskPerson, CallLater, CallScreen } from '../chat/echo-screen';
import { t } from '../i18n';
import { screenScript, untilStopped } from './screen-script';

/** 画面の関数を echo の窓から呼ぶ（人が画面で押したときと同じ道を通る） */
export function screenCaller(win: () => BrowserWindow | null, inFront: () => boolean): CallScreen {
  return async (name, args, stopped) => {
    const w = win();
    if (!w || w.isDestroyed()) throw new Error(t('echo の窓が開いていません'));
    // 画面の関数は、前に出ているテスト先に効く。会話のテスト先でなければ取り違える
    if (!inFront()) throw new Error(t('別のテスト先が前に出ています。この会話のテスト先を前に出してから頼んでください'));
    return String(await untilStopped(w.webContents.executeJavaScript(screenScript(name, args)), stopped));
  };
}

/** 会話の返事が終わるのを待って呼ぶ。できなければ窓で知らせる（AI はもう返事を終えている） */
export function screenLater(call: CallScreen, busy: () => boolean): CallLater {
  return (name, args) => {
    const go = () => {
      if (busy()) return void setTimeout(go, 300);
      call(name, args, () => false).catch((e) =>
        dialog.showMessageBox({ type: 'error', message: t('会話の AI に頼まれた操作ができませんでした'), detail: e instanceof Error ? e.message : String(e) }),
      );
    };
    setTimeout(go, 300);
  };
}

/** AI の頼みを人に確かめる。既定は「やめる」。会話を止めたら閉じる */
export function personAsker(win: () => BrowserWindow | null): AskPerson {
  return async (message, detail, stopped) => {
    const close = new AbortController();
    const timer = setInterval(() => stopped() && close.abort(), 300);
    const options = { type: 'warning' as const, message, detail, buttons: [t('許可する'), t('やめる')], defaultId: 1, cancelId: 1, signal: close.signal };
    try {
      const w = win();
      const { response } = w && !w.isDestroyed() ? await dialog.showMessageBox(w, options) : await dialog.showMessageBox(options);
      return response === 0 && !stopped();
    } finally {
      clearInterval(timer);
    }
  };
}
