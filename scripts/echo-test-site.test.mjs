import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIXTURE_LOGIN, fixtureSite, totpCodes } from '../echo-test/desktop/fixture-site.mjs';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** 文字列の base32（RFC 6238 の例の鍵を、文字列として書かずに作る） */
function base32(text) {
  const bits = [...Buffer.from(text)].map((b) => b.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{1,5}/g).map((g) => ALPHABET[Number.parseInt(g.padEnd(5, '0'), 2)]).join('');
}

test('totpCodes は RFC 6238 の例（鍵 "12345678901234567890"、時刻 59 秒）の 6 桁と合う', () => {
  const secret = base32('12345678901234567890');
  assert.deepEqual(totpCodes(secret, 59_000)[1], '287082');
  assert.deepEqual(totpCodes(secret, 1_111_111_109_000)[1], '081804');
});

test('試験のサイト: パスワード → 本物のコードで入れる。違うコード（000000）・パスワード違いは入れない', async () => {
  const server = fixtureSite(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, cookie) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(body) });
  try {
    assert.equal((await fetch(base + '/home', { redirect: 'manual' })).headers.get('location'), '/login');
    assert.match(await (await post('/login', { username: FIXTURE_LOGIN.username, password: 'x' })).text(), /違います/);
    assert.equal((await post('/login', { username: FIXTURE_LOGIN.mailUser, password: FIXTURE_LOGIN.password })).headers.get('location'), '/login/email-code');
    const first = await post('/login', { username: FIXTURE_LOGIN.username, password: FIXTURE_LOGIN.password });
    assert.equal(first.headers.get('location'), '/mfa');
    const step = 'step=password';
    assert.match(await (await post('/mfa', { code: '000000' }, step)).text(), /コードが違います/);
    const ok = await post('/mfa', { code: totpCodes(FIXTURE_LOGIN.totpSecret)[1] }, step);
    assert.equal(ok.headers.get('location'), '/home');
    const home = await fetch(base + '/home', { headers: { cookie: 'session=ok' } });
    assert.match(await home.text(), /ログインしています/);
    assert.equal((await fetch(base + '/logout', { redirect: 'manual', headers: { cookie: 'session=ok' } })).headers.get('location'), '/login');
  } finally {
    server.close();
  }
});
