// 認証アプリの鍵の置き場: サイト × ログイン ID で 1 か所。ブラウザごとに選んだ鍵・前の置き場からの引っ越し。
// 値の置き場は偽物（本物のキーチェーンを汚さない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  autoAuthenticator,
  codeLoginUser,
  isOthersKey,
  addAuthenticator,
  authenticatorsFile,
  authenticatorsFor,
  chooseAuthenticator,
  chosenAuthenticator,
  legacyTotpOf,
  listAuthenticators,
  migrateLoginTotp,
  pickAuthenticator,
  putAuthenticator,
  readAuthenticator,
  removeAuthenticator,
  sameIdentity,
  sameTotpKey,
  saveLogin,
  totpCode,
  totpKeyFor,
  totpUserOf,
} from '../dist/index.js';

function memoryStore() {
  const m = new Map();
  return { m, get: (n) => m.get(n) ?? null, set: (n, v) => void m.set(n, v), remove: (n) => void m.delete(n) };
}

/** RFC 6238 の試験用の鍵（"12345678901234567890" の base32） */
const SEED_A = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SEED_B = 'JBSWY3DPEHPK3PXP';
const uri = (seed, name) => `otpauth://totp/${encodeURIComponent(name)}?${'sec' + 'ret'}=${seed}&issuer=Svc`;
const tmp = () => fs.mkdtempSync(`${os.tmpdir()}/echo-auth-`);
const SITE = 'https://app.example.test';

test('登録: ファイルはサイト・ID・名前だけ、鍵はキーチェーン。ID は QR の名前から', () => {
  const dir = tmp();
  const store = memoryStore();
  const a = addAuthenticator(dir, { origin: `${SITE}/settings/2fa`, totp: uri(SEED_A, 'Svc:a@example.test') }, store);
  assert.equal(a.origin, SITE);
  assert.equal(a.user, 'a@example.test');
  assert.equal(a.label, 'Svc:a@example.test');
  assert.equal(fs.readFileSync(authenticatorsFile(dir), 'utf8').includes(SEED_A), false);
  const r = readAuthenticator(dir, a.id, store);
  assert.equal(totpCode(r.params, 59_000), '287082');
  assert.throws(() => addAuthenticator(dir, { origin: SITE, totp: 'これは鍵ではない' }, store));
  assert.throws(() => addAuthenticator(dir, { origin: 'file:///x', totp: SEED_A }, store));
  assert.equal(totpUserOf(SEED_A), undefined);
});

test('同じサイト・同じ ID: replace なら置き換え、そうでなければ別の鍵として足す。別のサイトには出ない', () => {
  const dir = tmp();
  const store = memoryStore();
  const a = addAuthenticator(dir, { origin: SITE, totp: SEED_A, user: 'A@example.test' }, store);
  assert.equal(sameIdentity(dir, SITE, 'a@example.test')?.id, a.id);
  const b = addAuthenticator(dir, { origin: SITE, totp: SEED_B, user: 'a@example.test', replace: true }, store);
  assert.equal(b.id, a.id);
  assert.equal(listAuthenticators(dir).length, 1);
  addAuthenticator(dir, { origin: SITE, totp: SEED_A, user: 'b@example.test' }, store);
  assert.equal(authenticatorsFor(dir, `${SITE}/login`).length, 2);
  assert.equal(authenticatorsFor(dir, 'https://evil.example.test').length, 0);
  removeAuthenticator(dir, a.id, store);
  assert.deepEqual(listAuthenticators(dir).map((x) => x.user), ['b@example.test']);
  assert.equal(store.m.size, 1);
});

test('打つ先はキーチェーンの origin で確かめる（ファイルの origin を書き換えても使わない）', () => {
  const dir = tmp();
  const store = memoryStore();
  const a = addAuthenticator(dir, { origin: SITE, totp: SEED_A }, store);
  const f = authenticatorsFile(dir);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(SITE, 'https://evil.example.test'));
  assert.equal(readAuthenticator(dir, a.id, store), null);
});

test('選び方: 覚えた鍵 → 1 つだけならそれ → 複数なら人が選ぶ。覚えるのはブラウザ × サイトごと', () => {
  const dir = tmp();
  const store = memoryStore();
  assert.equal(pickAuthenticator(dir, SITE).kind, 'none');
  const a = addAuthenticator(dir, { origin: SITE, totp: SEED_A, user: 'a' }, store);
  assert.equal(pickAuthenticator(dir, SITE).entry.id, a.id);
  const b = addAuthenticator(dir, { origin: SITE, totp: SEED_B, user: 'b' }, store);
  assert.equal(pickAuthenticator(dir, SITE).kind, 'choose');
  const sp = path.join(tmp(), 'admin.json');
  assert.equal(chosenAuthenticator(sp, SITE), undefined);
  chooseAuthenticator(sp, `${SITE}/login`, b.id);
  assert.equal(chosenAuthenticator(sp, SITE), b.id);
  assert.equal(chosenAuthenticator(sp, 'https://other.example.test'), undefined);
  assert.equal(pickAuthenticator(dir, SITE, chosenAuthenticator(sp, SITE)).entry.id, b.id);
  // 覚えた鍵が消えていたら選び直し
  removeAuthenticator(dir, b.id, store);
  assert.equal(pickAuthenticator(dir, SITE, b.id).entry.id, a.id);
});

