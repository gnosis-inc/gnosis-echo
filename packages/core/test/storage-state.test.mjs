// ログイン状態の保存ファイル（Playwright の storageState）と Electron の Cookie の行き来のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cookiesFromElectron,
  cookiesToElectron,
  cookieNamesFor,
  hasAuthStateFor,
  hasCookiesFor,
  indexedDbCounts,
  keepEmptiedDatabases,
  lostCookiesFor,
  readStorageState,
  readStorageStateForCompare,
  replaceOriginStorage,
  sameStorageState,
  storageStateText,
  writeStorageState,
} from '../dist/index.js';

const pw = {
  name: 'session_id',
  value: 'abc',
  domain: 'app.example.test',
  path: '/',
  expires: 1800000000,
  httpOnly: true,
  secure: true,
  sameSite: 'Lax',
};
const pwDomain = { ...pw, name: 'tenant', domain: '.example.test', expires: -1, sameSite: 'None', secure: true };

test('保存の Cookie を Electron に入れる形へ: ホスト限定は domain を渡さず、ドメイン Cookie は渡す', () => {
  const [a, b] = cookiesToElectron([pw, pwDomain]);
  assert.equal(a.url, 'https://app.example.test/');
  assert.equal(a.domain, undefined);
  assert.equal(a.expirationDate, 1800000000);
  assert.equal(a.sameSite, 'lax');
  assert.equal(b.url, 'https://example.test/');
  assert.equal(b.domain, '.example.test');
  assert.equal(b.expirationDate, undefined, 'セッション Cookie は期限を渡さない');
  assert.equal(b.sameSite, 'no_restriction');
});

test('Electron の Cookie を保存の形へ戻すと元どおり', () => {
  const back = cookiesFromElectron([
    { name: 'session_id', value: 'abc', domain: 'app.example.test', hostOnly: true, path: '/', secure: true, httpOnly: true, session: false, expirationDate: 1800000000.7, sameSite: 'lax' },
    { name: 'tenant', value: 'abc', domain: '.example.test', hostOnly: false, path: '/', secure: true, httpOnly: true, session: true, sameSite: 'no_restriction' },
    { name: 'x', value: 'y', domain: 'app.example.test', hostOnly: true, path: '/', sameSite: 'unspecified' },
  ]);
  assert.deepEqual(back[0], pw);
  assert.deepEqual(back[1], pwDomain);
  assert.equal(back[2].sameSite, 'Lax');
  assert.equal(back[2].expires, -1);
  assert.equal(back[2].httpOnly, false);
});

test('読み書き: 隣に書いてから置き換える。壊れたファイルは null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-ss-'));
  const file = path.join(dir, 'sessions', 'admin.json');
  assert.equal(readStorageState(file), null);
  writeStorageState(file, { cookies: [pwDomain, pw], origins: [{ origin: 'https://app.example.test', localStorage: [{ name: 'b', value: '1' }, { name: 'a', value: '2' }] }] });
  assert.ok(!fs.existsSync(`${file}.tmp`));
  const r = readStorageState(file);
  assert.equal(r.cookies[0].name, 'tenant', '並びは domain・path・name で揃う');
  assert.equal(r.origins[0].localStorage[0].name, 'a');
  fs.writeFileSync(file, '{ not json');
  assert.equal(readStorageState(file), null);
});

test('origin の localStorage を入れ替える。空になれば落とすが IndexedDB があれば残す', () => {
  const origins = [
    { origin: 'https://a.test', localStorage: [{ name: 'k', value: 'v' }] },
    { origin: 'https://b.test', localStorage: [{ name: 'k', value: 'v' }], indexedDB: [{ name: 'db' }] },
  ];
  const r1 = replaceOriginStorage(origins, 'https://a.test', []);
  assert.deepEqual(r1.map((o) => o.origin), ['https://b.test']);
  const r2 = replaceOriginStorage(origins, 'https://b.test', []);
  assert.deepEqual(r2.find((o) => o.origin === 'https://b.test'), { origin: 'https://b.test', localStorage: [], indexedDB: [{ name: 'db' }] });
  const r3 = replaceOriginStorage(origins, 'https://c.test', [{ name: 'n', value: '1' }]);
  assert.equal(r3.length, 3);
});

