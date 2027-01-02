// renderer の画面を、Electron を起動せずに撮る（PR の前後で見比べるため。.github/workflows/screens.yml）。
//
//   npm run build -w @gnosis-echo/desktop        先に out/renderer を作る
//   node apps/desktop/scripts/screens.mjs <出力フォルダ> [--renderer <out/renderer のフォルダ>]
//
// --renderer は PR の前（main）のビルドを同じ場面で撮るときに使う（場面の定義は今の版のものを使う）。
//
// 暗い配色で撮るときは THEME=dark を付ける。
//
// out/renderer を http で配り、Playwright の Chromium で開く。window.echo（preload の口）はモックで、
// 場面ごとに返す値だけを決め、ほかは null を返す（on〜 は何もしない購読）。
// 場面ごとに日本語・英語の 2 枚を撮る（言語は preload の window.echo.lang で決まる）。ページのエラー（例外・console.error）が出たら失敗にする
// （モックの null で落ちる画面は、配布版でも main の返事が遅れたときに落ちうる）。
import { verifyOnboarding } from './onboarding-flow.mjs';
import { verifyHistoryAiSetup } from './history-ai-setup.mjs';
import { verifyChatRest } from './chat-rest-flow.mjs';
import { verifyReviewFlow } from './review-flow.mjs';
import { verifyRemoveTarget } from './remove-target-flow.mjs';
import { verifyTargetIcons } from './target-icons-flow.mjs';
import { verifyUiLanguage } from './ui-language.mjs';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererArg = process.argv.indexOf('--renderer');
const root = path.resolve(rendererArg > 0 ? process.argv[rendererArg + 1] : path.resolve(here, '../out/renderer'));
// playwright はランナーの依存（ルートからは解決できないことがある）
const { chromium } = createRequire(path.resolve(here, '../../../packages/runner/package.json'))('playwright');

const ONBOARDING_DONE = { step: null, pending: [], termsVersion: '1', privacyVersion: '1', privacyUpdated: false };

/** いつもの画面が起動のときに読むもの（null だと落ちる口だけ）。プロジェクトはまだ開いていない */
export const HOME = {
  getOnboarding: ONBOARDING_DONE,
  getSettings: { project: null },
  getSession: [],
  aiList: [],
  cliWaits: [],
  browserBookmarks: [], browserBookmarkLayout: { folders: [], order: [] },
  listRecents: [],
  listRuns: [],
  jobList: [],
  testsList: [],
  testsOtherBranches: [],
};

// ---- テスト先を開いているとき（#548 の棚卸しで見た場面。日時は固定して、撮るたびに変わらないようにする） ----

const AT = '2026-11-04T08:15:00.000Z';
const PROJECT = { path: '/tmp/echo-demo/demo', name: 'デモのサービス', baseUrl: 'https://example.com' };
/** つないだスマホ 2 台: CI の承認を受ける iPhone と、通信に失敗している iPad */
const PHONES = [
  { id: 'iphone', state: 'linked', phone: { name: 'iPhone', at: Date.parse(AT) }, totp: true, totpCount: 12, approver: true, approve: true },
  { id: 'ipad', state: 'linked', phone: { name: 'iPad', at: Date.parse(AT) }, totp: false, totpCount: 0, approver: true, error: '同期のサーバーに接続できませんでした' },
];
const NO_RECIPE = { saved: false, auto: false, user: false, totp: false };
const ACCOUNTS = [
  { id: 'default', label: '既定（アカウント未指定）', implicit: true, saved: false, autoLogin: NO_RECIPE, passkeys: [] },
  { id: 'admin', label: '管理者', saved: true, savedAt: AT, autoLogin: { saved: true, auto: true, user: true, totp: true }, passkeys: [{ id: 'k1', rpId: 'example.test', userName: 'admin@example.test' }] },
  { id: 'member', label: 'メンバー', saved: false, autoLogin: NO_RECIPE, passkeys: [] },
];
const TABS = [
  { id: 't1', title: 'Example Domain', url: 'https://example.com/', loading: false, active: true, account: 'admin', device: 'pc' },
  { id: 't2', title: 'Example Domain – settings', url: 'https://example.com/settings', loading: false, active: false, account: 'admin', device: 'pc' },
  { id: 't3', title: 'Example Domain', url: 'https://example.com/', loading: false, active: false, account: 'member', device: 'iPhone 15' },
];
const BROWSER = {
  open: true, account: 'admin', device: 'pc', url: 'https://example.com/', title: 'Example Domain', favicon: null, loading: false,
  canGoBack: true, canGoForward: false, consoleErrors: 2, failedRequests: 1, tabs: TABS, verify: null, diff: null, conditions: {},
  autoLogin: null, savedLogin: null, codeNeed: false, savePrompt: null, passkey: null, netRules: 1, zoom: 100, find: null,
};
/** 左の欄にテスト先がいくつも並ぶ（アイコン: 状態に載る小さいもの・取りに行く大きいもの・無いもの、読み込み中、アカウントを分けたブラウザ） */
const SIDE = (() => {
  const dot = (c) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="${c}"/></svg>`)}`;
  const root = (n) => (n ? `/tmp/echo-demo/${n}` : PROJECT.path);
  const tab = (id, title, at, more = {}) => ({ id, title, url: 'https://example.com/', loading: false, active: false, account: 'default', device: 'pc', root: root(at), ...more });
  const tabs = [
    tab('s1', 'ダッシュボード', '', { active: true, icon: dot('#1e9e63') }),
    tab('s2', '設定', '', { loading: true }),
    tab('s3', '予約受信トレイ', 'booking'),
    tab('s4', '管理画面のとても長い題のページ', 'team', { account: 'admin', iconKey: 'big' }),
    tab('s5', 'メンバーの画面', 'team', { account: 'member', device: 'iPhone 15', iconKey: 'big' }),
    tab('s6', 'ホームページ', 'home', { icon: dot('#d9822b') }),
  ];
  const state = { ...BROWSER, account: 'default', tabs };
  return {
    browserState: state, browserOpen: state, browserTab: state, browserTabIcon: dot('#3451d1'),
    sessionTree: [
      { path: root(''), name: PROJECT.name, current: true, icon: dot('#1e9e63') },
      { path: root('booking'), name: '予約サービス', current: false },
      { path: root('team'), name: 'チーム', current: false, icon: dot('#3451d1') },
      { path: root('home'), name: 'とても長い名前のホームページ', current: false, icon: dot('#d9822b') },
    ],
  };
})();
const svgUrl = (svg) => 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
const PASSKEY_BROWSER = {
  ...BROWSER,
  url: 'https://example.com/login',
  title: 'ログイン',
  passkey: {
    kind: 'get', rpId: 'example.com', step: 'scan', canUseEcho: false,
    qr: svgUrl('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#fff"/><path d="M1 1h2v2H1zM5 1h2v2H5zM1 5h2v2H1zM4 4h1v1H4zM5 5h2v1H5zM4 6h1v1H4z" fill="#000"/></svg>'),
    backdrop: svgUrl('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="640"><rect width="1024" height="640" fill="#f6f7f9"/><rect x="0" y="0" width="1024" height="56" fill="#1f2733"/><text x="24" y="36" font-size="20" fill="#fff" font-family="sans-serif">Example</text><rect x="352" y="160" width="320" height="260" rx="12" fill="#fff" stroke="#d9dee7"/><text x="384" y="208" font-size="22" font-family="sans-serif" fill="#1f2733">ログイン</text><rect x="384" y="236" width="256" height="36" rx="6" fill="#fff" stroke="#c8ced8"/><rect x="384" y="290" width="256" height="36" rx="6" fill="#fff" stroke="#c8ced8"/><rect x="384" y="348" width="256" height="40" rx="20" fill="#3451d1"/></svg>'),
  },
};
const SAVE_BROWSER = { ...BROWSER, url: 'https://example.com/', savePrompt: { host: 'accounts.example.com', backdrop: PASSKEY_BROWSER.passkey.backdrop } };
/** 保存したログインの案内が出ている */
const LOGIN_BROWSER = { ...BROWSER, savedLogin: 'accounts.example.com' };
/** 名前の無いブラウザのログイン画面で、使うログイン情報を選ぶ（#1705） */
const CHOICE_TABS = [{ ...BROWSER.tabs[0], account: 'default', fresh: 1 }, { ...BROWSER.tabs[1], active: false, fresh: 2, login: true }];
const CHOICE_BROWSER = { ...BROWSER, account: 'default', tabs: CHOICE_TABS, loginChoices: ['admin', 'member'] };
const CHOICE_FAILED = { ...CHOICE_BROWSER, autoLogin: 'failed' };
/** コードの入力待ちで、メールのコードを受信口に任せる（#845） */
const MAIL_USER = 'admin@example.test';
const MAIL_HANDED = { ...BROWSER, url: 'https://example.com/login/verify', title: 'ログインの確認', autoLogin: 'handed', mailCode: { phase: 'offer', host: 'example.com', user: MAIL_USER } };
const MAIL_WAITING = { ...MAIL_HANDED, autoLogin: 'running', mailCode: { phase: 'waiting', host: 'example.com', user: MAIL_USER, inbox: 'dev-mail' } };
const MAIL_NOT_ARRIVED = { ...MAIL_HANDED, mailCode: { phase: 'handed', host: 'example.com', user: MAIL_USER, inbox: 'dev-mail', why: '確認コードのメールが 2 分待っても届きませんでした（迷惑メールも確かめてください）' } };
const MAIL_CHOICES = { host: 'example.com', user: MAIL_USER, inboxes: [{ id: 'dev-mail', kind: 'mailpit', ok: true }, { id: 'qa-gmail', kind: 'gmail', ok: false }] };
const mailCodeEcho = (b, more = {}) => ({ ...TARGET, browserState: b, browserOpen: b, browserTab: b, browserMailCodeChoices: MAIL_CHOICES, ...more });
const chooseMailCode = (page) => page.locator('.bf-wait button', { hasText: /メールのコードを任せる|Let echo enter the email code/ }).click();
const route = (screens, hands, failedScreens = [], failedHands = []) => ({ screens, hands, failedScreens, failedHands });
const RUN_1 = '2026-11-04T10-15-00-000Z';
const RUN_2 = '2026-11-03T18-30-00-000Z';
const TESTS = [
  { id: 'login', title: 'ログインして案件の一覧を見る', purpose: '正しい ID とパスワードでログインできる', features: ['ログイン'], accounts: ['admin'], units: 3, problems: [], last: { runId: RUN_1, status: 'passed' }, items: [{ key: 'login', last: { runId: RUN_1, status: 'passed' } }], route: route(['home', 'login', 'list'], ['h-login', 'h-submit']) },
  { id: 'create-item', title: '案件を新しく作って一覧に出る', purpose: '必須項目を入れて保存すると一覧の先頭に出る', features: ['案件の作成'], accounts: ['admin'], units: 5, problems: [], last: { runId: RUN_1, status: 'failed' }, items: [{ key: 'create-item', last: { runId: RUN_1, status: 'failed' } }], route: route(['home', 'login', 'list', 'new'], ['h-login', 'h-submit', 'h-new'], ['new'], ['h-new']), failedAt: { account: 'admin', screen: 'new', title: '新しい案件', path: '/items/new' } },
  { id: 'invite', title: 'メンバーを招待してメールが届く', purpose: '招待メールのリンクから参加できる', features: ['招待'], accounts: ['admin', 'member'], units: 6, problems: ['節 3 のアカウント member にログインの手順がありません'], items: [{ key: 'invite' }], route: route(['home', 'login', 'list', 'settings'], ['h-login', 'h-submit', 'h-settings']) },
  { id: 'phone-list', title: 'スマホで一覧が崩れない', purpose: 'スマホ幅でも一覧の行が読める', features: ['一覧'], accounts: ['member'], units: 2, problems: [], items: [{ key: 'phone-list@iPhone 15', device: 'iPhone 15', last: { runId: RUN_2, status: 'passed' } }, { key: 'phone-list@iPad Mini', device: 'iPad Mini' }], devices: { options: ['pc', 'iPhone 15', 'iPad Mini'], main: 'pc', picked: ['iPhone 15', 'iPad Mini'] }, route: route(['home', 'login', 'list'], ['h-login', 'h-submit']) },
].map((test, i) => ({ ...test, tags: i < 2 ? ['smoke'] : ['nightly'], warnings: [] }));
const RUNS = [
  { runId: RUN_1, startedAt: AT, finishedAt: AT, baseUrl: PROJECT.baseUrl, trigger: 'manual', cases: [{ caseId: 'login', status: 'passed' }, { caseId: 'create-item', status: 'failed' }, { caseId: 'invite', status: 'failed', cancelled: true }] },
  { runId: RUN_2, startedAt: AT, finishedAt: AT, baseUrl: PROJECT.baseUrl, trigger: 'schedule', cases: [{ caseId: 'login', status: 'passed' }, { caseId: 'phone-list@iPhone 15', status: 'passed' }] },
];
/** テストの一覧の上の成功率と落ちた理由（core の RunStats。札の名前は main が言語に合わせて付けるので、モックは日本語のまま） */
const STAT = (key, label, passed, failed, stopped, reasons) => ({ key, label, passed, failed, stopped, rate: passed + failed ? passed / (passed + failed) : null, reasons: reasons.map(([reason, l, count]) => ({ reason, label: l, count })) });
const RUN_STATS = {
  days: 30, since: AT, until: AT, runs: 42,
  total: STAT('', '', 31, 80, 12, [['element', '要素が見つからない', 40], ['mismatch', '確認の不一致', 22], ['login', 'ログイン切れ', 9], ['stopped', '人が止めた', 12], ['crashed', 'ブラウザが落ちた', 5], ['unknown', '証拠なし', 4]]),
  byTest: [
    STAT('create-item', '案件を新しく作って一覧に出る', 2, 30, 1, [['element', '要素が見つからない', 25], ['mismatch', '確認の不一致', 5]]),
    STAT('invite', 'メンバーを招待してメールが届く', 4, 28, 9, [['login', 'ログイン切れ', 9], ['mismatch', '確認の不一致', 17], ['stopped', '人が止めた', 9]]),
    STAT('login', 'ログインして案件の一覧を見る', 20, 12, 2, [['element', '要素が見つからない', 12]]),
    STAT('phone-list', 'スマホで一覧が崩れない', 5, 10, 0, [['crashed', 'ブラウザが落ちた', 5], ['unknown', '証拠なし', 4]]),
  ],
  byDevice: [STAT('iPhone 15', 'iPhone 15', 5, 10, 0, [['crashed', 'ブラウザが落ちた', 5]]), STAT('pc', 'PC', 26, 70, 12, [['element', '要素が見つからない', 40]])],
};
/** 設定「自動で確かめる」の定期実行の行（ScheduleView）。nightly の 2 件のうち 1 件は保留、member はログインを保存していない */
const SCHEDULES = [
  { id: 's-1', project: 'k', cron: '0 3 * * *', tags: ['nightly'], known: ['invite'], by: 'tags', count: 1, held: [{ id: 'phone-list', title: 'スマホで一覧が崩れない' }], login: [{ id: 'member', label: 'メンバー' }], enabled: true, since: AT, next: '2026-11-05T03:00:00+09:00', last: { due: '2026-11-04T03:00:00+09:00', at: '2026-11-04T03:00:00+09:00', times: 1, result: { runId: RUN_2, passed: 1, failed: 0, skipped: 0, cancelled: false, finishedAt: AT } } },
  { id: 's-2', project: 'k', cron: '0 9 * * 1-5', tests: ['login', 'create-item'], by: 'tests', count: 2, held: [], login: [], enabled: true, since: AT, next: '2026-11-05T09:00:00+09:00' },
  { id: 's-3', project: 'k', cron: '0 */6 * * *', tags: ['weekly'], by: 'tags', count: 0, held: [], login: [], enabled: false, since: AT, next: null, error: 'タグ「weekly」に合うテストがありません' },
];
const CHAT = {
  id: 'c1', title: 'ログインのテストを作る', createdAt: AT, updatedAt: AT, accountId: 'admin', phase: 'idle',
  messages: [
    { id: 'm1', at: AT, role: 'user', text: '管理者でログインして案件の一覧が出るところまでをテストにして' },
    { id: 'm2', at: AT, role: 'ai', text: '承知しました。遷移図の「ログイン」→「案件の一覧」の道でテストを作ります。' },
    { id: 'm3', at: AT, role: 'ai', card: { kind: 'summary', created: 1, passed: 1, fixed: 0, held: 0, skipped: 0, notes: [] } },
    { id: 'm4', at: AT, role: 'user', text: '案件を作る方もお願い' },
    { id: 'm5', at: AT, role: 'ai', text: '「新しい案件」の保存で落ちました。必須の「期限」が空のままだったので、値を足して流し直しますか？' },
  ],
};
/** CLI からエージェントが頼んだ会話（gnosis-echo agent send）。依頼と答えは左に「エージェント」の名札つき */
const CHECK_SHOT = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="700"><rect width="1200" height="700" fill="#eef2f7"/><rect x="60" y="60" width="340" height="160" rx="12" fill="#fff"/><text x="90" y="150" font-size="44" fill="#1f2937">12</text></svg>')}`;
const AGENT_CHAT = {
  id: 'c2', title: 'ログイン後の件数を確かめて', createdAt: AT, updatedAt: AT, accountId: 'admin', phase: 'idle', via: 'cli', lastEnd: 'done',
  messages: [
    { id: 'a1', at: AT, role: 'user', via: 'cli', text: 'ログイン後のダッシュボードに今月の案件の件数が出るか確かめて' },
    { id: 'a2', at: AT, role: 'ai', card: { kind: 'tool', text: '画面を読みました: ダッシュボード', ok: true } },
    { id: 'a3', at: AT, role: 'ai', card: { kind: 'question', text: '件数を増やすために案件を 1 件作ってもよいですか', choices: ['はい', 'いいえ'], answered: 'はい' } },
    { id: 'a4', at: AT, role: 'user', text: 'はい' },
    { id: 'a6', at: AT, role: 'ai', card: { kind: 'check', runId: 'r-check', caseId: 'agent-check-0123456789ab', root: '/demo', startedAt: AT, finishedAt: AT, items: [
      { title: 'ダッシュボードに今月の案件の件数が出る', expected: '「今月の案件」に 12 と出る', result: 'passed', observed: '「今月の案件 12」と出た', url: 'https://example.test/dashboard', shot: 'steps/1.jpg', at: AT },
      { title: '案件を 1 件作ると件数が増える', expected: '12 が 13 になる', result: 'failed', observed: '作った後も 12 のままだった', url: 'https://example.test/dashboard', noShot: '写真を撮れませんでした', at: AT },
      { title: '閲覧だけの人には作るボタンが出ない', expected: '「新しい案件」が無い', result: 'unverified', observed: '閲覧だけのアカウントが無い', noShot: '画面を見ていません', at: AT },
    ] } },
    { id: 'a5', at: AT, role: 'ai', text: '件数は出ていますが、案件を 1 件作っても「今月の案件」が 12 のままでした（/dashboard）。' },
  ],
};
/** 参照（ソース）を読んで答えた会話。読んだ行は押すと中身が開く */
const REF_SRC = [
  "export function validate(form) {",
  "  const errors = {};",
  "  if (!form.name.trim()) errors.name = 'お名前を入れてください';",
  "  if (!form.agree) errors.agree = '確認にチェックを入れてください';",
  "  return errors;",
  "}",
  "",
  "form.addEventListener('submit', (e) => {",
  "  e.preventDefault(); // 外へは送らない（デモ）",
  "  const errors = validate(read(form));",
  "  show(errors);",
  "});",
].join('\n');
const REF_CHAT = {
  id: 'c3', title: 'フォームが動くか', createdAt: AT, updatedAt: AT, accountId: 'admin', phase: 'idle', lastEnd: 'done',
  messages: [
    { id: 'r1', at: AT, role: 'user', text: 'このフォーム、空のまま送ったらどうなる？' },
    { id: 'r2', at: AT, role: 'ai', card: { kind: 'tool', text: '参照から「submit」を探しました', ok: true, excerpt: { kind: 'search', text: 'repo:apps/site/src/assets/site.js:128: form.addEventListener(\'submit\', (e) => {\nrepo:apps/site/src/pages.mjs:40: <button type="submit">確定</button>' } } },
    { id: 'r3', at: AT, role: 'ai', card: { kind: 'tool', text: '参照を読みました: repo/apps/site/src/assets/site.js', ok: true, excerpt: { kind: 'file', path: 'repo/apps/site/src/assets/site.js', from: 120, total: 412, text: REF_SRC } } },
    { id: 'r4', at: AT, role: 'ai', text: '空のまま送ると、お名前と確認のチェックの 2 か所に注意が出て、先へは進みません。外へは送られないデモです。\n根拠: apps/site/src/assets/site.js 120〜131 行目' },
  ],
};
const GIT = {
  prefix: '', branch: 'echo/login-test-a1b2c3', head: 'abc1234', upstream: 'origin/echo/login-test-a1b2c3', ahead: 1, behind: 0, defaultBranch: 'main', remote: 'origin',
  staged: [], unstaged: [{ path: 'tests/login.yaml', status: 'M' }, { path: 'tests/create-item.yaml', status: 'A' }], conflicts: [],
};

