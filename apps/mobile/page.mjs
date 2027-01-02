// 確かめるページを操作する窓口。AI の道具と画面は、iOS・Android の違いを知らずにここだけを使う。
// ページは echo の画面とは別の WebView で開く（EchoPage = ios/App/App/EchoPage.swift・android/.../EchoPagePlugin.java）。
// 失敗は throw せず { ok: false, reason } で返す（AI が読んで次の手を決める）
import { blockedSite, blockedCategoryLabel } from '../../packages/core/src/blocked-sites.ts';
import { BLOCKED_SITES } from '../../packages/core/src/blocked-sites-list.ts';
import { pageScript } from './page-script.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
const fail = reason => ({ ok: false, reason });
/** ページが移るたびに OS の側でも調べるための一覧（リンク・転送で移る先は JS から見えない） */
export const BLOCK_LIST = Object.values(BLOCKED_SITES).flat().map(({ domain, paths }) => ({ domain, paths: paths ?? [] }));
export function blockedReason(url) {
  const b = blockedSite(url);
  return b && `${b.name}（${blockedCategoryLabel(b.category)}）のサイトは、echo では開けません`;
}
export function normalize(text) {
  const s = String(text).trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/]+:\d+(\/|$)/.test(s) ? s : 'https://' + s);
    return /^https?:$/.test(u.protocol) && u.hostname ? u.href : null;
  } catch { return null; }
}

/** native: EchoPage のプラグイン。platform: 'ios' | 'android' */
export function openPage(native, platform) {
  const key = '__echo_' + [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');
  const call = async (op, args = {}, ms = 10000) => {
    let timer;
    // ページが移る瞬間に聞くと、WebView が返事をしないまま終わることがある
    const late = new Promise((_, no) => { timer = setTimeout(() => no(Error('ページが答えません')), ms); });
    const asked = native.eval({ script: `JSON.stringify((${pageScript})(${JSON.stringify(key)},${JSON.stringify(op)},${JSON.stringify(args)}))` });
    const { value } = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
    if (typeof value !== 'string') throw Error('ページが答えません');
    return JSON.parse(value);
  };
  /** 読み込みが終わり、中身の変化が落ち着くまで待つ。ずっと動いているページは ms で切り上げる */
  async function settle(ms = 8000) {
    const end = Date.now() + ms;
    let last = '', quiet = 0;
    while (Date.now() < end) {
      await wait(120);
      const { loading } = await native.state();
      // 移っている途中は答えないことがある
      const s = await call('stamp', {}, 1500).catch(() => null);
      const now = s && !loading && s.ready === 'complete' ? s.url + s.changes : '';
      quiet = now && now === last ? quiet + 1 : 0;
      last = now;
      if (quiet >= 3) return true;
    }
    return false;
  }
  /** Android の指がページに届くまで待つ（端末が重いと、押す前の画面を「落ち着いた」と読んでしまう） */
  async function landed(ms = 4000) {
    const end = Date.now() + ms;
    let up = 0;
    while (Date.now() < end) {
      const s = await call('stamp', {}, 1500).catch(() => null);
      // land が無い = もう次のページに移った。touch の段で止めるページには click が来ない
      if (!s || !s.land) return;
      if (s.land.miss) return s.land.miss;
      if (s.land.click) return;
      if (s.land.up) { up ||= Date.now(); if (Date.now() - up > 500) return; }
      await wait(60);
    }
  }
  /** 手のあとに起きたこと（止めたサイト・ページが出した確認・読み込みの失敗）。読むと消える */
  async function after(extra = {}) {
    await settle();
    const { url, title, blocked, error, dialogs = [] } = await native.state({ take: true });
    if (blocked) return fail(blockedReason(blocked) ?? 'このサイトは echo では開けません');
    if (error) return fail(`ページを開けませんでした（${error}）`);
    return { ok: true, url, title, ...(dialogs.length ? { dialogs } : {}), ...extra };
  }
  const guard = f => async (...a) => { try { return await f(...a); } catch (e) { return fail(e?.message || String(e)); } };
  const act = f => guard(async (...a) => {
    const r = await f(...a);
    return r.error ? fail(r.error) : after({ name: r.name });
  });
  const go = method => guard(async (text, options = {}) => {
    const url = normalize(text);
    if (!url) return fail('URL を読めません');
    const why = blockedReason(url);
    if (why) return fail(why);
    await native[method]({ url, ...options });
    return after();
  });

  return {
    /** frame: 画面の中の置き場所 { x, y, width, height }（CSS px） */
    open: (url, frame) => go('open')(url, { frame, blocked: BLOCK_LIST }),
    load: go('load'),
    place: frame => native.place({ frame }),
    read: guard(async (options = {}) => ({ ok: true, ...await call('read', options) })),
    tap: act(async ref => {
      if (platform !== 'android') return call('press', { ref });
      const at = await call('locate', { ref });
      if (at.ok) { await native.tap({ x: at.x / at.w, y: at.y / at.w }); const miss = await landed(); if (miss) return { error: `押す間に画面が動き、「${miss}」に当たりました。読み直してください` }; }
      return at;
    }),
    type: guard(async (ref, text, { enter = false, only } = {}) => {
      const r = await call('type', { ref, text, only });
      if (r.error) return fail(r.error);
      if (enter) { const e = platform === 'android' ? (await native.enter(), {}) : await call('enter'); if (e.error) return fail(e.error); }
      return after({ name: r.name, ...(r.same || enter ? {} : { note: r.value === undefined ? '入れた文字のとおりには入りませんでした' : `欄の値は「${r.value}」になりました` }) });
    }),
    scroll: act(options => call('scroll', options)),
    back: guard(async () => (await native.back()).moved ? after() : fail('これより前のページはありません')),
    /** 今見えている範囲の写真（JPEG の base64） */
    shot: guard(async ({ width = 780 } = {}) => ({ ok: true, mediaType: 'image/jpeg', ...await native.shot({ width }) })),
    /** ページが出す確認（confirm）に、これから何と答えるか。既定は「いいえ」 */
    answer: yes => native.answer({ yes }),
    close: () => native.close(),
  };
}
