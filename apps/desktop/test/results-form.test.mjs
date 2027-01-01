// 設定 → 結果の保存先の入力欄: 書き換えの途中で写真の可否を変えても、入力を消さず、保存済みの場所にも効かせない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftOf, editing } from '../out-test/results-form.js';

test('場所か鍵を書き換えている間だけ編集中になる。写真の可否だけの違いは編集中にしない', () => {
  const saved = { place: { kind: 's3', bucket: 'team-results', region: 'ap-northeast-1' }, photos: true };
  const d = draftOf(saved);
  assert.equal(editing(d, saved), false);
  assert.equal(editing({ ...d, photos: false }, saved), false);
  assert.equal(editing({ ...d, bucket: 'other' }, saved), true);
  assert.equal(editing({ ...d, secretAccessKey: 'x' }, saved), true);
  assert.equal(editing({ ...d, kind: 'azure' }, saved), true);
});
