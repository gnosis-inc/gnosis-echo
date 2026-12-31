// LP の画面（lp-shots.mjs）に写すデモ。架空のタスク管理サービス「Tasks」と、その変更・テスト・実行の記録。
// 実在の会社・人・サービスは出さない（アドレスは予約された example.com、名前は役割だけ）。日時は撮るたびに変わらないよう固定する
import { HOME } from './screens.mjs';

/** 撮る画面の「今」。「2 時間前」などの表示も固定するため、demo-shots.mjs がページの時計をこれにする */
export const NOW = '2026-12-22T02:30:00.000Z';
export const ago = (minutes) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
const ORIGIN = 'https://tasks.example.com';

const TEXT = {
  ja: {
    service: 'タスク管理', other: '社内ポータル', admin: '管理者', member: 'メンバー',
    nav: ['ホーム', 'タスク', 'メンバー', '設定'],
    notify: '通知', notifyLead: '受け取りたいお知らせを選びます。', email: 'メール', app: 'アプリ',
    kinds: [['担当になったとき', 'タスクの担当に選ばれたら知らせます'], ['コメントが付いたとき', '自分のタスクへのコメントを知らせます'], ['期限が近づいたとき', '期限の前日に知らせます'], ['週のまとめ', '月曜の朝に 1 通送ります']],
    save: '変更を保存', saved: '通知の設定を保存しました',
    members: 'メンバー', bulkLead: '3 人を選んでいます', role: '役割', mail: 'メール通知', state: '状態', active: '利用中',
    people: ['デザイン担当', '開発担当', '営業担当', 'サポート担当', '経理担当'], roles: ['管理者', '編集者', '閲覧者'], on: 'オン', off: 'オフ', apply: 'まとめて適用',
    home: '今週のタスク', cols: ['これから', '進行中', '完了'], tasks: [['申し込みフォームの文言', '料金ページの確認'], ['通知設定の見直し', 'オンボーディングの図'], ['ヘルプの検索', '請求書の書式']],
    change: '通知設定は変えた項目だけ保存する', branch: 'feat/notification-save',
    changes: [['メンバーの招待を複数人まとめて送れるようにする', 'feat/bulk-invite'], ['タスクをドラッグで並び替える', 'feat/drag-sort'], ['期限の色分けを直す', 'fix/due-color'], ['検索の結果に完了したタスクも出す', 'feat/search-done'], ['空の一覧に説明を出す', 'feat/empty-list']],
    done: 'AI の確認が終わりました', running: 'AI が画面と変更内容を確認中', wait: '人の対応が必要な項目があります',
    summary: '通知の設定を保存すると、変えた項目だけが保存されるようになります。別の画面で同時に変えた設定を、古い値で上書きしなくなります。メンバーの一括編集でも、通知をまとめて切り替えられます。',
    screens: ['設定 › 通知', 'メンバー › 一括編集', 'ホーム'],
    expected: '変えた項目だけが保存され、「保存しました」が出る',
    actual: ['「コメントが付いたとき」のメールだけを変えて保存でき、ほかの設定は変わりませんでした', '通知を変えて保存すると、同時に変えた役割が元に戻ります', '表示は変わっていません'],
    mailJob: '通知メールを送る裏の処理',
    tests: [['通知設定を変えて保存する', '変えた項目だけが保存され、開き直しても残る', '通知'], ['メンバーをまとめて編集する', '役割と通知を一度に変えられる', 'メンバー'], ['ログインしてホームを開く', '今週のタスクが出る', 'ログイン'], ['タスクを作って担当を決める', '一覧の先頭に出て、担当に知らせが届く', 'タスク'], ['スマホで一覧が崩れない', 'スマホの幅でも行が読める', '一覧']],
    steps: ['「設定」を開く', '「コメントが付いたとき」のメールをオフにする', '「変更を保存」を押す', '「通知の設定を保存しました」が出る'],
    chatTitle: '通知設定の変更を確かめる', ask: 'この変更で、触っておいたほうがいい画面はどこ？',
    tools: ['変更の差分を読みました: 5 ファイル', '画面を読みました: 設定 › 通知', '画面を読みました: メンバー › 一括編集'],
    answer: 'まず「メンバー › 一括編集」を見てください。通知を変えて保存すると、同時に変えた役割が元に戻ります。\n「設定 › 通知」は想定どおりでした。',
    mismatch: '確認の不一致', element: '要素が見つからない',
  },
  en: {
    service: 'Tasks', other: 'Intranet', admin: 'Admin', member: 'Member',
    nav: ['Home', 'Tasks', 'Members', 'Settings'],
    notify: 'Notifications', notifyLead: 'Choose what you want to hear about.', email: 'Email', app: 'App',
    kinds: [['Assigned to me', 'When a task is assigned to you'], ['New comments', 'When someone comments on your task'], ['Due soon', 'The day before a task is due'], ['Weekly summary', 'One email on Monday morning']],
    save: 'Save changes', saved: 'Notification settings saved',
    members: 'Members', bulkLead: '3 selected', role: 'Role', mail: 'Email', state: 'Status', active: 'Active',
    people: ['Design', 'Engineering', 'Sales', 'Support', 'Accounting'], roles: ['Admin', 'Editor', 'Viewer'], on: 'On', off: 'Off', apply: 'Apply to all',
    home: 'This week', cols: ['To do', 'In progress', 'Done'], tasks: [['Sign-up form wording', 'Check the pricing page'], ['Review notifications', 'Onboarding diagram'], ['Help search', 'Invoice layout']],
    change: 'Save only the notification settings that changed', branch: 'feat/notification-save',
    changes: [['Invite several members at once', 'feat/bulk-invite'], ['Sort tasks by dragging', 'feat/drag-sort'], ['Fix the due date colors', 'fix/due-color'], ['Include finished tasks in search', 'feat/search-done'], ['Explain the empty list', 'feat/empty-list']],
    done: 'AI review finished', running: 'AI is checking the page and changes', wait: 'Some items need your attention',
    summary: 'Saving notification settings now saves only the items you changed, so it no longer overwrites a setting changed elsewhere with an old value. You can also switch notifications for several members at once in bulk edit.',
    screens: ['Settings › Notifications', 'Members › Bulk edit', 'Home'],
    expected: 'Only the changed item is saved, and a “saved” message appears',
    actual: ['Changed only the email for “New comments” and saved it. The other settings stayed the same', 'Saving a notification change reverts the role changed at the same time', 'Nothing changed on this screen'],
    mailJob: 'Background job that sends the emails',
    tests: [['Change and save notification settings', 'Only the changed item is saved and it stays after reopening', 'Notifications'], ['Edit several members at once', 'Role and notifications change together', 'Members'], ['Sign in and open Home', 'This week’s tasks appear', 'Sign-in'], ['Create a task and assign it', 'It appears first in the list and the assignee is notified', 'Tasks'], ['The list holds up on a phone', 'Rows stay readable at phone width', 'List']],
    steps: ['Open “Settings”', 'Turn off email for “New comments”', 'Press “Save changes”', '“Notification settings saved” appears'],
    chatTitle: 'Notification change', ask: 'Which screens should I try for this change?',
    tools: ['Read the diff: 5 files', 'Read the screen: Settings › Notifications', 'Read the screen: Members › Bulk edit'],
    answer: 'Start with “Members › Bulk edit”. Saving a notification change there reverts the role you changed at the same time.\n“Settings › Notifications” worked as expected.',
    mismatch: 'Check did not match', element: 'Element not found',
  },
};