test('引っ越し: 前の置き場の鍵を移し、名前付きアカウントなら選んだことにする。同じ鍵は二重にしない。サイトの分からない鍵は動かさない', () => {
  const dir = tmp();
  const store = memoryStore();
  const legacy = (sp, extra) => {
    const name = 'GNOSIS_ECHO_LOGIN_' + crypto.createHash('sha256').update(path.resolve(sp)).digest('hex').slice(0, 24);
    store.set(name, JSON.stringify({ ...JSON.parse(store.get(name) ?? '{}'), ...extra }));
  };
  const admin = path.join(tmp(), 'admin.json');
  saveLogin(admin, { origin: SITE, loginUrl: `${SITE}/login`, username: 'a@example.test', password: 'pw' }, store);
  legacy(admin, { totp: SEED_A });
  const [moved] = migrateLoginTotp(dir, admin, true, store);
  assert.equal(moved.user, 'a@example.test');
  assert.equal(chosenAuthenticator(admin, SITE), moved.id);
  assert.equal(legacyTotpOf(admin, store), null);
  // 別のブラウザに同じ鍵（QR から登録したもの）
  const other = path.join(tmp(), 'member.json');
  legacy(other, { totp: uri(SEED_A, 'Svc:a@example.test'), totpOrigin: `${SITE}/2fa` });
  assert.deepEqual(migrateLoginTotp(dir, other, false, store).map((a) => a.id), [moved.id]);
  assert.equal(chosenAuthenticator(other, SITE), undefined);
  assert.equal(listAuthenticators(dir).length, 1);
  // QR のサイトとログインのサイトが違えば、前の版で打てた両方に置く
  const both = path.join(tmp(), 'both.json');
  saveLogin(both, { origin: 'https://login.example.test', loginUrl: 'https://login.example.test/', username: 'c@example.test', password: 'pw' }, store);
  legacy(both, { totp: SEED_B, totpOrigin: 'https://account.example.test/2fa' });
  assert.deepEqual(migrateLoginTotp(dir, both, true, store).map((a) => a.origin), ['https://account.example.test', 'https://login.example.test']);
  assert.ok(chosenAuthenticator(both, 'https://login.example.test'));
  // サイトの分からない鍵
  const lost = path.join(tmp(), 'x.json');
  legacy(lost, { totp: SEED_B });
  assert.deepEqual(migrateLoginTotp(dir, lost, true, store), []);
  assert.equal(legacyTotpOf(lost, store).totp, SEED_B);
});

test('届いた鍵はそのままの id で置く。形の合わないものは置かない', () => {
  const dir = tmp();
  const store = memoryStore();
  const entry = { id: 'a'.repeat(24), origin: SITE, user: 'a', addedAt: '2026-11-09T00:00:00.000Z' };
  putAuthenticator(dir, entry, SEED_A, store);
  assert.equal(readAuthenticator(dir, entry.id, store).entry.user, 'a');
  // 同じサイト・ID・鍵が別の id で手元にあれば、id の小さい方だけを残す（どの端末でも同じ側が残る）
  putAuthenticator(dir, { ...entry, id: 'd'.repeat(24), user: 'b' }, SEED_B, store);
  assert.deepEqual(putAuthenticator(dir, { ...entry, id: 'e'.repeat(24), user: 'B' }, SEED_B, store), []);
  assert.deepEqual(putAuthenticator(dir, { ...entry, id: 'c'.repeat(24), user: 'B' }, SEED_B, store), ['d'.repeat(24)]);
  assert.deepEqual(listAuthenticators(dir).map((a) => a.id).sort(), ['a'.repeat(24), 'c'.repeat(24)]);
  assert.equal(store.m.has(`GNOSIS_ECHO_TOTP_${'d'.repeat(24)}`), false);
  // 読めないときの strict
  const denied = { ...store, strict: () => { throw new Error('denied'); } };
  assert.throws(() => readAuthenticator(dir, entry.id, denied, true));
  assert.equal(readAuthenticator(dir, entry.id, denied).entry.id, entry.id);
  putAuthenticator(dir, { ...entry, id: 'x' }, SEED_A, store);
  putAuthenticator(dir, { ...entry, id: 'b'.repeat(24) }, 'これは鍵ではない', store);
  assert.equal(listAuthenticators(dir).length, 2);
});