/** 場面の os で選ぶ UA（renderer は UA で OS を見分ける。撮る PC の OS によらず、その OS の帯を撮る） */
export const UA = {
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
};
/** 会話の AI の作業で動いているもの（タイトルバーの「AI 作業中」） */
const TITLEBAR_JOB = {
  id: 'job-1', seq: 1, chatId: 'chat-1', chatTitle: 'ログインのテスト', item: { no: '', title: 'ログインできる', request: 'ログインできることを確かめる' }, accountId: 'admin', token: 'a1b2',
  exclusive: false, status: 'designing', stage: 'AI が操作を組み立てています', log: [], attempts: 0, steps: [], finallySteps: [], consultations: [],
  createdAt: '2026-11-04T08:15:00.000Z', updatedAt: '2026-11-04T08:15:00.000Z',
};

/** 共有のブランチとの差（#989）。遅れていて早送りできる */
const BEHIND = {
  target: 'origin/main', against: 'upstream', branch: 'main', head: 'a'.repeat(40), targetHead: 'b'.repeat(40), behind: 1727, ahead: 0,
  tests: { added: Array.from({ length: 93 }, (_, i) => `tests/t${i}.yaml`), changed: ['tests/login.yaml'], removed: [] },
  projectYamlChanged: true, files: 2310, fetchedAt: AT, fetchFailure: null, canFastForward: true, block: null, blockMessage: null, overlaps: [], fetching: false, paused: false,
};
const BEHIND_OVERLAP = { ...BEHIND, canFastForward: false, block: 'overlap', blockMessage: '手元の変更と重なります', overlaps: ['echo-test/project.yaml', 'echo-test/model/screens/login.yaml'] };
const FETCH_FAILED = { ...BEHIND, behind: 0, tests: { added: [], changed: [], removed: [] }, projectYamlChanged: false, files: 0, fetchedAt: null, fetchFailure: { kind: 'network', message: 'つながらず取得できませんでした' } };
/** 更新の知らせが届いても Issue の位置が変わらず、更新のボタンが検索より左にある（隣に出すと押し間違える #1733）。押して中身まで開く */
const updateArrives = async (page) => {
  const issue = page.getByTestId('issue-open');
  const before = await issue.boundingBox();
  await page.evaluate(() => window.__emit('onUpdateStatus', {
    state: 'available', currentVersion: '0.2.5', mode: 'source', autoCheck: true, version: 'abc1234', behind: 2, changes: ['一覧の並びを直す', '検索を速くする'],
  }));
  const pill = page.locator('.upd-pill');
  await pill.waitFor();
  const after = await issue.boundingBox();
  const at = await pill.boundingBox();
  const find = await page.locator('.find-btn').boundingBox();
  if (Math.abs(after.x - before.x) > 1) throw new Error(`Issue must not move when an update arrives: ${before.x} -> ${after.x}`);
  if (at.x + at.width > find.x) throw new Error(`The update button must stay left of the search: ${JSON.stringify({ at, find })}`);
  await pill.click();
  const card = await page.locator('.upd').boundingBox();
  if (card.x < 0 || card.x + card.width > page.viewportSize().width) throw new Error(`The update card must fit in the window: ${JSON.stringify(card)}`);
};
/** Issue を書く画面（リモートの無いテスト先。出す先を選ぶ #1769） */
const ISSUE_PAGE = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="#eef1f6"/><rect x="60" y="60" width="300" height="40" rx="6" fill="#356be8"/></svg>').toString('base64');
const ISSUE_NO_REPO = {
  issueCapture: { window: null, width: 800, height: 500, pages: [{ shot: ISSUE_PAGE, rect: { x: 0, y: 0, width: 800, height: 500 }, url: 'https://example.com/' }], skipped: false, steps: [], console: [], requests: [], repo: null, canChooseRepo: true },
  connectionsStatus: [],
  listRepos: { service: 'github', connected: true, repos: [{ service: 'github', host: 'github.com', fullName: 'demo/shop', cloneUrl: 'https://github.com/demo/shop.git', private: true, updatedAt: '2026-11-04T08:15:00.000Z' }] },
  setIssueRepo: 'https://github.com/demo/shop',
};
const openIssueScreen = async (page) => {
  await page.getByTestId('issue-open').click();
  await page.locator('.is-input').first().fill('保存できない');
};
const openIssueRepos = async (page) => {
  await openIssueScreen(page);
  await page.getByTestId('issue-choose-repo').click();
  await page.getByText('demo/shop', { exact: true }).waitFor();
};
const chooseIssueRepo = async (page) => {
  await openIssueRepos(page);
  await page.getByText('demo/shop', { exact: true }).click();
  await page.locator('.is-repo').filter({ hasText: 'demo/shop' }).waitFor();
  if (await page.locator('.is-input').first().inputValue() !== '保存できない') throw new Error('The draft must survive choosing a repository');
  if (await page.locator('.is-send').isDisabled()) throw new Error('Sending must be enabled once a repository is chosen');
};
const openCatchUp = (page) => page.locator('.cu-pill').click();

/** テスト先の favicon（stg と dev で同じ画像のときの見本 #1470） */
const FAVICON = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="7" fill="#356be8"/><path d="m16 5 10 11-10 11L6 16Z" fill="white"/></svg>').toString('base64');
/** テスト先を開いているときの中身（テスト 4 本・実行 2 回・遷移図 10 画面・会話 1 つ・git あり） */
/** 有料のメール: サインイン済み・ワークスペース 1 つ・使える */
const MAIL_OK = { mailWorkspaces: { ok: true, items: [{ id: 'org_qa', name: 'QA チーム', role: 'admin' }] }, mailCheck: { ok: true } };
const TARGET = {
  ...HOME,
  getSettings: { project: PROJECT, runConcurrency: 3, trackers: 'block' },
  sessionTree: [{ path: PROJECT.path, name: PROJECT.name, current: true }, { path: '/tmp/echo-demo/other', name: 'もう一つのサービス', current: false }],
  getSession: ACCOUNTS,
  getConfig: { name: PROJECT.name, baseUrl: PROJECT.baseUrl, localBaseUrl: null, devices: ['pc', 'iPhone 15'], browser: 'chromium', browsers: ['chromium'], viewport: { width: 1280, height: 800 }, stepTimeoutMs: 15000, timeoutMs: 15000, accounts: [{ id: 'admin', label: '管理者' }, { id: 'member', label: 'メンバー' }], trackers: null },
  testsList: TESTS,
  listRuns: RUNS,
  runStats: RUN_STATS,
  authenticators: [
    { id: 'a'.repeat(24), origin: 'https://app.example.com', user: 'admin@example.com', label: 'Example:admin@example.com', addedAt: AT },
    { id: 'b'.repeat(24), origin: 'https://app.example.com', user: 'member@example.com', label: 'Example:member@example.com', addedAt: AT },
  ],
  browserState: BROWSER, browserOpen: BROWSER, browserTab: BROWSER, browserVisible: true,
  browserHistory: [], browserAudit: null, browserStorage: null, browserTimings: null, netRules: [], netSpeed: null,
  chatList: [{ id: CHAT.id, title: CHAT.title, createdAt: AT, updatedAt: AT, phase: 'idle', messageCount: CHAT.messages.length, asking: false }],
  chatOpen: CHAT, chatGet: CHAT,
  gitStatus: GIT, gitFetch: GIT,
  filesList: { files: [{ rel: 'invoice.pdf', size: 12000, uses: ['invite'] }], received: [], missing: [] },
  secretsStatus: { keyring: true, secrets: [{ name: 'admin-password', source: 'keyring', origins: [], wants: [], uses: [] }] },
  inboxesList: [], notesList: [],
  getNotifications: { awaiting: true, finished: true, sound: true },
  getStorage: { quotaMB: 2000, usedMB: 120, runs: 2 },
  getIdentity: { name: '', hostLabel: '' },
  authStatus: { configured: true, user: null },
  originConfirmed: true, connectionsStatus: [], listRefs: [], updateStatus: null,
  aiConnections: [], getTelemetry: { optedIn: false, enabled: false }, commonLogins: [], netList: [],
  // 設定「自動で確かめる」（PR / MR の取り込みだけ入）
  changeAuto: { auto: true, merge: true, commit: false },
  gitTrack: { away: false, today: 0, targets: [] },
  // 左の欄の「変更」（#758）: AI が確認中の行と、まだ流していない行
  changeList: { auto: true, changes: [
    { id: '1b4f2c7e-0000-4000-8000-000000000001', at: AT, url: 'echo-change:' + 'a'.repeat(40), head: 'a'.repeat(40), label: 'aaaaaaa', title: '設定の保存で確認を出す', branch: 'feat/confirm-save', root: PROJECT.path, baseUrl: PROJECT.baseUrl, trigger: 'hook', run: '1b4f2c7e-0000-4000-8000-000000000011', state: 'running', message: 'AI が確認中: 設定', summary: { ai: 1, human: 0, judgement: 1, tests: 2, testsPassed: 0 }, current: true },
    { id: '1b4f2c7e-0000-4000-8000-000000000002', at: AT, url: 'echo-change:' + 'b'.repeat(40), head: 'b'.repeat(40), label: 'bbbbbbb', title: '一覧の並びを更新日時にする', branch: 'feat/order', root: '/tmp/echo-demo/other', baseUrl: PROJECT.baseUrl, trigger: 'watch', state: 'idle', message: 'まだ確かめていません', current: false },
  ] },
};
const ECHO_MAIL = { ...TARGET, ...MAIL_OK, echoMailInbox: { ok: true, inbox: { address: 'k7q2m9x4+any@mail.example.test', code: 'k7q2m9x4', domain: 'mail.example.test', retentionDays: 3, usage: { messages: 12, dropped: 0 } } }, inboxesList: [{ id: 'qa-echo', kind: 'echo-mail', workspace: 'org_qa', connection: { status: 'none', origins: [] } }] };
/** この PC に取り込んだ VPN の接続（鍵を含まない要約。#1141） */
const VPNS = [
  { name: 'customer-vpn', kind: 'wireguard', endpoints: ['vpn.example.test:51820'], allowedIPs: ['10.20.0.0/16'], dns: ['10.20.0.1'] },
  { name: 'bastion', kind: 'command', program: 'zsh → gcloud', direct: ['identitytoolkit.googleapis.com', 'securetoken.googleapis.com'] },
  { name: 'old-vpn', error: '接続「old-vpn」の中身を開けません（この PC の echo の鍵が変わった可能性があります）。設定ファイルを取り込み直してください' },
];
const listRow = (n, extra) => ({ id: `1b4f2c7e-0000-4000-8000-00000000010${n}`, at: new Date(Date.now() - (n + 1) * 86400_000 - n * 3600_000).toISOString(), url: 'echo-change:' + String(n).repeat(40), head: String(n).repeat(40), label: String(n).repeat(7), branch: '', root: PROJECT.path, baseUrl: PROJECT.baseUrl, trigger: 'ui', state: 'idle', message: 'まだ確かめていません', current: true, ...extra });
/** 「変更」の一覧の場面: 中断・人の対応待ち・確認済み・未確認、マージコミットの題（本文を読む前の古い行も） */
const CHANGE_LIST_TARGET = { ...TARGET, changeList: { auto: false, old: 23, changes: [
  listRow(1, { title: '本番リリースの手順を直す (#95)', run: '1b4f2c7e-0000-4000-8000-000000000111', state: 'stopped', message: '自動確認が中断されました。続きから再開できます · AI が画面と変更内容を確認中', summary: { ai: 3, human: 9, judgement: 83, tests: 0, testsPassed: 0 } }),
  listRow(2, { url: 'https://github.com/example/app/pull/73', label: '#73', title: '募集の日程に日付以外も入れられるように・一覧に担当を出す', run: '1b4f2c7e-0000-4000-8000-000000000112', state: 'waiting', message: '人の対応が必要な項目があります', summary: { ai: 2, human: 5, judgement: 6, tests: 4, testsPassed: 3 } }),
  listRow(3, { title: '通知設定の保存を変える (#63)', run: '1b4f2c7e-0000-4000-8000-000000000113', state: 'done', message: '確認が終わりました', summary: { ai: 4, human: 0, judgement: 1, tests: 6, testsPassed: 6 } }),
  listRow(4, { title: '一覧の並び順を覚える', branch: 'feat/order', state: 'queued', message: 'ほかの AI の操作かテストが終わったら、自動で始めます' }),
  listRow(5, { title: '手元でまだ push していないコミット', branch: 'feat/local' }),
  listRow(6, { title: '空の記録で承認を止める (#10)', branch: 'fix/approval-block', root: '/tmp/echo-demo/other', current: false }),
  listRow(7, { title: '月別カードの金額をそろえる (#61)', run: '1b4f2c7e-0000-4000-8000-000000000117', state: 'done', message: '確認が終わりました', batch: ['#61', '#60', '#59'], summary: { ai: 5, human: 0, judgement: 0, tests: 3, testsPassed: 3 } }),
] },
  // 新しい版に置き換わった変更（一覧の下の「前の版」に畳む。#1701）
  changeOld: { total: 23, changes: [
    listRow(8, { title: '通知設定の保存を変える', branch: 'feat/notify-save', superseded: { head: 'c'.repeat(40), at: AT }, state: 'skipped', message: '新しい版 ccccccc に替わったので、確認していません' }),
    listRow(9, { title: '通知設定の保存の途中', branch: 'feat/notify-save', superseded: { head: 'c'.repeat(40), at: AT }, run: '1b4f2c7e-0000-4000-8000-000000000119', state: 'waiting', message: '人の対応が必要な項目があります', summary: { ai: 2, human: 1, judgement: 0, tests: 2, testsPassed: 2 } }),
  ] },
  // GitHub の最近の PR（開いているもの・マージされたもの）。#73 は行が既にあるので 1 行にまとまる
  changeRemote: { items: [
    { url: 'https://github.com/example/app/pull/101', number: 101, title: '月別カードの金額を W/P だけで足す', state: 'merged', draft: false, source: 'fix/monthly-card', target: 'staging', updatedAt: new Date(Date.now() - 2 * 3600_000).toISOString(), mergedAt: new Date(Date.now() - 2 * 3600_000).toISOString(), author: 'dev-a' },
    { url: 'https://github.com/example/app/pull/100', number: 100, title: 'マイページと線引き依頼を本番に出す', state: 'open', draft: false, source: 'fix/release', target: 'main', updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString(), author: 'dev-b' },
    { url: 'https://github.com/example/app/pull/98', number: 98, title: '承認申請・承認・差し戻しの流れを確かめるテストを足す', state: 'open', draft: true, source: 'feat/approval-tests', target: 'staging', updatedAt: new Date(Date.now() - 12 * 3600_000).toISOString(), author: 'dev-a' },
    { url: 'https://github.com/example/app/pull/73', number: 73, title: '募集の日程に日付以外も入れられるように・一覧に担当を出す', state: 'merged', draft: false, source: 'feat/schedule', target: 'staging', updatedAt: new Date(Date.now() - 3 * 86400_000).toISOString(), mergedAt: new Date(Date.now() - 3 * 86400_000).toISOString(), author: 'dev-c' },
  ] } };
