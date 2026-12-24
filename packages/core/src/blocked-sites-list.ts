/**
 * echo で開かせないサイトの一覧（金融機関・行政・お金や重要な設定に触れるサービス）。
 *
 * echo はブラウザを操作し、ログインを覚えて流せる（パスワードを預かる）し、AI がボタンを押せる。
 * 本物のお金・本人の情報・止まると困る設定に触れるサイトでそれをさせない。
 * ここに載せたドメインとその下（サブドメイン）は、echo-browser でもランナー（テスト・探検・ログイン）でも開かない。
 *
 * 足す・外すときの決まり（docs/blocked-sites.md）:
 * - ドメインは小文字・スキームなし・末尾の「.」なし。下のドメインはまとめて止まるので、親を載せたら子は載せない
 * - 金融以外の顔も持つドメイン（郵便・通販・ポータル）は、金融の部分のサブドメインだけを載せる
 * - それでも分けられないもの（通販のログイン・購入）は paths でパスの頭を絞る。paths のある項目の下には、別の項目を載せてよい
 * - 対象のサービスの SSO で通るログイン（Google・Microsoft・Apple）は載せない
 * - クラウドの管理画面（AWS・Azure・Google Cloud・Cloudflare）は載せない。検証する対象のサービスの裏側（ログ・環境変数・デプロイ・DNS・請求先）を
 *   echo の中で見に行き、テストでも確かめるため。会話の AI・CLI・テスト（ランナー）のどこからでも開ける（2026-11-01 本人の決定）
 * - 決済代行（カード決済の画面・サンドボックス）は対象のサービスの購入の流れに埋め込まれ、テストで通るので載せない
 * - 外したいという問い合わせは、一覧から外すかどうかを我々が決める（利用者の設定では外せない）
 */
export type BlockedCategory = 'bank' | 'securities' | 'crypto' | 'card' | 'payment' | 'government' | 'gambling' | 'password' | 'domain' | 'accounting' | 'shopping';

export const BLOCKED_CATEGORY_LABELS: Record<BlockedCategory, string> = {
  bank: '銀行',
  securities: '証券・FX',
  crypto: '暗号資産',
  card: 'クレジットカード',
  payment: '決済・送金',
  government: '行政の手続き',
  gambling: '公営競技の投票',
  password: 'パスワード管理',
  domain: 'ドメイン・DNS の管理',
  accounting: '会計・給与',
  shopping: '通販のログイン・購入',
};

/** paths があれば、そのパスで始まるページだけを止める（無ければドメインの下はすべて） */
export type BlockedSiteEntry = { domain: string; name: string; paths?: readonly string[] };

