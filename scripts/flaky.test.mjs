import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { load, mixed, namePattern, nearing, parseTap, skipOptions, split, validate, workspaceOf } from './flaky.mjs';

const entry = (over = {}) => ({ name: 'たまに落ちる', file: 'packages/core/test/a.test.mjs', since: '2026-10-31', until: '2026-11-10', why: '時刻に頼っている', issue: '#1', ...over });

test('一覧の形を確かめる: 項目・実在する日付・足した日から 30 日・Issue・置き場', () => {
  const v = (over) => validate([entry(over)], '2026-10-31').join(' ');
  assert.equal(v({}), '');
  assert.match(v({ why: '' }), /issue が要ります/);
  assert.match(v({ issue: undefined }), /issue が要ります/);
  assert.match(v({ until: '11/10' }), /実在する日付/);
  assert.match(v({ until: '9999-99-99' }), /実在する日付/); // NaN で 30 日の確かめを素通りさせない
  assert.match(v({ until: '2026-02-30' }), /実在する日付/);
  assert.match(v({ until: '2026-12-31' }), /30 日以内/);
  assert.match(v({ since: '2026-11-05', until: '2026-11-10' }), /先の日付/); // since を先にずらして延ばさせない
  assert.match(v({ issue: '#' }), /Issue の番号/);
  assert.match(v({ why: '3 回中 1 回落ちた（理由を書く）' }), /下書き/);
  assert.match(v({ file: 'scripts/a.test.mjs' }), /packages\/ か apps\//);
  assert.match(validate([entry()], '2026-10-31', () => false).join(' '), /ありません/);
});

test('期限の 7 日前から知らせる', () => {
  assert.equal(nearing([entry({ until: '2026-11-06' })], '2026-10-31').length, 1);
  assert.equal(nearing([entry({ until: '2026-11-10' })], '2026-10-31').length, 0);
});

test('期限内は外して回し、期限切れはまた止める', () => {
  const { active, expired } = split([entry({ name: 'a', until: '2026-11-01' }), entry({ name: 'b', until: '2026-10-30' })], '2026-10-31');
  assert.deepEqual(active.map((e) => e.name), ['a']);
  assert.deepEqual(expired.map((e) => e.name), ['b']);
});

test('名前は完全一致で外す（記号を含む名前も）', () => {
  const re = namePattern(['a (b) [c]', 'x.y']).slice(1, -1);
  assert.ok(new RegExp(re).test('a (b) [c]'));
  assert.ok(!new RegExp(re).test('a (b) [c] と別のテスト'));
  assert.ok(!new RegExp(re).test('xzy'));
  assert.equal(skipOptions([], '--x'), '--x');
  assert.match(skipOptions([entry()], ''), /^--test-skip-pattern=/);
});

test('何度も回した結果から、落ちたり通ったりしたテストだけを出す', () => {
  const runs = [parseTap('ok 1 - いつも通る\nnot ok 2 - たまに落ちる\nnot ok 3 - いつも落ちる'), parseTap('ok 1 - いつも通る\nok 2 - たまに落ちる\nnot ok 3 - いつも落ちる')];
  assert.deepEqual(mixed(runs), [{ name: 'たまに落ちる', failed: 1, times: 2 }]);
  assert.equal(workspaceOf('apps/desktop/src/main/a.test.ts'), 'apps/desktop');
});

test('隔離したテストは NODE_OPTIONS で外れ、ほかは回る（本物の node --test で）', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'flaky-'));
  try {
    writeFileSync(path.join(dir, 'a.test.mjs'), "import { test } from 'node:test';\ntest('通る', () => {});\ntest('隔離 (x)', () => { throw new Error('x'); });\n");
    const out = execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'a.test.mjs'], {
      cwd: dir,
      encoding: 'utf8',
      // 外側の node --test の印（NODE_TEST_CONTEXT）を渡すと、内側が子として振る舞って TAP を出さない
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')), NODE_OPTIONS: skipOptions([entry({ name: '隔離 (x)' })], '') },
    });
    assert.deepEqual([...parseTap(out)], [['通る', true]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('リポジトリの一覧は正しい形', () => {
  assert.deepEqual(validate(load(), new Date().toISOString().slice(0, 10)), []);
});
