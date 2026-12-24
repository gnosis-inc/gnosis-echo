import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  activeRuleCount,
  describeRule,
  fetchPatterns,
  isNetFailed,
  isSecretHeader,
  redactNetBody,
  redactNetDetail,
  redactNetUrl,
  matchRule,
  normalizeRule,
  patternToRegExp,
  readNetRules,
  ruleMatches,
  suggestPattern,
  writeNetRules,
} from '../dist/index.js';

const rule = (over = {}) => normalizeRule({ id: 'a', pattern: '*/api/chat/*/active', action: { kind: 'fail', status: 503 }, ...over });

test('パターン: * は何にでも合い、ほかの記号は文字どおり', () => {
  assert.ok(patternToRegExp('*/api/chat/*/active').test('https://x.test/api/chat/1336/active'));
  assert.ok(!patternToRegExp('*/api/chat/*/active').test('https://x.test/api/chat/1336/active/more'));
  assert.ok(patternToRegExp('https://x.test/a.json?v=?').test('https://x.test/a.json?v=1'));
  assert.ok(!patternToRegExp('https://x.test/a.json').test('https://x.test/aXjson'));
});

test('照合: メソッド・on/off・残り回数、上が勝つ', () => {
  const r = rule();
  assert.ok(ruleMatches(r, 'GET', 'https://x.test/api/chat/1/active'));
  assert.ok(!ruleMatches({ ...r, enabled: false }, 'GET', 'https://x.test/api/chat/1/active'));
  assert.ok(!ruleMatches({ ...r, method: 'POST' }, 'GET', 'https://x.test/api/chat/1/active'));
  assert.ok(ruleMatches({ ...r, method: 'POST' }, 'post', 'https://x.test/api/chat/1/active'));
  assert.ok(!ruleMatches({ ...r, times: 0 }, 'GET', 'https://x.test/api/chat/1/active'));
  const b = rule({ id: 'b', pattern: '*' });
  assert.equal(matchRule([r, b], 'GET', 'https://x.test/api/chat/1/active').id, 'a');
  assert.equal(matchRule([r, b], 'GET', 'https://x.test/other').id, 'b');
  assert.equal(matchRule([], 'GET', 'https://x.test/other'), null);
});

test('Fetch に渡すパターンは on の細工だけ・重複なし', () => {
  assert.deepEqual(fetchPatterns([rule(), rule({ id: 'b' }), rule({ id: 'c', pattern: '*/x', enabled: false }), rule({ id: 'd', pattern: '*/y', times: 0 })]), ['*/api/chat/*/active']);
  assert.equal(activeRuleCount([rule(), rule({ enabled: false })]), 1);
});

test('行から作るパターン: 番号・UUID・長い id を * に、問い合わせは *', () => {
  assert.equal(suggestPattern('https://app.test/api/workflow/chat/1336/active'), '*app.test/api/workflow/chat/*/active');
  assert.equal(suggestPattern('https://app.test/v1/items/3f2b8c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f?x=1'), '*app.test/v1/items/*');
  assert.equal(suggestPattern('http://localhost:3000/api/me'), '*localhost:3000/api/me');
  assert.equal(suggestPattern('not a url'), 'not a url');
});

test('外から来た形を直す: 状態コードの範囲・既定・読めないもの', () => {
  assert.equal(normalizeRule({ pattern: '' , action: { kind: 'hold' } }), null);
  assert.equal(normalizeRule({ pattern: '*', action: { kind: 'nope' } }), null);
  assert.deepEqual(normalizeRule({ id: 'x', pattern: ' * ', method: 'get', action: { kind: 'fail', status: 99 } }), { id: 'x', enabled: true, method: 'GET', pattern: '*', action: { kind: 'fail', status: 500 }, hits: 0 });
  assert.deepEqual(normalizeRule({ id: 'x', pattern: '*', action: { kind: 'error', reason: 'evil' }, times: 2 }).action, { kind: 'error', reason: 'ConnectionReset' });
  assert.equal(normalizeRule({ id: 'x', pattern: '*', action: { kind: 'delay', ms: 'a' } }).action.ms, 3000);
  assert.equal(normalizeRule({ id: 'x', pattern: '*', action: { kind: 'replace', status: 201, body: '{}' } }).action.contentType, 'application/json');
  assert.equal(normalizeRule({ id: 'x', pattern: '*', action: { kind: 'hold' }, times: 2 }).times, 2);
});