test('読めた IndexedDB で入れ替える。書き出せなかったデータベースは前の分を残し、消えたものは落とす', () => {
  const db = (name, v) => ({ name, version: 1, stores: [{ name: 's', autoIncrement: false, keyPath: 'k', records: [{ value: { k: v } }], indexes: [] }] });
  const origins = [{ origin: 'https://b.test', localStorage: [], indexedDB: [db('auth', 'old'), db('cache', 'old'), db('gone', 'old')] }];
  const r = replaceOriginStorage(origins, 'https://b.test', [], { databases: [db('auth', 'new')], skipped: ['cache'] });
  assert.deepEqual(r[0].indexedDB.map((d) => `${d.name}:${d.stores[0].records[0].value.k}`), ['auth:new', 'cache:old']);
  // 何も無くなれば origin ごと落とす
  assert.deepEqual(replaceOriginStorage(origins, 'https://b.test', [], { databases: [], skipped: [] }), []);
  // 読めなかった（渡さない）ときは前の分のまま
  assert.equal(replaceOriginStorage(origins, 'https://b.test', [])[0].indexedDB.length, 3);
});

test('IndexedDB のデータベース・ストアの並びが違っても同じ中身なら同じ', () => {
  const st = (n) => ({ name: n, autoIncrement: false, records: [], indexes: [] });
  const a = { cookies: [], origins: [{ origin: 'https://b.test', localStorage: [], indexedDB: [{ name: 'x', version: 1, stores: [st('1'), st('2')] }, { name: 'y', version: 1, stores: [] }] }] };
  const b = { cookies: [], origins: [{ origin: 'https://b.test', localStorage: [], indexedDB: [{ name: 'y', version: 1, stores: [] }, { name: 'x', version: 1, stores: [st('2'), st('1')] }] }] };
  assert.equal(sameStorageState(a, b), true);
});

test('対象宛ての Cookie があるか', () => {
  assert.equal(hasCookiesFor({ cookies: [pwDomain], origins: [] }, 'https://app.example.test/x'), true);
  assert.equal(hasCookiesFor({ cookies: [pw], origins: [] }, 'https://other.test'), false);
  assert.equal(hasCookiesFor({ cookies: [], origins: [] }, 'https://app.example.test'), false);
});

test('ログインの状態らしいもの: Cookie か、その origin の localStorage・IndexedDB（トークンを localStorage に置くアプリ）', () => {
  assert.equal(hasAuthStateFor({ cookies: [pwDomain], origins: [] }, 'https://app.example.test/x'), true);
  const ls = { cookies: [], origins: [{ origin: 'http://127.0.0.1:3000', localStorage: [{ name: 'jwt', value: 't' }] }] };
  assert.equal(hasAuthStateFor(ls, 'http://127.0.0.1:3000/'), true);
  assert.equal(hasAuthStateFor(ls, 'http://127.0.0.1:4000/'), false);
  assert.equal(hasAuthStateFor({ cookies: [], origins: [{ origin: 'http://127.0.0.1:3000', localStorage: [] }] }, 'http://127.0.0.1:3000'), false);
});

test('同じ中身なら並びが違っても同じと見なす', () => {
  const a = { cookies: [pw, pwDomain], origins: [] };
  const b = { cookies: [pwDomain, pw], origins: [] };
  assert.equal(sameStorageState(a, b), true);
  assert.equal(sameStorageState(a, { cookies: [pw], origins: [] }), false);
});

