// `npm test -w @gnosis-echo/core`（先に build）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  dropKeptAccount,
  forgetFreshStash,
  freshSessionPath,
  keepAccount,
  keptStashIds,
  listKeptAccounts,
  moveSavedLogin,
  pruneFreshSessions,
  readLoginSecrets,
  readSavedLogin,
  saveLogin,
  savedLoginPath,
} from '../dist/index.js';

function memoryStore() {
  const m = new Map();
  return { m, get: (n) => m.get(n) ?? null, set: (n, v) => void m.set(n, v), remove: (n) => void m.delete(n) };
}

const captured = { origin: 'https://id.example.test', loginUrl: 'https://id.example.test/login', username: 'a@example.test', password: 'pw-1' };

test('残した新しいアカウント: テスト先ごとに番号順、同じ置き場・同じ番号×端末は置き換え、外すと消える', () => {
  const base = fs.mkdtempSync(`${os.tmpdir()}/echo-kept-`);
  keepAccount(base, '/p/a', { fresh: 3, device: 'pc', stash: 'f-c' });
  keepAccount(base, '/p/a', { fresh: 1, device: 'pc', stash: 'f-a' });
  keepAccount(base, '/p/b', { fresh: 1, device: 'pc', stash: 'f-b' });
  keepAccount(base, '/p/a', { fresh: 1, device: 'pc', stash: 'f-a2' }); // 同じ番号×端末
  keepAccount(base, '/p/a', { fresh: 2, device: 'pc', stash: '../evil' }); // 置き場の id でない
  assert.deepEqual(listKeptAccounts(base, '/p/a'), [{ fresh: 1, device: 'pc', stash: 'f-a2' }, { fresh: 3, device: 'pc', stash: 'f-c' }]);
  assert.deepEqual([...keptStashIds(base)].sort(), ['f-a2', 'f-b', 'f-c']);
  dropKeptAccount(base, '/p/a', 'f-c');
  dropKeptAccount(base, '/p/a', 'f-a2');
  assert.deepEqual(listKeptAccounts(base, '/p/a'), []);
  assert.deepEqual(listKeptAccounts(base, '/p/b'), [{ fresh: 1, device: 'pc', stash: 'f-b' }]);
});

test('古い置き場の掃除: 置き場と隣の保存したログインをまとめて消す。残したアカウントの置き場と台帳は消さない', () => {
  const base = fs.mkdtempSync(`${os.tmpdir()}/echo-kept-`);
  const kept = freshSessionPath(base, 'f-keep');
  const old = freshSessionPath(base, 'f-old');
  for (const f of [kept, savedLoginPath(kept), old, savedLoginPath(old)]) fs.writeFileSync(f, '{}');
  keepAccount(base, '/p/a', { fresh: 1, device: 'pc', stash: 'f-keep' });
  const past = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  for (const name of fs.readdirSync(path.dirname(kept))) fs.utimesSync(path.join(path.dirname(kept), name), past, past);
  const store = memoryStore();
  pruneFreshSessions(base, 30, new Date(), keptStashIds(base), store);
  assert.deepEqual(fs.readdirSync(path.dirname(kept)).sort(), ['f-keep.json', 'f-keep.login.json', 'kept.json']);
});

test('置き場を消すと保存したログインとキーチェーンの値も消える。名前を付けたら移す', () => {
  const base = fs.mkdtempSync(`${os.tmpdir()}/echo-kept-`);
  const store = memoryStore();
  const stash = freshSessionPath(base, 'f-x');
  fs.writeFileSync(stash, '{}');
  assert.equal(saveLogin(stash, captured, store), true);
  const named = path.join(base, 'sessions', 'k', 'admin.json');
  moveSavedLogin(stash, named, store);
  assert.equal(readSavedLogin(stash), null);
  assert.equal(readLoginSecrets(stash, store), null);
  assert.equal(readSavedLogin(named).origin, 'https://id.example.test');
  assert.deepEqual(readLoginSecrets(named, store), { username: 'a@example.test', password: 'pw-1' });

  const other = freshSessionPath(base, 'f-y');
  fs.writeFileSync(other, '{}');
  saveLogin(other, captured, store);
  forgetFreshStash(other, store);
  assert.equal(fs.existsSync(other), false);
  assert.equal(readSavedLogin(other), null);
  assert.equal(readLoginSecrets(other, store), null);
  // 保存したログインの無い置き場はキーチェーンに触らない
  const touched = { ...memoryStore(), remove: () => assert.fail('キーチェーンに触った') };
  const bare = freshSessionPath(base, 'f-z');
  fs.writeFileSync(bare, '{}');
  forgetFreshStash(bare, touched);
  assert.equal(fs.existsSync(bare), false);
});