test('札の文', () => {
  assert.equal(describeRule(rule()), '*/api/chat/*/active → 503 で失敗');
  assert.equal(describeRule(rule({ method: 'post', action: { kind: 'delay', ms: 2500 }, times: 1 })), 'POST */api/chat/*/active → 2.5 秒遅らせる（残り 1 回）');
  assert.ok(isSecretHeader('Authorization') && isSecretHeader('set-cookie') && !isSecretHeader('content-type'));
});

test('置き場: 書いて読む、空なら消す、壊れていれば空', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'net-rules-'));
  assert.deepEqual(readNetRules(root), []);
  writeNetRules(root, [rule()]);
  assert.equal(readNetRules(root)[0].pattern, '*/api/chat/*/active');
  writeNetRules(root, []);
  assert.ok(!fs.existsSync(path.join(root, '_local', 'net-rules.json')));
  fs.mkdirSync(path.join(root, '_local'), { recursive: true });
  fs.writeFileSync(path.join(root, '_local', 'net-rules.json'), '{oops');
  assert.deepEqual(readNetRules(root), []);
});

test('isNetFailed: 4xx・5xx・つながらないは失敗、止めた計測は数えない', () => {
  const e = (over) => ({ id: 'n1', tabId: 't1', t: '', method: 'GET', url: 'https://a.test/', type: 'Fetch', ...over });
  assert.equal(isNetFailed(e({ status: 400 })), true);
  assert.equal(isNetFailed(e({ error: 'net::ERR_FAILED' })), true);
  assert.equal(isNetFailed(e({ status: 204 })), false);
  assert.equal(isNetFailed(e({ error: 'net::ERR_BLOCKED_BY_CLIENT', tracker: 'Google Analytics' })), false);
});

test('redactNetBody: JSON・フォーム・切れた JSON のパスワードとトークンを伏せる', () => {
  const json = JSON.parse(redactNetBody('{"email":"a@b.test","password":"p@ss","returnSecureToken":true,"nested":{"idToken":"x","name":"n"}}'));
  assert.equal(json.email, 'a@b.test');
  assert.equal(json.password, '***');
  assert.equal(json.returnSecureToken, '***');
  assert.deepEqual(json.nested, { idToken: '***', name: 'n' });
  assert.equal(redactNetBody('user=a&password=p%40ss&otp=123456'), 'user=a&password=***&otp=***');
  assert.equal(redactNetBody('{"refreshToken": "abc", "email": "a@b.test", "cut'), '{"refreshToken": "***", "email": "a@b.test", "cut');
  assert.equal(redactNetBody('<html>password</html>'), '<html>password</html>');
});

test('redactNetDetail: 資格情報のヘッダー・問い合わせ・本文を伏せる', () => {
  const d = redactNetDetail({
    entry: { id: 'n1', tabId: 't1', t: '', method: 'POST', url: 'https://a.test/login?key=pub&access_token=tok', type: 'Fetch', status: 400 },
    requestHeaders: [{ name: 'Authorization', value: 'Bearer x' }, { name: 'Content-Type', value: 'application/json' }],
    requestBody: '{"password":"p"}',
    responseHeaders: [{ name: 'Set-Cookie', value: 'sid=1' }],
    responseBody: '{"error":{"message":"INVALID_LOGIN_CREDENTIALS"}}',
  });
  assert.equal(d.entry.url, 'https://a.test/login?key=pub&access_token=***');
  assert.deepEqual(d.requestHeaders.map((h) => h.value), ['***', 'application/json']);
  assert.equal(JSON.parse(d.requestBody).password, '***');
  assert.equal(d.responseHeaders[0].value, '***');
  assert.equal(JSON.parse(d.responseBody).error.message, 'INVALID_LOGIN_CREDENTIALS');
  assert.equal(redactNetUrl('https://a.test/?q=1'), 'https://a.test/?q=1');
});
