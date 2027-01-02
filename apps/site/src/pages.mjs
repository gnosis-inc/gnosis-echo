// ページの枠と各ページの HTML。値はすべて esc() を通してから埋め込む（記事本文の html だけは marked の出力）。
// 日本語は今の URL のまま、英語は /en/ の下。文言は TEXT に言語ごとに置き、site.lang で選ぶ。
import { config, github } from '../site.config.mjs';
import { START_SETUP, START_TEXT, START_TRY } from './start-text.mjs';
import { TRY_LOGIN, TRY_SECTIONS, TRY_READABLE_TEXT, TRY_TEXT } from './try-text.mjs';

export const LANGS = ['ja', 'en'];

/** サイト内のパスを言語の置き場に寄せる（ja は '/help/' のまま、en は '/en/help/'）。 */
export const localPath = (lang, p) => (lang === 'en' ? `/en${p}` : p);

export const SECTIONS = [
  { id: 'start', label: { ja: 'はじめる', en: 'Get started' } },
  { id: 'guide', label: { ja: '使い方', en: 'Guides' } },
  { id: 'trouble', label: { ja: '困ったとき', en: 'Troubleshooting' } },
  { id: 'reference', label: { ja: 'リファレンス', en: 'Reference' } },
];

export const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const releasesLatest = github(config.releasesRepo, '/releases/latest');
const releasesAll = github(config.releasesRepo, '/releases');
const issuesNew = github(config.sourceRepo, '/issues/new');
const discussions = github(config.sourceRepo, '/discussions');
const mailto = `mailto:${config.supportEmail}`;

/** 文言の中の <code>（コマンド・パス）と <em>（紫にする言葉）だけを残してほかはエスケープする（TEXT は手で書いた固定の文なので、許すのはこの 2 つだけ）。 */
const rich = (s) => esc(s).replace(/&lt;(\/?)(code|em)&gt;/g, '<$1$2>');