// ---- デモのサービスの画面（echo のブラウザに出るページと、証拠の写し・録画の元） ----

export const PAGE_CSS = `*{box-sizing:border-box;margin:0}body{font:15px/1.6 -apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;color:#22312d;background:#f6f8f6;display:flex;min-height:100vh}
aside{width:176px;flex:none;background:#17453b;color:#cfe3dc;padding:22px 14px}aside b{display:block;color:#fff;font-size:17px;padding:0 10px 18px}aside a{display:block;padding:8px 10px;border-radius:7px;margin-bottom:3px}aside a.on{background:#2a6657;color:#fff}
main{flex:1;min-width:0;padding:28px 34px}h1{font-size:23px;line-height:1.4}main>p{color:#61736d;margin:2px 0 18px}.card{background:#fff;border:1px solid #dfe7e2;border-radius:11px;max-width:780px;overflow:hidden}
.row{display:grid;grid-template-columns:1fr 74px 74px;align-items:center;padding:13px 20px;border-top:1px solid #ebf0ed}.row:first-child{border:0}.row.head{padding-block:8px;color:#61736d;font-size:13px;background:#fafcfa}.row small{display:block;color:#71827c;font-size:13px}.row>:nth-child(n+2){justify-self:center}
i.sw{display:block;width:38px;height:22px;border-radius:11px;background:#c5d0cb;position:relative}i.sw::after{content:"";position:absolute;left:3px;top:3px;width:16px;height:16px;border-radius:50%;background:#fff}i.sw.on{background:#23806a}i.sw.on::after{left:19px}
button{font:inherit;font-weight:600;background:#23806a;color:#fff;border:0;border-radius:8px;padding:9px 20px;margin-top:18px}.toast{display:inline-block;margin-left:14px;background:#e2f3ec;color:#17614f;border-radius:8px;padding:8px 14px}
.m{grid-template-columns:28px 1.4fr 1fr 1fr 1fr}.m>:nth-child(n){justify-self:start}.box{width:17px;height:17px;border:1.5px solid #9fb0a9;border-radius:4px}.box.on{background:#23806a;border-color:#23806a}.sel{border:1px solid #ccd8d2;border-radius:6px;padding:2px 11px;background:#fff}.picked{background:#f0f8f4}
.cols{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:18px}.cols section{background:#eaf0ec;border-radius:11px;padding:13px}.cols h2{font-size:14px;margin-bottom:9px}.cols div{background:#fff;border:1px solid #dfe7e2;border-radius:8px;padding:12px 13px;margin-bottom:9px}`;