test('lostCookiesFor: 対象宛てで消えた Cookie の名前だけ（セッションの Cookie が消えてほかが残った追い出しを見分ける）', () => {
  const c = (name, domain) => ({ name, value: 'v', domain, path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' });
  const prev = { cookies: [c('sid', 'app.example.test'), c('workspace', 'app.example.test'), c('NID', '.google.com')], origins: [] };
  const next = { cookies: [c('workspace', 'app.example.test')], origins: [] };
  assert.deepEqual(cookieNamesFor(prev, 'https://app.example.test/'), ['sid', 'workspace']);
  assert.deepEqual(lostCookiesFor(prev, next, 'https://app.example.test/'), ['sid']);
  assert.deepEqual(lostCookiesFor(prev, prev, 'https://app.example.test/'), []);
  assert.deepEqual(lostCookiesFor(prev, next, 'not a url'), []);
});

test('keepEmptiedDatabases: 中身のあったデータベースが空になったら前のまま残す（新しく増えた・中身が変わった分は入れ替える）', () => {
  const db = (name, n) => ({ name, version: 1, stores: [{ name: 's', autoIncrement: false, keyPath: 'k', records: Array.from({ length: n }, (_, i) => ({ value: { k: i } })), indexes: [] }] });
  const o = 'https://app.example.test';
  const prev = { cookies: [], origins: [{ origin: o, localStorage: [], indexedDB: [db('auth', 1), db('cache', 3)] }] };
  const next = { cookies: [], origins: [{ origin: o, localStorage: [], indexedDB: [db('auth', 0), db('cache', 2), db('more', 0)] }] };
  const r = keepEmptiedDatabases(prev, next);
  assert.deepEqual(r.kept, ['app.example.test/auth']);
  assert.deepEqual(indexedDbCounts(r.state, o), ['auth:1', 'cache:2', 'more:0']);
  assert.equal(keepEmptiedDatabases(prev, prev).state, prev);
  assert.deepEqual(keepEmptiedDatabases(prev, prev).kept, []);
});

test('書き戻し前の読み: 自分で書いた後は読み直さずに比べられ、別のプロセスが置き換えたら読み直す・消えたら null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-state-compare-'));
  const file = path.join(dir, 'state.json');
  const cookie = (name, value) => ({ name, value, domain: 'example.com', path: '/', expires: -1, httpOnly: false, secure: true, sameSite: 'Lax' });
  const a = { cookies: [cookie('b', '2'), cookie('a', '1')], origins: [] };
  assert.equal(readStorageStateForCompare(file), null);
  writeStorageState(file, a);
  const seen = readStorageStateForCompare(file);
  assert.equal(seen.text, storageStateText(a));
  assert.deepEqual(readStorageState(file), seen.state);
  // ほかのプロセス（ランナー）が隣に書いて置き換えた
  const b = { cookies: [cookie('a', '9')], origins: [] };
  const other = path.join(dir, 'other.json');
  writeStorageState(other, b);
  fs.renameSync(other, file);
  assert.equal(readStorageStateForCompare(file).text, storageStateText(b));
  fs.rmSync(file);
  assert.equal(readStorageStateForCompare(file), null);
});

test('書き戻し前の読み: 目印が同じならファイルを読まない・同じ ino の上書きでも更新時刻が変われば読み直す', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-state-cache-'));
  const file = path.join(dir, 'state.json');
  const cookie = (name, value) => ({ name, value, domain: 'example.com', path: '/', expires: -1, httpOnly: false, secure: true, sameSite: 'Lax' });
  const a = { cookies: [cookie('a', '1')], origins: [] };
  const b = { cookies: [cookie('a', '2')], origins: [] };
  writeStorageState(file, a);
  const readFileSync = t.mock.method(fs, 'readFileSync');
  const reads = () => readFileSync.mock.calls.filter((c) => c.arguments[0] === file).length;
  assert.equal(readStorageStateForCompare(file).text, storageStateText(a));
  assert.equal(readStorageStateForCompare(file).text, storageStateText(a));
  assert.equal(reads(), 0, '自分で書いた後は読まない');
  // その場で上書き（ino はそのまま、中身と時刻が変わる）
  const other = path.join(dir, 'other.json');
  writeStorageState(other, b);
  // コピー先の時刻が「今」になる OS・ファイルシステムも、続けたコピーでは同じ刻みになることがある。
  // 「更新時刻が変わった上書き」を確実に作るため、コピー後のファイルの時刻を明示する。
  const before = fs.statSync(file, { bigint: true });
  const later = new Date(Number(before.mtimeMs) + 60_000);
  fs.copyFileSync(other, file);
  fs.utimesSync(file, later, later);
  const after = fs.statSync(file, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.notEqual(after.mtimeNs, before.mtimeNs);
  assert.equal(readStorageStateForCompare(file).text, storageStateText(b));
  assert.equal(reads(), 1);
  assert.equal(readStorageStateForCompare(file).text, storageStateText(b));
  assert.equal(reads(), 1, '読み直した後は覚える');
});
