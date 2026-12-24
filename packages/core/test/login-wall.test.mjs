// 「ログインの壁」の判定（URL の見立て・テスト自身がログインするか）のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loginMetaPath,
  readLoginMeta,
  sameLocation,
  testHandlesLogin,
  urlLooksLikeLogin,
  writeLoginMeta,
} from '../dist/index.js';

const BASE = 'https://app.example.com';

test('urlLooksLikeLogin: ログイン画面らしいパス・別ホストの認証基盤を拾う', () => {
  assert.equal(urlLooksLikeLogin('https://app.example.com/login?next=%2Fhome', BASE), true);
  assert.equal(urlLooksLikeLogin('https://app.example.com/users/sign_in', BASE), true);
  assert.equal(urlLooksLikeLogin('https://app.example.com/#/signin', BASE), true);
  assert.equal(urlLooksLikeLogin('https://login.microsoftonline.com/common/oauth2/v2.0/authorize', BASE), true);
  assert.equal(urlLooksLikeLogin('https://accounts.google.com/v3/signin/identifier', BASE), true);
});

test('urlLooksLikeLogin: 普通の画面・語の一部・戻り先のクエリでは当たらない', () => {
  assert.equal(urlLooksLikeLogin('https://app.example.com/dashboard', BASE), false);
  assert.equal(urlLooksLikeLogin('https://app.example.com/authors/12', BASE), false);
  assert.equal(urlLooksLikeLogin('https://app.example.com/blog/catalogin', BASE), false);
  assert.equal(urlLooksLikeLogin('https://app.example.com/home?from=login', BASE), false);
  assert.equal(urlLooksLikeLogin('about:blank', BASE), false);
});

test('urlLooksLikeLogin: 対象サービスのヘルプの記事はログイン画面と見ない。別ホストは今までどおり', () => {
  assert.equal(urlLooksLikeLogin('https://app.example.com/help/login/', BASE), false);
  assert.equal(urlLooksLikeLogin('https://app.example.com/en/help/login/', BASE), false);
  assert.equal(urlLooksLikeLogin('https://app.example.com/login/help/', BASE), true);
  assert.equal(urlLooksLikeLogin('https://app.example.com/login?next=/help/', BASE), true);
  assert.equal(urlLooksLikeLogin('https://id.example.net/help/login', BASE), true);
});

test('urlLooksLikeLogin: 対象サービス自身の URL に含まれる語では当たらない', () => {
  const base = 'https://auth-demo.example.com/login-service';
  assert.equal(urlLooksLikeLogin('https://auth-demo.example.com/login-service/items', base), false);
  assert.equal(urlLooksLikeLogin('https://auth-demo.example.com/login-service/login', base), true);
});

test('sameLocation: クエリと末尾のスラッシュは無視し、ハッシュルートは区別する', () => {
  assert.equal(sameLocation('https://a.example.com/welcome/?r=1', 'https://a.example.com/welcome'), true);
  assert.equal(sameLocation('https://a.example.com/#/start', 'https://a.example.com/#/home'), false);
  assert.equal(sameLocation('https://a.example.com/x', 'https://b.example.com/x'), false);
  assert.equal(sameLocation('about:blank', 'about:blank'), false);
});

test('testHandlesLogin: 秘密の入力・人への依頼があるテストは自分でログインしている', () => {
  const s = (step) => ({ step, sourceNode: 'n', sourceTitle: 'n' });
  const plain = { steps: [s({ action: 'goto', describe: '開く', path: '/' })], finally: [] };
  assert.equal(testHandlesLogin(plain), false);
  assert.equal(
    testHandlesLogin({
      steps: [s({ action: 'fill', describe: 'パスワード', role: 'textbox', name: 'p', valueFrom: 'PW' })],
      finally: [],
    }),
    true,
  );
  assert.equal(
    testHandlesLogin({ steps: [], finally: [s({ action: 'awaitUser', describe: '手で', message: 'ログイン' })] }),
    true,
  );
  assert.equal(
    testHandlesLogin({
      steps: [s({ action: 'fill', describe: '検索', role: 'textbox', name: 'q', value: 'abc' })],
      finally: [],
    }),
    false,
  );
});

test('loginMeta: 保存済みログイン状態の隣に読み書きし、無ければ空', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-meta-'));
  const storage = path.join(dir, 'admin.json');
  assert.equal(loginMetaPath(storage), path.join(dir, 'admin.meta.json'));
  assert.deepEqual(readLoginMeta(storage), {});
  writeLoginMeta(storage, { loginUrl: 'https://app.example.com/welcome' });
  assert.deepEqual(readLoginMeta(storage), { loginUrl: 'https://app.example.com/welcome' });
  fs.rmSync(dir, { recursive: true, force: true });
});
