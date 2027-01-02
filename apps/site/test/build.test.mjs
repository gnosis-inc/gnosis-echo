import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { build, loadBilling, expandIfBlocks, expandOsBlocks, parseFrontMatter, readGaId, unlinkRepo } from '../build.mjs';
import { homePage } from '../src/pages.mjs';
import { pickDownloadSection } from '../worker/index.mjs';

test('parseFrontMatter: 見出し情報と本文を分け、related と keywords は配列にする', () => {
  const { meta, body } = parseFrontMatter('---\ntitle: A: B\nsection: start\nrelated: x, y\norder: 3\n---\n本文\n');
  assert.equal(meta.title, 'A: B');
  assert.deepEqual(meta.related, ['x', 'y']);
  assert.deepEqual(meta.keywords, []);
  assert.equal(meta.order, 3);
  assert.equal(body, '本文\n');
  assert.throws(() => parseFrontMatter('本文だけ', 'a.md'), /a\.md/);
});

test('parseFrontMatter: 改行が CRLF（Windows でのチェックアウト）でも読める', () => {
  const { meta, body } = parseFrontMatter('---\r\ntitle: A\r\nsection: start\r\n---\r\n本文\r\n::: os win\r\n- 手順\r\n:::\r\n');
  assert.equal(meta.title, 'A');
  assert.equal(meta.section, 'start');
  assert.equal(body, '本文\n::: os win\n- 手順\n:::\n');
  assert.match(expandOsBlocks(body), /data-os="win"/);
});

test('expandOsBlocks: ::: os の塊を data-os の div にし、閉じ忘れは失敗させる', () => {
  const out = expandOsBlocks('前\n::: os win\n- 手順\n:::\n後');
  assert.match(out, /<div class="os-block" data-os="win">\n\n- 手順\n\n<\/div>/);
  assert.throws(() => expandOsBlocks('::: os mac\n閉じない'), /閉じられていません/);
});

async function files(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(p)));
    else out.push(p);
  }
  return out;
}

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

test('build: すべてのページの内部リンクが dist の中の実在するファイルを指す', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  const { articles } = await build(out);
  assert.ok(articles.length >= 10);

  const pages = (await files(out)).filter((f) => f.endsWith('.html'));
  const broken = [];
  for (const page of pages) {
    const html = await readFile(page, 'utf8');
    for (const [, href] of html.matchAll(/(?:href|src)="(\/[^"#?]*)/g)) {
      if (/^\/(dl|update)\//.test(href)) continue; // 配布物は Worker が R2 から返す（dist には無い）
      const target = path.join(out, href.endsWith('/') ? `${href}index.html` : href);
      if (!(await exists(target))) broken.push(`${path.relative(out, page)} → ${href}`);
    }
  }
  assert.deepEqual(broken, []);

  const index = JSON.parse(await readFile(path.join(out, 'search-index.json'), 'utf8'));
  assert.equal(index.length, articles.length);
  assert.ok(index.every((d) => d.title && d.url.startsWith('/help/')));
});

test('build: ホームからダウンロード欄へ進めて、JS 無しでも /dl/latest/ から今の版を落とせる', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out, { released: false });
  const html = pickDownloadSection(await readFile(path.join(out, 'index.html'), 'utf8'), true);
  const main = html.slice(html.indexOf('<main'));
  assert.match(main, /<h1\b/);
  assert.match(main, /href="#download"/);
  assert.match(main, /id="download"/);
  // ダウンロード欄はページの終わり近く（よくある質問の後）。最初の画面のボタンもファイルへ直接落とせる
  assert.ok(main.indexOf('id="download"') > main.indexOf('id="faq"'));
  assert.equal((main.match(/id="download"/g) ?? []).length, 1);
  assert.match(main, /<h2[^>]*>echo を<em>無料で始める<\/em><\/h2>/);
  const hero = main.slice(main.indexOf('<section class="lp-hero"'), main.indexOf('id="troubles"'));
  assert.match(hero, /class="lp-btn" href="\/dl\/latest\/dmg" data-asset="dmg" data-os-panel="mac">/);
  assert.match(hero, /class="lp-btn" href="\/dl\/latest\/win-setup" data-asset="win-setup" data-os-panel="win" hidden>/);
  assert.deepEqual([...main.matchAll(/data-os-card="(\w+)"/g)].map((m) => m[1]), ['win', 'mac']);
  assert.match(html, /<article class="lp-system" data-os-card="mac">[\s\S]*?class="lp-btn" href="\/dl\/latest\/dmg" data-asset="dmg"/);
  assert.match(html, /<article class="lp-system" data-os-card="win">[\s\S]*?class="lp-btn" href="\/dl\/latest\/win-setup" data-asset="win-setup"/);
  assert.match(html, /href="\/dl\/latest\/mac-zip" data-asset="mac-zip"/);
  assert.match(html, /href="\/dl\/latest\/win-portable" data-asset="win-portable"/);
  // リポジトリが private の間は、配布物を出していても GitHub へのリンク（リリースノート・過去のバージョン）は出さない
  assert.doesNotMatch(html, /href="https:\/\/github\.com\/gnosis-inc\/gnosis-echo/);
  await build(out, { released: true });
  const open = pickDownloadSection(await readFile(path.join(out, 'index.html'), 'utf8'), true);
  assert.match(open, /href="https:\/\/github\.com\/gnosis-inc\/gnosis-echo\/releases\/latest">この版の変更点/);
  assert.match(open, /href="https:\/\/github\.com\/gnosis-inc\/gnosis-echo\/releases">過去のバージョン/);
});

