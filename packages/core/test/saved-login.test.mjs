// 保存したログイン: ユーザー名・パスワードの組（値はキーチェーン側だけ）・認証アプリのコード・共通のセッションのサイトごとの保存・端末間で運ぶ形。
// 値の置き場は偽物（本物のキーチェーンを汚さない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  addLoginUsername,
  loginValueLost,
  waitsForHumanUser,
  commonLoginPath,
  commonLoginsDir,
  forgetSavedLogin,
  listCommonLogins,
  loginFillOf,
  parseTotp,
  readLoginSecrets,
  readSavedLogin,
  readSharedLogin,
  sameAsSaved,
  saveCommonLogin,
  saveLogin,
  savedLoginInfo,
  savedLoginPath,
  setLoginAuto,
  dropLegacyTotp,
  legacyTotpOf,
  takeTotpCode,
  takeFreshTotpCode,
  freshTotpWaitMs,
  totpCode,
  totpWaitMs,
  writeSharedLogin,
} from '../dist/index.js';

function memoryStore() {
  const m = new Map();
  return { m, get: (n) => m.get(n) ?? null, set: (n, v) => void m.set(n, v), remove: (n) => void m.delete(n) };
}

/** RFC 6238 の試験用の鍵（"12345678901234567890" の base32） */
const RFC_SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

/** 前の版の置き場（保存したログインのキーチェーンの中）に鍵を置く */
function putLegacy(sp, store, extra) {
  const name = 'GNOSIS_ECHO_LOGIN_' + crypto.createHash('sha256').update(path.resolve(sp)).digest('hex').slice(0, 24);
  store.set(name, JSON.stringify({ ...JSON.parse(store.get(name) ?? '{}'), ...extra }));
}

const storagePath = () => path.join(fs.mkdtempSync(`${os.tmpdir()}/echo-login-`), 'admin.json');
const cred = { origin: 'https://id.example.test', loginUrl: 'https://id.example.test/login', username: 'a@example.test', password: 'pw-1' };

test('組を保存する: ファイルは origin と印だけ・ユーザー名とパスワードはキーチェーン側', () => {
  const sp = storagePath();
  const store = memoryStore();
  assert.equal(saveLogin(sp, cred, store), true);
  const file = fs.readFileSync(savedLoginPath(sp), 'utf8');
  assert.equal(file.includes('pw-1'), false);
  assert.equal(file.includes('a@example.test'), false);
  const r = readSavedLogin(sp);
  assert.equal(r.origin, 'https://id.example.test');
  assert.equal(r.auto, true);
  assert.equal(r.user, true);
  assert.deepEqual(readLoginSecrets(sp, store), { username: 'a@example.test', password: 'pw-1' });
  assert.deepEqual(savedLoginInfo(sp), { saved: true, auto: true, user: true, totp: false, savedAt: r.savedAt });
  assert.equal(sameAsSaved(sp, cred, store), true);
  assert.equal(sameAsSaved(sp, { ...cred, password: 'pw-2' }, store), false);
});

test('同じ組なら書き直さない。パスワードが変わったら置き換える。パスワードの無い組・origin でないものは保存しない', () => {
  const sp = storagePath();
  const store = memoryStore();
  saveLogin(sp, cred, store, new Date(0));
  assert.equal(saveLogin(sp, cred, store), false);
  assert.equal(readSavedLogin(sp).savedAt, new Date(0).toISOString());
  assert.equal(saveLogin(sp, { ...cred, password: 'pw-2' }, store), true);
  assert.equal(readLoginSecrets(sp, store).password, 'pw-2');
  assert.equal(saveLogin(storagePath(), { ...cred, password: '' }, store), false);
  assert.equal(saveLogin(storagePath(), { ...cred, origin: 'https://id.example.test/login' }, store), false);
  assert.equal(saveLogin(storagePath(), { ...cred, origin: 'file://' }, store), false);
  // ユーザー名の無いログイン（パスワードの画面だけ）
  const only = storagePath();
  assert.equal(saveLogin(only, { ...cred, username: undefined }, store), true);
  assert.equal(readSavedLogin(only).user, false);
});

test('前の版（操作の手順の v1）は読まない。認証アプリの鍵だけは引き継ぐ', () => {
  const sp = storagePath();
  const store = memoryStore();
  fs.writeFileSync(savedLoginPath(sp), JSON.stringify({ v: 1, origin: cred.origin, loginUrl: cred.loginUrl, steps: [], auto: true, savedAt: '' }));
  putLegacy(sp, store, { totp: RFC_SEED });
  assert.equal(readSavedLogin(sp), null);
  assert.equal(savedLoginInfo(sp).saved, false);
  // 前の版の値（values）は読まない
  const old = [...store.m.keys()][0];
  store.m.set(old, JSON.stringify({ values: { 0: 'a@example.test', 1: 'pw-old' }, totp: RFC_SEED }));
  assert.deepEqual(readLoginSecrets(sp, store), { totp: RFC_SEED });
  saveLogin(sp, cred, store);
  assert.equal(readSavedLogin(sp).totp, true);
  assert.equal(readLoginSecrets(sp, store).totp, RFC_SEED);
  assert.deepEqual(legacyTotpOf(sp, store), { totp: RFC_SEED, origins: [cred.origin], username: 'a@example.test' });
});

