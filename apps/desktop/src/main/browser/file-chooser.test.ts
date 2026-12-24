// `npm test -w @gnosis-echo/desktop`。ページのファイル選択を files/ から開く選択画面にするときの、欄の条件の引き継ぎ（#1119）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptFilters, chooserDialog, drivenFromOutside } from './file-chooser.ts';

const labels = { all: 'all', accept: 'accept' };

test('ふつうの欄はファイル 1 つ・複数の欄は複数・フォルダの欄はフォルダを選ばせる', () => {
  assert.deepEqual(chooserDialog({ multiple: false, directory: false, accept: '' }, labels), { properties: ['openFile'] });
  assert.deepEqual(chooserDialog({ multiple: true, directory: false, accept: '' }, labels), { properties: ['openFile', 'multiSelections'] });
  // フォルダの欄（webkitdirectory）は multiple・accept があってもフォルダ
  assert.deepEqual(chooserDialog({ multiple: true, directory: true, accept: 'image/*' }, labels), { properties: ['openDirectory'] });
});

test('accept は拡張子と主な MIME を絞り込みにし、すべてのファイルも残す', () => {
  assert.deepEqual(acceptFilters('.CSV, .xlsx', 'all', 'accept'), [{ name: 'accept', extensions: ['csv', 'xlsx'] }, { name: 'all', extensions: ['*'] }]);
  const img = acceptFilters('image/png,image/jpeg', 'all', 'accept');
  assert.deepEqual(img?.[0]?.extensions, ['png', 'jpg', 'jpeg']);
  assert.ok(acceptFilters('image/*', 'all', 'accept')?.[0]?.extensions.includes('heic'));
});

test('読めない種類が 1 つでもあれば絞らない（選べないファイルを作らない）', () => {
  assert.equal(acceptFilters('', 'all', 'accept'), undefined);
  assert.equal(acceptFilters('.pdf,application/x-unknown', 'all', 'accept'), undefined);
  assert.equal(chooserDialog({ multiple: false, directory: false, accept: 'model/gltf+json' }, labels).filters, undefined);
});

test('CDP の口つきで起動された echo は外から動かされているとみなす', () => {
  assert.equal(drivenFromOutside(['/x/Electron', '.', '--remote-debugging-port=0']), true);
  assert.equal(drivenFromOutside(['/x/Electron', '.', '--remote-debugging-pipe']), true);
  assert.equal(drivenFromOutside(['/x/Electron', '.', '--lang=ja', '--background-window']), false);
});
