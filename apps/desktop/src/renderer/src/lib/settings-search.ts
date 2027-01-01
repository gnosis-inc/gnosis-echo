/**
 * 設定画面の項目一覧と検索。各項目に 名前・説明・言いかえ語 を持たせ、
 * 設定モーダル左上の検索欄と ⌘K パレットの「設定」グループが同じ一覧を見る。
 * 画面側は行に data-setting="<id>" を付け、選ばれた項目へスクロールして光らせる。
 */
import { scoreFields } from './search.js';
import { locale, t, tc } from './i18n.js';

export type SettingsTab =
  | 'service'
  | 'refs'
  | 'repos'
  | 'connections'
  | 'sources'
  | 'materials'
  | 'results'
  | 'triggers'
  | 'targets'
  | 'account'
  | 'plan'
  | 'shortcuts'
  | 'general'
  | 'vpn'
  | 'browser'
  | 'storage'
  | 'run'
  | 'prompts'
  | 'phone'
  | 'cli'
  | 'privacy';

export type SettingsSection = 'project' | 'app' | 'running' | 'link' | 'experimental';

/** 左の並びのまとまり（上から）。experimental に入れた分類には、画面で「ベータ」の札が付く */
export const SETTINGS_SECTIONS: SettingsSection[] = ['project', 'app', 'running', 'link', 'experimental'];

export const SETTINGS_TABS: Array<{ key: SettingsTab; label: string; section: SettingsSection }> = [
  { key: 'service', label: t('対象サービス'), section: 'project' },
  { key: 'refs', label: t('参照'), section: 'project' },
  { key: 'materials', label: t('ログイン・秘密・受信口'), section: 'project' },
  { key: 'results', label: t('結果の保存先'), section: 'project' },
  { key: 'triggers', label: t('自動で確かめる'), section: 'project' },
  // GitHub・GitLab は、変更を見る・PR を書く・テストを共有する土台なので、アプリの設定のいちばん上（#1735）
  { key: 'repos', label: t('GitHub・GitLab'), section: 'app' },
  { key: 'general', label: t('一般'), section: 'app' },
  { key: 'account', label: tc('settings', 'アカウント'), section: 'app' },
  { key: 'plan', label: t('プラン'), section: 'app' },
  { key: 'targets', label: t('テスト先'), section: 'app' },
  { key: 'shortcuts', label: t('ショートカット'), section: 'app' },
  { key: 'privacy', label: t('プライバシー'), section: 'app' },
  { key: 'browser', label: t('ブラウザ'), section: 'running' },
  { key: 'run', label: t('実行'), section: 'running' },
  { key: 'storage', label: t('保存容量'), section: 'running' },
  { key: 'vpn', label: t('VPN'), section: 'running' },
  { key: 'connections', label: t('AI の接続'), section: 'link' },
  { key: 'sources', label: t('Notion・Google Drive'), section: 'link' },
  { key: 'phone', label: t('スマホ'), section: 'link' },
  { key: 'cli', label: t('コマンドライン'), section: 'link' },
  { key: 'prompts', label: t('プロンプト'), section: 'experimental' },
];

export const SECTION_LABEL: Record<SettingsSection, string> = {
  project: t('テスト先の設定'),
  app: t('アプリ'),
  running: t('ブラウザと実行'),
  link: t('AI と連携'),
  experimental: t('実験的機能'),
};

export type SettingsItem = {
  id: string;
  tab: SettingsTab;
  title: string;
  description: string;
  keywords: string[];
};