test('置き場の持ち主: 作ったテスト先・番号・端末でだけ使える。別のテスト先・別の番号では使えない。置き場が無い行は掃除で外れる', async () => {
  const { claimFreshStash, tidyKeptAccounts } = await import('../dist/index.js');
  const base = fs.mkdtempSync(`${os.tmpdir()}/echo-kept-`);
  fs.writeFileSync(freshSessionPath(base, 'f-a'), '{}');
  assert.equal(claimFreshStash(base, '/p/a', { fresh: 1, device: 'pc', stash: 'f-a' }), true);
  assert.equal(claimFreshStash(base, '/p/a', { fresh: 1, device: 'pc', stash: 'f-a' }), true, '同じものはまた使える');
  assert.equal(claimFreshStash(base, '/p/b', { fresh: 1, device: 'pc', stash: 'f-a' }), false, '別のテスト先');
  assert.equal(claimFreshStash(base, '/p/a', { fresh: 2, device: 'pc', stash: 'f-a' }), false, '同じ置き場を別の番号で');
  assert.equal(claimFreshStash(base, '/p/a', { fresh: 1, device: 'pc', stash: 'f-other' }), false, '同じ番号に別の置き場');
  // 結びつけただけ（閉じて残したのではない）は一覧に出ない・掃除で守らない
  assert.deepEqual(listKeptAccounts(base, '/p/a'), []);
  assert.deepEqual([...keptStashIds(base)], []);
  keepAccount(base, '/p/a', { fresh: 1, device: 'pc', stash: 'f-a' });
  assert.deepEqual(listKeptAccounts(base, '/p/a'), [{ fresh: 1, device: 'pc', stash: 'f-a' }]);
  fs.rmSync(freshSessionPath(base, 'f-a'));
  tidyKeptAccounts(base);
  assert.deepEqual(listKeptAccounts(base, '/p/a'), []);
  assert.equal(claimFreshStash(base, '/p/b', { fresh: 1, device: 'pc', stash: 'f-a' }), true, '外れたあとは使える');
});

test('名前を付けたアカウントへ移すとき、移す値を読めなくても、置き換え先の前のログインは残さない', () => {
  const base = fs.mkdtempSync(`${os.tmpdir()}/echo-kept-`);
  const store = memoryStore();
  const named = path.join(base, 'admin.json');
  saveLogin(named, captured, store);
  // 新しい側の保存はあるが、値はこのキーチェーンに無い（別の置き場に書いた = 読めない）
  const stash = freshSessionPath(base, 'f-x');
  saveLogin(stash, captured, memoryStore());
  moveSavedLogin(stash, named, store);
  assert.equal(readSavedLogin(named), null, '前の人のログインで自動ログインしない');
  assert.equal(readLoginSecrets(named, store), null);
  assert.equal(readSavedLogin(stash), null);
});

test('置き換え先のキーチェーンの値を消せなくても、前のログインは使えなくする', () => {
  const base = fs.mkdtempSync(`${os.tmpdir()}/echo-kept-`);
  const store = memoryStore();
  const named = path.join(base, 'admin.json');
  saveLogin(named, captured, store);
  const stash = freshSessionPath(base, 'f-x');
  saveLogin(stash, captured, memoryStore());
  const broken = { ...store, remove: () => { throw new Error('キーチェーンがロックされている'); } };
  moveSavedLogin(stash, named, broken);
  assert.equal(readSavedLogin(named), null, '保存のファイルが無いので自動ログインしない');
});

test('前の版で残した印を全部外す: 一覧と掃除の守りから外れ、置き場の持ち主の結びつきは残る（#1346）', async () => {
  const { claimFreshStash, unkeepAllAccounts } = await import('../dist/index.js');
  const base = fs.mkdtempSync(`${os.tmpdir()}/echo-kept-`);
  keepAccount(base, '/p/a', { fresh: 1, device: 'pc', stash: 'f-a' });
  keepAccount(base, '/p/b', { fresh: 2, device: 'pc', stash: 'f-b' });
  unkeepAllAccounts(base);
  assert.deepEqual(listKeptAccounts(base, '/p/a'), []);
  assert.deepEqual(listKeptAccounts(base, '/p/b'), []);
  assert.deepEqual([...keptStashIds(base)], []);
  assert.equal(claimFreshStash(base, '/p/a', { fresh: 1, device: 'pc', stash: 'f-a' }), true, '開いていたブラウザは同じ置き場で開き直せる');
  assert.equal(claimFreshStash(base, '/p/b', { fresh: 1, device: 'pc', stash: 'f-a' }), false, '別のテスト先では使えないまま');
  unkeepAllAccounts(base); // 2 回目は何もしない
});