const TEXT = {
  ja: {
    searchLabel: 'ヘルプを検索',
    searchPlaceholder: 'ヘルプを検索（例：ログイン、警告）',
    skip: '本文へ移動',
    home: 'echo ホーム',
    mainNav: 'メイン',
    navDownload: 'ダウンロード',
    navHelp: '使い方',
    navReleases: 'リリースノート',
    server: 'サーバー版',
    soon: '準備中',
    switchLang: 'English',
    operator: '運用会社：',
    company: '合同会社gnosis',
    source: 'ソースコード',
    dataLocation: 'データの扱い',
    contact: 'お問い合わせ',
    terms: '利用規約',
    privacy: 'プライバシーポリシー',
    pricing: '料金',
    commerce: '特定商取引法に基づく表記',
    report: '不具合を報告',
    otherFormats: 'ほかの形式',
    pastVersions: '過去のバージョン',
    downloadTitle: 'echo を<em>無料で始める</em>',
    soonLead: '公開に向けて準備しています。',
    latest: '最新版',
    releaseNotes: 'この版の変更点',
    phone: 'echo は macOS と Windows 向けのアプリです。スマートフォンにはインストールできません。このページのリンクを PC と共有できます。',
    share: 'このページのリンクを共有',
    copyLink: 'リンクをコピー',
    afterTitle: 'インストール後の手順',
    startupWarnings: '初回起動時の注意',
    seeSteps: '手順を見る',
    kind: (k) => `（${k}）`,
    downloads: {
      win: {
        button: 'Windows 版をダウンロード',
        kind: 'インストーラ .exe',
        meta: 'Windows 10 / 11（x64）· 管理者権限は不要 · 自動更新あり',
        alts: [{ asset: 'win-portable', name: 'ポータブル版 .exe', note: 'インストール不要・更新は手動' }],
        limit: 'Windows 版は動作確認を進めている段階です。',
      },
      mac: {
        button: 'Mac 版をダウンロード',
        kind: '.dmg',
        meta: 'macOS 13 以降・Apple Silicon（M1 以降）· 自動更新あり',
        alts: [{ asset: 'mac-zip', name: '.zip', note: '展開してそのまま使う' }],
        limit: 'Intel Mac には対応していません。',
      },
    },
    goals: [
      ['first-test', 'はじめてのテストを作る', '操作を記録する / AI に作らせる'],
      ['login', 'ログインが必要なサービス', '2 段階認証があっても一度手でログインして保存'],
      ['results', '結果を見る', '録画・スクショ・trace の見方'],
      ['ai-fix', '失敗したテストを直す', '「AI にテストを直させる」の使い方'],
      ['accounts', '複数のアカウントで試す', '管理者・一般ユーザーなどを分けて走らせる'],
      ['references', '設計書やソースを読ませる', 'AI が参照する資料をつなぐ'],
      ['cli', 'CLI・LLM から使う', 'gnosis-echo コマンドと agent-context'],
      ['share', 'チームで共有する', 'テストをファイルとして Git で管理'],
    ],
    serverWaitlist: '公開時は先行登録いただいた方から順にご案内します。',
    serverUndecided: '公開時期は未定です。現在、サインイン機能は利用できません。',
    waitlist: '先行登録する',
    signinSoon: 'サインイン（準備中）',
    waitlistNote: '登録にはメールアドレスが必要です',
    signinNote: 'サーバー版の公開後に利用できます',
    serverTitle: 'サーバー版は現在開発中です',
    serverLead: 'テスト結果や共有機能を一元管理するサーバー版を開発しています。',
    serverProgress: '開発状況を見る',
    heroTitle: '変更を、AI と理解する<span>。</span>',
    lead: '変更点を AI が整理。関係する画面をその場で開いて、動きを確かめられます。確認の手間を減らす、オープンソースのデスクトップアプリです。',
    heroDownload: { mac: 'Mac 版をダウンロード', win: 'Windows 版をダウンロード' },
    heroOther: 'ほかの OS・形式',
    heroNoteSoon: 'ソースコードは次のリリースで公開します。',
    heroAlt: '変更を開いた echo の画面。確認の結果と変わった画面が並び、右下の echo のペットと変更について会話している',
    troublesTitle: 'よくある困りごと',
    troubles: [
      ['差分が長くて、<em>読むだけで時間がかかる</em>', 'ファイルをまたいだ変更を上から順に追っていると、何が変わったのかをつかむ前に時間が過ぎてしまいます。'],
      ['<em>どの画面に影響するのか</em>、分からない', 'コードを読んでも、実際の画面のどこが変わるのかは見えません。確かめる画面を探すところから始まります。'],
      ['<em>同じ確認</em>を、毎回手作業で繰り返す', '変更のたびにログインして、画面を開いて、同じ操作をする。忙しいときほど、確認が後回しになります。'],
    ],
    flowTitle: 'echo でできること',
    flow: [
      ['read', 'working', '変更の内容を、<em>AI の説明でつかむ</em>', 'AI が差分を読み、何が変わったのか、どの画面に関係するのかをわかりやすい言葉でまとめます。', '何が変わったかの要約と、変わった画面ごとの AI の確認結果'],
      ['look', 'waiting', '関係する画面を開いて、<em>動きを確かめる</em>', '保存したログイン状態のまま、echo のブラウザに対象の画面が開きます。操作を AI に任せることもできます。', '変更に関係する画面を echo のブラウザで開き、下の欄で想定どおりかを判断するところ'],
      ['keep', 'happy', '確かめた操作を、<em>テストに残す</em>', '確かめた操作はテストとして残り、次からは同じ手順を自動で実行できます。録画やスクリーンショットで結果を見返せます。', 'テストの一覧と、そのうち 1 本の結果。実行の履歴、録画、trace を開くボタンがある'],
    ],
    toolsTitle: '機能一覧',
    tools: [
      ['users', '複数のアカウント', '役割ごとにログインを保存。申請者が登録し、管理者が承認する流れも確かめられます。', 'accounts'],
      ['lock', '2 段階認証・パスキー', '認証アプリのコードを自動で入力できます。パスキーを使ったログインにも対応しています。', 'login'],
      ['video', '録画・スクリーンショット・trace', '失敗した瞬間の画面と通信を追えます。AI が原因を切り分けて修正案を示し、適用するかは人が決めます。', 'results'],
      ['shield', 'PR / MR のリスク判定', 'AI が変更を読み、セキュリティ・課金・認証など、人の判断が必要な変更を拾います。', null],
      ['phone', 'スマホの画面', '端末エミュレーションでスマホの表示を試せます。遅い回線での動きも確かめられます。', null],
      ['doc', '仕様書・ソースを読ませる', '設計書や検証シート、対象リポジトリのソースを AI が参照して、確認項目を決めます。', 'references'],
      ['folder', 'テストはファイルで', 'テストはリポジトリの <code>echo-test/</code> に保存。コードと一緒に Git で管理・レビューできます。', 'share'],
      ['terminal', 'CLI と CI', '同じテストを端末や Linux の CI から実行できます。結果は JSON で受け取れます。', 'cli'],
    ],
    startTitle: '<em>3 ステップ</em>で始める',
    startLead: 'AI の接続を先に済ませておくと、最初のテスト作りから AI に任せられます。',
    steps: [
      ['echo をインストールする', 'install'],
      ['AI の接続を登録する', 'ai-fix'],
      ['テスト先の URL を入力する', 'first-test'],
    ],
    cliTitle: '<em>AI や CI</em> からも使える',
    cliBody: 'Claude Code などの AI エージェントが、テストを書いて実行できます。GitHub Actions など Linux の CI でも使えます。',
    cliLink: 'CLI の使い方',
    cliComments: ['LLM 向けの要約（JSON）', '全部実行して、結果を JSON で', 'タグ smoke のテストだけ'],
    findTitle: '<em>使い方</em>を探す',
    openTitle: '<em>オープンソース</em>',
    openReady: 'echo は Apache 2.0 ライセンスで公開しています。中身を確かめてから使うことも、自分の環境に合わせて直すこともできます。感想や改善の提案、コードの貢献も歓迎します。',
    openSoon: '次のリリースで、デスクトップアプリのソースコードを Apache 2.0 ライセンスで公開予定です。',
    openSource: 'ソースを見る',
    openReport: '不具合を報告',
    openAsk: '質問する',
    roadmapTitle: '<em>ロードマップ</em>',
    roadmapLead: '時期と内容は変わることがあります。',
    roadmapMonths: ['1月', '2月', '3月'],
    // [名前, 時期, 説明, 中身]
    roadmapJan: [
      ['スマホアプリ版', '（リリース予定日：1月上旬）'],
      ['有料サーバー', '（リリース予定日：1月上旬）', '次の 3 つを盛り込む予定です。', [
        ['サーバー実行', '自分の PC を閉じていても、サーバーでテストを実行できます。'],
        ['メール', 'テスト用のアドレスで、登録の確認などのメールを受け取れます。'],
        ['共有ストレージ', 'テストの結果をサーバーに置いて、チームで共有できます。'],
      ]],
    ],
    roadmapFebMar: [
      ['GitHub 上での動作', '（リリース予定日：2〜3月）', 'PR を出すと、echo が変更を確かめて、結果を GitHub の上で知らせます。'],
      ['企業向けセルフホスト版', '（リリース予定日：2〜3月）', '自社の環境に echo のサーバーを置いて使えます。'],
    ],
    roadmapAlways: [
      ['UI・バグの改善'],
      ['セキュリティパッチ'],
    ],
    faqTitle: 'よくある<em>質問</em>',
    faq: [
      ['無料ですか？', 'はい、アプリは無料で使えます。今後、有料サーバーも提供する予定ですが、アプリの機能を有料にすることはありません。有料になるのは、サーバーや API の運用に費用がかかるものだけです。同様の機能は、セルフホストすればご自身の環境でも使えるように設計しています。'],
      ['データはどこに置かれますか？', 'テストはリポジトリの <code>echo-test/</code> か、アプリの設定用フォルダに保存します。録画・ログイン状態・パスキーはこの PC にだけ保存します。利用状況やクラッシュの要約は既定では送らず、送ると選んだときだけ送ります。', 'data-location', '保存場所と外に送るもの'],
      ['使える AI は？', 'Anthropic（Claude）、OpenAI、Azure OpenAI、Amazon Bedrock、Vertex AI、OpenAI 互換の API、ChatGPT プラン（Plus / Pro）に対応しています。AI の機能を使うと、依頼文・添付した資料・必要な画面の情報が、選んだ提供元に送られます。', 'ai-fix', 'AI の接続'],
      ['対応している OS は？', 'macOS 13 以降（Apple Silicon）と Windows 10 / 11（x64）です。Intel Mac と Linux のアプリには対応していません。CLI は Linux の CI でも動きます。'],
      ['必要なスペックは？', '最低でメモリ 8 GB・CPU 2 コアが必要です。メモリ 16 GB・CPU 4 コア以上をおすすめします。', 'install', 'インストールの手順'],
      ['何をテストできますか？', '同梱の Chromium で開ける Web アプリです。ログインや 2 段階認証が必要なサービスも試せます。'],
    ],
    consultShort: '導入の相談は gnosis へ',
    petLabel: 'echo の案内',
    petClose: '閉じる',
    petHelp: '使い方を見る',
    allHelp: 'ヘルプをすべて見る',
    homeTitle: 'echo — 変更を、AI と理解する',
    supportTitle: '解決しないときは',
    supportLead: 'アプリの「ヘルプ → 診断情報を書き出す…」で出たファイルを添えて報告してください。対象サービスの URL・画面・アカウント情報は含まれません。',
    supportIssue: '不具合を報告する（GitHub）',
    supportAsk: '質問する（Discussions）',
    supportMail: 'メールで問い合わせる（非公開）',
    helpNav: 'ヘルプの目次',
    help: 'ヘルプ',
    helpDescription: 'echo の使い方と、困ったときの手順。',
    articleFoot: (issue) => `解決しないときは、アプリの「ヘルプ → 診断情報を書き出す…」のファイルを添えて ${issue} してください。`,
    articleIssue: 'GitHub で報告',
    editPage: 'このページを GitHub で直す',
    related: '関連する記事',
    helpTitle: (t) => `${t} — echo ヘルプ`,
    notFound: 'ページが見つかりません',
    notFoundBody: (download, help) => `URL が変わったか、削除された可能性があります。上の検索から探すか、${download}・${help}へ戻ってください。`,
    joinedTitle: 'サインインが済みました',
    joinedLead: 'ワークスペースへの招待を受け入れた場合は、そのワークスペースが echo のアプリで使えるようになっています。',
    joinedOpen: 'echo を開く',
    joinedOpenNote: 'アプリの「設定 → アカウント」に、招待されたワークスペースが出ます。複数のワークスペースに入っているときは、そこで切り替えます。',
    joinedAccountNote: 'サインインしていないとき、別のアカウントでサインインしているときは、招待を受けたメールアドレスでサインインしてください。',
    joinedNoApp: 'echo をまだ入れていない場合',
    joinedNoAppBody: (download) => `${download}から入れて開き、「設定 → アカウント」で招待を受けたメールアドレスでサインインしてください。`,
    joinedDownload: 'ダウンロード',
    joinedTests: 'チームのテストを開く',
    joinedTestsBody: (share) => `テストは対象サービスのリポジトリで共有します。開き方は${share}を見てください。`,
    joinedShare: '「チームでテストを共有する」',
    joinedClose: 'このページは閉じてかまいません。',
  },
  en: {
    searchLabel: 'Search help',
    searchPlaceholder: 'Search help (e.g. login, warning)',
    skip: 'Skip to content',
    home: 'echo home',
    mainNav: 'Main',
    navDownload: 'Download',
    navHelp: 'Help',
    navReleases: 'Release notes',
    server: 'Server edition',
    soon: 'Coming soon',
    switchLang: '日本語',
    operator: 'Operated by ',
    company: 'gnosis LLC',
    source: 'Source code',
    dataLocation: 'Your data',
    contact: 'Contact',
    terms: 'Terms of Service',
    privacy: 'Privacy Policy',
    pricing: 'Pricing',
    commerce: 'Specified Commercial Transactions Act',
    report: 'Report a bug',
    otherFormats: 'Other formats',
    pastVersions: 'Previous versions',
    downloadTitle: 'Get started with echo <em>for free</em>',
    soonLead: 'We are getting ready for the first release.',
    latest: 'Latest',
    releaseNotes: "What's new in this version",
    phone: 'echo is an app for macOS and Windows and cannot be installed on a phone. You can share this page with your computer.',
    share: 'Share this page',
    copyLink: 'Copy link',
    afterTitle: 'After installing',
    startupWarnings: 'Startup warnings',
    seeSteps: 'See how',
    kind: (k) => ` (${k})`,
    downloads: {
      win: {
        button: 'Download for Windows',
        kind: 'installer .exe',
        meta: 'Windows 10 / 11 (x64) · No admin rights needed · Auto-updates',
        alts: [{ asset: 'win-portable', name: 'Portable .exe', note: 'No install · Update manually' }],
        limit: 'The Windows version is still being verified.',
      },
      mac: {
        button: 'Download for Mac',
        kind: '.dmg',
        meta: 'macOS 13+ · Apple Silicon (M1 or later) · Auto-updates',
        alts: [{ asset: 'mac-zip', name: '.zip', note: 'Unzip and run' }],
        limit: 'Intel Macs are not supported.',
      },
    },
    goals: [
      ['first-test', 'Create your first test', 'Record your steps / let AI write it'],
      ['login', 'Services that need login', 'Log in by hand once and save it, even with 2FA'],
      ['results', 'Read the results', 'Recordings, screenshots and traces'],
      ['ai-fix', 'Fix a failing test', 'How to use "Fix Test with AI"'],
      ['accounts', 'Test with several accounts', 'Run as admins, regular users and more'],
      ['references', 'Give AI your specs and source', 'Connect the material AI refers to'],
      ['cli', 'Use from the CLI or an LLM', 'The gnosis-echo command and agent-context'],
      ['share', 'Share with your team', 'Keep tests as files in Git'],
    ],
    serverWaitlist: 'When it launches, we will invite people from the waitlist first.',
    serverUndecided: 'The release date is not set yet. Sign-in is not available yet.',
    waitlist: 'Join the waitlist',
    signinSoon: 'Sign in (coming soon)',
    waitlistNote: 'An email address is required',
    signinNote: 'Available once the server edition launches',
    serverTitle: 'The server edition is in development',
    serverLead: 'We are building a server edition that keeps test results and sharing in one place.',
    serverProgress: 'Follow development',
    heroTitle: 'Understand changes<br>with AI<span>.</span>',
    lead: 'AI sorts out what changed. Open the affected screens right there and see how they behave. An open-source desktop app that takes the legwork out of checking.',
    heroDownload: { mac: 'Download for Mac', win: 'Download for Windows' },
    heroOther: 'Other systems and formats',
    heroNoteSoon: 'The source code will be published with the next release.',
    heroAlt: 'echo with a change open: the check results and the changed screens, and a chat about the change with the echo pet at the bottom right',
    troublesTitle: 'Sound familiar?',
    troubles: [
      ['The diff is so long that <em>just reading it takes ages</em>', 'You follow a change from file to file, top to bottom, and the time is gone before you have worked out what actually changed.'],
      ['You can’t tell <em>which screens are affected</em>', 'Reading the code doesn’t show you what will look different on screen. Checking starts with finding the right screen to check.'],
      ['You repeat <em>the same checks</em> by hand every time', 'For every change, you sign in, open the screen and go through the same steps. The busier you are, the more checking gets put off.'],
    ],
    flowTitle: 'What echo does',
    flow: [
      ['read', 'working', 'Grasp the change with <em>AI’s explanation</em>', 'AI reads the diff and sums up, in plain words, what changed and which screens it touches.', 'A summary of what changed, and AI’s result for each changed screen'],
      ['look', 'waiting', 'Open the affected screen and <em>see how it behaves</em>', 'The page opens in the echo browser, still signed in with your saved login. You can also let AI do the clicking.', 'An affected screen opened in the echo browser, with a bar below to judge whether it works as expected'],
      ['keep', 'happy', 'Keep what you checked <em>as a test</em>', 'What you checked is kept as a test, so next time the same steps run on their own. Look back at the results with recordings and screenshots.', 'The list of tests and the result of one: past runs, the recording and a button to open the trace'],
    ],
    toolsTitle: 'Features',
    tools: [
      ['users', 'Multiple accounts', 'Save a sign-in per role, and check flows such as “an applicant submits, an admin approves”.', 'accounts'],
      ['lock', 'Two-factor and passkeys', 'echo fills in authenticator codes for you, and signs in with passkeys too.', 'login'],
      ['video', 'Recordings, screenshots, traces', 'Follow the screen and network at the moment a test failed. AI narrows down the cause and suggests a fix; a person decides whether to apply it.', 'results'],
      ['shield', 'PR / MR risk check', 'AI reads the change and flags what a person should decide on, such as security, billing and sign-in.', null],
      ['phone', 'Phone screens', 'Try the phone layout with device emulation, and check behavior on a slow connection.', null],
      ['doc', 'Feed it specs and source', 'AI reads design docs, test sheets and the target repository’s source to decide what to check.', 'references'],
      ['folder', 'Tests are files', 'Tests live in <code>echo-test/</code> in your repository, managed and reviewed in Git with the code.', 'share'],
      ['terminal', 'CLI and CI', 'Run the same tests from a terminal or Linux CI, with results in JSON.', 'cli'],
    ],
    startTitle: 'Get started in <em>3 steps</em>',
    startLead: 'Connect an AI provider first, and you can leave the work to AI from your very first test.',
    steps: [
      ['Install echo', 'install'],
      ['Connect an AI provider', 'ai-fix'],
      ['Enter the URL to test', 'first-test'],
    ],
    cliTitle: 'Works from <em>AI agents and CI</em>, too',
    cliBody: 'AI agents such as Claude Code can write and run tests. It also works in Linux CI such as GitHub Actions.',
    cliLink: 'Using the CLI',
    cliComments: ['Summary for LLMs (JSON)', 'Run everything, results as JSON', 'Only tests tagged smoke'],
    findTitle: 'Find <em>how-to guides</em>',
    openTitle: '<em>Open source</em>',
    openReady: 'echo is published under the Apache 2.0 license. Look inside before you use it, or adapt it to your own environment. Feedback, suggestions and code contributions are all welcome.',
    openSoon: 'We plan to publish the desktop app’s source code under the Apache 2.0 license with the next release.',
    openSource: 'View source',
    openReport: 'Report a bug',
    openAsk: 'Ask a question',
    roadmapTitle: '<em>Roadmap</em>',
    roadmapLead: 'Timing and details may change.',
    roadmapMonths: ['Jan', 'Feb', 'Mar'],
    // [title, when, description, what it includes]
    roadmapJan: [
      ['Smartphone app', ' (planned release: early January)'],
      ['Paid server', ' (planned release: early January)', 'We plan to include these three things.', [
        ['Server runs', 'Run tests on our server, even when your computer is off.'],
        ['Mail', 'Receive emails such as sign-up confirmations at a test address.'],
        ['Shared storage', 'Keep test results on the server and share them with your team.'],
      ]],
    ],
    roadmapFebMar: [
      ['echo on GitHub', ' (planned release: February–March)', 'Open a PR, and echo checks the change and reports back right on GitHub.'],
      ['Self-hosted edition for companies', ' (planned release: February–March)', 'Run the echo server in your own company’s environment.'],
    ],
    roadmapAlways: [
      ['UI improvements and bug fixes'],
      ['Security patches'],
    ],
    faqTitle: 'Common <em>questions</em>',
    faq: [
      ['Is it free?', 'Yes, the app is free to use. We plan to offer a paid server, but we won’t charge for the app’s features. You’d pay only for things that cost us money to run, such as servers and APIs. We’re designing these so you can also get similar functionality by self-hosting in your own environment.'],
      ['Where is my data kept?', 'Tests are saved in <code>echo-test/</code> in your repository or in the app’s settings folder. Recordings, sign-ins and passkeys stay on this computer. Usage data and crash summaries are not sent unless you choose to send them.', 'data-location', 'Where data is kept and what is sent'],
      ['Which AI can I use?', 'Anthropic (Claude), OpenAI, Azure OpenAI, Amazon Bedrock, Vertex AI, OpenAI-compatible APIs, and ChatGPT plans (Plus / Pro). When you use AI features, your request, attached files and the screen details needed are sent to the provider you chose.', 'ai-fix', 'Connecting AI'],
      ['Which systems are supported?', 'macOS 13 or later (Apple Silicon) and Windows 10 / 11 (x64). The app does not support Intel Macs or Linux; the CLI runs in Linux CI.'],
      ['What are the system requirements?', 'At least 8 GB of memory and 2 CPU cores. 16 GB and 4 cores or more are recommended.', 'install', 'Installing echo'],
      ['What can I test?', 'Web apps that open in the bundled Chromium, including services that need a sign-in or two-factor authentication.'],
    ],
    consultShort: 'Talk to gnosis about adopting echo',
    petLabel: 'echo guide',
    petClose: 'Close',
    petHelp: 'Read the guides',
    allHelp: 'See all help',
    homeTitle: 'echo — Understand changes with AI',
    supportTitle: 'Still stuck?',
    supportLead: 'Report it with the file from "Help → Export Diagnostics…" in the app. It does not include the URLs, screens or account details of the service you test.',
    supportIssue: 'Report a bug (GitHub)',
    supportAsk: 'Ask a question (Discussions)',
    supportMail: 'Email us (private)',
    helpNav: 'Help contents',
    help: 'Help',
    helpDescription: 'How to use echo, and what to do when something goes wrong.',
    articleFoot: (issue) => `Still stuck? ${issue} with the file from "Help → Export Diagnostics…" in the app.`,
    articleIssue: 'Report it on GitHub',
    editPage: 'Edit this page on GitHub',
    related: 'Related articles',
    helpTitle: (t) => `${t} — echo Help`,
    notFound: 'Page not found',
    notFoundBody: (download, help) => `The URL may have changed or the page was removed. Search above, or go back to ${download} or ${help}.`,
    joinedTitle: 'You are signed in',
    joinedLead: 'If you accepted an invitation to a workspace, that workspace is now ready to use in the echo app.',
    joinedOpen: 'Open echo',
    joinedOpenNote: 'The workspace you were invited to shows up under Settings → Account in the app. If you belong to more than one workspace, switch between them there.',
    joinedAccountNote: 'If you are not signed in, or are signed in with a different account, sign in with the email address the invitation was sent to.',
    joinedNoApp: "Don't have echo yet?",
    joinedNoAppBody: (download) => `Get it from ${download}, open it, and sign in under Settings → Account with the email address the invitation was sent to.`,
    joinedDownload: 'the download page',
    joinedTests: "Open your team's tests",
    joinedTestsBody: (share) => `Tests are shared through the target service's repository. See ${share} for how to open them.`,
    joinedShare: '"Share tests with your team"',
    joinedClose: 'You can close this page.',
  },
};