test('build: 測定 ID を渡さなければ GA を入れず、CSP も Google への通信を許さない', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out, { gaId: undefined });
  const html = await readFile(path.join(out, 'index.html'), 'utf8');
  const headers = await readFile(path.join(out, '_headers'), 'utf8');
  assert.doesNotMatch(html, /data-ga-id/);
  assert.doesNotMatch(headers, /google/);
});

test('build: 測定 ID を渡すと全ページに載り、CSP が gtag.js と送信先を許す', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out, { gaId: 'G-TEST123' });
  for (const page of ['index.html', 'help/index.html', 'help/install/index.html', '404.html']) {
    assert.match(await readFile(path.join(out, page), 'utf8'), /<html lang="ja" data-ga-id="G-TEST123">/, page);
  }
  const csp = (await readFile(path.join(out, '_headers'), 'utf8')).match(/Content-Security-Policy: (.*)/)[1];
  assert.match(csp, /script-src 'self' https:\/\/www\.googletagmanager\.com;/);
  assert.match(csp, /connect-src 'self' https:\/\/\*\.google-analytics\.com/);
  assert.doesNotMatch(csp, /github/);
});

test('readGaId: 空なら無し、測定 ID の形でなければ失敗させる', () => {
  assert.equal(readGaId(undefined), undefined);
  assert.equal(readGaId('  '), undefined);
  assert.equal(readGaId(' G-ABC123 '), 'G-ABC123');
  assert.throws(() => readGaId('UA-1234-1'), /GA_MEASUREMENT_ID/);
  assert.throws(() => readGaId('G-x"><script>'), /GA_MEASUREMENT_ID/);
});

test('build: 公開前はダウンロード欄を準備中にし、どのページにもリポジトリへのリンクを出さない', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out, { released: false });
  const home = pickDownloadSection(await readFile(path.join(out, 'index.html'), 'utf8'), false);
  assert.match(home, /class="dl dl-soon"/);
  assert.match(home, /id="download"/);
  assert.doesNotMatch(home, /data-download|data-asset/);
  const leaks = [];
  for (const page of (await files(out)).filter((f) => f.endsWith('.html'))) {
    const html = await readFile(page, 'utf8');
    if (/href="https:\/\/github\.com\/gnosis-inc\/gnosis-echo/.test(html)) leaks.push(path.relative(out, page));
  }
  assert.deepEqual(leaks, []);
});