test('保存し直しても自動の入切と前の版の鍵は引き継ぐ（移すまで失わない）。移したら外す。忘れると全部消える', () => {
  const sp = storagePath();
  const store = memoryStore();
  saveLogin(sp, cred, store);
  setLoginAuto(sp, false);
  putLegacy(sp, store, { totp: RFC_SEED, totpOrigin: 'https://app.example.test/2fa' });
  saveLogin(sp, { ...cred, password: 'pw-2' }, store);
  assert.equal(readSavedLogin(sp).auto, false);
  assert.deepEqual(legacyTotpOf(sp, store), { totp: RFC_SEED, origins: ['https://app.example.test', cred.origin], username: 'a@example.test' });
  dropLegacyTotp(sp, store);
  assert.equal(legacyTotpOf(sp, store), null);
  assert.equal(savedLoginInfo(sp).totp, false);
  assert.equal(readLoginSecrets(sp, store).password, 'pw-2');
  forgetSavedLogin(sp, store);
  assert.equal(readSavedLogin(sp), null);
  assert.equal(store.m.size, 0);
});

test('入れる値: 鍵があればコードは入れる直前に作る（区切りの間際は待つ）。無ければコードは無い', () => {
  const sp = storagePath();
  const store = memoryStore();
  saveLogin(sp, cred, store);
  const plain = loginFillOf(readLoginSecrets(sp, store));
  assert.equal(plain.username, 'a@example.test');
  assert.equal(plain.password, 'pw-1');
  assert.equal(plain.code, undefined);
  const p = randomTotp();
  const fill = loginFillOf(readLoginSecrets(sp, store), p);
  assert.ok(fill.code.wait() >= 0 && fill.code.wait() <= 6_200);
  const made = fill.code.make();
  assert.equal(made.code, totpCode(p, Date.now()));
  // 入れたコードの区切りの間は、もう作らずに次の区切りまで待つ
  assert.ok(fill.code.wait() > 0);
  made.release();
  assert.ok(fill.code.wait() <= 6_200);
});

// 試すたびに別の鍵（使った区切りは鍵ごとに覚えるので、ほかの試しと混ざらない）
const randomTotp = () => parseTotp(Array.from(crypto.randomBytes(32), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[b % 32]).join(''));

test('TOTP: 同じ区切りのコードは 2 度入れない（使ったら次の区切りまで待つ）', () => {
  const p = randomTotp();
  const at = 1_000_000 * 30_000 + 1_000; // 区切りの頭から 1 秒（残り 29 秒）
  assert.equal(totpWaitMs(p, at), 0);
  const first = takeTotpCode(p, at);
  assert.equal(first.code, totpCode(p, at));
  // 同じ区切りの 15 秒後: 次の区切りの頭 + 0.2 秒まで待つ
  assert.equal(totpWaitMs(p, at + 15_000), 14_000 + 200);
  // 次の区切りでは待たない・コードは変わる
  assert.equal(totpWaitMs(p, at + 30_000), 0);
  const second = takeTotpCode(p, at + 30_000);
  assert.notEqual(second.code, first.code);
  // 前の区切りの取り消しは、あとで使った区切りを消さない
  first.release();
  assert.ok(totpWaitMs(p, at + 31_000) > 0);
  // 別の鍵は別に数える
  assert.equal(totpWaitMs(randomTotp(), at + 31_000), 0);
  // 区切りの間際は、使っていなくても次の区切りまで待つ（これまでどおり）
  assert.equal(totpWaitMs(randomTotp(), at + 25_000), 4_000 + 200);
});