/** page: home / notify（saved・off で保存の前後）/ bulk */
export function demoPage(lang, page, { off = false, saved = false } = {}) {
  const x = TEXT[lang];
  const sw = (on) => `<i class="sw ${on ? 'on' : ''}"></i>`;
  const body = page === 'notify'
    ? `<h1>${x.notify}</h1><p>${x.notifyLead}</p><div class="card"><div class="row head"><span></span><span>${x.email}</span><span>${x.app}</span></div>${x.kinds.map(([name, note], i) => `<div class="row"><span>${name}<small>${note}</small></span>${sw(i === 1 ? !off : i !== 2)}${sw(i !== 3)}</div>`).join('')}</div><button id="save">${x.save}</button>${saved ? `<span class="toast">${x.saved}</span>` : ''}`
    : page === 'bulk'
      ? `<h1>${x.members}</h1><p>${x.bulkLead}</p><div class="card"><div class="row m head"><span></span><span>${x.members}</span><span>${x.role}</span><span>${x.mail}</span><span>${x.state}</span></div>${x.people.map((name, i) => `<div class="row m ${i < 3 ? 'picked' : ''}"><span class="box ${i < 3 ? 'on' : ''}"></span><span>${name}</span><span class="sel">${x.roles[i === 0 ? 0 : i < 3 ? 1 : 2]}</span><span class="sel">${i < 3 ? x.on : x.off}</span><span>${x.active}</span></div>`).join('')}</div><button>${x.apply}</button>`
      : `<h1>${x.home}</h1><div class="cols">${x.cols.map((c, i) => `<section><h2>${c}</h2>${x.tasks[i].map((task) => `<div>${task}</div>`).join('')}</section>`).join('')}</div>`;
  const at = page === 'home' ? 0 : page === 'bulk' ? 2 : 3;
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8"><style>${PAGE_CSS}</style><body><aside><b>Tasks</b>${x.nav.map((n, i) => `<a class="${i === at ? 'on' : ''}">${n}</a>`).join('')}</aside><main>${body}</main></body></html>`;
}

