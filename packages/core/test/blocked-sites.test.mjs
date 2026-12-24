import test from 'node:test';
import assert from 'node:assert/strict';
import { BLOCKED_SITES, SUPPORT_EMAIL, blockedMailto, blockedPageSource, blockedPageUrl, blockedSite } from '../dist/index.js';

test('一覧のドメインとその下が当たる', () => {
  assert.equal(blockedSite('https://www.sbisec.co.jp/ETGate')?.domain, 'sbisec.co.jp');
  assert.equal(blockedSite('https://sbisec.co.jp/')?.category, 'securities');
  assert.equal(blockedSite('https://direct.bk.mufg.jp/')?.domain, 'mufg.jp');
  assert.equal(blockedSite('HTTPS://WWW.SBISEC.CO.JP./')?.domain, 'sbisec.co.jp');
  assert.equal(blockedSite('wss://stream.binance.com/ws')?.category, 'crypto');
  assert.equal(blockedSite('https://www.example.bank/')?.domain, 'bank');
});

test('似た名前・親のドメイン・http(s) 以外は当たらない', () => {
  assert.equal(blockedSite('https://notsbisec.co.jp/'), null);
  assert.equal(blockedSite('https://sbisec.co.jp.example.com/'), null);
  // 金融の部分だけ載せたドメインの、ほかの部分
  assert.equal(blockedSite('https://www.post.japanpost.jp/'), null);
  assert.equal(blockedSite('https://www.dmm.com/'), null);
  assert.equal(blockedSite('https://example.com/?next=https://www.sbisec.co.jp/'), null);
  assert.equal(blockedSite('about:blank'), null);
  assert.equal(blockedSite('data:text/html,hi'), null);
  assert.equal(blockedSite('not a url'), null);
});

test('一覧は決まりどおり（小文字・重複なし・親と子の二重載せなし）', () => {
  const all = Object.values(BLOCKED_SITES).flat().map((e) => e.domain);
  assert.equal(new Set(all).size, all.length, '重複');
  const narrowed = new Set(Object.values(BLOCKED_SITES).flat().filter((e) => e.paths).map((e) => e.domain));
  for (const d of all) {
    assert.match(d, /^[a-z0-9-]+(\.[a-z0-9-]+)*$/, d);
    const parent = all.find((p) => p !== d && !narrowed.has(p) && d.endsWith(`.${p}`));
    assert.equal(parent, undefined, `${d} は ${parent} の下`);
  }
});

test('止めた画面は元の URL を読み戻せ、問い合わせのメールに URL が入る', () => {
  const site = blockedSite('https://www.sbisec.co.jp/a?b=1&c="x"');
  assert.ok(site);
  const page = blockedPageUrl(site, '0.2.0');
  assert.equal(blockedPageSource(page), site.url);
  assert.equal(blockedPageSource('data:text/html,<p>hi</p>'), null);
  assert.equal(blockedPageSource('https://www.sbisec.co.jp/'), null);
  const mail = blockedMailto(site, '0.2.0');
  assert.ok(mail.startsWith(`mailto:${SUPPORT_EMAIL}?`));
  assert.ok(decodeURIComponent(mail).includes(site.url));
});

test('一覧を渡せば、それで照合する', () => {
  const list = { bank: [{ domain: 'example.test', name: 'テスト' }], securities: [], crypto: [], card: [] };
  assert.equal(blockedSite('https://a.example.test/', list)?.name, 'テスト');
  assert.equal(blockedSite('https://www.sbisec.co.jp/', list), null);
});

test('paths のある項目はそのパスだけ、その下の別の項目はまるごと', () => {
  assert.equal(blockedSite('https://www.amazon.co.jp/ap/signin?x=1')?.category, 'shopping');
  assert.equal(blockedSite('https://www.amazon.co.jp/gp/buy/spc/handlers/display.html')?.category, 'shopping');
  assert.equal(blockedSite('https://www.amazon.co.jp/dp/B000000000'), null);
  assert.equal(blockedSite('https://order.shopping.yahoo.co.jp/cgi-bin/order')?.category, 'shopping');
  assert.equal(blockedSite('https://shopping.yahoo.co.jp/'), null);
});

test('本番だけ止めて、テスト用のサンドボックスは通す', () => {
  assert.equal(blockedSite('https://www.paypal.com/signin')?.category, 'payment');
  assert.equal(blockedSite('https://www.sandbox.paypal.com/checkoutnow'), null);
  assert.equal(blockedSite('https://accounts.google.com/'), null);
  assert.equal(blockedSite('https://login.microsoftonline.com/'), null);
});

test('クラウドの管理画面はどこからでも開ける（検証する対象の裏側を見に行く）。ドメイン登録業者は止めたまま', () => {
  for (const url of ['https://console.cloud.google.com/run?project=x', 'https://ap-northeast-1.console.aws.amazon.com/ec2/home', 'https://signin.aws.amazon.com/', 'https://portal.azure.com/', 'https://dash.cloudflare.com/']) {
    assert.equal(blockedSite(url), null, url);
  }
  assert.equal(blockedSite('https://navi.onamae.com/')?.category, 'domain');
});
