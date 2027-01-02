// はじめるページ（/start/）の文言。アプリが初回に開き、つなぐもの → 触ってみる → 自分のサービス、の順に並べる。
// 「設定 → …」はアプリの画面の言葉と揃える（apps/desktop の辞書を変えたらここも直す）。

/**
 * つなぐものの並び。id はアプリへ渡すリンク（gnosis-echo://setup/<id>）と、アプリが知らせる状態の名前。
 * アプリ（apps/desktop/src/main/app/setup-page.ts）が同じ id を使う
 */
export const START_SETUP = ['repo', 'ai', 'account'];

/** 触ってみる所。id は試すページ（/try/）の節 */
export const START_TRY = ['form', 'login', 'network'];

export const START_TEXT = {
  ja: {
    title: 'echo へようこそ',
    pageTitle: 'echo をはじめる',
    description: 'echo を入れたあとの準備と、最初に触ってみる機能。',
    setupTitle: 'つなぐ',
    done: '接続済み',
    connect: 'つなぐ',
    change: '変更',
    at: '開く場所: ',
    setup: {
      repo: { title: 'GitHub・GitLab', body: 'リポジトリを取り込み、PR の変更を確かめる', where: '設定 → GitHub・GitLab' },
      ai: { title: 'AI', body: '操作や会話からテストを作る', where: '設定 → AI の接続' },
      account: { title: 'echo アカウント', body: '設定とログインを、ほかの PC と共有する', where: '設定 → アカウント', connect: 'サインイン', done: 'サインイン済み' },
    },
    later: 'どれも後からつなげます。',
    tryTitle: '触ってみる',
    try: {
      form: { title: 'テストを作る', body: 'フォームを 1 回送ると、その操作がテストになる' },
      login: { title: 'ログインを任せる', body: 'ログアウトしても、echo が入り直す' },
      network: { title: '通信を見る', body: '失敗した通信を、画面の横で確かめる' },
    },
    tryAll: 'ほかの機能も試す',
    ownTitle: '自分のサービスで始める',
    ownBody: 'URL を入れると、そのサービスのテスト先ができます。',
    own: '新しいテスト先',
    ownWhere: '左の欄の「＋ 新しいテスト先」',
    noApp: 'このページは echo の中で開くと、ボタンから設定へ進めます。',
    download: 'echo をダウンロード',
  },
  en: {
    title: 'Welcome to echo',
    pageTitle: 'Get started with echo',
    description: 'What to connect after installing echo, and what to try first.',
    setupTitle: 'Connect',
    done: 'Connected',
    connect: 'Connect',
    change: 'Change',
    at: 'Find it in: ',
    setup: {
      repo: { title: 'GitHub & GitLab', body: 'Import repositories and check the changes in a PR', where: 'Settings → GitHub & GitLab' },
      ai: { title: 'AI', body: 'Create tests from your actions and conversations', where: 'Settings → AI Connections' },
      account: { title: 'echo account', body: 'Share settings and logins with your other computers', where: 'Settings → Account', connect: 'Sign In', done: 'Signed in' },
    },
    later: 'You can connect any of these later.',
    tryTitle: 'Try it',
    try: {
      form: { title: 'Create a test', body: 'Send a form once, and those steps become a test' },
      login: { title: 'Leave logins to echo', body: 'Log out, and echo logs you back in' },
      network: { title: 'See the network', body: 'Check failed requests right beside the page' },
    },
    tryAll: 'Try more features',
    ownTitle: 'Start with your own service',
    ownBody: 'Enter a URL to create a test target for it.',
    own: 'New Test Target',
    ownWhere: '“+ New Test Target” in the left panel',
    noApp: 'Open this page inside echo to go to each setting from its button.',
    download: 'Download echo',
  },
};
