// 規約本文の読み取りのテスト。本物の本文（packages/core/legal）も読めることを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseLegalDoc } from '../out-test/legal-doc.js';

test('見出し・段落・入れ子の番号付き箇条書き・表・行末の改行を読む', () => {
  const doc = parseLegalDoc(
    [
      '---',
      'title: 規約',
      'version: 2026-01-01',
      '---',
      '',
      '# 規約',
      '',
      '## 第1条',
      '',
      '1. 一つ目',
      '2. 二つ目',
      '   1. 入れ子',
      '   2. 入れ子2',
      '',
      '| 列 | 説明 |',
      '| --- | --- |',
      '| a | b |',
      '',
      '会社\\',
      'support@example.com',
    ].join('\n'),
  );
  assert.equal(doc.title, '規約');
  assert.equal(doc.version, '2026-01-01');
  assert.deepEqual(doc.blocks[0], { kind: 'h1', text: '規約' });
  assert.deepEqual(doc.blocks[1], { kind: 'h2', text: '第1条' });
  assert.equal(doc.blocks[2].kind, 'ol');
  assert.equal(doc.blocks[2].items.length, 2);
  assert.deepEqual(doc.blocks[2].items[1].children.map((c) => c.text), ['入れ子', '入れ子2']);
  assert.deepEqual(doc.blocks[3], { kind: 'table', head: ['列', '説明'], rows: [['a', 'b']] });
  assert.deepEqual(doc.blocks[4], { kind: 'p', lines: ['会社', 'support@example.com'] });
});

test('同梱する本文（利用規約・プライバシーポリシー）が読める', () => {
  for (const f of ['terms.ja.md', 'terms.en.md', 'privacy.ja.md', 'privacy.en.md']) {
    const doc = parseLegalDoc(fs.readFileSync(new URL(`../../../packages/core/legal/${f}`, import.meta.url), 'utf8'));
    assert.ok(doc.title, f);
    assert.match(doc.version, /^\d{4}-\d{2}-\d{2}(?:\.\d+)?$/, f);
    assert.ok(doc.blocks.some((b) => b.kind === 'h2'), f);
  }
});
