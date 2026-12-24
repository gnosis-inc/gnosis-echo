// 紹介記事の写真（article-shots.mjs）に写すデモ。記事の例と同じ 1 つの PR「入力エラーを、欄のすぐ下に出す」を、架空の申請サービスで写す。
// 新しい申請の画面は直っているが、内容の修正の画面だけエラーがページの上に出たまま。関係するテスト 3 本は「空では通らない」ことを見ているので全部通る。
// 土台（変更・テスト・実行の記録の形）は LP のデモ（lp-demo.mjs）を使い、文とページだけを申請の話に替える。記事は日本語だけ
import { PAGE_CSS, ago, demoEcho } from './lp-demo.mjs';

const ORIGIN = 'https://apply.example.com';
const REASON = '取引先との打ち合わせの移動';

/** demoEcho が写す文。screens は確かめる画面 3 つ（2 つ目だけ期待と異なる） */
const X = {
  service: '申請サービス', other: '社内ポータル', admin: '管理者', member: '申請者',
  change: '入力エラーを、欄のすぐ下に出す', branch: 'feat/inline-errors',
  changes: [['申請の一覧を状態で絞り込む', 'feat/filter-status'], ['添付の上限を 20 MB にする', 'feat/attach-limit'], ['承認の通知メールの文面を直す', 'fix/approve-mail'], ['申請の下書きを自動で保存する', 'feat/auto-draft'], ['空の一覧に説明を出す', 'feat/empty-list']],
  done: 'AI の確認が終わりました', running: 'AI が画面と変更内容を確認中', wait: '人の対応が必要な項目があります',
  summary: '申請の入力に漏れがあるとき、エラーがページの上部ではなく、その欄のすぐ下に出るようになります。',
  screens: ['申請 › 新しい申請', '申請 › 内容の修正', '申請 › 一覧'],
  expected: '金額と理由の欄のすぐ下に、それぞれのエラーが出る',
  actual: ['金額と理由の欄のすぐ下に、それぞれのエラーが出ました', '欄の下には何も出ず、ページの上部に「入力内容を確認してください」とだけ出ます', '金額と理由を入れて登録すると、一覧の先頭に出ました'],
  mailJob: '',
  tests: [
    ['必須項目が空なら登録できない', '金額と理由が空のまま登録できない', '申請'], ['申請を登録すると一覧に出る', '登録した申請が一覧の先頭に出る', '申請'], ['申請者が登録し、管理者が承認する', '承認すると、申請者の一覧でも承認済みになる', '承認'],
    ['申請者には承認のボタンが出ない', '承認できるのは管理者だけ', '承認'], ['スマホの画面でも申請できる', 'スマホの幅でも入力して登録できる', '申請'],
  ],
  steps: ['「新しい申請」を開く', '金額と理由を入れる', '「登録する」を押す', '一覧の先頭に出る'],
  chatTitle: '入力エラーのテストを作る', ask: '入力漏れのエラーが欄のすぐ下に出ることを、これからも確かめたい。直して登録できるところまで見て。',
  tools: ['資料を読みました: 申請フォームの仕様書.pdf', '画面を読みました: 申請 › 新しい申請'], answer: '',
  mismatch: '確認の不一致', element: '要素が見つからない',
};

/** 確かめる画面ごとの、AI が PR から決めた操作・期待・理由（demoEcho の並び: 内容の修正 → 新しい申請 → 一覧） */
const CHECKS = [
  { path: '/requests/41/edit', sources: ['src/requests/edit.tsx', 'src/requests/errors.tsx'], steps: '登録済みの申請の修正を開き、金額と理由を空にして「保存する」を押す', expected: X.expected, reason: 'エラーの部品を、修正の画面でも使っているため' },
  { path: '/requests/new', sources: ['src/requests/form.tsx', 'src/requests/errors.tsx'], steps: '「新しい申請」を開き、金額と理由を空のまま「登録する」を押す', expected: X.expected, reason: 'エラーを出す場所を変えた画面のため' },
  { path: '/requests', sources: ['src/requests/validate.ts'], steps: '金額と理由を入れて「登録する」を押し、一覧を見る', expected: '登録した申請が、一覧の先頭に「承認待ち」で出る', reason: '入力の確認の処理が変わり、正しい入力も通るかを見るため' },
];
const FILES = ['src/requests/errors.tsx', 'src/requests/form.tsx', 'src/requests/edit.tsx', 'src/requests/validate.ts'].map((path) => ({ path, status: 'modified' }));

