import review from './review.js';
/**
 * 英語の辞書。見出しは画面に出す日本語そのもの、値は英語。画面のまとまりごとにファイルを分け、ここで 1 つにまとめる
 * （同じ見出しが複数のファイルにあってもよいが、英語は同じにする。test/i18n.test.mjs が確かめる）。
 * ボタン名は Title Case（"+ Create Test" "▶ Run All"）で、サイトの英語ヘルプ（apps/site/src/help/en）と同じ語を使う。
 */
import app from './app.js';
import browser from './browser.js';
import chat from './chat.js';
import lists from './lists.js';
import onboarding from './onboarding.js';
import panels from './panels.js';

export const PARTS: Record<string, Record<string, string>> = { app, lists, chat, browser, panels, onboarding, review };

export const EN: Record<string, string> = Object.assign({}, ...Object.values(PARTS));