test('build: サーバー版は先行登録の URL があるときだけ案内する', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out, { waitlistUrl: null });
  let home = await readFile(path.join(out, 'index.html'), 'utf8');
  assert.doesNotMatch(home, /id="server"|href="\/#server"|サインイン（準備中）/);
  assert.doesNotMatch(home, /data-waitlist/);
  await build(out, { waitlistUrl: 'https://accounts.example.com/waitlist?a=1&b=2' });
  home = await readFile(path.join(out, 'index.html'), 'utf8');
  assert.match(home, /<a class="server-primary" href="https:\/\/accounts\.example\.com\/waitlist\?a=1&amp;b=2" data-waitlist>/);
  assert.doesNotMatch(home, /サインイン（準備中）/);
});

test('unlinkRepo: リポジトリへのリンクだけ外して文字を残す', () => {
  const html = '<a href="https://github.com/o/r/issues/new">Issue</a> <a href="https://github.com/o/r-x">別</a> <a href="https://github.com/o/r">r</a>';
  assert.equal(unlinkRepo(html, ['o/r']), 'Issue <a href="https://github.com/o/r-x">別</a> r');
});

test('build: CSS・JS の URL に中身のハッシュが付く', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out);
  const html = await readFile(path.join(out, 'index.html'), 'utf8');
  assert.match(html, /href="\/assets\/site\.css\?v=[0-9a-f]{10}"/);
  assert.match(html, /src="\/assets\/site\.js\?v=[0-9a-f]{10}"/);
});

