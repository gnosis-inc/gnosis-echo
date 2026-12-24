// サイト全体で使う固定値。リポジトリの置き場所が変わったらここだけ直す。
export const config = {
  origin: 'https://gnosis-echo.com',
  // ソースと不具合報告の場所
  sourceRepo: 'gnosis-inc/gnosis-echo',
  // リリースノートを載せる Release の場所。docs/release.md の ECHO_RELEASE_REPO と揃える。
  // 未設定ならソースと同じリポジトリの Releases に載る
  releasesRepo: 'gnosis-inc/gnosis-echo',
  // ダウンロード欄は設定で切り替えない。トップページは Worker を通り、R2 に配布物（latest*.yml）があればダウンロード欄、
  // 無ければ「準備中」を出す（worker/index.mjs の homePage）。release ブランチの公開で置いた瞬間に出る
  // リポジトリを public にしたら true にする。false の間は GitHub へのリンク（ソース・Issue・Discussions・
  // リリースノート・過去のバージョン）を出さない
  released: false,
  // サーバー版の先行登録（Clerk の Account Portal の Waitlist ページ）。null の間はサーバー版の欄に
  // 「準備中」のボタンを出す。Clerk の本番インスタンスを作ったらその URL を入れる
  waitlistUrl: null,
  // 料金と特定商取引法に基づく表記のページ（src/billing/*.md）を出すか。値段が決まり、Stripe を本番に切り替える
  // ときにオーナーが確かめてから true にする。本文に【未定】が残っていると true では build が止まる（#1191）
  billing: false,
  // 配っている Windows 版にコード署名が付いているか（#431）。ヘルプの「起動すると警告が出る」は ::: if windows-signed の塊で
  // 文を出し分ける。署名を付けた版を R2 に置いたら true にする（版の数字は文に書かない。配っている版はダウンロード欄が出す）
  windowsSigned: false,
  // 運用会社のサイト（フッターとトップの相談の欄）
  companyUrl: 'https://www.gnosis-tech.net/',
  // 問い合わせ先（公開の場に書けない相談・アクセス制限の解除）。アプリの SUPPORT_EMAIL（packages/core/src/blocked-sites.ts）と揃える
  supportEmail: 'echo-support@gnosis-tech.net',
  // ヘルプ記事の「このページを GitHub で編集」の起点
  helpSourceDir: 'apps/site/src/help',
};

export const github = (repo, path = '') => `https://github.com/${repo}${path}`;
