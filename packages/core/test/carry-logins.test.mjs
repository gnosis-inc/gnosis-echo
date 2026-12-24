// `npm test -w @gnosis-echo/core`（先に build）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARRY_SITE_GROUPS, carrySitesFor, carrySitesFrom, DEFAULT_CARRY_SITES, groupCarrySites, normalizeCarrySite, applySharedLoginChange, sharedCookies, sharedLoginChange, sharedSiteOf, withSharedCookies } from '../dist/index.js';

const cookie = (name, domain, expires = -1) => ({ name, value: 'v', domain, path: '/', expires, httpOnly: true, secure: true, sameSite: 'Lax' });

test('normalizeCarrySite: ホスト名にそろえ、読めない・広すぎる・開かせないサイトは null', () => {
  assert.equal(normalizeCarrySite(' .Google.com '), 'google.com');
  assert.equal(normalizeCarrySite('https://www.github.com/login'), 'github.com');
  assert.equal(normalizeCarrySite('*.vercel.com'), 'vercel.com');
  assert.equal(normalizeCarrySite('accounts.google.com'), 'accounts.google.com');
  assert.equal(normalizeCarrySite('com'), null);
  assert.equal(normalizeCarrySite('co.jp'), null);
  assert.equal(normalizeCarrySite('com.au'), null);
  for (const suffix of ['github.io', 'appspot.com', 'k12.ca.us', 'a.ck']) assert.equal(normalizeCarrySite(suffix), null, suffix);
  for (const site of ['alice.github.io', 'alice.appspot.com', 'school.k12.ca.us', 'www.ck', 'www.github.io']) assert.equal(normalizeCarrySite(site), site, site);
  assert.equal(normalizeCarrySite('127.0.0.1'), null);
  assert.equal(normalizeCarrySite('example.com:8080'), null);
  assert.equal(normalizeCarrySite('exa mple.com'), null);
  assert.equal(normalizeCarrySite(''), null);
  assert.equal(normalizeCarrySite('mufg.jp'), null);
});

test('既定のサイトは、どれも設定で足せる形のまま（開かせないサイト・広すぎる指定・重複が無い）', () => {
  for (const site of DEFAULT_CARRY_SITES) assert.equal(normalizeCarrySite(site), site, site);
  assert.equal(new Set(DEFAULT_CARRY_SITES).size, DEFAULT_CARRY_SITES.length);
});

test('carrySitesFrom: 未設定は既定、空は共通にしない、重複と読めないものを除く', () => {
  assert.deepEqual(carrySitesFrom(undefined), [...DEFAULT_CARRY_SITES]);
  assert.deepEqual(carrySitesFrom([]), []);
  assert.deepEqual(carrySitesFrom(['google.com', 'https://google.com/', 'co.jp', 42, 'vercel.com']), ['google.com', 'vercel.com']);
});

test('carrySitesFor: テスト先そのもののサイトは共通にしない', () => {
  const sites = ['google.com', 'github.com', 'accounts.example.com', 'vercel.com'];
  assert.deepEqual(carrySitesFor(sites, 'https://github.com/org/repo'), ['google.com', 'accounts.example.com', 'vercel.com']);
  assert.deepEqual(carrySitesFor(sites, 'https://app.github.com/'), ['google.com', 'accounts.example.com', 'vercel.com']);
  assert.deepEqual(carrySitesFor(sites, 'https://www.example.com/'), ['google.com', 'github.com', 'vercel.com']);
  assert.deepEqual(carrySitesFor(sites, 'https://app.example.com/'), ['google.com', 'github.com', 'vercel.com']);
  assert.deepEqual(carrySitesFor(sites, 'https://github.com./'), ['google.com', 'accounts.example.com', 'vercel.com']);
  assert.deepEqual(carrySitesFor(sites, 'https://APP.EXAMPLE.COM./'), ['google.com', 'github.com', 'vercel.com']);
  assert.deepEqual(carrySitesFor(['login.example.co.jp', 'google.com'], 'https://app.example.co.jp/'), ['google.com']);
  assert.deepEqual(carrySitesFor(['login.alice.github.io', 'bob.github.io'], 'https://app.alice.github.io/'), ['bob.github.io']);
  // Vercel のプレビュー（vercel.app）は vercel.com のログインを使うので共通にする
  assert.deepEqual(carrySitesFor(sites, 'https://my-app-git-feature.vercel.app/'), sites);
  assert.deepEqual(carrySitesFor(sites, undefined), sites);
});

