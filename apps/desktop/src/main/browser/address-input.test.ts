// `npm test -w @gnosis-echo/desktop`。URL 欄の入力を URL にするか検索にするか
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveInput } from './address-input.ts';

const search = (q: string) => `https://www.google.com/search?q=${encodeURIComponent(q)}`;

test('スキーム付きはそのまま', () => {
  assert.equal(resolveInput('https://example.com/a b', ''), 'https://example.com/a b');
  assert.equal(resolveInput('http://localhost:3000', ''), 'http://localhost:3000');
  assert.equal(resolveInput('about:blank', ''), 'about:blank');
  assert.equal(resolveInput('mailto:a@example.com', ''), 'mailto:a@example.com');
});

test('ホストに見えれば補う', () => {
  assert.equal(resolveInput('example.com', ''), 'https://example.com');
  assert.equal(resolveInput(' www.example.co.jp/path?q=1 ', ''), 'https://www.example.co.jp/path?q=1');
  assert.equal(resolveInput('example.com:8080', ''), 'https://example.com:8080');
  assert.equal(resolveInput('localhost:3000/login', ''), 'http://localhost:3000/login');
  assert.equal(resolveInput('localhost', ''), 'http://localhost');
  assert.equal(resolveInput('192.168.0.1:8080', ''), 'http://192.168.0.1:8080');
});

test('/ で始まれば対象の URL の中', () => {
  assert.equal(resolveInput('/login', 'https://app.example.com/home'), 'https://app.example.com/login');
  assert.equal(resolveInput('/login', ''), search('/login'));
});

test('URL に見えなければ検索', () => {
  assert.equal(resolveInput('playwright 使い方', ''), search('playwright 使い方'));
  assert.equal(resolveInput('天気', ''), search('天気'));
  assert.equal(resolveInput('react', ''), search('react'));
  assert.equal(resolveInput('node.js 22', ''), search('node.js 22'));
  assert.equal(resolveInput('1.5', ''), search('1.5'));
  assert.equal(resolveInput('c++', ''), search('c++'));
});

test('空は何もしない', () => {
  assert.equal(resolveInput('   ', ''), null);
});