/** 左の欄の数字で知らせているもの（承認待ち・確認が終わった変更）が一覧の上に出る場面（#1795） */
const approval = (id, env, counts, extra = {}) => ({ id, planJob: id + 1, planUrl: '', jobUrl: '', pipelineUrl: '', env, pipelineId: 9, commit: 'e'.repeat(40), createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(), total: 1, counts: { create: 0, update: 0, delete: 0, replace: 0, ...counts }, persistent: 0, outputs: [], hasChanges: true, changes: [], truncated: false, approveJob: 'apply:approved', needsAllowDestroy: false, ref: 'develop', older: 0, ...extra });
const CHANGE_NOTICE_TARGET = { ...CHANGE_LIST_TARGET,
  approvalList: { supported: true, items: [approval(41, 'dev', { update: 1 }), approval(51, 'stg', { delete: 1, update: 2 }, { older: 2 })], launched: [] },
  changeList: { ...CHANGE_LIST_TARGET.changeList, changes: CHANGE_LIST_TARGET.changeList.changes.map((c, i) => i === 3 || i === 4 ? c : { ...c, unread: true }).concat(listRow(0, { title: '招待メールの文面を直す', state: 'failed', message: 'AI の接続がありません', unread: true })) } };
/** Electron のアプリのテスト先（本文はブラウザの代わりにアプリ） */
const APP_TARGET = {
  ...TARGET,
  getSettings: { ...TARGET.getSettings, project: { ...PROJECT, baseUrl: '', appTarget: true, electronApp: true } },
  appWindowState: { status: 'closed', canPrepare: false },
};
const AUTH = {
  ...TARGET,
  carrySites: ['google.com', 'github.com', 'gitlab.com', 'vercel.com'],
  commonLogins: [{ origin: 'https://mail.example.test', saved: true, auto: true, user: true, totp: true, savedAt: AT, passkeys: [{ id: 'k2', rpId: 'example.test', userName: 'me@example.test' }] }, { origin: 'https://docs.example.org', saved: false, auto: false, user: false, totp: false, passkeys: [{ id: 'k3', rpId: 'docs.example.org', userName: 'me' }] }],
  authenticatorCodes: [
    ...TARGET.authenticators.map((a, i) => ({ ...a, code: i === 0 ? '482913' : '105377', left: 17, period: 30, wait: 0, fresh: 0 })),
    { id: 'c'.repeat(24), origin: 'https://other.example.test', user: 'other@example.test', addedAt: AT, code: '706821', left: 42, period: 60, wait: 0, fresh: 0 },
  ],
  authHere: {
    origin: 'https://app.example.com',
    keys: [
      { id: 'a'.repeat(24), name: 'admin@example.com', code: '482913', left: 17, period: 30, wait: 0, fresh: 0, chosen: true },
      { id: 'b'.repeat(24), name: 'member@example.com', code: '105377', left: 17, period: 30, wait: 0, fresh: 0, chosen: false },
    ],
  },
};
// 1 つ目の鍵は先の区切りのコードをもう入れたので、「次のコード」は区切りまで・「コードを入れる」はその次の区切りまで待つ。2 つ目はすぐ入る
const AUTH_WAIT = { ...AUTH, authenticatorCodes: AUTH.authenticatorCodes.map((k, i) => (i === 0 ? { ...k, wait: 47, fresh: 17 } : k)) };

/** 変更を開く画面: 終わった AI の確認（画面 2 つ・画面の無い変更 1 つ・テスト 3 本） */
const shot = (cols, mark) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#fff"/><rect x="24" y="24" width="220" height="22" rx="4" fill="#1d2330"/>${Array.from({ length: 6 }, (_, r) => Array.from({ length: cols }, (_, c) => `<rect x="${24 + c * 150}" y="${80 + r * 50}" width="130" height="18" rx="3" fill="${r === 0 ? '#c9cdd6' : '#e3e6ec'}"/>`).join('')).join('')}${mark ? '<rect x="472" y="70" width="150" height="310" fill="none" stroke="#3056d3" stroke-width="4" rx="6"/>' : ''}</svg>`);
const ev = (id, side, cols, mark, at) => ({ id, side, at, url: 'http://localhost:3000/members', sha: '', versionSource: 'unknown', image: shot(cols, mark), width: 640, height: 480, conditions: '', history: [] });
const CHANGE_RUN = {
  id: '1b4f2c7e-0000-4000-8000-000000000011', at: AT, unmapped: [],
  pr: { url: 'echo-change:' + 'a'.repeat(40), repo: '', number: 0, title: '通知設定の保存を変える', head: 'a'.repeat(40), base: 'c'.repeat(40), ancestor: 'c'.repeat(40), change: { branch: 'feat/notify-save' }, files: Array.from({ length: 5 }, (_, i) => ({ path: `src/f${i}.ts`, status: 'modified' })) },
  settings: { after: 'http://localhost:3000', afterSha: '', role: 'admin', data: '', screens: [] },
  targets: [
    { id: 'bulk', name: 'メンバー管理 › 一括編集', path: '/members/bulk', sources: [], steps: '', expected: '', reason: 'メンバーの一括編集に「通知」の列が増え、まとめて通知を切り替えられる', reasons: [], evidence: [ev('e2', 'after', 4, true, AT)], results: [{ at: AT, state: 'different', actual: '「通知」を変えて保存すると、ロールの変更が戻る', evidence: [], method: 'ai', observed: 'different', versionSource: 'unknown' }] },
    { id: 'settings', name: '設定 › 通知', path: '/settings/notify', sources: [], steps: '', expected: '', reason: '通知設定の保存が「上書き」から「変えた所だけ送る」になった', reasons: [], evidence: [ev('e3', 'after', 2, false, AT)], results: [{ at: AT, state: 'expected', actual: '保存できた', evidence: [], method: 'ai', observed: 'expected', versionSource: 'unknown' }], hypotheses: [{ id: 'h1', title: '保存した後に何も出ない。「保存しました」を出すと分かる', impact: 'high', file: '', quote: '', check: '', expected: '' }] },
  ],
  automation: { status: 'done', message: '確認が終わりました', model: 'm', account: 'admin', skipped: [{ file: 'jobs/notify-mail.ts', reason: '通知メールを送る裏の仕事' }], tests: [{ id: 't1', title: 'ロールを変える', reason: '', state: 'passed' }, { id: 't2', title: '一括編集でロールを変える', reason: '', state: 'failed' }, { id: 't3', title: '通知を受け取る', reason: '', state: 'passed' }], log: [] },
};
const CHANGE_TARGET = { ...TARGET, reviewRead: CHANGE_RUN, changeList: { auto: true, changes: [
  { ...TARGET.changeList.changes[0], title: '通知設定の保存を変える', branch: 'feat/notify-save', state: 'done', message: '確認が終わりました', seen: ['settings'] },
  TARGET.changeList.changes[1],
] } };

const CHANGE_CODE_REVIEW = { sameHead: true, record: {
  version: 1, url: 'https://github.com/example/widget/pull/7', head: 'a'.repeat(40), at: AT, risk: 2, external: false, complete: true, merged: false, why: '',
  userFacingChanges: ['通知の設定を保存すると、変えた所だけが送られる', 'メンバーの一括編集で通知をまとめて切り替えられる'],
  mustFix: ['一括編集で通知を変えて保存すると、ロールの変更が元に戻る'], followUps: ['保存した後に「保存しました」を出す'], pendingOwner: [],
  findings: [{ reviewer: 'security', ai: 'codex', severity: 'high', file: 'src/members/bulk.ts', line: 42, summary: '一括の保存で、権限の無い人の行も送っている', why: '' }, { reviewer: 'ux', ai: 'codex', severity: 'medium', file: 'src/settings/notify.tsx', line: 18, summary: '保存中に押せるので二重に送れる', why: '' }],
  unstated: [{ reviewer: 'ux', text: '通知メールの既定が「すべて」から「重要だけ」に変わっている' }],
  reviewers: { called: ['security', 'ux'], skipped: ['billing'], failed: [] }, calls: [],
} };

/** 延長して通った実行履歴。成功でも延長したことと理由を残す。 */
const EXTENDED_TEST = { ...TESTS[0], id: 'analysis', title: '分析の完了を待つ', purpose: '時間のかかる分析が完了する', features: ['分析'], units: 1, devices: { options: ['pc', 'iPhone 15'], main: 'pc' } };
const EXTENDED_STEP = { action: 'expectVisible', text: '完了', describe: '分析が終わる', timeoutMs: 600000, extendWhileProgressing: true };
const EXTENDED_UNIT = {
  key: 'wait', title: '分析の完了を待つ', kind: 'check', account: 'admin', after: [], makes: {}, cleanup: [],
  steps: [{ step: EXTENDED_STEP, sourceNode: 'wait', sourceTitle: '分析の完了を待つ' }],
  check: { confirms: '分析' }, source: { test: 'analysis', node: 'wait' },
};
const EXTENDED_VIEW = {
  plan: { id: 'analysis', title: EXTENDED_TEST.title, units: [EXTENDED_UNIT], features: ['分析'] }, problems: [], accounts: { admin: '管理者' },
  last: { runId: RUN_1, result: {
    caseId: 'analysis', title: EXTENDED_TEST.title, status: 'passed', startedAt: AT, finishedAt: AT,
    units: [{ key: 'wait', title: EXTENDED_UNIT.title, kind: 'check', account: 'admin', status: 'passed' }],
    features: [{ feature: '分析', status: 'confirmed', checks: ['wait'] }],
    steps: [{ index: 0, action: EXTENDED_STEP.action, describe: EXTENDED_STEP.describe, status: 'passed', tStartMs: 0, tEndMs: 700000, sourceNode: 'wait', account: 'admin', extended: { ms: 1200000, reason: 'AI: processing continues' } }],
  } },
};

// expectAi（#961）: AI が見ることごとに判断し、前の実行と比べた結果
const AI_CHECK_STEP = { action: 'expectAi', role: 'article', describe: '分析の文面がいつもどおり出ている', timeoutMs: 600000, points: ['分析の文面が出ている', '質問に答える内容になっている'] };
const AI_CHECK_VIEW = {
  ...EXTENDED_VIEW,
  plan: { ...EXTENDED_VIEW.plan, units: [{ ...EXTENDED_UNIT, steps: [{ step: AI_CHECK_STEP, sourceNode: 'wait', sourceTitle: '分析の完了を待つ' }] }] },
  last: { runId: RUN_1, result: {
    ...EXTENDED_VIEW.last.result, status: 'failed',
    units: [{ key: 'wait', title: EXTENDED_UNIT.title, kind: 'check', account: 'admin', status: 'failed', error: 'AI が確かめて、満たしていない点がありました' }],
    features: [{ feature: '分析', status: 'failed', checks: ['wait'] }],
    steps: [{ index: 0, action: 'expectAi', describe: AI_CHECK_STEP.describe, status: 'failed', tStartMs: 0, tEndMs: 9000, sourceNode: 'wait', account: 'admin',
      observed: { key: 'k', text: 'I cannot help with that.', compared: ['r1', 'r2', 'r3'], by: 'claude-opus-5-5',
        points: [{ point: '分析の文面が出ている', ok: true, reason: '文面は出ている' }, { point: '質問に答える内容になっている', ok: false, reason: '断りの文だけで答えていない' }],
        unusual: 'いつもは日本語の数段落だが、英語の 1 文だけ' } }],
  } },
};