const CSS = `${PAGE_CSS}
label{display:block;font-weight:600;font-size:14px;margin:0 0 16px}label i{font-style:normal;font-size:12px;color:#b3342b;margin-left:8px}.in{display:block;font-weight:400;font-size:15px;border:1px solid #ccd8d2;border-radius:7px;padding:8px 12px;margin-top:5px;min-height:42px;background:#fff}.in.ng{border-color:#c8453b;background:#fdf4f3}label em{display:block;font-style:normal;font-weight:400;font-size:13px;color:#b3342b;margin-top:4px}
.form{padding:22px 24px 8px;max-width:620px}.r{grid-template-columns:2fr 1fr 1fr}.r>:nth-child(n){justify-self:start}.st{display:inline-block;border-radius:20px;padding:1px 12px;font-size:13px;background:#fff1d6;color:#8a5a00}.st.ok{background:#e2f3ec;color:#17614f}dl{display:grid;grid-template-columns:110px 1fr;gap:12px;padding:20px 24px}dt{color:#61736d}.alert{background:#fdf0ef;color:#a5312a;border:1px solid #f0c8c4;border-radius:8px;padding:10px 14px;margin-top:16px;max-width:780px}.new{float:right;margin:0}.alert.top{margin:0 0 16px;max-width:620px}`;