export const SETTINGS_ITEMS: SettingsItem[] = [
  {
    id: 'service.name',
    tab: 'service',
    title: t('名前'),
    description: t('テスト先の名前'),
    keywords: ['name', 'project', 'プロジェクト名', 'サービス名'],
  },
  {
    id: 'service.icon',
    tab: 'service',
    title: t('アイコン'),
    description: t('テスト先のアイコンの画像・色・文字'),
    keywords: ['icon', 'favicon', 'color', 'label', 'badge', 'アイコン', '画像', '色', '文字', 'stg', 'dev'],
  },
  {
    id: 'service.repo',
    tab: 'service',
    title: t('リポジトリ'),
    description: t('テスト先をリポジトリに紐付けて、テストをチームと共有する'),
    keywords: ['repository', 'attach', 'git', 'github', 'gitlab', 'link', '紐付け', '紐づけ', 'リポジトリ設定', 'リポジトリをつける', '共有'],
  },
  {
    id: 'service.url',
    tab: 'service',
    title: 'URL',
    description: t('テスト対象サービスのアドレス。テストはここから始まる'),
    keywords: ['url', 'address', 'domain', 'base', 'アドレス', 'ドメイン', '対象', 'サイト'],
  },
  {
    id: 'service.env',
    tab: 'service',
    title: t('実行環境'),
    description: t('ブラウザの種類・画面サイズ・1 ステップの待ち時間の上限'),
    keywords: ['browser', 'viewport', 'timeout', 'ブラウザ', '画面サイズ', '解像度', 'タイムアウト', '上限', 'chromium', 'environment', 'size'],
  },
  {
    id: 'service.device',
    tab: 'service',
    title: t('端末'),
    description: t('テストで使える端末（PC・スマホ・タブレット）。足してもテストは増えず、テストごとに流す端末を選ぶ。先頭の端末でログイン・探検し、端末を選んでいないテストも流す'),
    keywords: ['device', 'mobile', 'smartphone', 'iphone', 'android', 'ipad', 'スマホ', 'モバイル', 'タブレット', '端末', 'tablet', 'phone', 'pc'],
  },
  {
    id: 'service.trackers',
    tab: 'service',
    title: t('計測・広告の送信'),
    description: t('このプロジェクトだけ、GA・広告タグの送信を止めるか送るか、GA に印を付けて送るかを決める。決めなければユーザー設定に従う'),
    keywords: ['analytics', 'ga', 'gtm', 'tag', 'pixel', 'ads', 'tracking', '計測', '解析', 'アナリティクス', '広告', 'タグ', 'コンバージョン', 'advertising', 'internal', '内部トラフィック', 'フィルタ'],
  },
  {
    id: 'refs.list',
    tab: 'refs',
    title: t('参照'),
    description: t('対象サービスのソースコードや設計ドキュメントの場所。AI 生成が読む範囲'),
    keywords: ['reference', 'source', 'docs', 'ソース', 'ドキュメント', '設計書', '仕様書', 'github', 'gitlab', 'notion', 'drive', 'ローカル', 'web', 'リポジトリ', 'repository', 'design', 'spec'],
  },
  {
    id: 'refs.add',
    tab: 'refs',
    title: t('参照を追加'),
    description: t('ローカルフォルダ / Git リポジトリ / Notion / Google Drive / Web ページを登録する'),
    keywords: ['add', '追加', 'clone', 'フォルダ', 'notion', 'drive', 'git', 'folder', 'repository'],
  },
  {
    id: 'connections.github',
    tab: 'repos',
    title: 'GitHub',
    description: t('GitHub にログインするか Personal Access Token で、private リポジトリ・Issue・PR を読み書きする'),
    keywords: ['github', 'gh', 'oauth', 'ログイン', 'token', 'pat', 'トークン', '認証', '接続', 'connection', 'auth'],
  },
  {
    id: 'connections.gitlab',
    tab: 'repos',
    title: 'GitLab',
    description: t('glab CLI のログインか Personal Access Token で、private リポジトリ・Issue・MR を読み書きする'),
    keywords: ['gitlab', 'glab', 'ログイン', 'token', 'トークン', '認証', '接続', 'connection', 'auth', 'pat'],
  },
  {
    id: 'connections.notion',
    tab: 'sources',
    title: 'Notion',
    description: t('Notion ページを参照として読むための Integration トークン'),
    keywords: ['notion', 'integration', 'token', 'トークン', '認証', '接続', 'connection', 'auth'],
  },
  {
    id: 'connections.gdrive',
    tab: 'sources',
    title: 'Google Drive',
    description: t('Google でログインして Drive のファイルを読む。CLI や自動実行にはサービスアカウント'),
    keywords: ['google', 'drive', 'docs', 'sheets', 'oauth', 'ログイン', 'service account', 'サービスアカウント', '認証', '接続', 'connection', 'auth'],
  },
  {
    id: 'login.accounts',
    tab: 'materials',
    title: t('ログイン状態'),
    description: t('アカウントごとの保存済みログイン状態（Cookie 等）。パスワードは保存しない'),
    keywords: ['login', 'session', 'cookie', 'mfa', 'ログイン', 'パスワード', '二段階認証', 'アカウント', 'セッション', '誰として', 'password', '2fa', 'account'],
  },
  {
    id: 'secrets.list',
    tab: 'materials',
    title: t('シークレット'),
    description: t('テストが valueFrom で使う API キーやパスワードの登録状況（値は表示しない）'),
    keywords: ['secret', 'api key', 'password', 'keychain', 'キーチェーン', '環境変数', 'valuefrom', 'パスワード', '秘密', 'env'],
  },
  {
    id: 'inboxes.list',
    tab: 'materials',
    title: t('受信口'),
    description: t('テストが expectMessage で待つメール・Slack の受け口（Gmail・Microsoft 365・Slack）。足す・直すは道具の窓の「テストの材料」'),
    keywords: ['inbox', 'mail', 'email', 'メール', '受信', '受信箱', 'メールボックス', 'mailpit', 'gmail', 'microsoft', 'outlook', 'office 365', 'imap', 'slack', 'echo-mail', 'expectmessage', '認証コード', 'ワンタイムコード', 'otp', '招待', 'パスワード再設定'],
  },
  {
    id: 'results.place',
    tab: 'results',
    title: t('結果の保存先'),
    description: t('テストの結果をチームで見るための保存先（echo の公式・Google Cloud Storage・Amazon S3・Azure Blob Storage）'),
    keywords: ['results', 'storage', 'bucket', 'gcs', 's3', 'azure', 'blob', 'team', 'share', '保存先', '結果', '共有', 'チーム', 'バケット', '写真'],
  },
  {
    id: 'shortcuts.table',
    tab: 'shortcuts',
    title: t('ショートカット'),
    description: t('キーボードショートカットの一覧（⌘/ でも表示）'),
    keywords: ['shortcut', 'keyboard', 'hotkey', 'キー', 'キーボード', 'パレット', 'keys'],
  },
  {
    id: 'notify.waiting',
    tab: 'general',
    title: t('対応待ちを知らせる'),
    description: t('2段階認証コードの入力や手での操作が必要になったとき OS の通知で知らせる。Dock のバッジにも件数'),
    keywords: ['通知', '対応待ち', 'mfa', '2段階認証', 'ワンタイムコード', '手動', '手で操作', 'バッジ', 'notification', '2fa', 'otp', 'manual', 'badge'],
  },
  {
    id: 'notify.finished',
    tab: 'general',
    title: t('終了を知らせる'),
    description: t('「ぜんぶ実行」が終わったとき、成功・失敗の件数を OS の通知で知らせる'),
    keywords: ['通知', '終了', '完了', '結果', '失敗', 'ぜんぶ実行', 'notification', 'finished', 'done', 'result', 'run all'],
  },
  {
    id: 'notify.sound',
    tab: 'general',
    title: t('通知に音を付ける'),
    description: t('OS の通知に音を付ける。切ると表示だけ'),
    keywords: ['通知', '音', 'サウンド', 'ミュート', '消音', 'sound', 'mute'],
  },
  {
    id: 'look.theme',
    tab: 'general',
    title: t('配色'),
    description: t('画面を明るくするか暗くするか。OS に合わせるときは、OS の明暗に従って切り替わる'),
    keywords: ['外観', '配色', 'テーマ', 'ダークモード', 'ライト', 'ダーク', '暗い', '明るい', '黒', '白', 'theme', 'dark mode', 'light', 'appearance', 'color'],
  },
  {
    id: 'look.zoom',
    tab: 'general',
    title: t('画面の大きさ'),
    description: t('echo の画面を縮小・拡大する。中のブラウザのページは変わらない。ディスプレイごとに覚える'),
    keywords: ['外観', '大きさ', 'サイズ', '拡大', '縮小', 'ズーム', '文字', '小さい画面', 'iPad', 'zoom', 'scale', 'size'],
  },
  {
    id: 'language.ui',
    tab: 'general',
    title: t('画面の言語'),
    description: t('日本語か英語か。OS に合わせるときは、OS が日本語なら日本語、それ以外は英語'),
    keywords: ['言語', 'げんご', '英語', '日本語', 'language', 'english', 'japanese', 'locale'],
  },
  {
    id: 'you.name',
    tab: 'general',
    title: t('あなたの名前'),
    description: t('実行記録の「誰が実行したか」に残す名前。空なら PC の名前が出る。同じアカウントの端末と共有する'),
    keywords: ['名前', 'なまえ', '氏名', '誰が', '実行者', '担当', 'ユーザー', 'name', 'user', 'who', 'your name'],
  },
  {
    id: 'mobile.link',
    tab: 'phone',
    title: t('スマホとつなぐ'),
    description: t('スマホ版 echo で QR を読んでつなぐ。PC と同じ認証アプリの鍵がスマホに届く'),
    keywords: ['スマホ', 'スマートフォン', '携帯', 'iphone', 'android', 'モバイル', 'mobile', 'phone', 'qr', '認証アプリ', '2段階認証', 'totp', 'アプリ版'],
  },
  {
    id: 'vpn.list',
    tab: 'vpn',
    title: t('VPN'),
    description: t('IP 制限のあるテスト先へ通す接続。WireGuard の設定ファイルを取り込み、echo の中だけで VPN を張る'),
    keywords: ['vpn', 'wireguard', 'ip', 'ip 制限', 'ip アドレス制限', '許可リスト', 'allowlist', 'tunnel', 'トンネル', '社内', 'intranet', 'network', 'ネットワーク', '.conf'],
  },
  {
    id: 'service.net',
    tab: 'service',
    title: t('VPN 接続'),
    description: t('このテスト先のタブ・実行・起動の確認を通す VPN。選ばなければ通常の接続'),
    keywords: ['vpn', 'wireguard', 'ip 制限', 'net', 'network', 'ネットワーク', 'tunnel', 'proxy', 'プロキシ'],
  },
  {
    id: 'service.trackBranch',
    tab: 'service',
    title: t('追うブランチ'),
    description: t('echo が追いかけて確かめるブランチ。空ならリモートの既定ブランチ。作業フォルダが別のブランチのあいだは何もしない'),
    keywords: ['branch', 'ブランチ', 'track', 'target', 'main', 'develop', '追う', '追いかける', 'デフォルト', 'default'],
  },
  {
    id: 'targets.list',
    tab: 'targets',
    title: t('テスト先の一覧'),
    description: t('全部のテスト先を開く・並べ替える・足す・一覧から外す'),
    keywords: ['target', 'project', 'projects', 'プロジェクト', '管理', '切り替え', '並べ替え', '追加', '外す'],
  },
  {
    id: 'ciHost.pause',
    tab: 'run',
    title: t('手元の CI'),
    description: t('この PC で CI のジョブを回す様子を見る・止める・再開する'),
    keywords: ['ci', 'cd', 'gitlab', 'runner', 'ランナー', 'セルフホスト', 'self-hosted', 'ジョブ', 'job', 'スリープ', 'sleep', '止める', 'pause'],
  },
  {
    id: 'you.host',
    tab: 'general',
    title: t('この PC の名前'),
    description: t('実行記録の「どこで実行したか」に残す名前。既定はコンピュータ名'),
    keywords: ['pc', 'パソコン', 'マシン', 'コンピュータ', 'ホスト', 'どこで', 'host', 'machine', 'computer', 'name'],
  },
  {
    id: 'triggers.changes',
    tab: 'triggers',
    title: t('AI で変更を確かめる'),
    description: t('PR / MR が取り込まれたとき・手元でコミットしたときに、AI の確認を自動で始める。この PC の設定'),
    keywords: ['trigger', 'きっかけ', 'pr', 'mr', 'pull request', 'merge request', 'merge', 'マージ', '取り込み', 'commit', 'コミット', '変更', 'AI', '自動', 'auto'],
  },
  {
    id: 'triggers.away',
    tab: 'triggers',
    title: t('席を外している間も AI を使う'),
    description: t('10 分操作が無いとき・画面がロックされているときも、AI の確認を自動で始める。この PC の設定'),
    keywords: ['席を外す', '離席', '離れ', '放置', '不在', 'ロック', '消費', '節約', 'トークン', 'AI の確認', 'away', 'idle', 'lock', 'token', 'unattended'],
  },
  {
    id: 'triggers.list',
    tab: 'triggers',
    title: t('定期実行'),
    description: t('echo を開いている間、決めた時刻（毎日・平日・曜日・数時間ごと）にテストを流す。この PC の設定'),
    keywords: ['trigger', 'schedule', 'cron', 'きっかけ', '定期', '毎日', '毎朝', '夜間', 'スケジュール', '時刻', '自動実行', '自動', 'nightly', 'daily', 'time', 'auto run'],
  },
  {
    id: 'triggers.add',
    tab: 'triggers',
    title: t('定期実行を足す'),
    description: t('くり返し・時刻・流すテスト'),
    keywords: ['trigger', 'schedule', 'cron', '追加', 'きっかけ', '定期', 'スケジュール', 'add'],
  },
  {
    id: 'run.trackers',
    tab: 'browser',
    title: t('計測・広告の送信'),
    description: t('echo のアクセスで GA・広告タグの送信を止めるか送るか。GA に印を付けて送ると GA4 の内部トラフィックのフィルタで分けられる。プロジェクトごとにも変えられる'),
    keywords: ['analytics', 'ga', 'gtm', 'tag', 'pixel', 'ads', 'tracking', '計測', '解析', 'アナリティクス', '広告', 'タグ', 'コンバージョン', 'advertising', 'internal', '内部トラフィック', 'フィルタ'],
  },
  {
    id: 'logins.carry',
    tab: 'browser',
    title: t('共通のログイン'),
    description: t('Google・Vercel など、どのブラウザ（共通のセッション・アカウント・新しいアカウント）でも同じログインを使うサイト。どこでログイン・ログアウトしても全部に入る。サイトを足す・外す'),
    keywords: ['login', 'carry', 'cookie', 'session', 'new account', 'google', 'vercel', 'ログイン', '持ち込む', '新しいアカウント', 'shared login', '共通のログイン', '共通', 'セッション'],
  },
  {
    id: 'browser.tabIdle',
    tab: 'browser',
    title: t('使っていないタブを閉じる'),
    description: t('見ていない・触っていないタブを、この時間がたったら閉じる（既定 4 時間）。テストの実行が残したタブも。AI・CLI が開いたタブは 30 分で閉じる。お気に入りの常駐タブは閉じない。閉じたタブは ⌘⇧T で開き直せる'),
    keywords: ['tab', 'tabs', 'close', 'idle', 'auto', 'unused', 'タブ', '閉じる', '自動', '放置', '時間', '片付け', '溜まる', '残る'],
  },
  {
    id: 'run.concurrency',
    tab: 'run',
    title: t('同時に走らせるテストの数'),
    description:
      t('ぜんぶ実行で、いくつのテストを同時に走らせるか（既定 3、1 で 1 件ずつ）。設定や権限を変えるテストは自動で 1 件だけで走る'),
    keywords: ['並列', '同時', '並行', '直列', '速く', '時間', '実行', 'parallel', 'concurrency', 'workers', 'run all', 'at once'],
  },
  {
    id: 'run.browser',
    tab: 'run',
    title: t('テストを走らせるブラウザ'),
    description: t('テストをアカウントのブラウザで走らせるか、テストごとに新しいブラウザを開いて同じログイン情報でログインするか'),
    keywords: ['テスト', 'ブラウザ', 'ログイン', 'アカウント', '新しい', '分ける', '条件', 'cookie', 'session', 'login', 'browser', 'isolated', 'fresh'],
  },
  {
    id: 'storage.quota',
    tab: 'storage',
    title: t('実行記録の保存上限'),
    description:
      t('プロジェクトごとに、録画・スクショ・trace（runs/）の合計がこの容量を超えたら古い実行から消す。0 で消さない'),
    keywords: [
      '容量', 'ディスク', 'ストレージ', '保存', '上限', '録画', '動画', 'trace', 'スクショ', '削除', '消す', '掃除',
      '古い', '実行記録', '実行履歴', 'runs', 'quota', 'storage', 'disk', 'mb', 'gb', 'limit', 'recording', 'screenshot', 'delete', 'cleanup',
    ],
  },
  {
    id: 'storage.usage',
    tab: 'storage',
    title: t('いま使っている容量'),
    description: t('開いているプロジェクトの実行記録の合計と件数。「いま整理する」で上限まで減らす'),
    keywords: ['容量', '使用量', 'サイズ', '実行記録', '実行履歴', '整理', 'disk', 'usage', 'runs', 'size', 'cleanup'],
  },
  {
    id: 'signin.account',
    tab: 'account',
    title: t('サインイン'),
    description: t('gnosis-echo へのサインイン・サインアウト'),
    keywords: ['sign in', 'login', 'logout', 'account', 'clerk', 'ログイン', 'ログアウト', 'サインアウト', 'アカウント', 'sign out'],
  },
  {
    id: 'signin.workspace',
    tab: 'account',
    title: t('ワークスペース'),
    description: t('チームの切り替え・作成・メンバーの招待と管理'),
    keywords: ['workspace', 'team', 'organization', 'invite', 'member', 'チーム', '組織', '招待', 'メンバー', '切り替え'],
  },
  {
    id: 'plan.current',
    tab: 'plan',
    title: t('今のプラン'),
    description: t('ワークスペースのプランの確認・変更と、支払いの管理（解約・カード・領収書）'),
    keywords: ['plan', 'billing', 'payment', 'subscription', 'invoice', 'stripe', 'プラン', '支払い', '課金', '契約', '解約', '領収書', '請求', '有料'],
  },
  {
    id: 'plan.credits',
    tab: 'plan',
    title: t('クレジット'),
    description: t('ワークスペースのクレジットの残りと内訳、今月使った分'),
    keywords: ['credits', 'balance', 'usage', 'クレジット', '残り', '残高', '使用量', '内訳', 'お試し'],
  },
  {
    id: 'signin.sync',
    tab: 'account',
    title: t('設定とお気に入りを共有'),
    description: t('同じアカウントでサインインした端末どうしで、設定とお気に入りをそろえる'),
    keywords: ['sync', 'share', 'device', '同期', '共有', '端末', '別の pc', 'お気に入り', 'bookmark', 'favorite'],
  },
  {
    id: 'signin.secrets',
    tab: 'account',
    title: t('API キーで使う AI の接続を共有'),
    description: t('同じアカウントの端末どうしで、AI の接続をサーバーに読めない形でそろえる。端末は番号を見比べて承認する'),
    keywords: ['sync', 'share', 'device', 'e2e', 'api key', '同期', '共有', '端末', '承認', 'キー', '暗号', 'ai'],
  },
  {
    id: 'signin.secrets.logins',
    tab: 'account',
    title: t('保存したログインを共有'),
    description: t('同じアカウントの端末どうしで、保存したログインをサーバーに読めない形でそろえる'),
    keywords: ['sync', 'share', 'device', 'e2e', 'login', 'password', '同期', '共有', '端末', 'ログイン', 'パスワード', '暗号'],
  },
  {
    id: 'signin.secrets.totp',
    tab: 'account',
    title: t('認証アプリの鍵を共有'),
    description: t('同じアカウントの端末どうしで、2 段階認証のコードを作る鍵をサーバーに読めない形でそろえる'),
    keywords: ['sync', 'share', 'totp', 'mfa', '2fa', 'otp', '共有', '認証アプリ', '二段階認証', '2 段階認証'],
  },
  {
    id: 'signin.secrets.sessions',
    tab: 'account',
    title: t('共通のセッションのログイン状態を共有'),
    description: t('同じアカウントの端末どうしで、共通のセッションの Cookie（サイトのログイン状態）をサーバーに読めない形でそろえる'),
    keywords: ['sync', 'share', 'cookie', 'session', 'login', '同期', '共有', '共通のセッション', 'ログイン状態', 'クッキー'],
  },
  {
    id: 'signin.secrets.passkeys',
    tab: 'account',
    title: t('パスキーを共有'),
    description: t('同じアカウントの端末どうしで、共通のセッションのパスキーをサーバーに読めない形でそろえる'),
    keywords: ['sync', 'share', 'passkey', 'webauthn', 'fido', '同期', '共有', 'パスキー', '端末'],
  },
  {
    id: 'ai.connections',
    tab: 'connections',
    title: t('AI の接続'),
    description: t('会話・「AIにテストを直させる」で使う AI（Claude API / OpenAI API / Azure OpenAI / Amazon Bedrock / Vertex AI / ChatGPT プランなど）。複数登録して既定を 1 つ選ぶ。キーはこの PC の設定領域に保存'),
    keywords: ['ai', 'claude', 'anthropic', 'openai', 'gpt', 'azure', 'bedrock', 'aws', 'vertex', 'gemini', 'google cloud', '互換', 'chat completions', 'sarashina', 'モデル', 'デプロイ', 'api key', 'apiキー', 'キー', '接続', '生成', 'llm', 'model', 'connection'],
  },
  {
    id: 'ai.fallback',
    tab: 'connections',
    title: t('上限に達したら次の接続に切り替える'),
    description: t('AI の接続を上から順に使い、利用上限に達したら次の接続で続ける。↑↓ で使う順を並べ替える'),
    keywords: ['ai', 'codex', 'chatgpt', '上限', '切り替え', '順番', '優先', '複数', 'アカウント', 'fallback', 'limit', 'order', 'priority', 'rate limit'],
  },
  {
    id: 'prompts.list',
    tab: 'prompts',
    title: t('システムプロンプト'),
    description: t('AI に渡すシステムプロンプトをモデルごとに見る。個人とプロジェクトに、全モデル・モデル別の上書き（追記・置き換え）を置く'),
    keywords: ['prompt', 'system prompt', 'プロンプト', 'システムプロンプト', '指示', 'チューニング', '上書き', 'モデル', 'ai', 'llm', 'instructions', 'override', 'model', '実験的機能', 'ベータ', 'experimental', 'beta'],
  },
  {
    id: 'prompts.project',
    tab: 'prompts',
    title: t('プロジェクトの上書き'),
    description: t('プロジェクトの prompts/ にある上書きを、この PC で使うか'),
    keywords: ['prompt', 'プロンプト', 'プロジェクト', '共有', 'prompts', '信頼', 'project', 'override', 'trust', '実験的機能', 'ベータ', 'experimental', 'beta'],
  },
  {
    id: 'cli.install',
    tab: 'cli',
    title: t('コマンドラインツール'),
    description: t('同梱の gnosis-echo コマンドを PATH に登録する。端末や AI エージェントから使う'),
    keywords: ['cli', 'command', 'terminal', 'path', 'コマンド', '端末', 'ターミナル', 'エージェント', 'agent', 'インストール', 'install'],
  },
  {
    id: 'privacy.telemetry',
    tab: 'privacy',
    title: t('匿名の利用状況を送る'),
    description: t('機能を使った回数などの匿名データを送るかどうか（同意制）'),
    keywords: ['telemetry', 'analytics', 'テレメトリ', '送信', '同意', '匿名', '利用状況', 'プライバシー', 'privacy', 'usage', 'anonymous', 'consent'],
  },
  {
    id: 'privacy.crash',
    tab: 'privacy',
    title: t('クラッシュの要約を送る'),
    description: t('異常終了の要約を gnosis-echo の GitHub に公開の Issue として送るかどうか'),
    keywords: ['crash', 'report', 'issue', 'github', 'クラッシュ', '異常終了', '送信', '同意', 'プライバシー', 'privacy', 'consent'],
  },
  {
    id: 'privacy.diagnostics',
    tab: 'privacy',
    title: t('クラッシュ・診断情報'),
    description: t('異常終了の記録の保存先と、伏せ字にした診断情報の書き出し'),
    keywords: ['crash', 'diagnostics', 'log', 'クラッシュ', '診断', 'ログ', '書き出し', '不具合', 'export', 'bug', 'report'],
  },
];