test('TOTP: 新しいコードは待たずに 1 つ先の区切りのコード。2 つ先は区切りが替わるまで待つ', () => {
  const p = randomTotp();
  const at = 1_000_000 * 30_000 + 1_000; // 区切りの頭から 1 秒（残り 29 秒）
  // 今の区切りのコードを入れた直後でも、新しいコードはすぐ入る（次の区切りのコード）
  const first = takeTotpCode(p, at);
  assert.equal(freshTotpWaitMs(p, at + 2_000), 0);
  const fresh = takeFreshTotpCode(p, at + 2_000);
  assert.equal(fresh.code, totpCode(p, at + 30_000));
  assert.notEqual(fresh.code, first.code);
  // 先のコードを入れたので、ふつうの「コードを入れる」はその次の区切りまで待つ（同じコードを 2 度入れない）
  assert.equal(totpWaitMs(p, at + 2_000), 57_000 + 200);
  // 同じ区切りでもう一度押すと 2 つ先になるので、区切りが替わるまで待つ。替わったらすぐ（そのとき 1 つ先）
  assert.equal(freshTotpWaitMs(p, at + 2_000), 27_000 + 200);
  assert.equal(freshTotpWaitMs(p, at + 29_000), 0);
  assert.equal(takeFreshTotpCode(p, at + 29_000 + 200).code, totpCode(p, at + 60_000));
  // 何も入れていない鍵でも、新しいコードは今のコード（人が自分で入れたかもしれない）でなく次の区切りのコード
  const q = randomTotp();
  assert.equal(freshTotpWaitMs(q, at), 0);
  const made = takeFreshTotpCode(q, at);
  assert.equal(made.code, totpCode(q, at + 30_000));
  // 入れられなかったら取り消す（今の区切りのコードはまた入れられる）
  made.release();
  assert.equal(totpWaitMs(q, at), 0);
  assert.equal(freshTotpWaitMs(q, at), 0);
});

test('キーチェーンが読めないときは保存し直さず、認証アプリの鍵を残す', () => {
  const sp = storagePath();
  const store = memoryStore();
  saveLogin(sp, cred, store);
  putLegacy(sp, store, { totp: RFC_SEED });
  const denied = { ...store, get: () => null, strict: () => { throw new Error('denied'); } };
  assert.throws(() => saveLogin(sp, { ...cred, password: 'pw-2' }, denied));
  assert.throws(() => legacyTotpOf(sp, denied));
  assert.equal(readLoginSecrets(sp, store).totp, RFC_SEED);
});

test('TOTP: RFC 6238 の試験値と otpauth:// の読み取り', () => {
  const p = parseTotp(`otpauth://totp/Svc:a?secret=${RFC_SEED}&digits=8&issuer=Svc`);
  assert.equal(totpCode(p, 59_000), '94287082');
  assert.equal(totpCode(p, 1111111109_000), '07081804');
  assert.equal(totpCode(parseTotp('gezd gnbv gy3t qojq gezd gnbv gy3t qojq'), 59_000), '287082');
  assert.equal(parseTotp('otpauth://hotp/x?secret=GEZDGNBV'), null);
  assert.equal(parseTotp('1'), null);
});

test('共通のセッション: サイト（ログイン画面の origin）ごと。別のサイトを保存しても前のサイトの分は残る', () => {
  const dir = commonLoginsDir(storagePath());
  const store = memoryStore();
  assert.equal(saveCommonLogin(dir, cred, store), 'https://id.example.test');
  assert.equal(saveCommonLogin(dir, { ...cred, origin: 'http://localhost:8080', loginUrl: 'http://localhost:8080/' }, store), 'http://localhost:8080');
  assert.equal(saveCommonLogin(dir, { ...cred, origin: 'file://x' }, store), null);
  assert.deepEqual(listCommonLogins(dir).map((l) => [l.origin, l.saved, l.user]), [['http://localhost:8080', true, true], ['https://id.example.test', true, true]]);
  const sp = commonLoginPath(dir, 'https://id.example.test');
  assert.equal(path.basename(sp), 'id.example.test.json');
  forgetSavedLogin(sp, store);
  assert.deepEqual(listCommonLogins(dir).map((l) => l.origin), ['http://localhost:8080']);
  assert.equal(commonLoginPath(dir, 'file:///etc/passwd'), null);
});

test('端末間で運ぶ形: 組を運び、受け取った側の前の版の鍵は残す', () => {
  const store = memoryStore();
  const a = storagePath();
  saveLogin(a, cred, store);
  putLegacy(a, store, { totp: RFC_SEED });
  const shared = readSharedLogin(a, store);
  assert.deepEqual({ ...shared, login: { ...shared.login, savedAt: '' } }, { login: { v: 2, origin: cred.origin, loginUrl: cred.loginUrl, auto: true, savedAt: '', user: true }, username: 'a@example.test', password: 'pw-1' });
  const b = storagePath();
  putLegacy(b, store, { totp: RFC_SEED });
  writeSharedLogin(b, shared, store);
  assert.equal(readLoginSecrets(b, store).password, 'pw-1');
  assert.equal(readSavedLogin(b).totp, true);
  assert.equal(readLoginSecrets(b, store).totp, RFC_SEED);
});