// ---- echo の中身（window.echo の返り値） ----

const HEAD = '3f9c1e7'.padEnd(40, '0');
const CHANGE_ID = '1b4f2c7e-0000-4000-8000-000000000001';
const REVIEW_ID = '1b4f2c7e-0000-4000-8000-000000000011';
const TEST_ID = 'save-notifications';
const runId = (minutes) => ago(minutes).replace(/[:.]/g, '-');

/** shots はデモの画面の写し（data URL）: home / notify / off / saved / bulk。video は録画（base64 の webm。demo-shots.mjs がバイト列にして渡す）。x は写す文（紹介記事は別の文で使う） */
export function demoEcho(lang, shots, video, x = TEXT[lang]) {
  const project = { path: '/tmp/echo-demo/tasks', name: x.service, baseUrl: ORIGIN };
  const recipe = { saved: true, auto: true, user: true, totp: false };
  const tabs = [
    { id: 't1', title: x.screens[1], url: `${ORIGIN}/members/bulk`, loading: false, active: true, account: 'admin', device: 'pc' },
    { id: 't2', title: x.screens[0], url: `${ORIGIN}/settings/notifications`, loading: false, active: false, account: 'admin', device: 'pc' },
    { id: 't3', title: x.screens[2], url: `${ORIGIN}/`, loading: false, active: false, account: 'member', device: 'pc' },
  ];
  const browser = {
    open: true, account: 'admin', device: 'pc', url: tabs[0].url, title: tabs[0].title, favicon: null, loading: false, canGoBack: true, canGoForward: false, consoleErrors: 0, failedRequests: 0,
    tabs, verify: null, diff: null, conditions: {}, autoLogin: null, savedLogin: null, codeNeed: false, savePrompt: null, passkey: null, netRules: 0, zoom: 100, find: null,
  };
  const change = (n, title, branch, state, message, minutes, summary) => ({
    id: n === 0 ? CHANGE_ID : `1b4f2c7e-0000-4000-8000-00000000010${n}`, at: ago(minutes), url: `https://github.com/example/tasks/pull/${128 - n}`, head: n === 0 ? HEAD : String(n).repeat(40), label: `#${128 - n}`, title, branch,
    root: project.path, baseUrl: ORIGIN, trigger: 'hook', ...(state === 'idle' ? {} : { run: n === 0 ? REVIEW_ID : `1b4f2c7e-0000-4000-8000-00000000011${n}` }), state, message, current: true, ...(summary ? { summary } : {}), ...(n === 0 ? { seen: [] } : {}),
  });
  const states = [
    ['running', x.running, 34, { ai: 4, human: 0, judgement: 0, tests: 0, testsPassed: 0 }],
    ['waiting', x.wait, 150, { ai: 2, human: 1, judgement: 0, tests: 0, testsPassed: 0 }],
    ['done', x.done, 320, { ai: 1, human: 0, judgement: 0, tests: 3, testsPassed: 3 }],
    ['idle', '', 410, null],
    ['idle', '', 430, null],
  ];
  const changes = [
    change(0, x.change, x.branch, 'done', x.done, 12, { ai: 3, human: 0, judgement: 0, tests: 3, testsPassed: 2 }),
    ...x.changes.map(([title, branch], i) => change(i + 1, title, branch, ...states[i])),
  ];
  // 最後の 1 つは、まだ push していない手元のコミット（PR が無い）
  const local = '8d20b4e'.padEnd(40, '0');
  Object.assign(changes.at(-1), { url: `echo-change:${local}`, head: local, label: '8d20b4e' });
  const pull = (c, i) => ({ url: c.url, number: 128 - i, title: c.title, state: 'open', draft: false, source: c.branch, target: 'main', updatedAt: c.at, author: i % 2 ? 'dev-b' : 'dev-a' });
  const range = { id: '11111111-1111-4111-8111-111111111111', at: ago(60) };
  const flow = {
    candidates: [{ ...range, from: 'v2.4', to: 'main', changes: 6, superseded: false }],
    selected: { ...range, from: { input: 'v2.4', sha: 'a'.repeat(40) }, to: { input: 'main', sha: 'b'.repeat(40) }, changes: [], rows: { rows: 24, required: 3, unchanged: 21 }, changedScreens: [], screensWithoutRows: [] },
  };
  const evidence = (id, image) => [{ id, side: 'after', at: ago(12), url: ORIGIN, sha: HEAD, versionSource: 'user', image, width: 1280, height: 800, conditions: '', history: [] }];
  const target = (id, name, path, sources, image, state, actual, expected = '') => ({ id, name, path, sources, steps: '', expected, reason: '', reasons: [], evidence: evidence(id, image), results: [{ at: ago(12), state, actual, evidence: [], method: 'ai', observed: state, versionSource: 'user' }] });
  const files = ['src/settings/notifications.tsx', 'src/members/bulk-edit.tsx', 'src/api/notifications.ts', 'src/ui/toast.tsx', 'jobs/notify-mail.ts'].map((path) => ({ path, status: 'modified' }));
  const review = {
    id: REVIEW_ID, at: ago(12), unmapped: [],
    pr: { url: changes[0].url, repo: 'example/tasks', number: 128, title: x.change, head: HEAD, base: 'c'.repeat(40), ancestor: 'c'.repeat(40), change: { branch: x.branch }, files },
    settings: { after: ORIGIN, afterSha: HEAD, role: 'admin', data: '', screens: [] },
    targets: [
      target('bulk', x.screens[1], '/members/bulk', ['src/members/'], shots.bulk, 'different', x.actual[1]),
      target('notify', x.screens[0], '/settings/notifications', ['src/settings/'], shots.saved, 'expected', x.actual[0], x.expected),
      target('home', x.screens[2], '/', ['src/ui/'], shots.home, 'expected', x.actual[2]),
    ],
    automation: { status: 'done', message: x.done, model: 'm', account: 'admin', skipped: [{ file: 'jobs/notify-mail.ts', reason: x.mailJob }], tests: x.tests.slice(0, 3).map(([title], i) => ({ id: `t${i}`, title, reason: '', state: i === 1 ? 'failed' : 'passed' })), log: [] },
  };
  const RUN = runId(9);
  const tests = x.tests.map(([title, purpose, feature], i) => {
    const id = i === 0 ? TEST_ID : `test-${i}`;
    const last = { runId: RUN, status: i === 1 ? 'failed' : 'passed' };
    return { id, title, purpose, features: [feature], accounts: ['admin'], units: 2, problems: [], warnings: [], tags: i < 3 ? ['smoke'] : [], last, items: [{ key: id, last }], route: { screens: [], hands: [], failedScreens: [], failedHands: [] } };
  });
  const run = (id, extra) => ({ runId: id, startedAt: ago(9), finishedAt: ago(8), baseUrl: ORIGIN, branch: x.branch, cases: tests.map((t) => ({ caseId: t.id, status: t.last.status })), ...extra });
  const steps = x.steps.map((describe, i) => ({
    index: i, action: ['click', 'click', 'click', 'expectVisible'][i], describe, status: 'passed', tStartMs: i * 1500, tEndMs: i * 1500 + 900, sourceNode: TEST_ID, sourceTitle: x.tests[0][0], account: 'admin', screenshot: ['home', 'notify', 'off', 'saved'][i],
    target: [{ x: 1.1, y: 23.6, w: 11.6, h: 5 }, { x: 64.1, y: 36.7, w: 3, h: 2.8 }, { x: 16.4, y: 61.8, w: 10, h: 5.3 }, { x: 27.7, y: 61.8, w: 18, h: 5.3 }][i],
  }));
  const chat = {
    id: 'c1', title: x.chatTitle, createdAt: ago(10), updatedAt: ago(9), accountId: 'admin', phase: 'idle', lastEnd: 'done',
    messages: [
      { id: 'm1', at: ago(10), role: 'user', text: x.ask },
      ...x.tools.map((text, i) => ({ id: `m${i + 2}`, at: ago(10), role: 'ai', card: { kind: 'tool', text, ok: true } })),
      { id: 'm9', at: ago(9), role: 'ai', text: x.answer },
    ],
  };
  const git = { prefix: '', branch: x.branch, head: HEAD, upstream: `origin/${x.branch}`, ahead: 0, behind: 0, defaultBranch: 'main', remote: 'origin', staged: [], unstaged: [], conflicts: [] };
  return {
    ...HOME,
    getSettings: { project, runConcurrency: 3, trackers: 'block' },
    sessionTree: [{ path: project.path, name: x.service, current: true }, { path: '/tmp/echo-demo/portal', name: x.other, current: false }],
    getSession: [{ id: 'admin', label: x.admin }, { id: 'member', label: x.member }].map((a) => ({ ...a, saved: true, savedAt: ago(60), autoLogin: recipe, passkeys: [] })),
    getConfig: { name: x.service, baseUrl: ORIGIN, localBaseUrl: null, devices: ['pc'], browser: 'chromium', browsers: ['chromium'], viewport: { width: 1280, height: 800 }, stepTimeoutMs: 15000, timeoutMs: 15000, accounts: [{ id: 'admin', label: x.admin }, { id: 'member', label: x.member }] },
    browserState: browser, browserOpen: browser, browserTab: browser, browserVisible: true, browserHistory: [], netRules: [],
    originConfirmed: true, authStatus: { configured: true, user: null }, updateStatus: null,
    getNotifications: { awaiting: true, finished: true, sound: true }, getStorage: { quotaMB: 2000, usedMB: 120, runs: 4 }, getIdentity: { name: '', hostLabel: '' }, getTelemetry: { optedIn: false, enabled: false },
    connectionsStatus: [], listRefs: [], aiConnections: [], commonLogins: [], netList: [], inboxesList: [], notesList: [], authenticators: [],
    filesList: { files: [], received: [], missing: [] }, secretsStatus: { keyring: true, secrets: [] },
    gitStatus: git, gitFetch: git,
    changeAuto: { auto: true, merge: true, commit: true }, changeList: { auto: true, changes }, changeRemote: { items: changes.slice(0, -1).map(pull) }, reviewFlow: flow,
    reviewRead: review, changeFiles: { body: '', files }, changeSummary: x.summary,
    testsList: tests,
    listRuns: [run(RUN, { trigger: 'manual' }), ...[1450, 2890, 4330].map((m) => run(runId(m), { trigger: 'schedule', branch: 'main' }))],
    runStats: { days: 30, since: ago(43200), until: NOW, runs: 48, total: { key: '', label: '', passed: 221, failed: 14, stopped: 0, rate: 221 / 235, reasons: [{ reason: 'mismatch', label: x.mismatch, count: 9 }, { reason: 'element', label: x.element, count: 5 }] }, byTest: [], byDevice: [] },
    loadResult: { result: { caseId: TEST_ID, title: x.tests[0][0], status: 'passed', startedAt: ago(9), finishedAt: ago(8), video: 'video.webm', videos: { admin: 'video.webm' }, videoStartMs: 0, steps }, video },
    chatList: [{ id: chat.id, title: chat.title, createdAt: chat.createdAt, updatedAt: chat.updatedAt, phase: 'idle', messageCount: chat.messages.length, asking: false }],
    chatOpen: chat, chatGet: chat,
  };
}