test('鍵の比較: 種が同じでも桁数・間隔・計算方式が違えば別の鍵', () => {
  assert.equal(sameTotpKey(SEED_A, uri(SEED_A, 'Svc:a')), true);
  assert.equal(sameTotpKey(SEED_A, `${uri(SEED_A, 'Svc:a')}&digits=8`), false);
  assert.equal(sameTotpKey(SEED_A, `${uri(SEED_A, 'Svc:a')}&period=60`), false);
  assert.equal(sameTotpKey(SEED_A, `${uri(SEED_A, 'Svc:a')}&algorithm=SHA256`), false);
  assert.equal(sameTotpKey(SEED_A, SEED_B), false);
});

test('totpKeyFor: ログインする人の鍵か、選んだ鍵だけ。誰か分からない・ID が違うなら 1 つだけの鍵でも使わない。同じ鍵を置いたほかのサイトにも打てる', () => {
  const dir = tmp();
  const store = memoryStore();
  const bind = path.join(dir, 'admin.json');
  const a = addAuthenticator(dir, { origin: SITE, totp: uri(SEED_A, 'Svc:a@example.test') }, store);
  assert.deepEqual(totpKeyFor(dir, SITE, { bind, user: 'A@example.test ' }, store)?.origins, [SITE]);
  // 誰がログインしているか分からない: 1 つだけの鍵でも使わない
  assert.equal(totpKeyFor(dir, SITE, { bind }, store), null);
  assert.equal(totpKeyFor(dir, SITE, { bind, user: 'b@example.test' }, store), null);
  // 同じサイトに 2 つ目: 選んでいなければ使わない、選んだらその鍵
  const b = addAuthenticator(dir, { origin: SITE, totp: uri(SEED_B, 'Svc:b@example.test') }, store);
  assert.equal(totpKeyFor(dir, SITE, { bind }, store), null);
  // ID が分かれば、選んでいなくてもその人の鍵
  assert.equal(totpCode(totpKeyFor(dir, SITE, { user: 'a@example.test' }, store).params, 0), totpCode(readAuthenticator(dir, a.id, store).params, 0));
  chooseAuthenticator(bind, SITE, b.id);
  const key = totpKeyFor(dir, SITE, { bind, user: 'B@example.test' }, store);
  assert.equal(totpCode(key.params, 0), totpCode(readAuthenticator(dir, b.id, store).params, 0));
  // 同じ ID・同じ鍵をほかのサイトにも置いてあれば、そこにも打てる
  addAuthenticator(dir, { origin: 'https://id.example.test', totp: uri(SEED_A, 'Svc:a@example.test') }, store);
  chooseAuthenticator(bind, SITE, a.id);
  assert.deepEqual(totpKeyFor(dir, SITE, { bind }, store)?.origins.sort(), ['https://app.example.test', 'https://id.example.test']);
  assert.equal(totpKeyFor(dir, 'file:///x', { bind }, store), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('autoAuthenticator: ID の無い鍵は人が選んだブラウザだけ。選んだ鍵が別の人のものなら使わない', () => {
  const at = '2026-12-24T00:00:00.000Z';
  const a = { id: 'a', origin: SITE, user: 'a@example.test', addedAt: at };
  const b = { id: 'b', origin: SITE, user: 'b@example.test', addedAt: at };
  const none = { id: 'n', origin: SITE, addedAt: at };
  assert.equal(autoAuthenticator([none]), null);
  assert.equal(autoAuthenticator([none], { user: 'a@example.test' }), null);
  assert.equal(autoAuthenticator([none], { chosen: 'n', user: 'a@example.test' }), none);
  assert.equal(autoAuthenticator([none], { chosen: 'n' }), none);
  assert.equal(autoAuthenticator([a], { chosen: 'a', user: 'b@example.test' }), null);
  assert.equal(autoAuthenticator([a, b], { chosen: 'a', user: 'b@example.test' }), b);
  assert.equal(autoAuthenticator([a, none], { chosen: 'n', user: 'a@example.test' }), a);
  assert.equal(isOthersKey(a, 'b@example.test'), true);
  assert.equal(isOthersKey(a, undefined), false);
  assert.equal(isOthersKey(none, 'b@example.test'), false);
});

test('codeLoginUser: 今送った ID が先。読めなければ保存した ID で代用せず、選んだ鍵も当てにしない', () => {
  assert.deepEqual(codeLoginUser(null, 'a'), { user: 'a', ignoreChosen: false });
  assert.deepEqual(codeLoginUser(null), { user: undefined, ignoreChosen: false });
  assert.deepEqual(codeLoginUser({ username: 'A ' }, 'a'), { user: 'A', ignoreChosen: false });
  assert.deepEqual(codeLoginUser({ username: 'b' }, 'a'), { user: 'b', ignoreChosen: true });
  assert.deepEqual(codeLoginUser({ username: 'b' }), { user: 'b', ignoreChosen: false });
  assert.deepEqual(codeLoginUser({}, 'a'), { user: undefined, ignoreChosen: true });
  assert.deepEqual(codeLoginUser({}), { user: undefined, ignoreChosen: true });
});