const OS_LABELS = { mac: 'macOS', win: 'Windows' };
const ASSETS = { mac: 'dmg', win: 'win-setup' };

const textOf = (site) => TEXT[site.lang ?? 'ja'];
const langOf = (site) => site.lang ?? 'ja';

/** ヘルプの検索欄。上の帯・トップの「使い方を探す」・ペットの案内に置くので、id で結果の欄を分ける（site.js がそれぞれ動かす） */
const searchBox = (t, id = 'top') => `
<div class="search" data-search>
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
  <input type="search" aria-label="${esc(t.searchLabel)}" placeholder="${esc(t.searchPlaceholder)}" autocomplete="off"
    role="combobox" aria-expanded="false" aria-controls="search-results-${id}" aria-autocomplete="list">
  ${id === 'top' ? '<kbd aria-hidden="true">/</kbd>' : ''}
  <ul id="search-results-${id}" class="search-results" role="listbox" hidden></ul>
</div>`;

/** canonical は言語の接頭辞を除いたパス（'/help/' など）。同じパスのもう一方の言語へ hreflang と切り替えを張る。 */
function layout({ title, description, active, body, canonical, site = {}, noindex = false }) {
  const t = textOf(site);
  const lang = langOf(site);
  const other = lang === 'en' ? 'ja' : 'en';
  const nav = [
    { id: 'help', href: localPath(lang, '/help/'), label: t.navHelp },
    { id: 'try', href: localPath(lang, '/try/'), label: TRY_TEXT[lang].nav },
    site.released && { id: 'releases', href: releasesAll, label: t.navReleases },
  ].filter(Boolean);
  // 404 は言語ごとに 1 枚。もう一方の言語へはホームを指す
  const alt = canonical === '/404' ? null : canonical;
  const switchTo = localPath(other, alt ?? '/');
  return `<!doctype html>
<html lang="${lang}"${site.gaId ? ` data-ga-id="${esc(site.gaId)}"` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex">\n' : ''}<link rel="canonical" href="${esc(config.origin + localPath(lang, canonical))}">
${alt ? LANGS.map((l) => `<link rel="alternate" hreflang="${l}" href="${esc(config.origin + localPath(l, alt))}">`).join('\n') + `\n<link rel="alternate" hreflang="x-default" href="${esc(config.origin + alt)}">\n` : ''}<link rel="icon" href="/assets/echo-icon.png" type="image/png">
<link rel="stylesheet" href="/assets/site.css${site.assetVersion ? `?v=${site.assetVersion}` : ''}">
<script src="/assets/site.js${site.assetVersion ? `?v=${site.assetVersion}` : ''}" defer></script>
</head>
<body>
<a class="skip" href="#main">${esc(t.skip)}</a>
<header class="top">
  <div class="top-inner">
    <a class="brand" href="${localPath(lang, '/')}" aria-label="${esc(t.home)}"><img class="brand-icon" src="/assets/echo-icon.png" alt=""><span class="wordmark">echo</span><span class="by">by gnosis</span></a>
    <nav class="top-nav" aria-label="${esc(t.mainNav)}">
      ${nav.map((n) => `<a href="${esc(n.href)}"${n.id === active ? ' aria-current="page"' : ''}>${esc(n.label)}</a>`).join('\n      ')}
    </nav>
    ${searchBox(t)}
    ${site.waitlistUrl ? `<a class="top-gh" href="${localPath(lang, '/')}#server">${esc(t.server)}</a>` : ''}
    <a class="top-lang" href="${esc(switchTo)}" hreflang="${other}" lang="${other}">${esc(t.switchLang)}</a>
    <a class="top-dl" href="${localPath(lang, '/')}#download"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg>${esc(t.navDownload)}</a>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="foot-inner">
    <span>${esc(t.operator)}<a href="${esc(config.companyUrl)}">${esc(t.company)}</a></span>
    <span class="foot-links">
      ${site.released ? `<a href="${esc(github(config.sourceRepo))}">${esc(t.source)}</a>` : ''}
      <a href="${localPath(lang, '/help/data-location/')}">${esc(t.dataLocation)}</a>
      <a href="${localPath(lang, '/terms/')}">${esc(t.terms)}</a>
      <a href="${localPath(lang, '/privacy/')}">${esc(t.privacy)}</a>
      ${site.billing ? `<a href="${localPath(lang, '/pricing/')}">${esc(t.pricing)}</a><a href="${localPath(lang, '/commerce/')}">${esc(t.commerce)}</a>` : ''}
      <a href="${esc(mailto)}">${esc(t.contact)}</a>
      ${site.released ? `<a href="${esc(issuesNew)}">${esc(t.report)}</a>` : ''}
    </span>
  </div>
</footer>
</body>
</html>
`;
}