test('build: 利用規約とプライバシーポリシーのページを書き出し、足元から辿れる', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-legal-'));
  await build(out, { gaId: undefined, released: false });
  const terms = await readFile(path.join(out, 'terms/index.html'), 'utf8');
  const privacy = await readFile(path.join(out, 'privacy/index.html'), 'utf8');
  assert.match(terms, /利用規約/);
  assert.match(terms, /合同会社gnosis/);
  assert.match(privacy, /プライバシーポリシー/);
  assert.match(await readFile(path.join(out, 'index.html'), 'utf8'), /href="\/terms\/"/);
  assert.match(await readFile(path.join(out, 'sitemap.xml'), 'utf8'), /\/privacy\//);
  const termsEn = await readFile(path.join(out, 'en/terms/index.html'), 'utf8');
  assert.match(termsEn, /Terms of Service/);
  assert.match(termsEn, /the Japanese version prevails/);
  assert.match(await readFile(path.join(out, 'en/index.html'), 'utf8'), /href="\/en\/terms\/">Terms of Service</);
  assert.match(await readFile(path.join(out, 'sitemap.xml'), 'utf8'), /\/en\/terms\//);
  for (const page of [terms, termsEn]) assert.match(page, /hreflang="en" href="[^"]*\/en\/terms\/"/);
});

test('build: プライバシーポリシーの Google ドライブの項が日英とも読め、互いに切り替えられる', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-privacy-'));
  await build(out, { gaId: undefined, released: false });
  const ja = await readFile(path.join(out, 'privacy/index.html'), 'utf8');
  const en = await readFile(path.join(out, 'en/privacy/index.html'), 'utf8');
  for (const page of [ja, en]) {
    assert.match(page, /drive\.file/);
    assert.match(page, /myaccount\.google\.com\/permissions/);
    assert.match(page, /hreflang="en" href="[^"]*\/en\/privacy\/"/);
  }
  assert.match(ja, /Google ドライブのデータの取り扱い/);
  assert.match(en, /<html lang="en"/);
  assert.match(en, /How we handle Google Drive data/);
  assert.match(await readFile(path.join(out, 'en/index.html'), 'utf8'), /href="\/en\/privacy\/">Privacy Policy</);
  assert.match(await readFile(path.join(out, 'sitemap.xml'), 'utf8'), /\/en\/privacy\//);
});

test('build: 英語は /en/ の下に同じページを書き出し、言語の切り替えと hreflang が同じパスを指し合う', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  const { articlesByLang } = await build(out, { released: true });
  assert.deepEqual(articlesByLang.en.map((a) => a.slug), articlesByLang.ja.map((a) => a.slug));
  for (const page of ['index.html', 'help/index.html', 'help/install/index.html', '404.html', 'joined/index.html']) {
    const ja = await readFile(path.join(out, page), 'utf8');
    const en = await readFile(path.join(out, 'en', page), 'utf8');
    assert.match(ja, /<html lang="ja">/, page);
    assert.match(en, /<html lang="en">/, page);
    // 英語のページに日本語が残っていない（言語の切り替えの「日本語」だけは許す）
    const leftover = en.replace(/<a class="top-lang"[^>]*>日本語<\/a>/, '').match(/[ぁ-んァ-ヶ一-龠]+/g);
    assert.equal(leftover, null, `en/${page}: ${leftover}`);
  }
  const ja = await readFile(path.join(out, 'help/install/index.html'), 'utf8');
  const en = await readFile(path.join(out, 'en/help/install/index.html'), 'utf8');
  assert.match(ja, /<a class="top-lang" href="\/en\/help\/install\/" hreflang="en"/);
  assert.match(en, /<a class="top-lang" href="\/help\/install\/" hreflang="ja"/);
  for (const html of [ja, en]) {
    assert.match(html, /hreflang="ja" href="https:\/\/gnosis-echo\.com\/help\/install\/"/);
    assert.match(html, /hreflang="en" href="https:\/\/gnosis-echo\.com\/en\/help\/install\/"/);
  }
  assert.match(en, /<link rel="canonical" href="https:\/\/gnosis-echo\.com\/en\/help\/install\/">/);

  const index = JSON.parse(await readFile(path.join(out, 'en/search-index.json'), 'utf8'));
  assert.ok(index.every((d) => d.url.startsWith('/en/help/')));
  const sitemap = await readFile(path.join(out, 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/gnosis-echo\.com\/en\/help\/install\/<\/loc>/);
});

test('build: 英語の記事の内部リンクは英語のページを指す', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out);
  const wrong = [];
  for (const page of (await files(path.join(out, 'en'))).filter((f) => f.endsWith('.html'))) {
    const html = await readFile(page, 'utf8');
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    // ページへのリンクだけ見る（試すページの見本ファイルのように、言語で分けないファイルは除く）
    for (const [, href] of main.matchAll(/href="(\/[^"#?]*)/g)) if (!href.startsWith('/en/') && !/^\/(dl|update)\//.test(href) && !/\.\w+$/.test(href)) wrong.push(`${path.relative(out, page)} → ${href}`);
  }
  assert.deepEqual(wrong, []);
});

test('build: はじめるページを日英で書き出し、つなぐもの・試す節・設定の場所が揃う', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out);
  for (const dir of ['', 'en/']) {
    const html = await readFile(path.join(out, `${dir}start/index.html`), 'utf8');
    // アプリへ渡せるのは、設定の欄を開くリンクだけ。アプリが状態を知らせるまでは隠しておく
    const links = [...html.matchAll(/<a [^>]*href="(gnosis-echo:[^"]*)"[^>]*>/g)];
    assert.deepEqual(links.map((m) => m[1]), ['repo', 'ai', 'account', 'target'].map((id) => `gnosis-echo://setup/${id}`));
    for (const [tag] of links) assert.match(tag, / data-start-link.* hidden>/);
    // 状態が届くまで、空の丸（選択肢に見える）も出さない
    assert.equal((html.match(/data-start-mark hidden/g) ?? []).length, 3);
    const tryHtml = await readFile(path.join(out, `${dir}try/index.html`), 'utf8');
    for (const [, id] of html.matchAll(new RegExp(`href="/${dir}try/#(\\w+)"`, 'g'))) assert.match(tryHtml, new RegExp(`id="${id}"`));
    assert.match(tryHtml, new RegExp(`href="/${dir}start/"`));
  }
});

