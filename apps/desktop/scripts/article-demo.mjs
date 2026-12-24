// 紹介記事の写真（article-shots.mjs）に写すデモ。記事の例と同じ「申請フォーム」の話を、架空の申請サービスで写す。
// 土台（変更・テスト・実行の記録の形）は LP のデモ（lp-demo.mjs）を使い、文とページだけを申請の話に替える。記事は日本語だけ
import { PAGE_CSS, ago, demoEcho } from './lp-demo.mjs';

const ORIGIN = 'https://apply.example.com';
const FAILED_TEST = '申請者が登録し、管理者が承認する';
const REASON = '取引先との打ち合わせの移動';

/** demoEcho が写す文。screens は変更の画面の 3 枚（2 枚目だけ想定と異なる） */
const X = {
  service: '申請サービス', other: '社内ポータル', admin: '管理者', member: '申請者',
  change: '申請フォームの金額と理由を必須にする', branch: 'feat/required-fields',
  changes: [['申請の一覧を状態で絞り込む', 'feat/filter-status'], ['添付の上限を 20 MB にする', 'feat/attach-limit'], ['承認の通知メールの文面を直す', 'fix/approve-mail'], ['申請の下書きを自動で保存する', 'feat/auto-draft'], ['空の一覧に説明を出す', 'feat/empty-list']],
  done: 'AI の確認が終わりました', running: 'AI が画面と変更内容を確認中', wait: '人の対応が必要な項目があります',
  summary: '申請フォームの「金額」と「理由」が必須になり、空のまま登録するとその場でエラーが出ます。同じ入力の確認は、申請を保存する処理すべてで使われるようになりました。',
  screens: ['申請 › 新しい申請', '承認 › 申請の詳細', '申請 › 一覧'],
  expected: '金額か理由が空ならエラーになり、入力すると登録できる',
  actual: ['空のまま登録するとエラーが出て、入力すると一覧に出ました', '「承認する」を押しても、状態が「承認待ち」のまま変わりません', '表示は変わっていません'],
  mailJob: '承認の通知メールを送る裏の処理',
  tests: [
    ['必須項目が空ならエラーになる', '金額と理由が空のまま登録できない', '申請'], [FAILED_TEST, '承認すると、申請者の一覧でも承認済みになる', '承認'], ['申請を登録すると一覧に出る', '登録した申請が一覧の先頭に出る', '申請'],
    ['申請者には承認のボタンが出ない', '承認できるのは管理者だけ', '承認'], ['スマホの画面でも申請できる', 'スマホの幅でも入力して登録できる', '申請'], ['遅い回線でも二重に登録されない', '読み込み中はもう一度押せない', '申請'],
  ],
  steps: ['「新しい申請」を開く', '金額と理由を入れて「登録する」を押す', '管理者で申請の詳細を開く', '「承認する」を押す'],
  chatTitle: '申請フォームのテストを作る', ask: '必須項目が空ならエラーになり、入力して登録すると一覧に表示されることを確かめたい。',
  tools: ['資料を読みました: 申請フォームの仕様書.pdf', '画面を読みました: 申請 › 新しい申請'], answer: '',
  mismatch: '確認の不一致', element: '要素が見つからない',
};

const CSS = `${PAGE_CSS}
label{display:block;font-weight:600;font-size:14px;margin:0 0 16px}label i{font-style:normal;font-size:12px;color:#b3342b;margin-left:8px}.in{display:block;font-weight:400;font-size:15px;border:1px solid #ccd8d2;border-radius:7px;padding:8px 12px;margin-top:5px;min-height:42px;background:#fff}.in.ng{border-color:#c8453b;background:#fdf4f3}label em{display:block;font-style:normal;font-weight:400;font-size:13px;color:#b3342b;margin-top:4px}
.form{padding:22px 24px 8px;max-width:620px}.r{grid-template-columns:2fr 1fr 1fr}.r>:nth-child(n){justify-self:start}.st{display:inline-block;border-radius:20px;padding:1px 12px;font-size:13px;background:#fff1d6;color:#8a5a00}.st.ok{background:#e2f3ec;color:#17614f}dl{display:grid;grid-template-columns:110px 1fr;gap:12px;padding:20px 24px}dt{color:#61736d}.alert{background:#fdf0ef;color:#a5312a;border:1px solid #f0c8c4;border-radius:8px;padding:10px 14px;margin-top:16px;max-width:780px}.new{float:right;margin:0}`;