export type SettingsHit = { item: SettingsItem; score: number };

export type SettingsSearchResult = {
  hits: SettingsHit[];
  /** タブごとの該当件数（0 のタブは含まない） */
  countByTab: Partial<Record<SettingsTab, number>>;
};

export function tabLabel(tab: SettingsTab): string {
  return SETTINGS_TABS.find((x) => x.key === tab)?.label ?? tab;
}

/** ベータ版として出している分類か（「実験的機能」のまとまりに入っているもの） */
export function isBetaTab(tab: SettingsTab): boolean {
  return SETTINGS_TABS.find((x) => x.key === tab)?.section === 'experimental';
}

/** 設定項目を検索する。空の問い合わせは何も返さない。 */
export function searchSettings(query: string, items: SettingsItem[] = SETTINGS_ITEMS): SettingsSearchResult {
  const hits: SettingsHit[] = [];
  if (!query.trim()) return { hits, countByTab: {} };
  for (const item of items) {
    const score = scoreFields(query, [
      ['pane', tabLabel(item.tab)],
      ['title', item.title],
      ['description', item.description],
      ...item.keywords.map((k): [import('./search.js').Field, string] => ['keyword', k]),
    ]);
    if (score > 0) hits.push({ item, score });
  }
  hits.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title, locale()));
  const countByTab: Partial<Record<SettingsTab, number>> = {};
  for (const h of hits) countByTab[h.item.tab] = (countByTab[h.item.tab] ?? 0) + 1;
  return { hits, countByTab };
}