/**
 * 種類ごと・OS ごとの印。Worker が R2 に無い種類の部分と、配布物が 1 つも無い OS の部分を消す（worker/index.mjs の pickDownloadSection）
 */
const forAsset = (kind, html) => `<!--echo:asset:${kind}-->${html}<!--/echo:asset:${kind}-->`;
const forOs = (id, html) => `<!--echo:os:${id}-->${html}<!--/echo:os:${id}-->`;

function osTabs(withAssets = false) {
  return `<div class="os-tabs" role="tablist" aria-label="OS">
      ${Object.entries(OS_LABELS)
        .map(([id, label], i) => {
          const tab = `<button type="button" role="tab" data-os-tab="${id}" aria-selected="${i === 0}">${esc(label)}</button>`;
          return withAssets ? forOs(id, tab) : tab;
        })
        .join('\n      ')}
    </div>`;
}

/** 配布物を置く前は、ダウンロードのボタンを出さずに準備中と出す。 */
function downloadSoon(site) {
  const t = textOf(site);
  return `
<section class="dl dl-soon" aria-labelledby="dl-title">
  <div class="dl-main" id="download">
    <h2 id="dl-title">${rich(t.downloadTitle)}</h2>
    <p class="dl-soon-lead">${esc(t.soonLead)}</p>
    <ul class="dl-soon-os">
      ${Object.entries(t.downloads).map(([id, d]) => `<li><strong>${esc(OS_LABELS[id])}</strong><span>${esc(d.meta.split(' · ')[0])}</span></li>`).join('\n      ')}
    </ul>
  </div>
</section>`;
}

/** 今の版のファイルへ転送する固定の URL（Worker の /dl/latest/<種類>）。JS が無くても落とせる。 */
const latestFile = (kind) => `/dl/latest/${kind}`;

