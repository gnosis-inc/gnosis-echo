// 画面での確かめの記録の形（screen.mjs から分けた。node の組み込みだけ使う）。echo の「変更を開く」画面（Electron の main）も読む（#1271）
import crypto from 'node:crypto';

export const SCREEN_VERSION = 1;
export const RESULTS = ['done', 'not-done', 'not-judged'];
export const MAX_TEXT = 2000;
export const MAX_TESTS = 10;
export const screenFile = (head) => `${head}.screen.json`;
/** 紙芝居（#1271）: 1 項目のコマの数・1 枚の画の大きさ・1 回の確かめの画の合計の上限。超えた画は置かず、コマ（手の一覧）だけ残す */
export const MAX_FRAMES = 60;
export const MAX_SHOT_BYTES = 1_500_000;
export const MAX_SHOTS_TOTAL = 40_000_000;
export const FRAME_TEXT = 500;
export const MAX_URL = 300;
export const MAX_IMPRESSION = 1000;
export const MAX_STUCK = 20;
const SHOT_NAME = /^[0-9a-f]{32}\.png$/;
/** 共有の ref の中のスクショの置き場（変更の鍵の下）。名前は中身の sha256 の頭 32 桁 */
export const shotPath = (name) => `shots/${name}`;
export const shotName = (body) => `${crypto.createHash('sha256').update(body).digest('hex').slice(0, 32)}.png`;

const validFrame = (f) => Boolean(f) && typeof f.action === 'string' && f.action.length <= 50 && typeof f.describe === 'string' && f.describe.length <= FRAME_TEXT
  && ['passed', 'failed', 'skipped'].includes(f.status) && (f.by === undefined || f.by === 'ai' || f.by === 'human')
  && ['why', 'error'].every((k) => f[k] === undefined || (typeof f[k] === 'string' && f[k].length <= FRAME_TEXT))
  && (f.target === undefined || (f.target && ['x', 'y', 'w', 'h'].every((k) => typeof f.target[k] === 'number' && Number.isFinite(f.target[k]))))
  && (f.shot === undefined || (typeof f.shot === 'string' && SHOT_NAME.test(f.shot)))
  && (f.url === undefined || (typeof f.url === 'string' && f.url.length <= MAX_URL && /^https?:\/\//.test(f.url)))
  && (f.screen === undefined || (typeof f.screen === 'string' && f.screen.length <= MAX_URL));
const str = (v, max) => typeof v === 'string' && v.length <= max;
/** AI の振り返り（審判の判断・感想・詰まった所・通った画面）。無くてもよい */
const validReview = (s) => (s.verdict === undefined || (Boolean(s.verdict) && typeof s.verdict.ok === 'boolean' && str(s.verdict.reason, FRAME_TEXT)))
  && (s.impression === undefined || str(s.impression, MAX_IMPRESSION))
  && (s.stuck === undefined || (Array.isArray(s.stuck) && s.stuck.length <= MAX_STUCK && s.stuck.every((x) => x && Number.isSafeInteger(x.hand) && x.hand >= 0 && str(x.kind, 30) && str(x.note, FRAME_TEXT) && (x.screen === undefined || str(x.screen, MAX_URL)))))
  && (s.path === undefined || (Array.isArray(s.path) && s.path.length <= MAX_FRAMES && s.path.every((x) => str(x, MAX_URL))));
const validStory = (s) => s === undefined || (Boolean(s) && Array.isArray(s.frames) && s.frames.length > 0 && s.frames.length <= MAX_FRAMES && s.frames.every(validFrame) && validReview(s));

export function validScreen(r) {
  return Boolean(r) && r.version === SCREEN_VERSION && typeof r.url === 'string' && /^[0-9a-f]{40}$/.test(r.head) && Number.isFinite(Date.parse(r.at))
    && Array.isArray(r.projects) && r.projects.every((p) => typeof p === 'string' && p.length < 200)
    && Array.isArray(r.items) && r.items.length > 0 && r.items.length <= 50
    && r.items.every((x) => x && typeof x.change === 'string' && x.change.length <= MAX_TEXT && RESULTS.includes(x.result) && typeof x.note === 'string' && x.note.length <= MAX_TEXT && (x.project === undefined || typeof x.project === 'string') && (x.offScreen === undefined || x.offScreen === true)
      && (x.cannotSetUp === undefined || (x.cannotSetUp === true && x.result === 'not-judged'))
      && (x.tested === undefined || (x.tested === true && !x.offScreen && Array.isArray(x.tests) && x.tests.length > 0 && x.tests.length <= MAX_TESTS && x.tests.every((f) => typeof f === 'string' && f.length > 0 && f.length <= 300)))
      && validStory(x.story));
}

