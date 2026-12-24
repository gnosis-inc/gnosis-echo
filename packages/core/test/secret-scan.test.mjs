import test from 'node:test';
import assert from 'node:assert/strict';
import { maskSecrets, maskedCount } from '../dist/index.js';

// 本物でない、形だけの値（実在の秘密を使わない）
const fake = {
  aws: 'AKIA' + 'ABCDEFGHIJKLMNOP',
  gh: 'ghp_' + 'a'.repeat(36),
  glpat: 'glpat-' + 'b'.repeat(20),
  slack: 'xoxb-' + '1234567890-abcdef',
  stripe: 'sk_live_' + 'c'.repeat(24),
  google: 'AIza' + 'd'.repeat(35),
  ai: 'sk-ant-' + 'e'.repeat(40),
  jwt: 'eyJhbGciOi' + '.eyJzdWIiOi' + '.' + 'f'.repeat(20),
};

test('鍵・トークンの形を伏せる（gitleaks に倣う）', () => {
  for (const [k, v] of Object.entries(fake)) {
    const r = maskSecrets(`before ${v} after`);
    assert.doesNotMatch(r.text, new RegExp(v.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), k);
    assert.match(r.text, /^before \[REDACTED:[\w-]+\] after$/, k);
    assert.equal(maskedCount(r.hits), 1, k);
  }
});

test('秘密鍵のかたまり・Authorization・URL のパスワード・秘密らしい名前の代入を伏せる', () => {
  const key = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----';
  assert.equal(maskSecrets(`x\n${key}\ny`).text, 'x\n[REDACTED:private-key]\ny');
  assert.equal(maskSecrets('Authorization: Bearer abcdefgh12345678').text, 'Authorization: Bearer [REDACTED:authorization]');
  assert.equal(maskSecrets('https://me:hunter22@example.test/x').text, 'https://me:[REDACTED:url-credentials]@example.test/x');
  assert.equal(maskSecrets('password=hunter22&x=1').text, 'password=[REDACTED:secret-assignment]&x=1');
  const field = 'api' + '_key';
  assert.equal(maskSecrets(`{"${field}": "${'abc' + 'def123456'}"}`).text, `{"${field}": "[REDACTED:secret-assignment]"}`);
});

test('普通の文・短い値・伏せ済みはそのまま', () => {
  for (const s of ['設定画面で保存を押しても反応しない', 'token expired', 'password: ***', 'author: someone', 'https://example.test/a?b=1', 'TypeError: cannot read properties of undefined']) {
    const r = maskSecrets(s);
    assert.equal(r.text, s, s);
    assert.deepEqual(r.hits, []);
  }
  // 2 回かけても変わらない
  const once = maskSecrets(`token=${'z'.repeat(30)}`).text;
  assert.equal(maskSecrets(once).text, once);
});
