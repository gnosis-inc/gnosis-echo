import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kindOf, noiseOf, summarize, table, withTable } from './pr-size.mjs';

test('テスト・本番・数えないものを分ける', () => {
  assert.equal(kindOf('packages/core/test/model.test.mjs'), 'test');
  assert.equal(kindOf('apps/desktop/src/main/app/auth.test.ts'), 'test');
  assert.equal(kindOf('internal/server/app_test.go'), 'test');
  assert.equal(kindOf('src/__fixtures__/a.json'), 'test');
  assert.equal(kindOf('src/fixtures/a.json'), 'prod'); // 素の fixtures/ は本番でも使う
  assert.equal(kindOf('apps/desktop/scripts/test.mjs'), 'prod');
  assert.equal(kindOf('packages/core/src/model.ts'), 'prod');
  assert.equal(kindOf('package-lock.json'), 'other');
  assert.equal(kindOf('docs/cli.md'), 'other');
  assert.equal(kindOf('design/echo-icon/a.png'), 'other');
});

test('大きさはテスト＋本番の足し引きで決め、ロックファイルは数えない', () => {
  const s = summarize([
    { filename: 'packages/core/src/a.ts', additions: 300, deletions: 50 },
    { filename: 'packages/core/test/a.test.mjs', additions: 40, deletions: 0 },
    { filename: 'package-lock.json', additions: 5000, deletions: 3000 },
  ]);
  assert.equal(s.counted, 390);
  assert.equal(s.size, 'M');
  assert.deepEqual([s.rows.other.files, s.rows.other.added, s.rows.other.deleted], [1, 5000, 3000]);
  assert.equal(summarize([{ filename: 'a.ts', additions: 401, deletions: 0 }]).size, 'L');
  assert.equal(summarize([{ filename: 'a.ts', additions: 10, deletions: 0 }]).size, 'XS');
  assert.equal(summarize([{ filename: 'a.ts', additions: 1001, deletions: 0 }]).size, 'XL');
  assert.equal(summarize([]).size, 'XS');
});

test('表は Net の符号つき、数えないものが無ければ Other の行を出さない', () => {
  const t = table(summarize([{ filename: 'a.ts', additions: 3, deletions: 10, patch: '@@ -1,10 +1,3 @@\n+// a\n+\n+x' }]));
  assert.match(t, /\| Prod \| 1 \| \+3 \| −10 \| −7 \| 1 \| 1 \|/);
  assert.match(t, /コメントだけの行 1・空行 1/);
  assert.doesNotMatch(t, /Other/);
  assert.doesNotMatch(t, /数えられない/);
});

test('足した行のうちコメントだけの行と空行を数える（行末のコメントは中身として数える）', () => {
  const ts = ['@@ -1,2 +1,9 @@', '+// 行コメント', '+', '+const a = 1; // 行末', '+/**', '+ * 説明', '+ */', ' const b = 2;', '-// 消した行は数えない', '+  '].join('\n');
  assert.deepEqual(noiseOf('src/a.ts', ts), { comment: 4, blank: 2 });
  // ブロックの始まりが文脈の行（足していない行）でも、続きはコメント
  assert.deepEqual(noiseOf('a.go', '@@ @@\n /*\n+中身\n */\n+x := 1'), { comment: 1, blank: 0 });
  // hunk が変われば、ブロックの続きは持ち越さない
  assert.deepEqual(noiseOf('a.ts', '@@ @@\n /*\n@@ @@\n+x'), { comment: 0, blank: 0 });
  assert.deepEqual(noiseOf('.github/workflows/ci.yml', '@@ @@\n+# 説明\n+on: push'), { comment: 1, blank: 0 });
  assert.deepEqual(noiseOf('index.html', '@@ @@\n+<!-- a\n+b -->\n+<p>'), { comment: 2, blank: 0 });
  // ブロックが閉じた後ろに中身が続く行は中身。JSX の {/* */} はコメント
  assert.deepEqual(noiseOf('a.ts', '@@ @@\n+/* 説明 */ run();\n+/* 説明 */ // 続き\n+/**\n+ * a\n+ */ throw e;'), { comment: 3, blank: 0 });
  assert.deepEqual(noiseOf('a.tsx', '@@ @@\n+{/* 見出し */}\n+<h1 />'), { comment: 1, blank: 0 });
  // 書き方を知らないファイルは空行だけ
  assert.deepEqual(noiseOf('a.txt', '@@ @@\n+// x\n+'), { comment: 0, blank: 1 });
  assert.equal(noiseOf('a.ts', undefined), null);
});

test('差分が大きく patch が無いファイルは ? を付けて件数を出す', () => {
  const t = table(summarize([{ filename: 'big.ts', additions: 5000, deletions: 0 }]));
  assert.match(t, /\| Prod \| 1 \| \+5000 \| −0 \| \+5000 \| 0\? \| 0\? \|/);
  assert.match(t, /数えられないファイルが 1 件/);
});

test('本文は印の間だけ差し替え、無ければ末尾に足す', () => {
  const block = table(summarize([]));
  const first = withTable('人が書いた本文', block);
  assert.ok(first.startsWith('人が書いた本文'));
  assert.ok(first.endsWith('<!-- /echo:size -->'));
  const again = withTable(first.replace('人が書いた本文', '直した本文'), table(summarize([{ filename: 'a.ts', additions: 500, deletions: 0 }])));
  assert.equal(again.match(/<!-- echo:size -->/g).length, 1);
  assert.match(again, /Size: L/);
  assert.ok(again.startsWith('直した本文'));
  assert.equal(withTable(null, block), block);
});

test('本文の中で印の話をしても（行の途中の印は）取り違えない', () => {
  const block = table(summarize([]));
  const body = '本文の `<!-- echo:size -->` 〜 `<!-- /echo:size -->` の間だけ差し替える';
  const once = withTable(body, block);
  assert.ok(once.startsWith(body));
  const twice = withTable(once, table(summarize([{ filename: 'a.ts', additions: 500, deletions: 0 }])));
  assert.ok(twice.startsWith(body));
  assert.match(twice, /Size: L/);
  assert.doesNotMatch(twice, /Size: XS/);
});
