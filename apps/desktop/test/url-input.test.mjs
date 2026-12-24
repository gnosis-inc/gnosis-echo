// URL 欄の入力の整え方のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tidyUrlInput } from '../out-test/url-input.js';

test('既定の https:// に貼った URL は重なった分を落とす', () => {
  assert.equal(tidyUrlInput('https://https://example.com/a?x=1'), 'https://example.com/a?x=1');
  assert.equal(tidyUrlInput('https://http://localhost:3000'), 'http://localhost:3000');
  assert.equal(tidyUrlInput('https://https://https://example.com'), 'https://example.com');
});

test('重なっていなければそのまま', () => {
  assert.equal(tidyUrlInput('https://'), 'https://');
  assert.equal(tidyUrlInput('https://example.com'), 'https://example.com');
  assert.equal(tidyUrlInput('https://example.com/?next=https://other.com'), 'https://example.com/?next=https://other.com');
  assert.equal(tidyUrlInput('example.com'), 'example.com');
});