test('sharedCookies: 選んだサイトの Cookie だけ、切れたものは除く', () => {
  const now = Math.floor(Date.now() / 1000);
  const common = {
    cookies: [
      cookie('SID', '.google.com', now + 3600),
      cookie('OLD', '.google.com', now - 10),
      cookie('LSID', 'accounts.google.com'),
      cookie('user_session', 'github.com'),
      cookie('_vercel', 'vercel.com'),
      cookie('mine', 'app.example.com'),
      cookie('fake', 'notgoogle.com'),
    ],
    origins: [{ origin: 'https://accounts.google.com', localStorage: [{ name: 'k', value: 'v' }] }],
  };
  const names = (cs) => cs.map((c) => c.name).sort();
  assert.deepEqual(names(sharedCookies(common, ['google.com', 'vercel.com'])), ['LSID', 'SID', '_vercel']);
  assert.deepEqual(sharedCookies(null, ['google.com']), []);
  assert.deepEqual(sharedCookies(common, []), []);
});

test('withSharedCookies: ブラウザが持っていた共通のサイトの Cookie は捨てて、共通の分に置き換える', () => {
  const mine = [cookie('old', '.google.com'), cookie('app', 'app.example.com')];
  const shared = [cookie('SID', '.google.com')];
  assert.deepEqual(withSharedCookies(mine, ['google.com'], shared).map((c) => c.name), ['app', 'SID']);
  // 共通のサイトからログアウト（空）: その分だけ消える
  assert.deepEqual(withSharedCookies(mine, ['google.com'], []).map((c) => c.name), ['app']);
});

test('sharedSiteOf: どのサイトの Cookie か', () => {
  assert.equal(sharedSiteOf('.accounts.google.com', ['github.com', 'google.com']), 'google.com');
  assert.equal(sharedSiteOf('notgoogle.com', ['google.com']), null);
});

test('sharedLoginChange: 変えた分だけ。期限の延長と期限切れは渡さず、ホスト限定とドメイン Cookie は分ける', () => {
  const v = (name, value, domain = '.google.com', expires = -1) => ({ ...cookie(name, domain, expires), value });
  const before = [v('SID', 'a'), v('same', 'x', '.google.com', 5000), v('out', 'o'), v('old', 'e', '.google.com', 900), v('SID', 'host', 'google.com')];
  const now = [v('SID', 'b'), v('same', 'x', '.google.com', 9000), v('SID', 'host', 'google.com'), v('new', 'n')];
  const change = sharedLoginChange(before, now, 1000);
  assert.deepEqual(change.set.map((c) => [c.name, c.value]), [['SID', 'b'], ['new', 'n']]);
  assert.deepEqual(change.remove.map((c) => c.name), ['out']);

  const state = { cookies: [v('SID', 'a'), v('out', 'o'), v('theirs', 't'), v('app', '1', 'app.example.com')], origins: [] };
  const next = applySharedLoginChange(state, change);
  assert.deepEqual(next.cookies.map((c) => [c.name, c.value]), [['SID', 'b'], ['theirs', 't'], ['app', '1'], ['new', 'n']]);
  assert.equal(applySharedLoginChange(next, change), next);
});

test('共有サービスの親名では全利用者を写せず、指定した利用者のサイトだけを共通にする', () => {
  const alice = cookie('login', 'alice.github.io');
  const common = { cookies: [alice, cookie('login', 'bob.github.io')], origins: [] };
  assert.deepEqual(sharedCookies(common, carrySitesFrom(['github.io'])), []);
  assert.deepEqual(sharedCookies(common, carrySitesFrom(['github.io', 'alice.github.io'])), [alice]);
});

test('groupCarrySites: 既定は種類ごと、ほかは「その他」に足した順、空の見出しは出さない', () => {
  const groups = groupCarrySites(['zz.example', 'github.com', 'google.com', 'aa.example']);
  assert.deepEqual(groups, [
    { id: 'login', sites: ['google.com'] },
    { id: 'dev', sites: ['github.com'] },
    { id: 'other', sites: ['zz.example', 'aa.example'] },
  ]);
  assert.deepEqual(DEFAULT_CARRY_SITES, CARRY_SITE_GROUPS.flatMap((g) => g.sites));
});