test('build: 試すページを日英で書き出し、節の # と見本・一覧のファイルが揃う', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out);
  for (const dir of ['', 'en/']) {
    const html = await readFile(path.join(out, `${dir}try/index.html`), 'utf8');
    for (const id of ['login', 'form', 'files', 'drag', 'popup', 'network']) assert.match(html, new RegExp(`<section class="try-sec" id="${id}"`));
    assert.match(html, new RegExp(`data-try-popup="/${dir}try/popup/"`));
    assert.ok(await exists(path.join(out, `${dir}try/popup/index.html`)));
    assert.match(await readFile(path.join(out, `${dir}try/readable/index.html`), 'utf8'), /class="rd-invisible" data-readable="invisible"/);
    assert.match(html, new RegExp(`href="/${dir}try/readable/"`));
  }
  assert.match(await readFile(path.join(out, 'try/sample.csv'), 'utf8'), /^id,name,status\n/);
  assert.ok(Array.isArray(JSON.parse(await readFile(path.join(out, 'try/items.json'), 'utf8')).items));
  // 承認済み・承認前の申請書: どちらも PDF で、違いは画像のハンコだけ（文字の確認では見分けられない）
  const approved = await readFile(path.join(out, 'try/approved.pdf'));
  const unapproved = await readFile(path.join(out, 'try/unapproved.pdf'));
  for (const pdf of [approved, unapproved]) assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.match(approved.toString('latin1'), /\/Im1 Do/);
  assert.doesNotMatch(unapproved.toString('latin1'), /\/Im1 Do/);
  assert.match(await readFile(path.join(out, 'sitemap.xml'), 'utf8'), /<loc>https:\/\/gnosis-echo\.com\/en\/try\/<\/loc>/);
});

test('build + worker: ダウンロード欄は置いてある種類だけを案内する（片方の OS だけ置いた途中など）', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out, { released: false });
  const raw = await readFile(path.join(out, 'index.html'), 'utf8');
  const winOnly = pickDownloadSection(raw, ['win-setup']);
  // 最初の画面のボタンは、残った OS の方が JS 無しでも見える
  assert.match(winOnly, /data-os-panel="win">/);
  assert.doesNotMatch(winOnly, /data-os-panel="win" hidden/);
  assert.match(winOnly, /data-os-card="win"/);
  assert.doesNotMatch(winOnly, /data-os-card="mac"|data-os-panel="mac"|\/dl\/latest\/(dmg|mac-zip|win-portable)/);
  assert.match(winOnly, /href="\/dl\/latest\/win-setup"/);
  assert.match(winOnly, /<p class="dl-meta">/);
  assert.match(winOnly, /href="\/help\/install\/"/);
  assert.match(winOnly, /href="\/help\/startup-warning\/"/);
  assert.doesNotMatch(winOnly, /dl-soon|echo:/);
  // 別の形式だけ（zip だけ・ポータブル版だけ）でも、その OS の欄とそのリンクは残る
  const zipOnly = pickDownloadSection(raw, ['mac-zip']);
  assert.match(zipOnly, /data-os-card="mac"/);
  assert.match(zipOnly, /href="\/dl\/latest\/mac-zip"/);
  assert.doesNotMatch(zipOnly, /href="\/dl\/latest\/dmg"|data-os-card="win"|dl-soon/);
  // 主の形式（dmg・Setup）が無ければ、その説明は出さない。入れ方はヘルプへ案内する
  assert.doesNotMatch(zipOnly, /<p class="dl-meta">/);
  const portableOnly = pickDownloadSection(raw, ['win-portable']);
  assert.match(portableOnly, /href="\/dl\/latest\/win-portable"/);
  assert.match(portableOnly, /data-os-card="win"/);
  assert.doesNotMatch(portableOnly, /href="\/dl\/latest\/win-setup"|data-os-card="mac"|dl-soon|<p class="dl-meta">/);
  const none = pickDownloadSection(raw, []);
  assert.match(none, /class="dl dl-soon"/);
  assert.doesNotMatch(none, /data-asset|echo:/);
  const all = pickDownloadSection(raw, ['dmg', 'mac-zip', 'win-setup', 'win-portable']);
  for (const kind of ['dmg', 'mac-zip', 'win-setup', 'win-portable']) assert.match(all, new RegExp(`href="/dl/latest/${kind}"`));
});