export const BLOCKED_SITES: Readonly<Record<BlockedCategory, readonly BlockedSiteEntry[]>> = {
  bank: [
    // 銀行だけが持てるトップレベルドメイン
    { domain: 'bank', name: '.bank' },
    { domain: 'mufg.jp', name: '三菱UFJ フィナンシャル・グループ' },
    { domain: 'smbc.co.jp', name: '三井住友銀行' },
    { domain: 'mizuhobank.co.jp', name: 'みずほ銀行' },
    { domain: 'mizuho-fg.co.jp', name: 'みずほフィナンシャルグループ' },
    { domain: 'resonabank.co.jp', name: 'りそな銀行' },
    { domain: 'saitamaresona.co.jp', name: '埼玉りそな銀行' },
    { domain: 'kansaimiraibank.co.jp', name: '関西みらい銀行' },
    { domain: 'smtb.jp', name: '三井住友信託銀行' },
    { domain: 'jp-bank.japanpost.jp', name: 'ゆうちょ銀行' },
    { domain: 'netbk.co.jp', name: '住信SBIネット銀行' },
    { domain: 'rakuten-bank.co.jp', name: '楽天銀行' },
    { domain: 'paypay-bank.co.jp', name: 'PayPay銀行' },
    { domain: 'sonybank.net', name: 'ソニー銀行' },
    { domain: 'aeonbank.co.jp', name: 'イオン銀行' },
    { domain: 'jibunbank.co.jp', name: 'auじぶん銀行' },
    { domain: 'sevenbank.co.jp', name: 'セブン銀行' },
    { domain: 'gmo-aozora.com', name: 'GMOあおぞらネット銀行' },
    { domain: 'aozorabank.co.jp', name: 'あおぞら銀行' },
    { domain: 'lawsonbank.jp', name: 'ローソン銀行' },
    { domain: 'shinseibank.com', name: 'SBI新生銀行' },
    { domain: 'sbishinseibank.co.jp', name: 'SBI新生銀行' },
    { domain: 'uibank.co.jp', name: 'UI銀行' },
    { domain: 'minna-no-ginko.com', name: 'みんなの銀行' },
    { domain: 'bank-daiwa.co.jp', name: '大和ネクスト銀行' },
    { domain: 'boy.co.jp', name: '横浜銀行' },
    { domain: 'chibabank.co.jp', name: '千葉銀行' },
    { domain: 'shizuokabank.co.jp', name: '静岡銀行' },
    { domain: '77bank.co.jp', name: '七十七銀行' },
    { domain: 'fukuoka-fg.com', name: 'ふくおかフィナンシャルグループ' },
    // 地方銀行などのインターネットバンキングの共同の置き場
    { domain: 'anser.ne.jp', name: 'ANSER' },
    { domain: 'chase.com', name: 'Chase' },
    { domain: 'bankofamerica.com', name: 'Bank of America' },
    { domain: 'wellsfargo.com', name: 'Wells Fargo' },
    { domain: 'citi.com', name: 'Citi' },
    { domain: 'citibank.com', name: 'Citibank' },
    { domain: 'hsbc.com', name: 'HSBC' },
    { domain: 'barclays.co.uk', name: 'Barclays' },
    { domain: 'wise.com', name: 'Wise' },
    { domain: 'revolut.com', name: 'Revolut' },
  ],
  securities: [
    { domain: 'sbisec.co.jp', name: 'SBI証券' },
    { domain: 'rakuten-sec.co.jp', name: '楽天証券' },
    { domain: 'monex.co.jp', name: 'マネックス証券' },
    { domain: 'matsui.co.jp', name: '松井証券' },
    { domain: 'kabu.com', name: '三菱UFJ eスマート証券' },
    { domain: 'nomura.co.jp', name: '野村證券' },
    { domain: 'daiwa.jp', name: '大和証券' },
    { domain: 'smbcnikko.co.jp', name: 'SMBC日興証券' },
    { domain: 'mizuho-sc.com', name: 'みずほ証券' },
    { domain: 'okasan.co.jp', name: '岡三証券' },
    { domain: 'click-sec.com', name: 'GMOクリック証券' },
    { domain: 'paypay-sec.co.jp', name: 'PayPay証券' },
    { domain: 'securities.dmm.com', name: 'DMM.com証券' },
    { domain: 'fx.dmm.com', name: 'DMM FX' },
    { domain: 'gaitame.com', name: '外為どっとコム' },
    { domain: 'hirose-fx.co.jp', name: 'ヒロセ通商' },
    { domain: 'schwab.com', name: 'Charles Schwab' },
    { domain: 'fidelity.com', name: 'Fidelity' },
    { domain: 'robinhood.com', name: 'Robinhood' },
    { domain: 'interactivebrokers.com', name: 'Interactive Brokers' },
    { domain: 'etrade.com', name: 'E*TRADE' },
  ],
  crypto: [
    { domain: 'bitflyer.com', name: 'bitFlyer' },
    { domain: 'coincheck.com', name: 'Coincheck' },
    { domain: 'bitbank.cc', name: 'bitbank' },
    { domain: 'zaif.jp', name: 'Zaif' },
    { domain: 'coin.z.com', name: 'GMOコイン' },
    { domain: 'bitcoin.dmm.com', name: 'DMM Bitcoin' },
    { domain: 'sbivc.co.jp', name: 'SBI VCトレード' },
    { domain: 'binance.com', name: 'Binance' },
    { domain: 'coinbase.com', name: 'Coinbase' },
    { domain: 'kraken.com', name: 'Kraken' },
    { domain: 'okx.com', name: 'OKX' },
    { domain: 'bybit.com', name: 'Bybit' },
  ],
  card: [
    { domain: 'smbc-card.com', name: '三井住友カード' },
    { domain: 'jcb.co.jp', name: 'JCB' },
    { domain: 'rakuten-card.co.jp', name: '楽天カード' },
    { domain: 'saisoncard.co.jp', name: 'セゾンカード' },
    { domain: 'eposcard.co.jp', name: 'エポスカード' },
    { domain: 'orico.co.jp', name: 'オリコ' },
    { domain: 'jaccs.co.jp', name: 'ジャックス' },
    { domain: 'lifecard.co.jp', name: 'ライフカード' },
    { domain: 'americanexpress.com', name: 'American Express' },
  ],
  payment: [
    { domain: 'paypay.ne.jp', name: 'PayPay' },
    { domain: 'pay.rakuten.co.jp', name: '楽天ペイ' },
    { domain: 'kyash.co', name: 'Kyash' },
    // 本番だけ。テスト用の sandbox.paypal.com は購入の流れのテストで通る
    { domain: 'www.paypal.com', name: 'PayPal' },
  ],
  government: [
    { domain: 'myna.go.jp', name: 'マイナポータル' },
    { domain: 'e-tax.nta.go.jp', name: 'e-Tax' },
    { domain: 'eltax.lta.go.jp', name: 'eLTAX' },
    { domain: 'nenkin.go.jp', name: '日本年金機構（ねんきんネット）' },
    { domain: 'shinsei.e-gov.go.jp', name: 'e-Gov 電子申請' },
    { domain: 'touki-kyoutaku-online.moj.go.jp', name: '登記・供託オンライン申請' },
  ],
  gambling: [
    { domain: 'ipat.jra.go.jp', name: 'JRA 即PAT' },
    { domain: 'spat4.jp', name: 'SPAT4' },
    { domain: 'oddspark.com', name: 'オッズパーク' },
    { domain: 'keiba.rakuten.co.jp', name: '楽天競馬' },
    { domain: 'winticket.jp', name: 'WINTICKET' },
    { domain: 'kdreams.jp', name: 'Kドリームス' },
    { domain: 'toto-dream.com', name: 'スポーツくじ toto' },
  ],
  password: [
    { domain: '1password.com', name: '1Password' },
    { domain: 'bitwarden.com', name: 'Bitwarden' },
    { domain: 'lastpass.com', name: 'LastPass' },
    { domain: 'keepersecurity.com', name: 'Keeper' },
    { domain: 'dashlane.com', name: 'Dashlane' },
  ],
  domain: [
    { domain: 'navi.onamae.com', name: 'お名前.com Navi' },
    { domain: 'muumuu-domain.com', name: 'ムームードメイン' },
    { domain: 'value-domain.com', name: 'バリュードメイン' },
    { domain: 'godaddy.com', name: 'GoDaddy' },
    { domain: 'namecheap.com', name: 'Namecheap' },
  ],
  accounting: [
    // サービスごとの画面ではなく、ログインと本体の置き場を止める（会社のサイトは開ける）
    { domain: 'secure.freee.co.jp', name: 'freee' },
    { domain: 'id.moneyforward.com', name: 'マネーフォワード ID' },
  ],
  shopping: [
    { domain: 'amazon.co.jp', name: 'Amazon', paths: ['/ap/', '/gp/buy/', '/gp/cart/', '/checkout/'] },
    { domain: 'amazon.com', name: 'Amazon', paths: ['/ap/', '/gp/buy/', '/gp/cart/', '/checkout/'] },
    { domain: 'id.rakuten.co.jp', name: '楽天 ID' },
    { domain: 'basket.step.rakuten.co.jp', name: '楽天市場の購入' },
    { domain: 'order.shopping.yahoo.co.jp', name: 'Yahoo!ショッピングの購入' },
  ],
};