/** page: empty（入力漏れのエラー）/ filled（入力した所）/ list（登録した後の一覧）/ detail（承認の画面）/ refused（承認が断られた） */
export function articlePage(page) {
  const admin = page === 'detail' || page === 'refused';
  const nav = admin ? ['ホーム', '承認', 'メンバー', '設定'] : ['ホーム', '申請', '設定'];
  const field = (name, value, error = '') => `<label>${name}<i>必須</i><span class="in ${error ? 'ng' : ''}">${value}</span>${error && `<em>${error}</em>`}</label>`;
  const filled = page === 'filled';
  const body = admin
    ? `<h1>申請の詳細</h1><p>内容を確かめて承認します。</p><div class="card"><dl><dt>件名</dt><dd>交通費の申請</dd><dt>申請した人</dt><dd>営業担当</dd><dt>金額</dt><dd>3,200 円</dd><dt>理由</dt><dd>${REASON}</dd><dt>状態</dt><dd><span class="st">承認待ち</span></dd></dl></div>${page === 'refused' ? '<div class="alert">承認できませんでした。金額と理由を入力してください。</div>' : ''}<button>承認する</button>`
    : page === 'list'
      ? `<button class="new">新しい申請</button><h1>申請</h1><p>自分が出した申請です。</p><div class="card"><div class="row r head"><span>件名</span><span>金額</span><span>状態</span></div>${[['交通費の申請', '3,200 円', 0], ['備品の購入', '12,800 円', 1], ['研修の参加費', '24,000 円', 1]].map(([n, y, ok]) => `<div class="row r"><span>${n}</span><span>${y}</span><span class="st ${ok ? 'ok' : ''}">${ok ? '承認済み' : '承認待ち'}</span></div>`).join('')}</div>`
      : `<h1>新しい申請</h1><p>入力して登録すると、管理者に承認を頼みます。</p><div class="card form">${field('件名', '交通費の申請')}${field('金額', filled ? '3,200' : '', filled ? '' : '金額を入力してください')}${field('理由', filled ? REASON : '', filled ? '' : '理由を入力してください')}</div><button>登録する</button>`;
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><style>${CSS}</style><body><aside><b>申請サービス</b>${nav.map((n, i) => `<a class="${i === 1 ? 'on' : ''}">${n}</a>`).join('')}</aside><main>${body}</main></body></html>`;
}

const SCREENS = { list: '/requests', new: '/requests/new', detail: '/approvals/41' };
const tab = (id, title, at, account) => ({ id, title, url: ORIGIN + SCREENS[at], loading: false, active: false, account, device: 'pc' });
const TABS = [tab('t1', X.screens[0], 'new', 'member'), tab('t2', X.screens[2], 'list', 'member'), tab('t3', X.screens[1], 'detail', 'admin')];

/** どのタブを前に出しているか */
export function browserAt(values, id) {
  const tabs = TABS.map((t) => ({ ...t, active: t.id === id }));
  const { url, title, account } = tabs.find((t) => t.active);
  const browser = { ...values.browserState, url, title, account, tabs };
  return { browserState: browser, browserOpen: browser, browserTab: browser };
}

export function articleEcho(lang, shots, video) {
  const v = demoEcho(lang, { ...shots, bulk: shots.refused, saved: shots.empty, home: shots.list }, video, X);
  Object.assign(v, browserAt(v, 't1'));
  // 申請者を先に並べる
  v.getSession.reverse();
  v.getConfig.accounts.reverse();
  // タグ: 毎回流すものは smoke、夜に流すものは nightly
  v.testsList.forEach((t, i) => Object.assign(t, { tags: i < 3 ? ['smoke'] : ['nightly'], accounts: i === 1 ? ['member', 'admin'] : ['member'] }));
  // main では毎晩通っていて、このブランチで初めて落ちた
  for (const run of v.listRuns.slice(1)) run.cases = run.cases.map((c) => ({ ...c, status: 'passed' }));
  // 変更: 写した画面の場所と、変わったファイル
  const at = [['/approvals/41', 'src/approvals/'], ['/requests/new', 'src/requests/'], ['/requests', 'src/requests/']];
  v.reviewRead.targets.forEach((t, i) => Object.assign(t, { path: at[i][0], sources: [at[i][1]] }));
  const files = ['src/requests/form.tsx', 'src/requests/validate.ts', 'src/approvals/detail.tsx', 'src/api/requests.ts', 'jobs/approve-mail.ts'].map((path) => ({ path, status: 'modified' }));
  v.reviewRead.pr.files = files;
  v.reviewRead.automation.skipped[0].file = files.at(-1).path;
  v.changeFiles = { body: '', files };
  // 落ちた 1 本の結果: 申請者が登録し、管理者の承認で止まった。AI の判定つき
  const { result } = v.loadResult;
  const caseId = v.testsList[1].id;
  const step = (i, more) => ({ ...result.steps[i], sourceNode: caseId, sourceTitle: FAILED_TEST, account: i < 2 ? 'member' : 'admin', screenshot: ['list', 'filled', 'detail', 'refused'][i], target: undefined, ...more });
  Object.assign(result, {
    caseId, title: FAILED_TEST, status: 'failed', videoFrame: { width: 1280, height: 500 },
    steps: [step(0), step(1), step(2), step(3), step(3, { index: 4, action: 'expectVisible', describe: '状態が「承認済み」になる', status: 'failed', tStartMs: 6000, tEndMs: 7400, error: '「承認済み」が見つかりません' })],
    diagnosis: {
      category: 'product', status: 'pending', model: 'm', at: ago(8), fixes: [],
      summary: '承認の処理が断られ、申請が「承認待ち」のまま残っています。今回足した必須の確認が、承認するときにも働いているようです。',
      evidence: '「承認する」を押した直後の通信が 422 で返り、画面に「金額と理由を入力してください」と出ています。この申請には、どちらも入力されています。',
    },
  });
  // テストを作る会話: 頼む → 資料と画面を読む → 確認項目の候補
  const item = (no, title, accounts, features, more) => ({ no, title, request: '', reason: '', selected: true, accounts, features, ...more });
  const chat = v.chatOpen;
  chat.accountId = 'member';
  chat.messages[0].attachmentNames = ['申請フォームの仕様書.pdf'];
  Object.assign(chat.messages.at(-1), { text: undefined, card: {
    kind: 'plan', summary: '作る 4 件・保留 1 件',
    tests: [
      item('1', X.tests[0][0], [X.member], ['申請']), item('2', X.tests[2][0], [X.member], ['申請']),
      item('3', FAILED_TEST, [X.member, X.admin, X.member], ['申請', '承認']), item('4', X.tests[3][0], [X.member], ['承認']),
    ],
    skipped: [item('5', '金額の上限を超えたらエラーになる', [X.member], ['申請'], { selected: false, reason: '仕様書に上限の金額が書かれていません' })],
  } });
  return v;
}