/** OS ごとのダウンロード欄（Windows と Mac を並べる）。ボタンは /dl/latest/<種類>、版・公開日・大きさは site.js が /api/release から足す。 */
function downloadBox(site) {
  const t = textOf(site);
  const lang = langOf(site);
  const cards = Object.entries(t.downloads)
    .map(
      ([id, d]) => forOs(id, `
    <article class="lp-system" data-os-card="${id}">
      <h3>${esc(OS_LABELS[id])}</h3>
      ${forAsset(ASSETS[id], `<p class="dl-meta">${esc(d.meta)}</p>
      <a class="lp-btn" href="${latestFile(ASSETS[id])}" data-asset="${ASSETS[id]}">${ICON.down}<span>${esc(d.button)}<span class="btn-kind">${esc(t.kind(d.kind))}</span></span><span class="dl-size" data-size-for="${ASSETS[id]}"></span></a>`)}
      ${d.alts.map((a) => forAsset(a.asset, `<a class="dl-alt" href="${latestFile(a.asset)}" data-asset="${a.asset}"><strong>${esc(a.name)}</strong> — ${esc(a.note)}<span class="dl-size" data-size-for="${a.asset}"></span></a>`)).join('\n      ')}
      <p class="dl-limit">${esc(d.limit)}</p>
    </article>`),
    )
    .join('');

  return `
<section class="lp-download" data-download aria-labelledby="dl-title">
  <div class="lp-in" id="download">
    <h2 id="dl-title">${rich(t.downloadTitle)}</h2>
    <p class="dl-version"><span data-release-version>${esc(t.latest)}</span><span data-release-date></span>${site.released ? ` · <a href="${esc(releasesLatest)}">${esc(t.releaseNotes)}</a> · <a href="${esc(releasesAll)}">${esc(t.pastVersions)}</a>` : ''}</p>
    <div class="lp-systems dl-desktop">${cards}
    </div>
    <div class="dl-phone">
      <p>${esc(t.phone)}</p>
      <button type="button" class="lp-btn" data-share>${esc(t.share)}</button>
      <button type="button" class="lp-btn lp-outline" data-copy-link>${esc(t.copyLink)}</button>
      <p class="dl-meta" data-copy-status role="status"></p>
    </div>
    <p class="download-help"><a href="${localPath(lang, '/help/install/')}">${esc(t.afterTitle)}</a> · <a href="${localPath(lang, '/help/startup-warning/')}">${esc(t.startupWarnings)}</a></p>
  </div>
</section>`;
}

// サーバー版の欄。先行登録の URL があれば登録ボタン、無ければ準備中のボタンを出す
function serverBanner(site) {
  const t = textOf(site);
  const status = site.waitlistUrl ? t.serverWaitlist : t.serverUndecided;
  const action = site.waitlistUrl
    ? `<a class="server-primary" href="${esc(site.waitlistUrl)}" data-waitlist>${esc(t.waitlist)} <span aria-hidden="true">→</span></a>`
    : `<button type="button" disabled aria-describedby="signin-status">${esc(t.signinSoon)}</button>`;
  const note = site.waitlistUrl ? t.waitlistNote : t.signinNote;
  const sep = langOf(site) === 'en' ? ' ' : '';
  return `<section class="server-banner block" id="server"><div><h2>${esc(t.serverTitle)}</h2><p>${esc(t.serverLead)}${sep}${esc(status)}</p></div><div class="server-actions">${action}${site.released ? `<a href="${esc(github(config.sourceRepo, '/discussions'))}">${esc(t.serverProgress)} <span>↗</span></a>` : ''}<small id="signin-status">${esc(note)}</small></div></section>`;
}

/** 線の絵（24 四方）。LP の中だけで使う */
const ICON_PATHS = {
  down: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  users: 'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4a3.5 3.5 0 0 1 0 7m1 3q5 1 5 7',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
  video: 'M2 5h20v14H2zM10 9v6l5-3z',
  shield: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM9 12l2 2 4-5',
  phone: 'M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2M11 18h2',
  doc: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h4',
  folder: 'M2 5h7l2 3h11v12H2zM2 11h20',
  terminal: 'M2 4h20v16H2zM6 9l3 3-3 3m6 0h5',
};
const ICON = Object.fromEntries(Object.entries(ICON_PATHS).map(([k, d]) => [k, `<svg class="lp-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`]));
/** GitHub のマーク。形は assets/github-mark.svg（数字が多いので本文に書かない）を CSS の mask で文字色に塗る */
const GITHUB_MARK = '<span class="lp-icon lp-mark" aria-hidden="true"></span>';

/**
 * echo のペット。アプリ（apps/desktop の App.tsx の Pet と styles.css の .pet-*）と同じ形・色の写し。
 * アプリの姿を描き直したら、ここと site.css の「ペット」も合わせる。表情は外側の class（pet-idle など）で変わる
 */
const PET_ROBE = 'M215 490 C215 420 250 390 330 330 C420 265 500 210 560 210 C612 210 642 242 670 292 L830 580 C852 622 850 660 820 690 L712 788 C690 806 686 826 694 848 L716 910 L700 922 L732 960 L722 976 L756 1024 C760 1036 750 1039 738 1033 C600 975 450 900 320 820 C284 796 280 760 308 732 L316 722 L288 662 C240 600 215 550 215 490 Z';
const PET_FLAP = 'M300 728 L612 546 L830 680 C808 716 766 748 712 788 C690 806 686 826 694 848 L716 910 L700 922 L732 960 L722 976 L756 1024 C760 1036 750 1039 738 1033 C600 975 450 900 320 820 C284 796 280 760 300 728 Z';
const PET_ECHO = 'M690 312 C760 272 822 254 872 300 L1030 440 C1055 465 1062 492 1060 522 L1060 620 C1058 656 1040 672 1010 696 L930 760 L1046 966 C930 906 840 860 776 826 C746 806 748 776 776 752 L832 702 Z';
const PET_DEFS = `<svg class="pet-defs" width="0" height="0" aria-hidden="true"><defs><linearGradient id="pet-flap" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6c6b9e"/><stop offset="1" stop-color="#47477a"/></linearGradient><linearGradient id="pet-hood" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4f4f80"/><stop offset="1" stop-color="#5a5a8c"/></linearGradient></defs></svg>`;
const PET_SVG = `<svg class="pet-svg" viewBox="0 0 120 120" aria-hidden="true">
<ellipse class="pet-shadow" cx="60" cy="115" rx="30" ry="3.5"/>
<g class="pet-magic"><ellipse class="pet-magic-glow" cx="58" cy="110" rx="56" ry="10"/><ellipse cx="58" cy="110" rx="54" ry="9.5"/><ellipse class="pet-magic-runes" cx="58" cy="110" rx="47" ry="8.2"/><ellipse cx="58" cy="110" rx="39" ry="6.8"/><path d="M19 110 L58 103.2 L97 110 L58 116.8 Z M30 105.4 L86 114.6 M30 114.6 L86 105.4"/></g>
<g transform="translate(-24 -16) scale(0.125)"><path class="pet-echo" d="${PET_ECHO}"/><g class="pet-body-g"><path class="pet-body" d="${PET_ROBE}"/><path class="pet-face" d="M252 470 C250 436 276 424 318 430 C410 444 520 500 612 546 L318 706 C284 664 256 600 252 470 Z"/><g class="pet-eyes"><ellipse class="pet-eye" cx="330" cy="546" rx="27" ry="45"/><ellipse class="pet-eye" cx="428" cy="546" rx="27" ry="45"/><path class="pet-eye-happy" d="M302 566 Q330 506 358 566"/><path class="pet-eye-happy" d="M400 566 Q428 506 456 566"/></g><path class="pet-flap" d="${PET_FLAP}"/><path class="pet-lining" d="M300 728 L612 546 L830 680"/><g class="pet-sign" transform="translate(585 720)"><circle r="13"/><path d="M0 -13 C-4 -40 22 -58 42 -44"/><path d="M0 -13 C-4 -40 22 -58 42 -44" transform="rotate(120)"/><path d="M0 -13 C-4 -40 22 -58 42 -44" transform="rotate(240)"/></g></g></g>
<path class="pet-sweat" d="M62 30 q5 7 0 10 q-5 -3 0 -10z"/><text class="pet-q" x="2" y="22">?</text><g class="pet-zzz"><text x="3" y="20">z</text><text x="12" y="10">z</text></g>
<g class="pet-sparks"><path d="M22 104 l2 -4 l2 4 l-2 4 z"/><path d="M92 104 l2 -4 l2 4 l-2 4 z"/><path d="M56 108 l1.6 -3.2 l1.6 3.2 l-1.6 3.2 z"/></g>
</svg>`;

/** 右下に住むペット。押すとダウンロード・ヘルプの検索・使い方・GitHub へ案内する。JS が無いときは出さない（site.js が hidden を外す） */
function petCompanion(site) {
  const t = textOf(site);
  const lang = langOf(site);
  return `<div class="lp-companion" data-pet hidden>
  <button type="button" class="pet-toggle pet-idle" data-pet-toggle aria-label="${esc(t.petLabel)}" aria-controls="pet-panel" aria-expanded="false">${PET_SVG}</button>
  <div class="pet-panel" id="pet-panel" role="region" aria-label="${esc(t.petLabel)}" hidden>
    <strong>${esc(t.petLabel)}</strong>
    <button type="button" class="pet-close" data-pet-close aria-label="${esc(t.petClose)}">×</button>
    <a class="lp-btn" href="#download" data-pet-close>${ICON.down}${esc(t.navDownload)}</a>
    ${searchBox(t, 'pet')}
    <p><a href="${localPath(lang, '/help/')}">${esc(t.petHelp)} →</a>${site.released ? `<a href="${esc(github(config.sourceRepo))}">GitHub ↗</a>` : ''}</p>
  </div>
</div>`;
}