// タスクの節（#1002）: AI を利用者のように使った結果。できなかった回（詰まった所・感想・前より詰まった）
const TASK_TEST = { ...EXTENDED_TEST, id: 'invite-task', title: 'メンバーを招待する（AI が利用者として）', purpose: '目的だけを頼んで、やってみた結果と感想をもらう', features: ['招待'], tasks: { slower: true, notJudged: 1 } };
const TASK_UNIT = {
  key: 'try', title: 'タスク: 新しいメンバーを 1 人招待する', kind: 'task', account: 'admin', after: [], makes: {}, cleanup: [], steps: [],
  task: { goal: '新しいメンバーを 1 人招待する', persona: '初めて使う管理者', start: '/members', limits: { minutes: 10, actions: 60, tokens: 200000 } }, source: { test: 'invite-task', node: 'try' },
};
const TASK_VIEW = {
  plan: { id: 'invite-task', title: TASK_TEST.title, units: [TASK_UNIT], features: ['招待'] }, problems: [], accounts: { admin: '管理者' },
  last: { runId: RUN_1, result: {
    caseId: 'invite-task', title: TASK_TEST.title, status: 'failed', startedAt: AT, finishedAt: AT,
    units: [{ key: 'try', title: TASK_UNIT.title, kind: 'task', account: 'admin', status: 'failed', task: {
      result: 'not-done', reason: 'limit-actions', note: '60 手使っても招待の送信まで進めませんでした', actions: 60, looks: 24, ms: 312000,
      ai: { calls: 41, input: 180000, output: 9000, model: 'claude-opus-5-5' }, path: ['ホーム', '設定', 'メンバー', '招待'],
      stuck: [{ hand: 12, screen: '設定', kind: 'not-found', note: '招待のボタンが設定の中に見つからない' }, { hand: 31, screen: '招待', kind: 'input-rejected', note: 'メールアドレスを入れても「送信」が押せないまま' }],
      impression: '招待の入口が分かりにくく、設定の中を何度も探しました。やっと見つけた画面も、入力しても送信できず、何が足りないのか分かりませんでした。',
      verdict: { ok: false, reason: '招待の送信が確認できない' },
      compared: { runs: [{ runId: 'r1', at: AT }, { runId: 'r2', at: AT }], median: { actions: 22, ms: 120000 }, slower: true, newStuck: ['招待'], past: { done: 4, total: 5 }, range: [18, 27] },
    } }],
    steps: [0, 1, 2].map((i) => ({ index: i, action: ['click', 'click', 'fill'][i], describe: ['設定を開く', 'メンバーを開く', 'メールアドレスを入れる'][i], status: i === 2 ? 'failed' : 'passed', tStartMs: i * 1000, tEndMs: i * 1000 + 800, sourceNode: 'try', account: 'admin', by: 'ai', ...(i === 2 ? { error: '入力しても送信が押せない' } : {}) })),
  } },
};

/** 右のタブを押す（data-tab は言語に依らない） */
// 道具の窓は入口から出す（#1436 で右のタブの列を廃止。認証・データ・通信はブラウザの下の列、note・テストの材料・git は左のテスト先の見出し）
const tab = (id) => async (page) => page.locator(`[data-tool="${id}"]`).first().click();
/** 左の欄の nav（ブラウザ・変更・テスト）を押す */
const nav = (id) => async (page) => page.locator(`[data-nav="${id}"]`).first().click();
const seq = (...fns) => async (page) => {
  for (const fn of fns) {
    await fn(page);
    await page.waitForTimeout(300);
  }
};

/**
 * 場面。echo は window.echo の口ごとの返り値、run は撮る前の操作（page を受け取る）、width は窓の幅（既定 1280）、
 * side は道具の窓とペットの会話の窓の幅（localStorage の echo.toolWindow / echo.petSize。部品を足したら 300 と 420 で崩れないか見る）
 */
// 左の欄の上段「変更の流れ」: リリース候補を選んであり、PR 確認の保存から状態が付いた変更が並ぶ。テストの集計はまだ無い（rows: null）
const RANGE_ID = '11111111-1111-4111-8111-111111111111';
const SHA = (c) => c.repeat(40);
const FLOW_CHANGE = (id, at, subject, pr, state, screens, targets, extra = {}) => ({ id: SHA(id), at, subject, ...(pr ? { pr: { provider: 'github', number: pr } } : {}), cancelled: false, screens, unmapped: 0, unmappedFiles: 0, state, targets, tests: { total: 0, failed: 0, blocked: 0, pending: 0 }, rows: null, ...extra });
const FLOW = {
  candidates: [
    { id: RANGE_ID, at: AT, from: 'v2.41', to: 'main', changes: 5, superseded: false },
    { id: '22222222-2222-4222-8222-222222222222', at: '2026-10-25T01:00:00.000Z', from: 'v2.40', to: 'v2.41', changes: 9, superseded: false },
  ],
  selected: {
    id: RANGE_ID, at: AT, from: { input: 'v2.41', sha: SHA('a') }, to: { input: 'main', sha: SHA('b') },
    changes: [
      FLOW_CHANGE('1', '2026-11-04T07:50:00.000Z', '通知設定の保存処理を変更', 1288, 'checking', ['s1', 's2', 's3'], { total: 5, confirmed: 2, attention: 0, blocked: 0 }, { review: { id: 'r1', at: AT, by: 'ai' } }),
    FLOW_CHANGE('2', '2026-11-04T05:10:00.000Z', 'メンバー管理: 一括ロール編集', 1285, 'attention', ['s4', 's5'], { total: 5, confirmed: 4, attention: 1, blocked: 0 }, { review: { id: 'r2', at: AT, by: 'mixed' } }),
      FLOW_CHANGE('3', '2026-11-04T02:00:00.000Z', 'フィルターの日付条件', undefined, 'unverified', [], { total: 0, confirmed: 0, attention: 0, blocked: 0 }),
      FLOW_CHANGE('4', '2026-11-03T10:00:00.000Z', '管理者の組織追加', 1281, 'blocked', ['s6'], { total: 1, confirmed: 0, attention: 0, blocked: 1 }, { unmapped: 1, review: { id: 'r4', at: AT, by: 'ai' } }),
      FLOW_CHANGE('5', '2026-11-01T09:00:00.000Z', 'ファイル読み込みのエラー表示', 1279, 'done', ['s7'], { total: 2, confirmed: 2, attention: 0, blocked: 0 }, { review: { id: 'r5', at: AT, by: 'human' } }),
      FLOW_CHANGE('6', '2026-10-31T09:00:00.000Z', 'メール送信の文面', 1277, 'partial', ['s1'], { total: 1, confirmed: 1, attention: 0, blocked: 0 }, { unmappedFiles: 2, review: { id: 'r6', at: AT, by: 'ai' } }),
    ],
    rows: null,
    changedScreens: [{ id: 's1', name: '通知設定' }, { id: 's2', name: 'ダッシュボード' }, { id: 's3', name: '設定' }, { id: 's4', name: 'メンバー管理' }, { id: 's5', name: '一括編集' }, { id: 's6', name: '組織追加' }, { id: 's7', name: 'ファイル読み込み' }],
    screensWithoutRows: [{ id: 's1', name: '通知設定' }, { id: 's2', name: 'ダッシュボード' }, { id: 's3', name: '設定' }, { id: 's4', name: 'メンバー管理' }, { id: 's5', name: '一括編集' }, { id: 's6', name: '組織追加' }, { id: 's7', name: 'ファイル読み込み' }],
  },
};
const FLOW_TARGET = { ...TARGET, reviewFlow: FLOW };
/** 左の項目「変更」を開き、先頭の変更を押す */
const openFirstChange = async (page) => { await page.locator('[data-nav="change"]').first().click(); await page.locator('.chs-rowtitle').first().click(); };
const flowPick = (sel) => async (page) => { await page.locator('[data-nav="change"]').first().click(); await page.locator(sel).click(); };

/** 受信口の接続（#842）: 有料の行で「接続する」を押した所と、接続済みの行 */
const INBOX_CONNECT = { echo: { ...TARGET, ...MAIL_OK, inboxesList: [
    { id: 'gmail-qa', kind: 'gmail', user: 'qa@example.test', oauth: 'google', workspace: 'org_qa', label: 'INBOX', connection: { status: 'none', origins: [] } },
    { id: 'ms-qa', kind: 'imap', host: 'outlook.office365.com', port: 993, tls: 'tls', user: 'qa@example.onmicrosoft.com', oauth: 'microsoft', workspace: 'org_qa', connection: { status: 'connected', origins: ['https://example.com'] } },
  ] }, run: async (page) => {
    await tab('files')(page);
    await page.locator('li.file').filter({ hasText: 'gmail-qa' }).getByRole('button', { name: /^(接続する|Connect)$/ }).click();
    const origin = await page.locator('.inbox-connect input').inputValue();
    if (origin !== 'https://example.com') throw new Error(`The allowed site must start from the target origin, got ${origin}`);
    // 手元の上書きが無いので、他人が書ける project.yaml の値だと分かる札が出る
    await page.locator('.inbox-connect').getByText(/^(project.yaml のテスト先|Target from project.yaml)$/).waitFor();
    await page.locator('li.file').filter({ hasText: 'ms-qa' }).getByText(/^(接続済み|Connected)$/).waitFor();
  } };
/** 名札（files/*.dvc）だけで本体が置き場にあるファイルが、テストで使うファイルの一覧に並ぶ */
const FILES_TAGGED = {
  ...TARGET,
  filesList: {
    files: [{ rel: 'invoice.pdf', bytes: 12000, mtime: AT, uses: [{ kind: 'test', id: 'invite', title: '招待する' }] }],
    received: [],
    missing: [],
    notPulled: [{ rel: 'videos/onboarding-demo-recording-1080p.mp4', bytes: 734_003_200, uses: [{ kind: 'test', id: 'upload-video', title: '動画を上げる' }] }],
  },
};
/** 設定の「GitHub・GitLab」と「Notion・Google Drive」（main の connections:status の形） */
const SERVICES = [
  { service: 'github', connected: false, via: null, hint: '', github: { available: true, signedIn: false } },
  { service: 'gitlab', connected: true, via: 'keychain', hint: '' },
  { service: 'notion', connected: false, via: null, hint: '' },
  { service: 'gdrive', connected: true, via: 'keychain', hint: '', google: { available: true, signedIn: true, email: 'demo@example.test', serviceAccount: false } },
];