test('一覧: パスキーはそのサイトのホストで使える rpId の行に入れ、合う行が無いものは rpId ごとの行（パスワード無し）にする', async () => {
  const { withPasskeys } = await import('../dist/index.js');
  const dir = commonLoginsDir(storagePath());
  const store = memoryStore();
  saveCommonLogin(dir, { ...cred, origin: 'https://id.example.test', loginUrl: 'https://id.example.test/login' }, store);
  const rows = withPasskeys(listCommonLogins(dir), [
    { id: 'k1', rpId: 'example.test', userName: 'a@example.test' },
    { id: 'k2', rpId: 'other.example', userName: 'b' },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.origin, r.saved, r.passkeys.map((k) => k.id)]),
    [
      ['https://id.example.test', true, ['k1']],
      ['https://other.example', false, ['k2']],
    ],
  );
});

test('自動ログインの入切はパスワードの保存とは別に持つ（パスキーだけのアカウントでも切れる）', async () => {
  const { loginAutoOf } = await import('../dist/index.js');
  const sp = storagePath();
  const store = memoryStore();
  assert.equal(loginAutoOf(sp), true, '何も無ければ入');
  setLoginAuto(sp, false);
  assert.equal(loginAutoOf(sp), false, 'パスワードを保存していなくても切れる');
  assert.equal(savedLoginInfo(sp).auto, false);
  saveLogin(sp, cred, store);
  assert.equal(readSavedLogin(sp).auto, false, '後から保存しても切ったまま');
  setLoginAuto(sp, true);
  assert.equal(loginAutoOf(sp), true);
});

test('ユーザー名の無い保存に、人が送ったユーザー名を足す（パスワード・入切はそのまま）。あるとき・別のサイトでは書かない', () => {
  const sp = storagePath();
  const store = memoryStore();
  saveLogin(sp, { origin: cred.origin, loginUrl: cred.loginUrl, password: 'pw-1' }, store);
  setLoginAuto(sp, false);
  assert.equal(readSavedLogin(sp).user, false);
  assert.equal(addLoginUsername(sp, 'https://other.example.test', 'a@example.test', store), false);
  assert.equal(addLoginUsername(sp, cred.origin, 'a@example.test', store), true);
  assert.deepEqual(readLoginSecrets(sp, store), { username: 'a@example.test', password: 'pw-1' });
  assert.equal(readSavedLogin(sp).user, true);
  assert.equal(readSavedLogin(sp).auto, false);
  // もうユーザー名がある: 置き換えない
  assert.equal(addLoginUsername(sp, cred.origin, 'b@example.test', store), false);
  assert.equal(readLoginSecrets(sp, store).username, 'a@example.test');
});

test('ユーザー名の無い保存は、見えるパスワード欄かコードの欄が出るまで始めない（ユーザー名があれば今までどおり）', () => {
  const none = { pw: false, pwHidden: false, signup: false, user: false, userWeak: false, code: false };
  const pw = { password: 'pw' };
  // 待つ: ユーザー名だけの画面・隠しのパスワード欄だけの画面（Clerk）・欄がまだ描かれていない・読めない
  assert.equal(waitsForHumanUser({ ...none, user: true }, pw), true);
  assert.equal(waitsForHumanUser({ ...none, userWeak: true }, pw), true);
  assert.equal(waitsForHumanUser({ ...none, pw: true, pwHidden: true, userWeak: true }, pw), true);
  assert.equal(waitsForHumanUser(none, pw), true);
  assert.equal(waitsForHumanUser(null, pw), true);
  // 始める: 見えるパスワード欄・コードの欄
  assert.equal(waitsForHumanUser({ ...none, pw: true }, pw), false);
  assert.equal(waitsForHumanUser({ ...none, code: true }, pw), false);
  // ユーザー名がある・パスワードが無い: 今までどおり（待たない）
  assert.equal(waitsForHumanUser({ ...none, user: true }, { username: 'a', password: 'pw' }), false);
  assert.equal(waitsForHumanUser(null, {}), false);
});

test('「保存した」の印だけ残ってパスワードの値が無いときだけ、値が消えたと見る。ログインし直せば保存し直せる', () => {
  const sp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-lost-')), 'admin.json');
  const store = memoryStore();
  const cred = { origin: 'https://app.example.test', loginUrl: 'https://app.example.test/', username: 'a@example.test', password: 'pw-1' };
  assert.equal(loginValueLost(sp, store), false, '保存していないものは、消えたとは言わない');
  saveLogin(sp, cred, store);
  assert.equal(loginValueLost(sp, store), false);
  store.m.clear();
  assert.equal(loginValueLost(sp, store), true);
  const denied = { ...store, strict: () => { throw new Error('denied'); } };
  assert.equal(loginValueLost(sp, denied), false, '読めないだけのときは、消えたとは言わない');
  assert.equal(saveLogin(sp, cred, store), true, '同じ組でも、値が無ければ保存し直す');
  assert.equal(loginValueLost(sp, store), false);
  assert.equal(readLoginSecrets(sp, store)?.username, 'a@example.test');
});