/** ロードマップの 1 枚。[名前, 時期, 説明, 中身]（名前のほかは無くてよい） */
const plan = ([title, when, text, items]) => `
      <article class="lp-plan"><h3>${esc(title)}${when ? `<span>${esc(when)}</span>` : ''}</h3>${text ? `<p>${esc(text)}</p>` : ''}${items ? `<ul>${items.map(([name, note]) => `<li><strong>${esc(name)}</strong><span>${esc(note)}</span></li>`).join('')}</ul>` : ''}</article>`;

export function homePage(articles, site = {}) {
  const t = textOf(site);
  const lang = langOf(site);
  const help = (slug) => localPath(lang, `/help/${slug}/`);
  const sourceUrl = github(config.sourceRepo);
  const heroButtons = Object.entries(t.heroDownload)
    .map(([id, label], i) => forOs(id, forAsset(ASSETS[id], `<a class="lp-btn" href="${latestFile(ASSETS[id])}" data-asset="${ASSETS[id]}" data-os-panel="${id}"${i === 0 ? '' : ' hidden'}>${ICON.down}${esc(label)}</a>`)))
    .join('');
  const body = `
<div class="lp">
${PET_DEFS}
<section class="lp-hero" aria-labelledby="hero-title">
  <h1 id="hero-title">${t.heroTitle}</h1>
  <p class="lp-lead">${esc(t.lead)}</p>
  <div class="lp-actions">
    <!--echo:dl-ready-->${heroButtons}<!--/echo:dl-ready-->
    <!--echo:dl-soon--><a class="lp-btn" href="#download">${ICON.down}${esc(t.navDownload)}</a><!--/echo:dl-soon-->
    ${site.released ? `<a class="lp-btn lp-outline" href="${esc(sourceUrl)}">${GITHUB_MARK}GitHub</a>` : ''}
  </div>
  <a class="lp-other" href="#download">${esc(t.heroOther)} ↓</a>
  ${site.released ? '' : `<p class="hero-note">${esc(t.heroNoteSoon)}</p>`}
  <figure class="lp-shot lp-hero-shot"><img src="/assets/lp-hero.${lang}.webp" alt="${esc(t.heroAlt)}" width="1600" height="1000" fetchpriority="high"></figure>
</section>

<section class="lp-band" id="troubles" aria-labelledby="troubles-title">
<div class="lp-in">
  <h2 id="troubles-title">${esc(t.troublesTitle)}</h2>
  <div class="lp-troubles">${t.troubles.map(([title, text]) => `
    <article><h3>${rich(title)}</h3><p>${esc(text)}</p></article>`).join('')}
  </div>
</div>
</section>

<section class="lp-in" id="features" aria-labelledby="flow-title">
  <h2 id="flow-title">${esc(t.flowTitle)}</h2>
  <div class="lp-flow">${t.flow.map(([key, mood, title, text, alt], i) => `
    <article>
      <div><div class="lp-guide pet-${mood}" aria-hidden="true">${PET_SVG}</div><span class="lp-num">0${i + 1}</span><h3>${rich(title)}</h3><p>${esc(text)}</p></div>
      <img class="lp-shot" src="/assets/lp-step-${key}.${lang}.webp" alt="${esc(alt)}" width="1600" height="1000" loading="lazy">
    </article>`).join('')}
  </div>
</section>

<section class="lp-in lp-rule" id="tools" aria-labelledby="tools-title">
  <h2 id="tools-title">${esc(t.toolsTitle)}</h2>
  <div class="lp-cards">${t.tools.map(([icon, title, text, slug]) => `
    <article>${ICON[icon]}<h3>${slug ? `<a href="${help(slug)}">${esc(title)}</a>` : esc(title)}</h3><p>${rich(text)}</p></article>`).join('')}
  </div>
</section>

<div class="lp-wash">
<section class="lp-in lp-start" id="start" aria-labelledby="start-title">
  <div><h2 id="start-title">${rich(t.startTitle)}</h2><p class="lp-sub">${esc(t.startLead)}</p></div>
  <ol>${t.steps.map(([text, slug]) => `<li><span>${esc(text)}</span><a href="${help(slug)}">${esc(t.seeSteps)} →</a></li>`).join('')}</ol>
</section>
</div>

<section class="lp-in lp-cli" id="cli" aria-labelledby="cli-title">
  <div><h2 id="cli-title">${rich(t.cliTitle)}</h2><p class="lp-sub">${esc(t.cliBody)}</p><a class="lp-more" href="${help('cli')}">${esc(t.cliLink)} →</a></div>
  <div class="lp-terminal"><pre><code>${['agent-context', 'run --all --json', 'run --tag smoke --json'].map((cmd, i) => `<span># ${esc(t.cliComments[i])}</span>\ngnosis-echo ${cmd}`).join('\n\n')}</code></pre></div>
</section>

<section class="lp-in lp-rule lp-find" id="help" aria-labelledby="find-title">
  <div class="lp-find-head"><h2 id="find-title">${rich(t.findTitle)}</h2>${searchBox(t, 'find')}</div>
  <div class="lp-links">${t.goals.map(([slug, title]) => `<a href="${help(slug)}">${esc(title)}</a>`).join('')}</div>
</section>

<section class="lp-in lp-rule lp-faq" id="faq" aria-labelledby="faq-title">
  <h2 id="faq-title">${rich(t.faqTitle)}</h2>
  <div>${t.faq.map(([q, a, slug, label]) => `<details><summary>${esc(q)}</summary><p>${rich(a)}${slug ? `<br><a href="${help(slug)}">${esc(label)} →</a>` : ''}</p></details>`).join('')}</div>
</section>

<section class="lp-in lp-rule lp-open" id="source" aria-labelledby="open-title">
  <div><h2 id="open-title">${rich(t.openTitle)}</h2><p class="lp-sub">${esc(site.released ? t.openReady : t.openSoon)}</p></div>
  ${site.released ? `<div class="lp-actions"><a class="lp-btn lp-outline" href="${esc(sourceUrl)}">${GITHUB_MARK}${esc(t.openSource)}</a><a href="${esc(issuesNew)}">${esc(t.openReport)} ↗</a><a href="${esc(discussions)}">${esc(t.openAsk)} ↗</a></div>` : ''}
</section>

<section class="lp-in lp-rule" id="roadmap" aria-labelledby="roadmap-title">
  <h2 id="roadmap-title">${rich(t.roadmapTitle)}</h2>
  <p class="lp-sub">${esc(t.roadmapLead)}</p>
  <div class="lp-road">
    ${t.roadmapMonths.map((m) => `<div class="lp-month"><span>${esc(m)}</span></div>`).join('')}
    <div class="lp-road-jan">${t.roadmapJan.map(plan).join('')}</div>
    <div class="lp-road-febmar">${t.roadmapFebMar.map(plan).join('')}</div>
    <div class="lp-road-always">${t.roadmapAlways.map(plan).join('')}</div>
  </div>
</section>

<div class="lp-wash">
<!--echo:dl-ready-->${downloadBox(site)}<!--/echo:dl-ready-->
<!--echo:dl-soon--><div class="lp-in lp-soon">${downloadSoon(site)}</div><!--/echo:dl-soon-->
</div>
<p class="lp-consult"><a href="${esc(mailto)}">${esc(t.consultShort)} ↗</a>${site.billing ? `<a href="${localPath(lang, '/pricing/')}">${esc(t.pricing)}</a>` : ''}</p>
${site.waitlistUrl ? `<div class="lp-in">${serverBanner(site)}</div>` : ''}
${petCompanion(site)}
</div>`;
  return layout({ title: t.homeTitle, description: t.lead, active: 'download', canonical: '/', body, site });
}

function supportCard(site) {
  const t = textOf(site);
  return `<aside class="support" aria-labelledby="support-title">
    <h2 id="support-title">${esc(t.supportTitle)}</h2>
    <p>${esc(t.supportLead)}</p>
    <a class="btn-light" href="${esc(issuesNew)}">${esc(t.supportIssue)}</a>
    <a class="btn-ghost" href="${esc(discussions)}">${esc(t.supportAsk)}</a>
    <a class="btn-ghost" href="${esc(mailto)}">${esc(t.supportMail)}</a>
  </aside>`;
}

function helpNav(articles, current, site) {
  const t = textOf(site);
  const lang = langOf(site);
  return `<nav class="help-nav" aria-label="${esc(t.helpNav)}">
  ${SECTIONS.map((s) => {
    const items = articles.filter((a) => a.section === s.id);
    if (!items.length) return '';
    return `<div class="help-nav-group">
    <div class="help-nav-head">${esc(s.label[lang])}</div>
    ${items
      .map((a) => `<a href="${localPath(lang, `/help/${a.slug}/`)}"${a.slug === current ? ' aria-current="page"' : ''}>${esc(a.navTitle ?? a.title)}</a>`)
      .join('\n    ')}
  </div>`;
  }).join('\n  ')}
</nav>`;
}

export function helpIndexPage(articles, site = {}) {
  const t = textOf(site);
  const lang = langOf(site);
  const body = `
<div class="wrap">
  <h1 class="page-title">${esc(t.help)}</h1>
  <div class="help-index">
  ${SECTIONS.map((s) => {
    const items = articles.filter((a) => a.section === s.id);
    if (!items.length) return '';
    return `<section>
      <h2>${esc(s.label[lang])}</h2>
      <ul class="link-list">
        ${items.map((a) => `<li><a href="${localPath(lang, `/help/${a.slug}/`)}">${esc(a.title)}${a.description ? `<span>${esc(a.description)}</span>` : ''}</a></li>`).join('\n        ')}
      </ul>
    </section>`;
  }).join('\n  ')}
  </div>
</div>`;
  return layout({ title: `${t.help} — echo`, description: t.helpDescription, active: 'help', canonical: '/help/', body, site });
}

export function helpArticlePage(a, articles, site = {}) {
  const t = textOf(site);
  const lang = langOf(site);
  const section = SECTIONS.find((s) => s.id === a.section);
  const related = a.related.map((slug) => articles.find((x) => x.slug === slug));
  const editUrl = github(config.sourceRepo, `/edit/main/${config.helpSourceDir}/${lang === 'en' ? 'en/' : ''}${a.file}`);
  const body = `
<div class="help">
  ${helpNav(articles, a.slug, site)}
  <article class="article">
    <p class="crumbs"><a href="${localPath(lang, '/help/')}">${esc(t.help)}</a> / ${esc(section.label[lang])}</p>
    <h1>${esc(a.title)}</h1>
    ${a.hasOs ? `<div class="article-os">${osTabs()}</div>` : ''}
    <div class="prose">
${a.html}
    </div>
    ${site.released ? `<div class="article-foot">
      <p>${t.articleFoot(`<a href="${esc(issuesNew)}">${esc(t.articleIssue)}</a>`)}</p>
      <p class="muted"><a href="${esc(editUrl)}">${esc(t.editPage)}</a></p>
    </div>` : ''}
  </article>
  <aside class="help-side">
    ${
      related.length
        ? `<div class="help-side-head">${esc(t.related)}</div>
    ${related.map((r) => `<a href="${localPath(lang, `/help/${r.slug}/`)}">${esc(r.title)}</a>`).join('\n    ')}`
        : ''
    }
  </aside>
</div>`;
  return layout({
    title: t.helpTitle(a.title),
    description: a.description ?? a.title,
    active: 'help',
    canonical: `/help/${a.slug}/`,
    body,
    site,
  });
}

/** 利用規約・プライバシーポリシー。本文は packages/core/legal/*.md（アプリに同梱するものと同じ）。 */
export function legalPage(doc, site = {}) {
  const body = `
<div class="wrap narrow">
  <article class="prose legal">
${doc.html}
  </article>
</div>`;
  return layout({ title: `${doc.title} — echo`, description: doc.title, active: '', canonical: `/${doc.slug}/`, body, site: { ...site, lang: doc.lang } });
}

export function notFoundPage(site = {}) {
  const t = textOf(site);
  const lang = langOf(site);
  const body = `
<div class="wrap narrow">
  <h1 class="page-title">${esc(t.notFound)}</h1>
  <p>${t.notFoundBody(`<a href="${localPath(lang, '/')}">${esc(t.navDownload)}</a>`, `<a href="${localPath(lang, '/help/')}">${esc(t.help)}</a>`)}</p>
</div>`;
  return layout({ title: `${t.notFound} — echo`, description: t.notFound, active: '', canonical: '/404', body, site });
}

/**
 * 招待の受け入れ・ブラウザでのサインインのあとに着くページ（#1405）。Clerk の after_sign_in_url / after_sign_up_url がここを指す。
 * 招待かどうかは Clerk が印を付けて戻さないので見分けず、どちらにも通じる文にする。「echo を開く」はアプリの
 * gnosis-echo://workspaces（設定 → アカウントのワークスペースの行を開く）。検索には載せない
 */
export const JOINED_APP_URL = 'gnosis-echo://workspaces';
export function joinedPage(site = {}) {
  const t = textOf(site);
  const lang = langOf(site);
  const body = `
<div class="wrap narrow joined">
  <h1 class="page-title">${esc(t.joinedTitle)}</h1>
  <p>${esc(t.joinedLead)}</p>
  <p><a class="btn-primary" href="${JOINED_APP_URL}">${esc(t.joinedOpen)}</a></p>
  <p>${esc(t.joinedOpenNote)}</p>
  <p>${esc(t.joinedAccountNote)}</p>
  <h2>${esc(t.joinedNoApp)}</h2>
  <p>${t.joinedNoAppBody(`<a href="${localPath(lang, '/')}#download">${esc(t.joinedDownload)}</a>`)}</p>
  <h2>${esc(t.joinedTests)}</h2>
  <p>${t.joinedTestsBody(`<a href="${localPath(lang, '/help/share/')}">${esc(t.joinedShare)}</a>`)}</p>
  <p class="muted">${esc(t.joinedClose)}</p>
</div>`;
  return layout({ title: `${t.joinedTitle} — echo`, description: t.joinedLead, active: '', canonical: '/joined/', body, site, noindex: true });
}

/**
 * はじめるページ（/start/）。アプリが初回に開く。つなぐものの状態（接続済みか）はアプリが echo:setup で知らせ、
 * ページからは「設定のどの欄を開くか」のリンクだけを渡す。ブラウザで開いた人には、ダウンロードと設定の場所を見せる
 */
export function startPage(site = {}) {
  const lang = langOf(site);
  const tt = START_TEXT[lang];
  const row = (id) => {
    const s = tt.setup[id];
    return `<li class="start-row" data-start-row="${id}">
      <span class="start-mark" aria-hidden="true" data-start-mark hidden></span>
      <div class="start-what"><h3>${esc(s.title)}</h3><p>${esc(s.body)}</p></div>
      <span class="start-state" data-start-done hidden>${esc(s.done ?? tt.done)}</span>
      <span class="start-where" data-start-where>${esc(tt.at)}${esc(s.where)}</span>
      <a class="try-btn" href="gnosis-echo://setup/${id}" data-start-link data-change="${esc(tt.change)}" hidden>${esc(s.connect ?? tt.connect)}</a>
    </li>`;
  };
  const card = (id) => `<a class="start-card" href="${localPath(lang, '/try/')}#${id}"><h3>${esc(tt.try[id].title)}</h3><p>${esc(tt.try[id].body)}</p><span aria-hidden="true">→</span></a>`;
  const body = `
<div class="wrap narrow start" data-start>
  <h1 class="page-title">${esc(tt.title)}</h1>
  <p class="start-noapp" data-start-noapp>${esc(tt.noApp)} <a href="${localPath(lang, '/')}#download">${esc(tt.download)}</a></p>
  <section aria-labelledby="start-setup">
    <h2 id="start-setup">${esc(tt.setupTitle)}</h2>
    <ul class="start-list">${START_SETUP.map(row).join('')}</ul>
    <p class="start-later">${esc(tt.later)}</p>
  </section>
  <section aria-labelledby="start-try">
    <h2 id="start-try">${esc(tt.tryTitle)}</h2>
    <div class="start-cards">${START_TRY.map(card).join('')}</div>
    <p class="start-later"><a href="${localPath(lang, '/try/')}#login">${esc(tt.tryAll)}</a></p>
  </section>
  <section class="start-own" aria-labelledby="start-own">
    <div><h2 id="start-own">${esc(tt.ownTitle)}</h2><p>${esc(tt.ownBody)}</p></div>
    <span class="start-where" data-start-where>${esc(tt.at)}${esc(tt.ownWhere)}</span>
    <a class="try-btn" href="gnosis-echo://setup/target" data-start-link hidden>${esc(tt.own)}</a>
  </section>
</div>`;
  return layout({ title: tt.pageTitle, description: tt.description, active: '', canonical: '/start/', body, site, noindex: true });
}

/** 試すページの 1 節。見出し・手順・触る部品。最後の節以外は「次へ」で次の節の # へ進む（アプリのチュートリアルが # を見る） */
function trySection(id, i, inner, site) {
  const tt = TRY_TEXT[langOf(site)];
  const s = tt.sections[id];
  const next = TRY_SECTIONS[i + 1];
  return `<section class="try-sec" id="${id}" aria-labelledby="${id}-title">
    <h2 id="${id}-title"><span class="try-n">${i + 1}</span>${esc(s.title)}</h2>
    <ol class="try-steps">${s.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
    <p class="try-expected"><strong>${esc(tt.expected)}</strong> ${esc(s.expected)}</p>
    <div class="try-box">${inner}</div>
    ${next ? `<p class="try-next"><a href="#${next}">${esc(tt.next)}: ${esc(tt.sections[next].title)} ↓</a></p>` : `<p class="try-end">${esc(tt.done)}</p>`}
  </section>`;
}

/**
 * echo の機能を一通り触るページ（/try/）。どこにも送らない: ログイン・フォームはページの JS が確かめて表示するだけ、
 * 通信は同じサイトの items.json を読むだけ。動きは site.js の data-try-* の所
 */
export function tryPage(site = {}) {
  const lang = langOf(site);
  const tt = TRY_TEXT[lang];
  const s = tt.sections;
  const parts = {
    login: `<form class="try-form" data-try-login data-id="${esc(TRY_LOGIN.id)}" data-password="${esc(TRY_LOGIN.password)}" data-signed-in="${esc(s.login.signedIn('{id}'))}">
      <p class="try-cred"><span>${esc(s.login.id)}: <code>${esc(TRY_LOGIN.id)}</code></span><span>${esc(s.login.password)}: <code>${esc(TRY_LOGIN.password)}</code></span></p>
      <label>${esc(s.login.id)}<input name="username" autocomplete="username" required></label>
      <label>${esc(s.login.password)}<input name="password" type="password" autocomplete="current-password" required></label>
      <button type="submit" class="try-btn">${esc(s.login.submit)}</button>
      <p class="try-out" role="alert" data-try-wrong hidden>${esc(s.login.wrong)}</p>
    </form>
    <div class="try-signed" data-try-signed hidden><p class="try-out" data-try-who></p><button type="button" class="try-btn-sub" data-try-logout>${esc(s.login.logout)}</button></div>`,
    form: `<form class="try-form" data-try-form data-sent="${esc(s.form.sent('{name}', '{plan}'))}">
      <label>${esc(s.form.name)}<input name="name" autocomplete="name" required></label>
      <label>${esc(s.form.plan)}<select name="plan">${s.form.plans.map((x) => `<option>${esc(x)}</option>`).join('')}</select></label>
      <label class="try-check"><input type="checkbox" name="agree" required>${esc(s.form.agree)}</label>
      <button type="submit" class="try-btn">${esc(s.form.submit)}</button>
      <p class="try-out" role="alert" data-try-invalid hidden>${esc(s.form.invalid)}</p>
    </form>
    <div class="try-result" data-try-result hidden>
      <div role="status" aria-live="polite"><h3>${esc(s.form.result)}</h3><p data-try-sent></p></div>
      <h3>${esc(s.form.nextTitle)}</h3>
      <ol>${s.form.nextSteps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
      <button type="button" class="try-btn-sub" data-try-reset>${esc(tt.reset)}</button>
    </div>`,
    files: `<div class="try-row">
      <label class="try-btn try-file">${esc(s.files.pick)}<input type="file" data-try-file data-picked="${esc(s.files.picked('{name}', '{size}'))}"></label>
      <a class="try-btn-sub" href="/try/sample.csv" download="echo-sample.csv">${esc(s.files.download)}</a>
    </div>
    <div class="try-row">
      <a class="try-btn-sub" href="/try/approved.pdf" download="echo-approved.pdf">${esc(s.files.approved)}</a>
      <a class="try-btn-sub" href="/try/unapproved.pdf" download="echo-unapproved.pdf">${esc(s.files.unapproved)}</a>
    </div>
    <p class="try-out" role="status" data-try-picked hidden></p>`,
    drag: `<div class="try-board" data-try-board data-count="${esc(s.drag.count('{n}'))}">
      <div class="try-col" data-try-col="todo"><h3>${esc(s.drag.todo)}</h3>${s.drag.cards.map((c, i) => `<div class="try-card" draggable="true" data-try-card="${i}">${esc(c)}</div>`).join('')}</div>
      <div class="try-col" data-try-col="done"><h3>${esc(s.drag.doneCol)}</h3></div>
    </div>
    <p class="try-out" role="status" data-try-count>${esc(s.drag.count(0))}</p>`,
    popup: `<button type="button" class="try-btn" data-try-popup="${esc(localPath(lang, '/try/popup/'))}">${esc(s.popup.open)}</button>
    <p class="try-out" role="status" data-try-color data-picked="${esc(s.popup.picked('{c}'))}" hidden></p>`,
    network: `<div class="try-row">
      <button type="button" class="try-btn" data-try-load="/try/items.json">${esc(s.network.load)}</button>
      <button type="button" class="try-btn-sub" data-try-load="/try/missing.json" data-failed="${esc(s.network.failed('{s}'))}">${esc(s.network.fail)}</button>
    </div>
    <ul class="try-items" data-try-items></ul>
    <p class="try-out" role="alert" data-try-failed hidden></p>`,
  };
  const body = `
<div class="wrap narrow try" data-try>
  <p class="try-back"><a href="${localPath(lang, '/start/')}">← ${esc(START_TEXT[lang].pageTitle)}</a></p>
  <h1 class="page-title">${esc(tt.title)}</h1>
  <p class="try-lead">${esc(tt.lead)} <span class="muted">${esc(tt.noApp)} <a href="${localPath(lang, '/')}#download">${esc(tt.download)}</a></span></p>
  <p class="try-demo">${esc(tt.demo)}</p>
  <nav class="try-toc" aria-label="${esc(tt.toc)}">${TRY_SECTIONS.map((id, i) => `<a href="#${id}">${i + 1}. ${esc(s[id].title)}</a>`).join('')}</nav>
  ${TRY_SECTIONS.map((id, i) => trySection(id, i, parts[id], site)).join('\n  ')}
  <p class="try-more"><a href="${localPath(lang, '/try/readable/')}">${esc(TRY_READABLE_TEXT[lang].link)}</a></p>
</div>`;
  return layout({ title: tt.pageTitle, description: tt.description, active: 'try', canonical: '/try/', body, site });
}

/** 試すページの「別窓」で開く小さな窓。色を選ぶと開いた側へ伝えて閉じる */
export function tryPopupPage(site = {}) {
  const lang = langOf(site);
  const p = TRY_TEXT[lang].sections.popup;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(p.popupTitle)} — echo</title>
<link rel="stylesheet" href="/assets/site.css${site.assetVersion ? `?v=${site.assetVersion}` : ''}">
<script src="/assets/site.js${site.assetVersion ? `?v=${site.assetVersion}` : ''}" defer></script>
</head>
<body class="try-popup">
<main>
<h1>${esc(p.popupTitle)}</h1>
<div class="try-row">${p.colors.map((c) => `<button type="button" class="try-btn" data-try-pick="${esc(c)}">${esc(c)}</button>`).join('')}</div>
</main>
</body>
</html>
`;
}

/**
 * 見えるかの確かめの見本（/try/readable/）。普通のボタン・白地に白文字のボタン・枠と背景の無いボタンを並べる。
 * 色は site.css の .try-readable で決め打ち（サイトの配色・ダークモードに左右されず、いつも白地にする）
 */
export function tryReadablePage(site = {}) {
  const lang = langOf(site);
  const r = TRY_READABLE_TEXT[lang];
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(r.title)} — echo</title>
<link rel="stylesheet" href="/assets/site.css${site.assetVersion ? `?v=${site.assetVersion}` : ''}">
</head>
<body class="try-readable">
<main>
<h1>${esc(r.title)}</h1>
<p>${esc(r.lead)}</p>
<h2>${esc(r.expectedTitle)}</h2>
<ol>${r.expected.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
<p><button type="button" class="rd-normal" data-readable="normal">${esc(r.normal)}</button></p>
<p>${esc(r.invisibleLabel)}: <button type="button" class="rd-invisible" data-readable="invisible">${esc(r.invisible)}</button></p>
<p>${esc(r.framelessLabel)}: <button type="button" class="rd-frameless" data-readable="frameless">${esc(r.frameless)}</button></p>
<p><a href="${localPath(lang, '/try/')}">${esc(r.back)}</a></p>
</main>
</body>
</html>
`;
}