test('home: OSS 公開の前後で、日英とも公開予定と GitHub の案内を切り替える', () => {
  for (const lang of ['ja', 'en']) {
    const before = homePage([], { lang, released: false });
    const after = homePage([], { lang, released: true });
    const notice = lang === 'ja' ? '次のリリースで、デスクトップアプリのソースコードを Apache 2.0 ライセンスで公開予定です。' : 'We plan to publish the desktop app’s source code under the Apache 2.0 license with the next release.';
    assert.ok(before.includes(notice));
    assert.ok(!after.includes(notice));
    // 見出しの下で「オープンソース」と言うので、公開前は公開予定を添え、公開後は消す
    const soon = lang === 'ja' ? 'ソースコードは次のリリースで公開します。' : 'The source code will be published with the next release.';
    assert.match(before, new RegExp(`<p class="hero-note">${soon}</p>`));
    assert.ok(!after.includes(soon));
    assert.doesNotMatch(before, /href="https:\/\/github\.com\/gnosis-inc\/gnosis-echo/);
    // 公開後は、最初の画面でダウンロードの次に GitHub を出す（案内の強さはダウンロード → GitHub の順）
    const actions = after.match(/<div class="lp-actions">[\s\S]*?<\/div>/)?.[0] ?? '';
    assert.ok(actions.indexOf('data-asset="dmg"') < actions.indexOf('href="https://github.com/gnosis-inc/gnosis-echo"'));
    const open = after.match(/<section class="lp-in lp-rule lp-open"[\s\S]*?<\/section>/)?.[0] ?? '';
    assert.match(open, /href="https:\/\/github\.com\/gnosis-inc\/gnosis-echo"/);
    for (const html of [before, after]) {
      assert.match(html, /href="#download"/);
      assert.ok(html.includes(`href="${lang === 'en' ? '/en' : ''}/help/first-test/"`));
    }
  }
});

test('home: JS がなくても、日英とも同じ並びで読め、画像は撮り直しの名前で置く', () => {
  for (const lang of ['ja', 'en']) {
    const html = homePage([], { lang, released: false });
    const flow = [...html.matchAll(/<div class="lp-flow">([\s\S]*?)<\/section>/g)][0]?.[1] ?? '';
    for (const key of ['read', 'look', 'keep']) assert.match(flow, new RegExp(`<img class="lp-shot" src="/assets/lp-step-${key}\\.${lang}\\.webp" alt="[^"]+"`));
    assert.ok(html.includes(`/assets/lp-hero.${lang}.webp`));
    assert.deepEqual([...html.matchAll(/<div class="lp-guide pet-(\w+)"/g)].map((m) => m[1]), ['working', 'waiting', 'happy']);
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    // dl-title は準備中とダウンロード欄の 2 つが印つきで入っている（Worker が片方を残す）
    assert.deepEqual([...main.matchAll(/<h[12] id="([\w-]+)-title">/g)].map((m) => m[1]), ['hero', 'troubles', 'flow', 'tools', 'start', 'cli', 'find', 'faq', 'open', 'roadmap', 'dl', 'dl']);
    // ロードマップ: 月の帯を上から順に積み、その上に項目を載せる（全部の月を貫く 2 つには時期を書かない）
    const road = main.match(/id="roadmap"[\s\S]*?<\/section>/)[0];
    assert.deepEqual([...road.matchAll(/<div class="lp-month"><span>([^<]+)</g)].map((m) => m[1]), lang === 'ja' ? ['1月', '2月', '3月'] : ['Jan', 'Feb', 'Mar']);
    assert.deepEqual([...road.matchAll(/<article class="lp-plan"><h3>([^<]+)(?:<span>([^<]+)<\/span>)?<\/h3>/g)].map((m) => m[1] + (m[2] ?? '')), lang === 'ja'
      ? ['スマホアプリ版（リリース予定日：1月上旬）', '有料サーバー（リリース予定日：1月上旬）', 'GitHub 上での動作（リリース予定日：2〜3月）', '企業向けセルフホスト版（リリース予定日：2〜3月）', 'UI・バグの改善', 'セキュリティパッチ']
      : ['Smartphone app (planned release: early January)', 'Paid server (planned release: early January)', 'echo on GitHub (planned release: February–March)', 'Self-hosted edition for companies (planned release: February–March)', 'UI improvements and bug fixes', 'Security patches']);
    // 有料サーバーの中身はサーバー実行・メール・共有ストレージの 3 つ
    assert.deepEqual([...road.matchAll(/<li><strong>([^<]+)</g)].map((m) => m[1]), lang === 'ja' ? ['サーバー実行', 'メール', '共有ストレージ'] : ['Server runs', 'Mail', 'Shared storage']);
    assert.equal(main.match(/<div class="lp-troubles">[\s\S]*?<\/div>/)[0].match(/<article>/g).length, 3);
    assert.equal(main.match(/<div class="lp-cards">[\s\S]*?<\/div>/)[0].match(/<article>/g).length, 8);
    // インストール → AI の接続 → テスト先の URL
    assert.deepEqual([...main.match(/id="start"[\s\S]*?<\/section>/)[0].matchAll(/\/help\/([\w-]+)\//g)].map((m) => m[1]), ['install', 'ai-fix', 'first-test']);
    assert.equal([...html.matchAll(/<details><summary>/g)].length, 6);
    // 右下のペットは JS があるときだけ出す
    assert.match(html, /<div class="lp-companion" data-pet hidden>/);
    // 検索欄が上の帯・使い方を探す・ペットの 3 つあっても、結果の欄の id は重ならない
    const ids = [...html.matchAll(/id="(search-results-[\w-]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length);
  }
});

test('home: 料金のリンクは billing が true のときだけ、相談はメール', () => {
  const off = homePage([], { lang: 'ja', billing: false });
  const on = homePage([], { lang: 'ja', billing: true });
  assert.doesNotMatch(off, /href="\/pricing\/"/);
  assert.match(on, /<p class="lp-consult">[\s\S]*href="\/pricing\/"/);
  assert.match(off, /<p class="lp-consult"><a href="mailto:echo-support@gnosis-tech\.net">/);
});

test('料金・特定商取引法に基づく表記: billing が false の間は出さず、足元にも載せない', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-billing-'));
  await build(out, { gaId: undefined, released: false, billing: false });
  await assert.rejects(readFile(path.join(out, 'pricing/index.html'), 'utf8'));
  await assert.rejects(readFile(path.join(out, 'en/commerce/index.html'), 'utf8'));
  assert.doesNotMatch(await readFile(path.join(out, 'index.html'), 'utf8'), /href="\/pricing\/"/);
  assert.doesNotMatch(await readFile(path.join(out, 'sitemap.xml'), 'utf8'), /\/pricing\//);
});

test('料金・特定商取引法に基づく表記: 日英がそろい、消費税・解約・日割り・猶予・事業者を書いている', async () => {
  const docs = await loadBilling();
  assert.deepEqual(docs.map((d) => `${d.lang}/${d.slug}`).sort(), ['en/commerce', 'en/pricing', 'ja/commerce', 'ja/pricing']);
  const by = (lang, slug) => docs.find((d) => d.lang === lang && d.slug === slug).html;
  for (const word of ['Stripe Tax', '日割り', '7 日', '解約', 'データは消しません']) assert.ok(by('ja', 'pricing').includes(word), word);
  for (const word of ['Stripe Tax', 'prorated', '7 days', 'Cancellation', 'not deleted']) assert.ok(by('en', 'pricing').includes(word), word);
  for (const word of ['合同会社gnosis', '所在地', '返金', 'echo-support@gnosis-tech.net']) assert.ok(by('ja', 'commerce').includes(word), word);
  assert.ok(by('en', 'pricing').includes('href="/en/commerce/"'));
  assert.ok(by('ja', 'pricing').includes('href="/commerce/"'));
});

test('料金・特定商取引法に基づく表記: 【未定】が残ったまま billing を true にすると build が止まる', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-billing-strict-'));
  await assert.rejects(build(out, { gaId: undefined, released: false, billing: true }), /【未定】/);
});

test('expandIfBlocks: 印が立っている塊だけ残し、::: os の中でも外でも使える', () => {
  const body = ['前', '::: if windows-signed', '署名あり', ':::', '::: if !windows-signed', '署名なし', ':::', '::: os win', '::: if !windows-signed', 'win 署名なし', ':::', 'win 共通', ':::', '後'].join('\n');
  assert.equal(expandIfBlocks(body, { 'windows-signed': false }), ['前', '署名なし', '::: os win', 'win 署名なし', 'win 共通', ':::', '後'].join('\n'));
  assert.equal(expandIfBlocks(body, { 'windows-signed': true }), ['前', '署名あり', '::: os win', 'win 共通', ':::', '後'].join('\n'));
  assert.throws(() => expandIfBlocks('::: if windows-sigend\nx\n:::', { 'windows-signed': true }), /windows-sigend という印はありません/);
  assert.throws(() => expandIfBlocks('::: if windows-signed\nx', { 'windows-signed': true }), /閉じられていません/);
  assert.throws(() => expandIfBlocks('x\n:::', {}), /開きがありません/);
});

test('起動の警告の記事: windowsSigned で Windows の文が切り替わる（日英）', async () => {
  const unsigned = await mkdtemp(path.join(os.tmpdir(), 'site-unsigned-'));
  const signed = await mkdtemp(path.join(os.tmpdir(), 'site-signed-'));
  await build(unsigned, { windowsSigned: false });
  await build(signed, { windowsSigned: true });
  for (const dir of ['help', 'en/help']) {
    const a = await readFile(path.join(unsigned, dir, 'startup-warning/index.html'), 'utf8');
    const b = await readFile(path.join(signed, dir, 'startup-warning/index.html'), 'utf8');
    assert.match(a, /不明な発行元|Unknown publisher/);
    assert.match(a, /まだ署名していません|not signed yet/);
    assert.doesNotMatch(b, /まだ署名していません|not signed yet/);
    assert.match(b, /確認済みの発行元|Verified publisher/);
    assert.doesNotMatch(b, /::: if/);
  }
});

test('LP とヘルプの文に版の数字（x.y.z）を手で書かない。配っている版はダウンロード欄が /api/release から出す', async () => {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const files = ['src/pages.mjs', ...(await readdir(path.join(root, 'src/help'))).filter((f) => f.endsWith('.md')).map((f) => `src/help/${f}`), ...(await readdir(path.join(root, 'src/help/en'))).filter((f) => f.endsWith('.md')).map((f) => `src/help/en/${f}`)];
  for (const f of files) {
    const text = await readFile(path.join(root, f), 'utf8');
    // IP アドレス（4 つ組）は版ではないので数えない
    const hit = text.match(/(?<![\d.])\d+\.\d+\.\d+(?![\d.])/);
    assert.equal(hit, null, `${f} に版の数字 ${hit?.[0]} が書かれています`);
  }
});

test('build: 招待の受け入れ・サインインのあとに着く /joined/ は、アプリを開くリンクを持ち、検索に載せない（#1405）', async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), 'echo-site-'));
  await build(out);
  for (const page of ['joined/index.html', 'en/joined/index.html']) {
    const html = await readFile(path.join(out, page), 'utf8');
    assert.match(html, /<a class="btn-primary" href="gnosis-echo:\/\/workspaces">/, page);
    assert.match(html, /<meta name="robots" content="noindex">/, page);
    assert.match(html, /href="(\/en)?\/#download"/, page);
    assert.match(html, page.startsWith('en/') ? /<a href="\/en\/help\/share\/">/ : /<a href="\/help\/share\/">/, page);
  }
  assert.doesNotMatch(await readFile(path.join(out, 'sitemap.xml'), 'utf8'), /joined/);
  assert.doesNotMatch(await readFile(path.join(out, 'index.html'), 'utf8'), /noindex/);
});