export const SCENES = [
  { name: 'onboarding-terms', echo: { connectionsStatus: SERVICES, getOnboarding: { step: 'terms', pending: ['terms', 'telemetry'], termsVersion: '1', privacyVersion: '1', privacyUpdated: false } } },
  { name: 'onboarding-telemetry', echo: { getOnboarding: { step: 'telemetry', pending: ['telemetry'], termsVersion: '1', privacyVersion: '1', privacyUpdated: false } } },
  { name: 'home', echo: HOME },
  ...[300, 420].map((side) => ({ name: `side-${side}-files-tagged`, side, echo: FILES_TAGGED, run: async (page) => {
    await tab('files')(page);
    await page.locator('li.file').filter({ hasText: 'onboarding-demo' }).getByText(/^(未取得|Not fetched)$/i).waitFor();
  } })),
  // 保存したログイン: パスワード（と認証アプリ）・パスキーをサイトごとに 1 行。パスキーだけのサイトも
  // 右の「認証」: このページの鍵と今のコード・アカウント・認証アプリの鍵・保存したログイン
  ...[undefined, 300, 420].map((side) => ({ name: side ? `side-${side}-auth` : 'side-auth', side, echo: AUTH, run: async (page) => {
    await tab('auth')(page);
    await page.locator('.auth-key').first().waitFor();
    if (!process.argv.includes('--renderer')) await page.locator('.common-login').first().waitFor();
  } })),
  ...[300, 420].map((side) => ({ name: `side-${side}-auth-wait`, side, echo: AUTH_WAIT, run: async (page) => {
    await tab('auth')(page);
    if (process.argv.includes('--renderer')) return;
    await page.evaluate(() => {
      const original = window.echo;
      let cancel;
      window.authCalls = [];
      window.echo = new Proxy(original, { get: (target, name) => {
        if (name === 'authType') return (id, next) => {
          window.authCalls.push({ id, next });
          if (id !== 'a'.repeat(24)) return Promise.resolve();
          return new Promise((resolve, reject) => { cancel = () => reject(new Error('Stopped')); });
        };
        if (name === 'authCancelType') return async () => cancel?.();
        return target[name];
      } });
    });
    const fresh = /^(次のコードを入れる|Enter next code)$/;
    // 待たずに入る鍵: 待ちの表示を出さない
    const other = page.locator('.auth-key').nth(1);
    await other.getByRole('button', { name: fresh }).click();
    await other.getByRole('button', { name: fresh }).and(page.locator(':enabled')).waitFor();
    if (await page.locator('.authenticators').getByRole('status').count()) throw new Error('A new code that can be entered now must not show a wait');
    await page.evaluate(() => { window.authCalls = []; });
    const key = page.locator('.auth-key').first();
    const next = key.getByRole('button', { name: fresh });
    await next.click();
    await key.getByRole('status').waitFor();
    if (!await next.isDisabled()) throw new Error('Repeated code entry must be disabled while waiting');
    if (!await key.getByRole('button', { name: /^(コピー|Copy)$/ }).isDisabled()) throw new Error('Do not offer the old code while waiting');
    const calls = await page.evaluate(() => window.authCalls);
    if (calls.length !== 1 || calls[0].id !== 'a'.repeat(24) || calls[0].next !== true) throw new Error('Refresh must request the next code of the selected key');
    await key.getByRole('button', { name: /^(止める|Stop)$/ }).click();
    await key.getByRole('status').waitFor({ state: 'hidden' });
    // ふつうの「コードを入れる」の待ちも、その秒数で出して止められる
    await key.getByRole('button', { name: /^(コードを入れる|Enter code)$/ }).click();
    await key.getByRole('status').filter({ hasText: /4[67]/ }).waitFor();
    await key.getByRole('button', { name: /^(止める|Stop)$/ }).click();
    await key.getByRole('status').waitFor({ state: 'hidden' });
    await next.click();
    await key.getByRole('status').waitFor();
  } })),
  // 認証アプリの一覧（狭い幅で ID・サイト・消すが崩れない）と、＋ で出す手で入れる欄
  ...[300, 420].flatMap((side) => [false, true].map((open) => ({ name: `side-${side}-auth-keys${open ? '-add' : ''}`, side, echo: AUTH, run: async (page) => {
    await tab('auth')(page);
    const keys = page.locator('.authenticators');
    await keys.locator('.acc').first().waitFor();
    if (!process.argv.includes('--renderer')) {
      if (!await page.locator('.auth-panel > section').first().evaluate((el) => el.classList.contains('authenticators'))) throw new Error('Authenticators must be first');
      if (await keys.locator('.auth-code').count() !== 3) throw new Error('Show codes from every site');
      const other = keys.locator('.auth-key').filter({ hasText: 'other@example.test' });
      if ((await other.locator('.auth-code').innerText()).trim() !== '706 821') throw new Error('Show the other site code without opening it');
      if (await other.getByRole('button', { name: /^(コードを入れる|Enter code)$/ }).count()) throw new Error('Do not offer entry to a different site');
    }
    if (open) await keys.locator('.auth-add').click();
    await keys.evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      // 行が上に貼り付いているので、その分だけ戻して詳細の頭（目的・役柄）を見せる
      let box = el.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      if (box) box.scrollTop -= 200;
    });
  } }))),
  { name: 'side-300-auth-no-page', side: 300, echo: { ...AUTH, authHere: null }, run: async (page) => {
    await tab('auth')(page);
    if (process.argv.includes('--renderer')) return;
    await page.locator('.authenticators .auth-code').first().waitFor();
    if (await page.locator('.authenticators .auth-code').count() !== 3) throw new Error('Codes must not depend on an open page');
    if (await page.locator('.authenticators').getByRole('button', { name: /^(コードを入れる|Enter code)$/ }).count()) throw new Error('No entry without a target');
    await page.evaluate(() => {
      const codes = window.echo.authenticatorCodes;
      window.echo = new Proxy(window.echo, { get: (target, name) => name === 'authenticatorCodes' ? async () => (await codes()).map((a) => ({ ...a, code: '111222', expiresAt: Date.now() + 1200 })) : target[name] });
    });
    await page.getByText('111 222').first().waitFor();
    await page.evaluate(() => { window.echo = new Proxy(window.echo, { get: (target, name) => name === 'authenticatorCodes' ? () => new Promise(() => {}) : target[name] }); });
    await page.waitForFunction(() => [...document.querySelectorAll('.auth-code')].every((el) => el.textContent === '------'));
    if (!await page.locator('.authenticators').getByRole('button', { name: /^(コピー|Copy)$/ }).first().isDisabled()) throw new Error('Expired codes must not be copied');
  } },
  // VPN（#1141）: この PC に取り込んだ接続（読めないものも 1 つ）・取り込む欄。確かめた結果は押してから出す。狭い設定でも撮る。
  // 開いているテスト先が customer-vpn を使っている（#1502: 一覧の「使用中」と、ほかの行の「このテスト先で使う」）
  // 設定の「スマホ」: 何台でも並び、1 台ずつ入/切・外す（#1820）。足している途中・つないでいない・足せなかったとき
  ...[['none', { devices: [] }], ['two', { devices: PHONES }], ['two', { devices: PHONES }, 640], ['found', { devices: [...PHONES, { id: 'new', state: 'found', phone: { name: 'Pixel 9', at: Date.parse(AT) }, totp: true }] }],
    ['full', { devices: PHONES, error: 'つなげる数の上限（CI の鍵と合わせて 20 個）です。使っていないスマホか CI の鍵を外すと、つなげます' }],
  ].map(([name, mobileStatus, width]) => ({ name: `settings-phone-${name}${width ? `-${width}` : ''}`, width, echo: { ...TARGET, mobileStatus }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(スマホ|Phone)$/ }).click();
    if (process.argv.includes('--renderer')) return;
    await page.locator('[data-setting="mobile.link"], .set-row .primary').first().waitFor();
    const n = await page.locator('.mobile-device').count();
    if (n !== (name === 'none' ? 0 : 2)) throw new Error(`つないだ端末が ${n} 台出ています`);
    if (name !== 'two') return;
    // 入/切・外すは、押した端末だけに効く。1 台の返事を待つ間も、ほかの端末は操作できる
    await page.evaluate((status) => {
      const original = window.echo;
      window.phoneCalls = [];
      window.echo = new Proxy(original, { get: (target, key) => (/^mobile(SetTotp|SetApprove|Remove)$/.test(String(key)) ? async (...args) => {
        window.phoneCalls.push([key, ...args]);
        if (key === 'mobileRemove') await new Promise((r) => (window.phoneRelease = r));
        return status;
      } : target[key]) });
    }, mobileStatus);
    const iphone = page.getByRole('group', { name: 'iPhone' });
    await iphone.getByRole('button').click();
    await iphone.getByRole('checkbox').first().and(page.locator(':disabled')).waitFor();
    const ipad = page.getByRole('group', { name: 'iPad' });
    await ipad.getByRole('checkbox').first().click();
    await ipad.getByRole('checkbox').nth(1).click();
    await page.evaluate(() => window.phoneRelease());
    await iphone.getByRole('checkbox').first().and(page.locator(':enabled')).waitFor();
    const calls = JSON.stringify(await page.evaluate(() => window.phoneCalls));
    if (calls !== '[["mobileRemove","iphone"],["mobileSetTotp","ipad",true],["mobileSetApprove","ipad",true]]') throw new Error(`押した端末と違います: ${calls}`);
  } })),
  ...[undefined, 640].map((width) => ({ name: width ? `settings-vpn-${width}` : 'settings-vpn', width, echo: { ...TARGET, getConfig: { ...TARGET.getConfig, net: 'customer-vpn' }, vpnList: VPNS, vpnCheck: { ok: true } }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^VPN$/ }).click();
    await page.locator('.vpn-row').first().waitFor();
    await page.locator('.vpn-row').first().getByRole('button', { name: /^(確かめる|Check)$/ }).click();
    await page.locator('.vpn-state').first().filter({ hasText: /つながっています|Connected/ }).waitFor();
  } })),
  // 対象サービスの「VPN 接続」: 共有の設定にある接続がこの PC に無い（選んだまま「未登録」と、取り込む導線）
  { name: 'settings-service-vpn-missing', echo: { ...TARGET, vpnList: VPNS.slice(0, 1), getConfig: { ...TARGET.getConfig, net: 'partner-vpn' } }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(対象サービス|Target Service)$/ }).click();
    await page.getByRole('combobox', { name: /^(VPN 接続|VPN connection)$/ }).waitFor();
  } },
  // 設定の「結果の保存先」（#574）: 決めていない・つないである・git で場所だけ届いた（狭い設定でも）・つなぐのに失敗
  ...[
    ['none', { state: 'none', photos: true }],
    ['ready', { state: 'ready', photos: true, place: { kind: 'echo', workspace: 'org_1' }, where: 'echo · org_1' }],
    ['waiting', { state: 'waiting', photos: false, place: { kind: 's3', bucket: 'team-results', region: 'ap-northeast-1', folder: 'echo' }, where: 's3://team-results/echo (ap-northeast-1)' }],
    ['waiting', { state: 'waiting', photos: true, place: { kind: 'azure', container: 'https://teamresults.blob.core.windows.net/echo-results' }, where: 'https://teamresults.blob.core.windows.net/echo-results' }, 640],
  ].map(([name, view, width]) => ({ name: `settings-results-${name}${width ? `-${width}` : ''}`, width, echo: { ...TARGET, resultsStatus: { signedIn: true, workspaces: [{ id: 'org_1', name: 'デモのチーム' }], ...view } }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(結果の保存先|Results store)$/ }).click();
    await page.getByRole('combobox', { name: /^(保存先|Store)$/ }).waitFor();
    if (view.state !== 'waiting') return;
    const send = page.getByRole('button', { name: /^(ここに送る|Send here)$/ });
    if (!await send.isDisabled()) throw new Error('鍵を入れるまで「ここに送る」は押せない');
    for (const el of await page.locator('input[type=password]').all()) await el.fill('x');
    if (view.place.kind === 's3') await page.getByLabel(/^(アクセスキー ID|Access key ID)$/).fill('x');
    if (await send.isDisabled()) throw new Error('鍵を入れたら「ここに送る」を押せる');
  } })),
  // 左上の「git の追跡」: テスト先ごとの入・切と、最近の調査
  ...[undefined, 420].map((width) => ({ name: `git-track${width ? `-${width}` : ''}`, width, echo: { ...TARGET, sessionTree: [
    { path: PROJECT.path, name: PROJECT.name, current: true, icon: FAVICON, track: true },
    { path: '/tmp/echo-demo/other', name: 'もう一つのサービス', current: false, newChanges: 3, track: true },
    { path: '/tmp/echo-demo/third', name: 'とても長い名前のホームページのテスト先', current: false, track: false },
  ], gitTrack: { away: false, today: 5_773_036, targets: [
    { path: PROJECT.path, name: PROJECT.name, current: true, track: true, ai: true, checks: [
      { id: 'c1', label: '1111111', title: '通知設定の保存を変える (#63)', state: 'running', message: 'AI が確認中', at: new Date(Date.now() - 4 * 60_000).toISOString() },
      { id: 'c2', label: '2222222', title: '検索の結果に件数を出し、並べ替えを次に開いたときも覚える', state: 'waiting', message: '人の対応が必要な項目があります', at: new Date(Date.now() - 3 * 3600_000).toISOString(), tokens: 3_342_000 },
      { id: 'c3', label: '3333333', title: '一覧の並び順を覚える', state: 'stopped', message: '止めました', at: new Date(Date.now() - 5 * 3600_000).toISOString(), tokens: 912_000, superseded: true },
    ] },
    { path: '/tmp/echo-demo/other', name: 'もう一つのサービス', current: false, track: true, ai: false, checks: [] },
    { path: '/tmp/echo-demo/third', name: 'とても長い名前のホームページのテスト先', current: false, track: false, ai: false, checks: [] },
  ] } }, run: async (page) => {
    await page.locator('.gt-open').click();
    await page.locator('.gt-check').first().waitFor();
  } })),
  // 対象サービスの「アイコン」（#1470）: stg と dev が同じ favicon でも、色と文字の帯で見分ける。見本は編集した値をすぐ映す
  { name: 'settings-service-icon', echo: { ...TARGET, sessionTree: [
    { path: PROJECT.path, name: PROJECT.name, current: true, icon: FAVICON, look: { hue: 120, text: 'STG', band: '#e5484d' } },
    { path: '/tmp/echo-demo/other', name: 'もう一つのサービス', current: false, icon: FAVICON, look: { gray: true, text: 'DEV', band: '#0090ff' } },
  ] }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(対象サービス|Target Service)$/ }).click();
    const preview = page.locator('.look-preview');
    await preview.locator('.trail-band').filter({ hasText: 'STG' }).waitFor();
    await page.getByRole('textbox', { name: /^(札の文字|Label)$/ }).fill('staging');
    // 4 文字までで切り、保存の前でも見本に映す
    await preview.locator('.trail-band').filter({ hasText: /^stag$/ }).waitFor();
    await page.getByRole('button', { name: /^(保存|Save)$/ }).waitFor();
  } },
  // 対象サービスの「アクセス先」（#1730）: 「このブランチだけの URL」は CLI が上書きを置いた間だけ、値と「上書きをやめる」を出す（ふだんは行ごと無い）
  ...[null, 'http://localhost:4000'].map((localBaseUrl) => ({ name: localBaseUrl ? 'settings-service-local-url' : 'settings-service-url', echo: { ...TARGET, getConfig: { ...TARGET.getConfig, localBaseUrl } }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(対象サービス|Target Service)$/ }).click();
    await page.getByRole('combobox', { name: /^(VPN 接続|VPN connection)$/ }).waitFor();
    const stop = page.getByRole('button', { name: /^(上書きをやめる|Stop Overriding)$/ });
    if (localBaseUrl) await stop.waitFor();
    else if (await stop.count() || await page.getByText(/^(このブランチだけの URL|URL for This Branch Only)$/).count()) throw new Error('上書きが無いのに「このブランチだけの URL」が出ています');
  } })),
  // 対象サービスの「リポジトリ」（#1600）: URL だけで始めたテスト先にだけ「紐付ける…」を出し、リポジトリを選ぶ画面へ進む
  { name: 'settings-service-repo', echo: { ...TARGET, sessionTree: [{ path: PROJECT.path, name: PROJECT.name, current: true, canAttachRepo: true }] }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(対象サービス|Target Service)$/ }).click();
    await page.getByRole('button', { name: /^(紐付ける…|Link…)$/ }).waitFor();
  } },
  // 設定 ▸ テスト先 の一覧に、決めた見た目（色・白黒・札。favicon の無いものは色の四角の頭文字）が出る（#1470）
  { name: 'settings-targets-looks', echo: { ...TARGET, sessionTree: [
    { path: PROJECT.path, name: PROJECT.name, current: true, icon: FAVICON, look: { hue: 120, text: 'STG', band: '#e5484d' } },
    { path: '/tmp/echo-demo/other', name: 'もう一つのサービス', current: false, icon: FAVICON, look: { gray: true, text: 'DEV', band: '#0090ff' } },
    { path: '/tmp/echo-demo/third', name: 'Fixture Target', current: false, look: { hue: -120 } },
  ] }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(テスト先|Test Target)$/ }).click();
    await page.locator('.targets-row .trail-ini').filter({ hasText: 'FT' }).waitFor();
    await page.locator('.targets-row .trail-band').filter({ hasText: 'DEV' }).waitFor();
  } },
  // アカウント: CI の鍵（テスト先ごとの箱）の一覧と、作った echo の鍵を 1 回だけ見せたところ・作る欄を開いたところ（狭い設定でも撮る）
  ...[undefined, 640].flatMap((width) => [false, true].map((form) => ({ name: `settings-ci-key${form ? '-form' : ''}${width ? `-${width}` : ''}`, width, echo: {
    ...TARGET,
    authStatus: { configured: true, signedIn: true, pending: false, user: { id: 'user_demo', name: 'デモ', email: 'demo@example.test' }, accounts: [{ id: 'user_demo', name: 'デモ', email: 'demo@example.test' }, { id: 'user_work', name: '仕事', email: 'work@example.test' }] },
    syncStatus: { enabled: true, state: 'idle', lastSyncAt: Date.parse(AT), vault: { state: 'ready', secrets: { ai: true }, devices: [
      { id: '11111111-1111-4111-8111-111111111111', name: 'MacBook', me: true, state: 'ok', pub: 'p1' },
    ], ci: [{ box: 'b1', name: 'CI', target: 'デモのサービス', kinds: { ai: ['c1'], secrets: true }, at: Date.parse(AT), mine: true }],
    ciKey: { box: 'b1', name: 'CI', key: 'gek2.' + 'eyJ2IjoyLCJzZXJ2ZXIiOiJodHRwczovL2FwaS5leGFtcGxlLnRlc3QiLCJ1c2VyIjoidXNlcl9kZW1vIn0'.repeat(4) } } },
    aiConnections: [{ id: 'c1', label: 'Claude', kind: 'anthropic', model: 'claude-opus-5', hasKey: true, isDefault: true }, { id: 'c2', label: 'Azure', kind: 'azure', model: 'gpt-5', hasKey: true, isDefault: false }],
  }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(アカウント|Account)$/ }).click();
    await page.locator('.vault-ci-key').waitFor();
    if (form) {
      await page.getByRole('button', { name: /^(CI の鍵を作る|Create CI key)$/ }).click();
      await page.locator('.vault-ci-form').waitFor();
    }
  } }))),
  // サイトの /joined/ の「echo を開く」（招待されたあと）: サインイン前はサインインの行、済みならワークスペースの行を光らせる
  ...[false, true].map((signedIn) => ({ name: `settings-invited${signedIn ? '' : '-signed-out'}`, echo: {
    ...TARGET,
    ...(signedIn ? {
      authStatus: { configured: true, signedIn: true, pending: false, user: { id: 'user_demo', name: 'デモ', email: 'demo@example.test' }, accounts: [{ id: 'user_demo', name: 'デモ', email: 'demo@example.test' }] },
      workspacesStatus: { signedIn: true, items: [{ id: 'org_demo', name: 'デモのチーム', role: 'member' }], current: 'org_demo', portal: { enabled: true, create: 'https://accounts.example.test/create', manage: 'https://accounts.example.test/organization' } },
    } : { authStatus: { configured: true, signedIn: false, pending: false, user: null, accounts: [] } }),
  }, run: async (page) => {
    await page.evaluate(() => window.__emit('onAppLink', 'workspaces'));
    if (!process.argv.includes('--renderer')) await page.locator(`[data-setting="signin.${signedIn ? 'workspace' : 'account'}"].flash`).waitFor();
  } })),
  // 定期実行: タグで選ぶ行（保留 1 件・ログインを保存していないアカウント・最後の回）・id で選ぶ行・ぜんぶの行
  ...[undefined, 640].map((width) => ({ name: width ? `settings-schedules-${width}` : 'settings-schedules', width, echo: { ...TARGET, schedules: SCHEDULES }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(自動で確かめる|Auto-Check)$/ }).click();
    await page.locator('.sched-row').first().waitFor();
  } })),
  // 自動で確かめる: 取り込みを見ているブランチの名前つき・定期実行は 0 件。狭い設定でも撮る
  ...[undefined, 640].map((width) => ({ name: width ? `settings-auto-check-${width}` : 'settings-auto-check', width, echo: { ...TARGET, schedules: [], gitCatchUpState: BEHIND }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(自動で確かめる|Auto-Check)$/ }).click();
    await page.locator('.auto-row').first().waitFor();
  } })),
  // プライバシー（#1573）: 送る / 送らないの並びと、開いた「送る内容」。狭い設定でも撮る
  ...[undefined, 640].map((width) => ({ name: width ? `settings-privacy-${width}` : 'settings-privacy', width, echo: { ...TARGET, getTelemetry: {
    consent: { effective: 'enabled' }, crash: { effective: 'disabled', reason: 'user_opt_out' }, noop: false, ask: false,
    recent: [['project_opened', { how: 'recent' }], ['browser_opened', {}], ['chat_message_sent', { duration: '1-5m', attachments: false }], ['browser_tab_opened', { how: 'session' }]].map(([name, props]) => ({ name, props, at: AT })),
  } }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(プライバシー|Privacy)$/ }).click();
    await page.locator('.privacy-recent > summary').click();
    await page.locator('.privacy-recent li').first().waitFor();
  } })),
  // AI の接続: 種類ごとのロゴつきの一覧と、ロゴのカードから種類を選ぶ追加の欄（#1215。狭い設定でも撮る）
  ...[undefined, 640].map((width) => ({ name: width ? `settings-ai-${width}` : 'settings-ai', width, echo: {
    ...TARGET,
    aiUsage: {},
    connectionsStatus: SERVICES,
    aiConnections: [
      { id: 'c1', label: 'Claude API', kind: 'anthropic', model: 'claude-opus-5', hasKey: true, isDefault: true },
      { id: 'c2', label: 'OpenAI API', kind: 'openai', model: 'gpt-5.6', hasKey: true, isDefault: false },
      { id: 'c3', label: 'Azure OpenAI', kind: 'azure', model: 'gpt-5', endpoint: 'https://demo.openai.azure.com', hasKey: true, isDefault: false },
      { id: 'c4', label: 'ChatGPT', kind: 'chatgpt', model: 'gpt-5.6', account: 'demo@example.test', hasKey: true, isDefault: false },
    ],
  }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(AI の接続|AI Connections|接続|Connections)$/ }).click();
    await page.locator('.ai-conn').first().waitFor();
    await page.locator('.ai-conn-add').click();
    await page.getByRole('radio', { name: 'OpenAI API', exact: true }).check();
    await page.locator('.ai-kind.on').filter({ hasText: 'OpenAI API' }).waitFor();
    await page.locator('.ai-conn-form').scrollIntoViewIfNeeded();
  } })),
  // GitHub・GitLab（前の版との見比べでは、1 つだった「接続」を開く）。GitHub のログインを待つ間のコードと、開いたトークンの欄（#1571。狭い設定でも撮る）
  ...[undefined, 640].map((width) => ({ name: `settings-services${width ? `-${width}` : ''}`, width, echo: {
    ...TARGET,
    aiUsage: {},
    connectionsStatus: SERVICES,
    aiConnections: [{ id: 'c1', label: 'Claude API', kind: 'anthropic', model: 'claude-opus-5', hasKey: true, isDefault: true }],
  }, run: async (page) => {
    await page.evaluate(() => {
      const original = window.echo;
      window.echo = new Proxy(original, { get: (target, name) => (name === 'githubSignIn' ? () => new Promise(() => {}) : target[name]) });
    });
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(GitHub・GitLab|GitHub & GitLab|接続|Connections)$/ }).click();
    await page.getByRole('button', { name: /^(GitHub でログイン|Sign in with GitHub)$/ }).click();
    await page.evaluate(() => window.__emit('onGithubCode', 'ABCD-1234'));
    await page.getByText('ABCD-1234', { exact: true }).waitFor();
    await page.locator('[data-setting="connections.gitlab"]').getByRole('button', { name: /^(トークン|Token)$/ }).click();
  } })),
  // AI が読む資料の接続は、GitHub・GitLab とは別の項目（#1735）
  { name: 'settings-sources', echo: { ...TARGET, aiUsage: {}, connectionsStatus: SERVICES }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(Notion・Google Drive|Notion & Google Drive|接続|Connections)$/ }).click();
    await page.locator('[data-setting="connections.notion"]').getByRole('button', { name: /^(トークン|Token)$/ }).click();
  } },
  // 接続の確認が返らなくても、ほかの設定（名前）は出る（#1660）
  { name: 'settings-slow-connections', echo: { ...TARGET, aiUsage: {}, getIdentity: { name: 'Demo User', hostLabel: '' } }, run: async (page) => {
    await page.evaluate(() => {
      const original = window.echo;
      window.echo = new Proxy(original, { get: (target, name) => (name === 'connectionsStatus' ? () => new Promise(() => {}) : target[name]) });
    });
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(一般|General)$/ }).click();
    await page.waitForFunction(() => document.querySelector('[data-setting="you.name"] input')?.value === 'Demo User');
  } },
  // GitHub・GitLab の設定からリポジトリの一覧へ。つないでいない GitHub は、一覧の画面の中でログインすると、そのまま一覧が出る（#1571）
  ...[undefined, 640].flatMap((width) => ['connect', 'list'].map((step) => ({ name: `repo-import-${step}${width ? `-${width}` : ''}`, width, echo: {
    ...TARGET,
    aiUsage: {},
    connectionsStatus: SERVICES,
  }, run: async (page) => {
    await page.evaluate((services) => {
      const original = window.echo;
      let signedIn = false;
      const status = () => services.map((c) => (c.service === 'github' && signedIn ? { ...c, connected: true, via: 'keychain', github: { available: true, signedIn: true } } : c));
      const repo = (service, host, fullName, priv) => ({ service, host, fullName, cloneUrl: `https://${host}/${fullName}.git`, private: priv, updatedAt: '' });
      const mock = {
        connectionsStatus: async () => status(),
        githubSignIn: async () => ((signedIn = true), status()),
        listRepos: async (service) =>
          service === 'gitlab'
            ? { service, connected: true, repos: [repo('gitlab', 'gitlab.com', 'demo/shop', true)] }
            : { service, connected: signedIn, repos: signedIn ? [repo('github', 'github.com', 'demo/web-app', true), repo('github', 'github.com', 'demo/docs', false)] : [] },
      };
      window.echo = new Proxy(original, { get: (target, name) => mock[name] ?? target[name] });
    }, SERVICES);
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(GitHub・GitLab|GitHub & GitLab|接続|Connections)$/ }).click();
    await page.locator('[data-setting="connections.gitlab"]').getByRole('button', { name: /^(リポジトリを選ぶ|Choose repository)$/ }).click();
    await page.getByText('demo/shop', { exact: true }).waitFor();
    await page.getByRole('tab', { name: 'GitHub' }).click();
    const signIn = page.getByRole('button', { name: /^(GitHub でログイン|Sign in with GitHub)$/ });
    await signIn.waitFor();
    if (step === 'list') {
      await signIn.click();
      await page.getByText('demo/web-app', { exact: true }).waitFor();
    }
  } }))),
  // echo のサーバーの AI（#1397）: ワークスペースの一覧から自動で出る行。削除は無く、クレジットが足りないときはプランへ導く
  { name: 'settings-ai-echo', echo: {
    ...TARGET,
    aiUsage: {},
    connectionsStatus: SERVICES,
    aiConnections: [
      { id: 'echo-org_demo', label: 'echo', kind: 'echo', model: 'claude-opus-5-5', workspace: 'org_demo', hasKey: true, isDefault: true, blocked: 'no_credits',
        models: [{ id: 'claude-opus-5-5', api: 'anthropic', label: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', api: 'anthropic', label: 'Claude Sonnet 5.5' }, { id: 'gemini-3.5-flash', api: 'openai', label: 'Gemini 3.5 Flash' }] },
      { id: 'c1', label: 'Claude API', kind: 'anthropic', model: 'claude-opus-5', hasKey: true, isDefault: false },
    ],
  }, run: async (page) => {
    await page.locator('.trail-account').click();
    await page.locator('.settings-nav-item').filter({ hasText: /^(AI の接続|AI Connections|接続|Connections)$/ }).click();
    await page.locator('.ai-conn').first().waitFor();
    await page.locator('.ai-conn').first().getByRole('button', { name: /^(編集|Edit)$/ }).click();
    await page.locator('.ai-conn-form select').waitFor();
  } },
  // テスト先を開いている: ブラウザ ＋ 右のタブを順に
  { name: 'target-browser', echo: TARGET },
  { name: 'target-side-list', echo: { ...TARGET, ...SIDE } },
  { name: 'issue-no-repo', echo: { ...TARGET, ...ISSUE_NO_REPO }, run: openIssueScreen },
  { name: 'issue-choose-repo', echo: { ...TARGET, ...ISSUE_NO_REPO }, run: openIssueRepos },
  { name: 'issue-repo-chosen', echo: { ...TARGET, ...ISSUE_NO_REPO }, run: chooseIssueRepo },
  { name: 'target-behind', echo: { ...TARGET, gitCatchUpState: BEHIND } },
  { name: 'target-behind-open', echo: { ...TARGET, gitCatchUpState: BEHIND }, run: openCatchUp },
  { name: 'target-behind-overlap', echo: { ...TARGET, gitCatchUpState: BEHIND_OVERLAP }, run: openCatchUp },
  { name: 'target-fetch-failed', echo: { ...TARGET, gitCatchUpState: FETCH_FAILED }, run: openCatchUp },
  { name: 'target-first-fetch-failed', echo: { ...TARGET, gitCatchUpState: { ...FETCH_FAILED, target: null, against: null, targetHead: null, fetchFailure: { kind: 'auth', message: '認証で取得できませんでした' } } }, run: openCatchUp },
  { name: 'win-700-behind', echo: { ...TARGET, gitCatchUpState: BEHIND }, width: 700 },
  // Electron のテスト先の写しが古く、準備の手順が無い。準備も起動もできないので、本文にも「追いつく」を出す
  { name: 'app-behind-no-prepare', echo: { ...APP_TARGET, gitCatchUpState: BEHIND, appWindowState: { status: 'closed', canPrepare: false, error: 'アプリの起動ファイルがありません（out/main/index.js）。先にビルドしてください' } } },
  // 本文の「追いつく」を押した後: 準備の手順が入って「準備する」が出る。前の起動の失敗（先にビルド）は残さない
  { name: 'app-behind-caught-up', echo: { ...APP_TARGET, gitCatchUpState: BEHIND, gitCatchUp: { ok: true, state: 'caught-up', target: 'origin/main', from: 'a'.repeat(40), to: 'b'.repeat(40), behind: 1727, tests: BEHIND.tests }, appWindowState: { status: 'closed', canPrepare: false, error: 'アプリの起動ファイルがありません（out/main/index.js）。先にビルドしてください' } }, run: async (page) => {
    await page.evaluate(() => {
      const original = window.echo;
      window.echo = new Proxy(original, { get: (target, name) => {
        if (name === 'gitCatchUp') return async () => {
          const r = await target.gitCatchUp();
          window.caughtUp = true;
          return r;
        };
        if (name === 'appWindowState') return async () => ({ ...(await target.appWindowState()), ...(window.caughtUp ? { canPrepare: true } : {}) });
        return target[name];
      } });
    });
    await page.locator('.app-window .w-actions button.primary').click();
    await page.getByRole('button', { name: /準備する|Prepare/ }).waitFor();
  } },
  // 本文の「追いつく」が断られた: 理由を出し、ボタンは引っ込める（重なりを解くと戻る）
  { name: 'app-behind-refused', echo: { ...APP_TARGET, gitCatchUpState: BEHIND, gitCatchUp: { ok: false, reason: 'overlap', message: 'overlap', overlaps: ['echo-test/project.yaml'], target: 'origin/main' }, appWindowState: { status: 'closed', canPrepare: false } }, run: async (page) => {
    await page.locator('.app-window .w-actions button.primary').click();
    await page.locator('.app-window-error').waitFor();
  } },
  // 準備の手順があれば「追いつく」は本文に出さない（タイトルバーだけ）
  { name: 'app-behind-prepare', echo: { ...APP_TARGET, gitCatchUpState: BEHIND, appWindowState: { status: 'closed', canPrepare: true } } },
  // 共通のセッションでログインできたあとの「パスワードを保存しますか」: ページの写しの上にモーダルで
  { name: 'target-save-password', echo: { ...TARGET, browserState: SAVE_BROWSER, browserOpen: SAVE_BROWSER, browserTab: SAVE_BROWSER } },
  // 通知はブラウザの左下に浮かせる（#1547）。いくつか出たら縦に並び、つまんで動かせる
  { name: 'target-notices', echo: { ...TARGET, getOnboarding: { ...ONBOARDING_DONE, privacyUpdated: true }, browserState: LOGIN_BROWSER, browserOpen: LOGIN_BROWSER, browserTab: LOGIN_BROWSER } },
  { name: 'target-login-choices', echo: { ...TARGET, browserState: CHOICE_BROWSER, browserOpen: CHOICE_BROWSER, browserTab: CHOICE_BROWSER } },
  { name: 'target-login-choices-narrow', width: 760, echo: { ...TARGET, browserState: CHOICE_FAILED, browserOpen: CHOICE_FAILED, browserTab: CHOICE_FAILED } },
  { name: 'win-960-notices-moved', width: 960, echo: { ...TARGET, getOnboarding: { ...ONBOARDING_DONE, privacyUpdated: true }, browserState: LOGIN_BROWSER, browserOpen: LOGIN_BROWSER, browserTab: LOGIN_BROWSER }, run: async (page) => {
    const box = page.locator('.notice-float');
    const from = await box.boundingBox();
    // ボタンの上からつまんでも動き、そのボタンは押されない（下で見えたまま）
    const grip = await box.locator('.bf-saved-login button').first().boundingBox();
    const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y - 200, { steps: 5 });
    await page.mouse.up();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const to = await box.boundingBox();
    if (Math.round(to.x - from.x) !== 80 || Math.round(to.y - from.y) !== -200) throw new Error(`通知がつまんだ分だけ動かない: ${JSON.stringify({ from, to })}`);
  } },
  // スマホのパスキーの QR: ページの写しの上にモーダルで重ねる
  { name: 'target-mail-code-offer', echo: mailCodeEcho(MAIL_HANDED) },
  { name: 'target-mail-code-choose', echo: mailCodeEcho(MAIL_HANDED), run: chooseMailCode },
  { name: 'target-mail-code-no-inbox', echo: mailCodeEcho(MAIL_HANDED, { browserMailCodeChoices: { ...MAIL_CHOICES, inboxes: [] } }), run: chooseMailCode },
  { name: 'target-mail-code-waiting', echo: mailCodeEcho(MAIL_WAITING) },
  { name: 'target-mail-code-not-arrived', echo: mailCodeEcho(MAIL_NOT_ARRIVED) },
  { name: 'win-960-mail-code-offer', echo: mailCodeEcho(MAIL_NOT_ARRIVED), width: 960 },
  { name: 'win-960-mail-code-choose', echo: mailCodeEcho(MAIL_HANDED), width: 960, run: chooseMailCode },
  { name: 'target-accounts-mail-code', echo: { ...TARGET, getSession: ACCOUNTS.map((a) => (a.id === 'admin' ? { ...a, mailCode: { id: 'm1', host: 'example.com', inbox: 'dev-mail' } } : a)) }, run: tab('auth') },
  { name: 'target-passkey', echo: { ...TARGET, browserState: PASSKEY_BROWSER, browserOpen: PASSKEY_BROWSER, browserTab: PASSKEY_BROWSER } },
  { name: 'target-tab-data', echo: TARGET, run: tab('data') },
  { name: 'target-tab-net', echo: TARGET, run: tab('net') },
  // note のタブはテストの画面の間だけ出る
  { name: 'target-tab-notes', echo: TARGET, run: seq(nav('tests'), tab('notes')) },
  { name: 'target-tab-files', echo: TARGET, run: tab('files') },
  // 受信口（#842）: 有料のメールはワークスペースを名前で選び、接続は画面の「接続する」から。準備中は接続させない
  { name: 'target-inbox-gmail', echo: { ...TARGET, ...MAIL_OK, inboxesList: [{ id: 'gmail-qa', kind: 'gmail', user: 'qa@example.test', oauth: 'google', workspace: 'org_qa', label: 'INBOX', connection: { status: 'none', origins: [] } }] }, run: async (page) => {
    await tab('files')(page);
    await page.locator('li.file').filter({ hasText: 'gmail-qa' }).getByRole('button', { name: /^(直す|Edit)$/ }).click();
    if (await page.locator('.inbox-form input').count() !== 3) throw new Error('Gmail must show ID, account and label (workspace is chosen by name)');
    await page.locator('.inbox-form select').nth(1).locator('option', { hasText: 'QA チーム' }).waitFor({ state: 'attached' });
    if (await page.locator('.inbox-form').getByText(/gnosis-echo inbox connect/).count()) throw new Error('The form must not hand the connection to the CLI');
    // パスワードの IMAP は新しく選べない（#1256）
    if (await page.locator('.inbox-form select').first().locator('option[value="imap"]').count()) throw new Error('Password IMAP must not be offered for a new choice');
    // Mailpit も新しくは選べない（#1256）
    if (await page.locator('.inbox-form select').first().locator('option[value="mailpit"]').count()) throw new Error('Mailpit must not be offered for a new choice');
    await page.locator('.inbox-form select').first().selectOption('slack');
    if (await page.locator('.inbox-form input').count() !== 3) throw new Error('Switching to Slack must show ID, channel and token reference');
    await page.locator('.inbox-form select').first().selectOption('gmail');
  } },
  { name: 'target-inbox-connect', ...INBOX_CONNECT },
  // 右の欄が狭いとき、入れてよいサイトの欄・札・操作のリンクが押し出されないか
  { name: 'side-300-inbox', ...INBOX_CONNECT, side: 300 },
  { name: 'side-420-inbox', ...INBOX_CONNECT, side: 420 },
  { name: 'target-inbox-unavailable', echo: { ...TARGET, ...MAIL_OK, mailCheck: { ok: false, reason: 'provider_unavailable', message: '' }, inboxesList: [{ id: 'qa-mail', kind: 'imap', host: 'outlook.office365.com', user: 'qa@example.test', oauth: 'microsoft', workspace: 'org_qa', connection: { status: 'none', origins: [] } }] }, run: async (page) => {
    await tab('files')(page);
    const row = page.locator('li.file').filter({ hasText: 'qa-mail' });
    await row.getByText(/準備中|not available yet/).waitFor();
    if (await row.getByRole('button', { name: /^(接続する|Connect)$/ }).count()) throw new Error('A provider that is not available yet must not offer Connect');
    await row.getByRole('button', { name: /^(直す|Edit)$/ }).click();
    if (await page.locator('.inbox-form input').count() !== 2) throw new Error('Microsoft must show only ID and account');
  } },
  // echo-mail（#587）: アドレスを行に出してコピーでき、フォームはワークスペースだけ
  { name: 'target-inbox-echo-mail', echo: ECHO_MAIL, run: async (page) => {
    await tab('files')(page);
    const row = page.locator('li.file').filter({ hasText: 'qa-echo' });
    await row.getByText('k7q2m9x4+any@mail.example.test').waitFor();
    await row.getByRole('button', { name: /^(コピー|Copy)$/ }).waitFor();
    await row.getByRole('button', { name: /^(接続する|Connect)$/ }).waitFor();
  } },
  { name: 'side-300-inbox-echo-mail', echo: ECHO_MAIL, side: 300, run: tab('files') },
  { name: 'target-inbox-echo-mail-form', echo: ECHO_MAIL, run: async (page) => {
    await tab('files')(page);
    await page.locator('li.file').filter({ hasText: 'qa-echo' }).getByRole('button', { name: /^(直す|Edit)$/ }).click();
    if (await page.locator('.inbox-form input').count() !== 1) throw new Error('echo-mail must show only the ID (workspace is chosen by name)');
  } },
  { name: 'target-tab-git', echo: TARGET, run: tab('git') },
  // 本文のテスト・アカウント
  // 枠の ⋯（OS のメニュー）でブラウザを閉じた合図: テストの一覧が出る（#1544）
  { name: 'target-browser-closed', echo: TARGET, run: async (page) => {
    await page.evaluate(() => window.__emit('onBrowserMode', 'tests'));
    await page.locator('[data-nav=tests][aria-current=page]').waitFor();
  } },
  { name: 'target-tests', echo: TARGET, run: nav('tests') },
  // ほかのブランチで足されたテストを一覧の下に薄く出す（#1468）
  { name: 'target-tests-other-branches', echo: { ...TARGET, testsOtherBranches: [{ id: 'try-export', title: 'CSV の書き出しを試す', purpose: '一覧を CSV で書き出せる', branches: ['origin/feature/export'] }, { id: 'try-filter', title: '絞り込みを保存する', purpose: '', branches: ['feature/filter', 'origin/feature/filter-2'] }] }, run: nav('tests') },
  { name: 'target-tests-stats', echo: TARGET, run: seq(nav('tests'), async (page) => page.locator('.rs-line').click()) },
  { name: 'target-tests-stats-narrow', echo: TARGET, width: 760, run: seq(nav('tests'), async (page) => page.locator('.rs-line').click()) },
  { name: 'target-test-extended', echo: { ...TARGET, testsList: [EXTENDED_TEST], testPlan: EXTENDED_VIEW }, run: seq(nav('tests'), async (page) => {
    await page.locator('.graph .tp-main').first().click();
    await page.locator('.tp-node.check').click();
    await page.locator('.tp-detail').waitFor();
    if (!process.argv.includes('--renderer')) await page.locator('.tp-extended').filter({ hasText: '20' }).waitFor();
  }) },
  { name: 'target-test-ai-check', echo: { ...TARGET, testsList: [EXTENDED_TEST], testPlan: AI_CHECK_VIEW }, run: seq(nav('tests'), async (page) => {
    await page.locator('.graph .tp-main').first().click();
    await page.locator('.tp-node.check').click();
    await page.locator('.tp-detail').waitFor();
    if (!process.argv.includes('--renderer')) await page.locator('.tp-observed').waitFor();
  }) },
  { name: 'target-test-task', echo: { ...TARGET, testsList: [TASK_TEST], testPlan: TASK_VIEW }, run: seq(nav('tests'), async (page) => {
    await page.locator('.graph .tp-main').first().click();
    await page.locator('.tp-node.task').click();
    await page.locator('.tp-task').waitFor();
    await page.locator('.tp-detail-head').evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      // 行が上に貼り付いているので、その分だけ戻して詳細の頭（目的・役柄）を見せる
      let box = el.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      if (box) box.scrollTop -= 200;
    });
  }) },
  { name: 'win-1024-test-task', echo: { ...TARGET, testsList: [TASK_TEST], testPlan: TASK_VIEW }, width: 1024, run: seq(nav('tests'), async (page) => {
    await page.locator('.graph .tp-main').first().click();
    await page.locator('.tp-node.task').click();
    await page.locator('.tp-task').waitFor();
    await page.locator('.tp-detail-head').evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      // 行が上に貼り付いているので、その分だけ戻して詳細の頭（目的・役柄）を見せる
      let box = el.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      if (box) box.scrollTop -= 200;
    });
  }) },
  // 「タスクで作る」（#1002 の続き）: 作成メニューから入力の面を開く。入力済みと、保存できなかった理由
  { name: 'target-tests-task-form', echo: TARGET, run: seq(nav('tests'), async (page) => {
    await page.locator('.create-wrap > button.primary').click();
    await page.locator('.create-menu [role=menuitem]').nth(2).click();
    await page.locator('.tp-taskform').waitFor();
    await page.locator('.tp-taskform textarea').nth(0).fill('新しいメンバーを 1 人招待できている');
    await page.locator('.tp-taskform textarea').nth(1).fill('初めて使う管理者。メンバーの招待は知らない');
  }) },
  // 「タスクで作る」で作った後（モックは保存せず、作ったテストが一覧にある状態を返す）。作ったテストの行が見える所まで動き、詳細が開く
  { name: 'target-tests-task-created', echo: { ...TARGET, testsList: [...TESTS, ...Array.from({ length: 14 }, (_, i) => ({ ...TESTS[0], id: `filler-${i}`, title: `一覧を長くするテスト ${i}`, last: undefined, items: [{ key: `filler-${i}` }] })), TASK_TEST], testsAddTask: { id: TASK_TEST.id, title: TASK_TEST.title }, testPlan: TASK_VIEW }, run: seq(nav('tests'), async (page) => {
    await page.locator('.create-wrap > button.primary').click();
    await page.locator('.create-menu [role=menuitem]').nth(2).click();
    await page.locator('.tp-taskform textarea').nth(0).fill('新しいメンバーを 1 人招待できている');
    await page.locator('.tp-taskform textarea').nth(1).fill('初めて使う管理者');
    await page.locator('.tp-taskform button[type=submit]').click();
    await page.locator('.lv-row.sel').waitFor();
    if (!process.argv.includes('--renderer')) {
      // 作ったテストの行が、一覧の見える範囲に入っている
      await page.waitForFunction(() => {
        const row = document.querySelector('[data-test-id="invite-task"]');
        const box = row?.closest('.lv, .tests-list, .graph')?.getBoundingClientRect();
        const r = row?.getBoundingClientRect();
        return Boolean(r && box && r.top >= box.top - 1 && r.top < box.bottom);
      });
    }
  }) },
  // テスト先を開いた直後（テストも遷移図もまだ無い。最初の 1 本を作るまでに迷わないか）
  { name: 'target-empty', echo: { ...TARGET, testsList: [], listRuns: [], chatList: [], gitStatus: null, gitFetch: null, filesList: { files: [], received: [], missing: [] }, secretsStatus: { keyring: true, secrets: [] } } },
  { name: 'target-empty-tests', echo: { ...TARGET, testsList: [], listRuns: [], chatList: [], gitStatus: null, gitFetch: null }, run: nav('tests') },
  // 狭い右の欄（300 / 420。会話の入力欄は #314 で崩れたので必ず）と小さい窓（1024）
  { name: 'side-300-chat', echo: TARGET, side: 300 },
  { name: 'side-420-chat', echo: TARGET, side: 420 },
  ...[300, 420].map((side) => ({
    name: `side-${side}-ref-chat`,
    echo: { ...TARGET, chatOpen: REF_CHAT, chatGet: REF_CHAT, chatList: [{ id: REF_CHAT.id, title: REF_CHAT.title, createdAt: AT, updatedAt: AT, phase: 'idle', messageCount: REF_CHAT.messages.length, asking: false }] },
    side,
    run: async (page) => {
      await page.locator('.chat-pick').first().selectOption('c3');
      await page.locator('.chat-ref-head').nth(1).click();
    },
  })),
  { name: 'side-300-agent-chat', echo: { ...TARGET, loadScreenshot: CHECK_SHOT, chatOpen: AGENT_CHAT, chatGet: AGENT_CHAT, chatList: [{ id: AGENT_CHAT.id, title: AGENT_CHAT.title, createdAt: AT, updatedAt: AT, phase: 'idle', messageCount: AGENT_CHAT.messages.length, asking: false }] }, side: 300, run: (page) => page.locator('.chat-pick').first().selectOption('c2') },
  { name: 'side-420-agent-chat', echo: { ...TARGET, loadScreenshot: CHECK_SHOT, chatOpen: AGENT_CHAT, chatGet: AGENT_CHAT, chatList: [{ id: AGENT_CHAT.id, title: AGENT_CHAT.title, createdAt: AT, updatedAt: AT, phase: 'idle', messageCount: AGENT_CHAT.messages.length, asking: false }] }, side: 420, run: (page) => page.locator('.chat-pick').first().selectOption('c2') },
  { name: 'side-300-notes', echo: TARGET, side: 300, run: seq(nav('tests'), tab('notes')) },
  // 左の欄の上段「変更の流れ」。リリース候補の行を選ぶと本文の上に帯、変更の行を選ぶとその変更の帯
  { name: 'target-flow', echo: FLOW_TARGET, run: nav('change') },
  // 「変更」の一覧（GitHub の PR 一覧の形）: 状態の印・題・番号/sha/ブランチ/いつ・右に数とボタン
  { name: 'target-change-list', echo: CHANGE_LIST_TARGET, run: nav('change') },
  { name: 'target-change-pick', echo: CHANGE_LIST_TARGET, run: async (page) => { await nav('change')(page); for (const i of [0, 1, 2]) await page.locator('.chs-check:enabled').nth(i).check(); } },
  { name: 'target-change-bundle', echo: { ...TARGET, changeList: { auto: false, changes: [listRow(1, { url: 'echo-set:a,b,c', label: '×3', title: '設定の保存で確認を出す ほか 2 件', members: [{ url: 'a', label: '#101', title: '設定の保存で確認を出す' }, { url: 'b', label: '#100', title: '一覧の並びを更新日時にする' }, { url: 'c', label: '5555555', title: '検索の結果に件数を出す' }] })] } }, run: async (page) => openFirstChange(page) },
  { name: 'target-change-notice', echo: CHANGE_NOTICE_TARGET, run: nav('change') },
  { name: 'target-change-list-batch', echo: CHANGE_LIST_TARGET, run: async (page) => { await nav('change')(page); await page.getByText(/^(マージ済み|Merged) \d+$/).first().click(); await page.locator('.chs-row').last().scrollIntoViewIfNeeded(); } },
  ...[1280, 900].map((width) => ({ name: `target-change-list-old-${width}`, width, echo: CHANGE_LIST_TARGET, run: async (page) => { await nav('change')(page); await page.locator('.chs-old button').first().click(); await page.locator('.chs-row.skipped').scrollIntoViewIfNeeded(); await page.locator('.chs-old').evaluate((el) => el.scrollIntoView({ block: 'center' })); } })),
  // 変更を開く画面 ①: 左の変更を押すと本文に何が変わったか・変わった画面・テスト
  // AI が確認項目を作っている間: 変わったファイルをすぐ出し、経過を出す
  { name: 'target-change-planning', echo: { ...TARGET, changeFiles: { body: '', files: ['src/members/bulk.tsx', 'src/members/bulk-row.tsx', 'src/settings/notify.tsx', 'src/api/notify.ts', 'jobs/notify-mail.ts', 'README.md'].map((path) => ({ path, status: 'modified' })) }, changeList: { auto: true, changes: [{ ...TARGET.changeList.changes[0], run: undefined, title: '通知設定の保存を変える', state: 'planning', message: '差分・遷移図・探索の記録から確認項目を作成中', planningSince: new Date(Date.now() - 95_000).toISOString(), summary: undefined }] } }, run: async (page) => openFirstChange(page) },
  // ほかの確認が終わるのを待っている間（#1559）
  { name: 'target-change-queued', echo: { ...TARGET, changeList: { auto: true, changes: [{ ...TARGET.changeList.changes[0], run: undefined, title: '通知設定の保存を変える', state: 'queued', message: 'ほかの AI の操作かテストが終わったら、自動で始めます', summary: undefined }] } }, run: async (page) => openFirstChange(page) },
  // 変更の「コード」: 差分に、そのファイルが関わる変わった画面と「見に行く」
  { name: 'target-change-code', echo: { ...CHANGE_TARGET, reviewRead: { ...CHANGE_RUN, targets: CHANGE_RUN.targets.map((x) => ({ ...x, sources: x.id === 'bulk' ? ['src/members/bulk.tsx'] : ['src/settings/'] })) }, changeFiles: { body: '', files: [
    { path: 'src/members/bulk.tsx', status: 'modified', patch: '@@ -12,6 +12,9 @@ export function BulkEdit() {\n   const rows = useMembers();\n   return (\n     <Table>\n-      <Columns name role status />\n+      <Columns name role notify status />\n+      {/* 通知の列 */}\n+      <NotifyCell />\n     </Table>\n   );\n }' },
    { path: 'src/settings/notify.tsx', status: 'modified', patch: '@@ -40,4 +40,4 @@ async function save(form) {\n-  await api.put(\'/notify\', form);\n+  await api.patch(\'/notify\', diff(form, initial));\n   toast();\n }' },
    { path: 'jobs/notify-mail.ts', status: 'modified' },
  ] } }, run: seq(async (page) => openFirstChange(page), async (page) => page.locator('.co-tabs [data-tab="code"]').click()) },
  { name: 'target-change-open', echo: CHANGE_TARGET, run: async (page) => openFirstChange(page) },
  // 変わった画面の写真を押して大きく見る。人が付けるのは「見た」だけ（#1496）
  { name: 'target-change-zoom', echo: CHANGE_TARGET, run: async (page) => { await openFirstChange(page); await page.locator('.co-zoom').first().click(); await page.locator('.co-compare').waitFor(); } },
  // 「見た」を付けた画面。チェックの印だけが緑で塗られる
  { name: 'target-change-zoom-seen', echo: CHANGE_TARGET, run: async (page) => { await openFirstChange(page); await page.locator('.co-screen.seen .co-zoom').first().click(); await page.locator('.co-compare .co-seen[aria-pressed="true"]').waitFor(); } },
  // コードを読んで（コードレビューの結果）: 何が変わったかの先頭に「利用者に何が変わるか」、直すもの・指摘・説明に無い変化
  ...[undefined, 420].map((side) => ({ name: side ? `side-${side}-change-code-review` : 'target-change-code-review', side, echo: { ...CHANGE_TARGET, changeCodeReview: CHANGE_CODE_REVIEW }, run: async (page) => {
    await openFirstChange(page);
    await page.locator('.co-code .co-note').first().waitFor();
  } })),
  { name: 'side-420-change-open', echo: CHANGE_TARGET, side: 420, run: async (page) => openFirstChange(page) },
  { name: 'side-300-change-open', echo: CHANGE_TARGET, side: 300, run: async (page) => openFirstChange(page) },
  { name: 'target-flow-candidate', echo: FLOW_TARGET, run: flowPick('.cflow-candidate-main') },
  // 比較範囲は「変更」の画面の行。押すと本文に範囲の中の変更（押すと変更として足して開く）
  { name: 'win-1024-flow-candidate', echo: FLOW_TARGET, width: 1024, run: flowPick('.cflow-candidate-main') },
  { name: 'win-1024-browser', echo: TARGET, width: 1024 },
  // AI が見えているタブを動かしている間: ページの外側に枠、上の列に札と止める（#1517）
  // CLI（login・run の手での操作）が人を待っているお知らせ。狭くても文面とボタンが切れない
  ...[undefined, 640, 420].map((width) => ({ name: width ? `cli-waits-${width}` : 'cli-waits', width, echo: { ...TARGET, cliWaits: [
    { id: 'w1', kind: 'login', text: '見本: 「管理者」としてログインしてください', tabId: 't9' },
    { id: 'w2', kind: 'user', text: '人が印を押す（一般）: 届いた確認メールのリンクを開き、画面の番号が同じことを確かめてから「印を押す」を押してください', tabId: 't8' },
  ] }, run: async (page) => {
    if (process.argv.includes('--renderer')) return;
    await page.getByTestId('cli-wait').nth(1).waitFor();
  } })),
  { name: 'browser-ai-at-work', echo: TARGET, run: async (page) => {
    await page.locator('.bf-body').waitFor();
    await page.evaluate(() => window.__emit('onBrowserAi', [{ now: '「保存」を押す', running: true, by: '操作', key: '操作:' }]));
    await page.locator('[data-testid="ai-at-work"]').waitFor();
  } },
  { name: 'win-760-browser-ai-at-work', echo: TARGET, width: 760, run: async (page) => {
    await page.locator('.bf-body').waitFor();
    await page.evaluate(() => window.__emit('onBrowserAi', [{ now: '「保存」を押す', running: true, by: '操作', key: '操作:' }]));
    await page.locator('[data-testid="ai-at-work"]').waitFor();
  } },
  // mac のタイトルバー（#1274）: 信号機の右にテスト先とブランチ、検索の右に AI の作業中・テストの実行中
  { name: 'mac-titlebar', os: 'mac', echo: { ...TARGET, jobList: [TITLEBAR_JOB] }, run: async (page) => {
    await page.locator('.hd-info .hd-name').waitFor();
    await page.locator('.hd-status.ai').waitFor();
  } },
  { name: 'mac-titlebar-running', os: 'mac', echo: TARGET, run: async (page) => {
    await page.locator('.hd-info .hd-name').waitFor();
    await page.evaluate(() => window.__emit('onRunEvent', { type: 'queue:start', runId: 'r1', caseIds: ['login', 'create-item', 'invite'] }));
    await page.locator('.hd-status.run').waitFor();
  } },
  { name: 'mac-1024-titlebar', os: 'mac', width: 1024, echo: { ...TARGET, jobList: [TITLEBAR_JOB], gitStatus: { ...GIT, ahead: 3, behind: 2 } }, run: async (page) => {
    await page.locator('.hd-status.ai').waitFor();
  } },
  // Windows / Linux の帯は変えない（☰ と右端の窓のボタンのまま。テスト先・状態は出さない）
  { name: 'win-titlebar', os: 'win', echo: { ...TARGET, jobList: [TITLEBAR_JOB] }, run: async (page) => {
    await page.locator('.hd-menu').waitFor();
    if (await page.locator('.hd-info, .hd-status').count()) throw new Error('The titlebar info is for mac only');
  } },
  { name: 'mac-titlebar-update', os: 'mac', echo: { ...TARGET, gitCatchUpState: BEHIND }, run: updateArrives },
  { name: 'mac-760-titlebar-update', os: 'mac', width: 760, echo: { ...TARGET, gitCatchUpState: BEHIND }, run: updateArrives },
  { name: 'win-760-titlebar-update', os: 'win', width: 760, echo: { ...TARGET, gitCatchUpState: BEHIND }, run: updateArrives },
];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };

