// テストが持ち込む・書き戻すログイン状態を「ログインに要るもの」に絞る（login-state.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLoginEntry, loginOnly, withLoginFrom } from '../dist/index.js';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln';
const O = 'https://app.example.com';
const ls = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
const names = (state, origin = O) => (state.origins.find((o) => o.origin === origin)?.localStorage ?? []).map((e) => `${e.name}=${e.value}`).sort();

test('isLoginEntry: トークン・セッション・利用者・言語・案内や同意の印の名前と、JWT・トークン入りの JSON はログインに要る。画面の覚えは要らない', () => {
  for (const name of ['accessToken', 'sb-abc-auth-token', '@@auth0spajs@@::x', 'firebase:authUser:k', 'session', 'currentUser', 'lang', 'i18nextLng', 'onboardingDone', 'tourSeen', 'cookieConsent', 'dismissedBanner']) assert.equal(isLoginEntry(name, 'x'), true, name);
  assert.equal(isLoginEntry('anything', JWT), true);
  assert.equal(isLoginEntry('store', '{"refresh_token":"r","user":1}'), true);
  for (const name of ['dataDrawerState::t1', 'sidebarOpen', 'sortOrder', 'theme']) assert.equal(isLoginEntry(name, '{"searchQuery":"x"}'), false, name);
});

test('loginOnly: Cookie と IndexedDB はそのまま、localStorage は画面の覚えを外す。何も残らない origin は落とす', () => {
  const cookies = [{ name: 'sid', value: 'ok', domain: 'app.example.com', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' }];
  const idb = [{ name: 'firebaseLocalStorageDb', version: 1, stores: [] }];
  const state = {
    cookies,
    origins: [
      { origin: O, localStorage: ls({ token: JWT, 'dataDrawerState::t1': '{"searchQuery":"echo-test-1-join"}' }) },
      { origin: 'https://other.example.com', localStorage: ls({ sidebarOpen: 'true' }) },
      { origin: 'https://idb.example.com', localStorage: ls({ sortOrder: 'asc' }), indexedDB: idb },
    ],
  };
  const out = loginOnly(state);
  assert.deepEqual(out.cookies, cookies);
  assert.deepEqual(names(out), [`token=${JWT}`]);
  assert.equal(out.origins.some((o) => o.origin === 'https://other.example.com'), false);
  assert.deepEqual(out.origins.find((o) => o.origin === 'https://idb.example.com'), { origin: 'https://idb.example.com', localStorage: [], indexedDB: idb });
});

test('withLoginFrom: ログインに要るものはテストの終わりの値、画面の覚えは保存の値のまま（作った・変えた・消したものは入れない）', () => {
  const saved = {
    cookies: [{ name: 'tenant', value: 'a', domain: 'app.example.com', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
    origins: [{ origin: O, localStorage: ls({ token: 'old', 'dataDrawerState::t1': '{"searchQuery":""}', sidebarOpen: 'true' }) }],
  };
  const current = {
    cookies: [{ ...saved.cookies[0], value: 'b' }],
    origins: [
      { origin: O, localStorage: ls({ token: 'new', 'dataDrawerState::t1': '{"searchQuery":"echo-test-9-join"}', sortOrder: 'desc' }), indexedDB: [{ name: 'db', version: 2, stores: [] }] },
      { origin: 'https://new.example.com', localStorage: ls({ refreshToken: 'r', panel: 'x' }) },
    ],
  };
  const out = withLoginFrom(saved, current);
  assert.equal(out.cookies[0].value, 'b');
  assert.deepEqual(names(out), ['dataDrawerState::t1={"searchQuery":""}', 'sidebarOpen=true', 'token=new']);
  assert.deepEqual(out.origins.find((o) => o.origin === O).indexedDB, [{ name: 'db', version: 2, stores: [] }]);
  assert.deepEqual(names(out, 'https://new.example.com'), ['refreshToken=r']);
  // ログインのトークンが消えた（ログアウト）なら消える。画面の覚えだけの origin は保存のまま
  const loggedOut = withLoginFrom(saved, { cookies: [], origins: [] });
  assert.deepEqual(names(loggedOut), ['dataDrawerState::t1={"searchQuery":""}', 'sidebarOpen=true']);
  assert.deepEqual(loggedOut.cookies, []);
});