/** page: empty（新しい申請の入力漏れ）/ edit（内容の修正の入力漏れ。上にだけ出る）/ list（登録した後の一覧）/ detail（承認の画面） */
export function articlePage(page) {
  const admin = page === 'detail';
  const nav = admin ? ['ホーム', '承認', 'メンバー', '設定'] : ['ホーム', '申請', '設定'];
  const field = (name, value, error = '') => `<label>${name}<i>必須</i><span class="in ${error ? 'ng' : ''}">${value}</span>${error && `<em>${error}</em>`}</label>`;
  const form = (below) => `<div class="card form">${field('件名', '交通費の申請')}${field('金額', '', below ? '金額を入力してください' : '')}${field('理由', '', below ? '理由を入力してください' : '')}</div>`;
  const body = {
    detail: () => `<h1>申請の詳細</h1><p>内容を確かめて承認します。</p><div class="card"><dl><dt>件名</dt><dd>交通費の申請</dd><dt>申請した人</dt><dd>営業担当</dd><dt>金額</dt><dd>3,200 円</dd><dt>理由</dt><dd>${REASON}</dd><dt>状態</dt><dd><span class="st">承認待ち</span></dd></dl></div><button>承認する</button>`,
    list: () => `<button class="new">新しい申請</button><h1>申請</h1><p>自分が出した申請です。</p><div class="card"><div class="row r head"><span>件名</span><span>金額</span><span>状態</span></div>${[['交通費の申請', '3,200 円', 0], ['備品の購入', '12,800 円', 1], ['研修の参加費', '24,000 円', 1]].map(([n, y, ok]) => `<div class="row r"><span>${n}</span><span>${y}</span><span class="st ${ok ? 'ok' : ''}">${ok ? '承認済み' : '承認待ち'}</span></div>`).join('')}</div>`,
    empty: () => `<h1>新しい申請</h1><p>入力して登録すると、管理者に承認を頼みます。</p>${form(true)}<button>登録する</button>`,
    edit: () => `<h1>内容の修正</h1><p>承認される前の申請は、内容を直せます。</p><div class="alert top">入力内容を確認してください</div>${form(false)}<button>保存する</button>`,
  }[page]();
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><style>${CSS}</style><body><aside><b>申請サービス</b>${nav.map((n, i) => `<a class="${i === 1 ? 'on' : ''}">${n}</a>`).join('')}</aside><main>${body}</main></body></html>`;
}

const tab = (id, title, path, account) => ({ id, title, url: ORIGIN + path, loading: false, active: false, account, device: 'pc' });
const TABS = [tab('t1', X.screens[0], CHECKS[1].path, 'member'), tab('t2', X.screens[2], CHECKS[2].path, 'member'), tab('t3', '承認 › 申請の詳細', '/approvals/41', 'admin')];

/** どのタブを前に出しているか。more はそのタブに足すもの */
export function browserAt(values, id, more = {}) {
  const tabs = TABS.map((t) => (t.id === id ? { ...t, active: true, ...more } : t));
  const { url, title, account } = tabs.find((t) => t.active);
  const browser = { ...values.browserState, url, title, account, tabs };
  return { browserState: browser, browserOpen: browser, browserTab: browser };
}

/** AI が 1 つ目の画面を確かめている途中。前に出したタブに変更の印を付け、道具の窓「PR」に確かめる画面・操作・期待を出す */
export function checking(values) {
  const run = structuredClone(values.reviewRead);
  const [edit, first, list] = run.targets;
  run.targets = [first, edit, list];
  for (const t of run.targets) Object.assign(t, { results: [], evidence: [] });
  Object.assign(run.automation, { status: 'running', message: `AI が確認中: ${first.name}`, targetId: first.id });
  for (const t of run.automation.tests) t.state = 'pending';
  return { ...browserAt(values, 't1', { review: { key: 'pr', url: run.pr.url, label: '#128', title: X.change, run: run.id } }), reviewRead: run, reviewList: [] };
}

export function articleEcho(lang, shots, video) {
  const v = demoEcho(lang, { ...shots, bulk: shots.edit, saved: shots.empty, home: shots.list }, video, X);
  Object.assign(v, browserAt(v, 't1'));
  // 申請者を先に並べる
  v.getSession.reverse();
  v.getConfig.accounts.reverse();
  const { reviewRead: review } = v;
  review.targets.forEach((t, i) => {
    Object.assign(t, CHECKS[i], { reasons: CHECKS[i].sources });
    // AI の確認は、確かめた環境の版を特定できない。本物と同じく「判定保留」で残し、AI が見た結果は observed に持つ（review/automatic.ts）
    for (const r of t.results) Object.assign(r, { state: 'judgement', versionSource: 'unknown', evidence: t.evidence.map((e) => e.id) });
    for (const e of t.evidence) Object.assign(e, { url: ORIGIN + t.path, versionSource: 'unknown' });
  });
  Object.assign(review.settings, { after: ORIGIN, afterSha: '', role: 'member' });
  review.pr.files = FILES;
  Object.assign(review.automation, { account: 'member', skipped: [] });
  for (const t of review.automation.tests) t.state = 'passed';
  v.changeFiles = { body: '', files: FILES };
  Object.assign(v.changeList.changes[0].summary, { ai: 3, judgement: 0, tests: 3, testsPassed: 3 });
  // このブランチでも main でも、保存済みのテストは全部通っている
  v.testsList.forEach((t) => { t.last.status = 'passed'; });
  for (const run of v.listRuns) run.cases = run.cases.map((c) => ({ ...c, status: 'passed' }));
  // テストを作る会話: 頼む → 資料と画面を読む → 確認項目の候補
  const item = (no, title, accounts, features, more) => ({ no, title, request: '', reason: '', selected: true, accounts, features, ...more });
  const chat = v.chatOpen;
  chat.accountId = 'member';
  chat.messages[0].attachmentNames = ['申請フォームの仕様書.pdf'];
  Object.assign(chat.messages.at(-1), { text: undefined, card: {
    kind: 'plan', summary: '作る 4 件・保留 1 件',
    tests: [
      item('1', '新しい申請の入力漏れは、欄のすぐ下にエラーが出る', [X.member], ['申請']), item('2', '内容の修正の入力漏れも、欄のすぐ下にエラーが出る', [X.member], ['申請']),
      item('3', 'エラーを直すと、登録して一覧に出る', [X.member], ['申請']), item('4', '修正した申請を、管理者が承認できる', [X.member, X.admin], ['申請', '承認']),
    ],
    skipped: [item('5', '金額の上限を超えたらエラーになる', [X.member], ['申請'], { selected: false, reason: '仕様書に上限の金額が書かれていません' })],
  } });
  return v;
}