export function serve() {
  const server = createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(root, p === '/' ? 'index.html' : p);
    if (!file.startsWith(root)) return res.writeHead(403).end();
    // 先に読む（読めないときに 200 の見出しを書いた後で 404 を書こうとして落ちていた）
    let body;
    try {
      body = readFileSync(file);
    } catch {
      return res.writeHead(404).end();
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

/** ページに入れるモック。値は JSON で渡す（関数は渡せないので、返り値だけを決める）。props は関数でなく値そのもの */
export function mock({ values, props }) {
  window.__emit = (name, ev) => (window.__handlers?.[name] ?? []).forEach((h) => h(ev));
  const call = (name) => {
    if (name in props) return props[name];
    if (name === 'uiZoom') return 1;
    // 購読は控えておき、場面から main の合図を流せるようにする（window.__emit('onRunEvent', ev)）
    if (/^on[A-Z]/.test(name)) return (h) => {
      ((window.__handlers ??= {})[name] ??= []).push(h);
      return () => {};
    };
    return async () => {
      const value = name in values ? structuredClone(values[name]) : null;
      if (name === 'authenticatorCodes') return (value ?? []).map((a) => ({ ...a, expiresAt: Date.now() + a.left * 1000 }));
      return value;
    };
  };
  window.echo = new Proxy({}, { get: (_, name) => (typeof name === 'string' ? call(name) : undefined) });
}

async function main() {
  const out = path.resolve(process.argv[2] ?? 'screens');
  mkdirSync(out, { recursive: true });
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  // 画面は OS の明暗に従うので、OS の側を決めて撮る
  const newPage = (options = {}) => browser.newPage({ colorScheme: process.env.THEME === 'dark' ? 'dark' : 'light', ...options });
  const errors = [];
  const shots = [];
  try {
    // SCENES=<正規表現> で一部の場面だけ撮る（作業中の確かめ用）
    const only = process.env.SCENES ? new RegExp(process.env.SCENES) : null;
    for (const scene of SCENES.filter((x) => !only || only.test(x.name))) {
      for (const lang of ['ja', 'en']) {
        const page = await newPage({ viewport: { width: scene.width ?? 1280, height: 800 }, deviceScaleFactor: 1, ...(scene.os ? { userAgent: UA[scene.os] } : {}), locale: lang === 'ja' ? 'ja-JP' : 'en-US', timezoneId: 'Asia/Tokyo' });
        page.on('pageerror', (e) => errors.push(`${scene.name}/${lang}: ${e.message}`));
        page.on('console', (m) => m.type() === 'error' && errors.push(`${scene.name}/${lang}: console.error ${m.text()}`));
        await page.addInitScript(mock, { values: scene.echo, props: { lang } });
        if (scene.side) await page.addInitScript((w) => localStorage.setItem('echo.toolWindow', JSON.stringify({ width: w, height: 560, spot: null })), scene.side);
        // 会話はペットの会話の窓（#1436）。会話の場面は開いた状態で撮り、幅は side に合わせる
        if (/chat/.test(scene.name)) {
          await page.addInitScript((w) => {
            localStorage.setItem('echo.petOpen', '1');
            if (w) localStorage.setItem('echo.petSize', JSON.stringify({ width: w, height: 560 }));
          }, scene.side ?? 0);
        }
        await page.goto(url);
        await page.waitForLoadState('networkidle');
        // 描画が落ち着くのを待つ（アニメーションは止める）
        await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
        await page.waitForTimeout(300);
        if (scene.run) {
          // 前の版（--renderer）には押す場所が無いことがある。その場面は撮らず、見比べでは「新しい画面」になる
          try {
            // 押す場所が出るまでの待ち。Windows の CI は描画が遅く 3 秒では足りないことがあった（無いものを待つ場面は前の版だけ）
            page.setDefaultTimeout(10000);
            await scene.run(page);
            await page.waitForTimeout(400);
          } catch (e) {
            if (!process.argv.includes('--renderer')) errors.push(`${scene.name}/${lang}: ${e.message.split('\n')[0]}`);
            if (process.env.SCENE_DEBUG) await page.screenshot({ path: path.join(out, `debug-${scene.name}.${lang}.png`) });
            await page.close();
            continue;
          }
        }
        const file = `${scene.name}.${lang}.png`;
        // 撮影の待ちは押す場所の待ち（上の setDefaultTimeout）とは別。Playwright の既定の 30 秒を明示する（#670）
        await page.screenshot({ path: path.join(out, file), timeout: 30_000 });
        shots.push(file);
        await page.close();
      }

    }
    for (const lang of ['ja', 'en']) {
      for (const width of [300, 420]) {
        const page = await newPage({ viewport: { width: 1280, height: 800 } });
        page.on('pageerror', (e) => errors.push(`ui-language/${lang}/${width}: ${e.message}`));
        page.on('console', (m) => m.type() === 'error' && errors.push(`ui-language/${lang}/${width}: console.error ${m.text()}`));
        await verifyUiLanguage(page, url, lang, width, async (scene) => {
          const file = `side-${width}-${scene}.${lang}.png`;
          await page.screenshot({ path: path.join(out, file) });
          shots.push(file);
        }, process.argv.includes('--renderer'));
        await page.close();
      }
    }
    // 比較用の古い renderer には新しい動作を要求しない。
    if (!process.argv.includes('--renderer')) {
      for (const lang of ['ja', 'en']) {
        const page = await newPage({ viewport: { width: 1280, height: 800 } });
        page.on('pageerror', (e) => errors.push(`target-icons/${lang}: ${e.message}`));
        try { await verifyTargetIcons(page, url, lang, TARGET, out); }
        catch (e) { errors.push(`target-icons/${lang}: ${e.stack}`); }
        await page.close();
      }
      for (const lang of ['ja', 'en']) {
        const page = await newPage({ viewport: { width: 1280, height: 800 } });
        page.on('pageerror', (e) => errors.push(`remove-target/${lang}: ${e.message}`));
        try { await verifyRemoveTarget(page, url, lang, TARGET); }
        catch (e) { errors.push(`remove-target/${lang}: ${e.stack}`); }
        await page.close();
      }
      for (const share of [false, true]) {
        const page = await newPage();
        await verifyOnboarding(page, url, share);
        await page.close();
      }
      for (const lang of ['ja', 'en']) {
        const page = await newPage({ viewport: { width: 1280, height: 800 } });
        page.on('pageerror', (e) => errors.push(`history-ai-setup/${lang}: ${e.message}`));
        const file = `history-ai-setup.${lang}.png`;
        await verifyHistoryAiSetup(page, url, lang, path.join(out, file));
        shots.push(file);
        await page.close();
      }
      for (const lang of ['ja', 'en']) {
        const page = await newPage({ viewport: { width: 1280, height: 800 } });
        page.on('pageerror', (e) => errors.push(`chat-rest/${lang}: ${e.message}`));
        const file = `chat-rest.${lang}.png`;
        try {
          await verifyChatRest(page, url, lang, path.join(out, file));
          shots.push(file);
        } catch (e) { errors.push(`chat-rest/${lang}: ${e.stack}`); }
        await page.close();
      }
      for (const lang of ['ja', 'en']) {
        const page = await newPage({ viewport: { width: 1440, height: 1000 } });
        page.on('pageerror', (e) => errors.push(`review/${lang}: ${e.message}`));
        await page.addInitScript(mock, { values: TARGET, props: { lang } });
        try {
          await verifyReviewFlow(page, url, lang, out);
          shots.push(...['range', 'range-narrow', 'guide-300', 'guide-420', 'guide-narrow', 'checklist-start', 'checklist', 'checklist-300', 'checklist-420', 'planning', 'queued', 'discovery', 'input-start-300', 'input-start-420', 'input-result-300', 'input-result-420', 'branch', 'branch-300', 'branch-420', 'setup', 'comparison', 'inspector-300', 'inspector-420', 'narrow', 'highlights-300', 'highlights-420', 'highlights-narrow', 'related-300', 'related-420', 'automatic', 'browser', 'narrow-results', 'narrow-browser', 'test-history', 'environment', 'environment-300', 'environment-420', 'environment-highlights', 'environment-result'].map((s) => `review-${s}.${lang}.png`));
        } catch (e) { errors.push(`review/${lang}: ${e.stack}`); }
        await page.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  writeFileSync(path.join(out, 'screens.json'), JSON.stringify({ shots, errors }, null, 2));
  console.log(`撮った画面: ${shots.length} 枚 → ${out}`);
  if (errors.length) {
    console.error(`ページのエラー:\n${errors.map((e) => `  ${e}`).join('\n')}`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
