import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inPromptedFolder, shortenHome } from './display-path.ts';

test('shortenHome: ホーム配下は ~/ に縮める', () => {
  assert.equal(shortenHome('/Users/me/Documents/gnosis-echo/projects/x', '/Users/me'), '~/Documents/gnosis-echo/projects/x');
  assert.equal(shortenHome('C:\\Users\\me\\Documents\\x', 'C:\\Users\\me'), '~\\Documents\\x');
  assert.equal(shortenHome('/Users/me', '/Users/me/'), '~');
});

test('shortenHome: ホームの外と、名前が前方一致するだけの別フォルダは触らない', () => {
  assert.equal(shortenHome('/opt/x', '/Users/me'), '/opt/x');
  assert.equal(shortenHome('/Users/meow/x', '/Users/me'), '/Users/meow/x');
  assert.equal(shortenHome('/Users/me/x', ''), '/Users/me/x');
});

test('inPromptedFolder: mac の書類・デスクトップ・ダウンロードの中だけ', () => {
  assert.equal(inPromptedFolder('/Users/me/Documents/x', '/Users/me', 'darwin'), true);
  assert.equal(inPromptedFolder('/Users/me/Desktop', '/Users/me/', 'darwin'), true);
  assert.equal(inPromptedFolder('/Users/me/Documents2/x', '/Users/me', 'darwin'), false);
  assert.equal(inPromptedFolder('/Users/me/Library/x', '/Users/me', 'darwin'), false);
  assert.equal(inPromptedFolder('/Users/me/Documents/x', '/Users/me', 'win32'), false);
});
