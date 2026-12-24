// CI 向けの出力（#1075）: JUnit XML と Job Summary の組み立て
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { junitXml, summaryMarkdown, xmlEscape } from '../dist/ci-report.js';

const summary = {
  runId: 'r1',
  projectName: 'p<1>',
  passed: 1,
  failed: 1,
  errored: 0,
  cases: [
    { caseId: 'a', title: 'A', status: 'passed', units: [{ key: 'u', title: 'ok', kind: 'op', account: 'x', status: 'passed' }], steps: [], logs: [] },
    {
      caseId: 'b@mobile',
      title: 'B | pipe',
      status: 'failed',
      units: [
        { key: 'u1', title: 'ログイン', kind: 'op', account: 'x', status: 'failed', error: '見つからない <x>\n詳細' },
        { key: 'u2', title: '確認', kind: 'check', account: 'x', status: 'notRun' },
      ],
      steps: [],
      logs: [],
    },
  ],
};

test('xmlEscape は特殊文字と制御文字を処理する', () => {
  assert.equal(xmlEscape('a&b<c>"d"\u0001'), 'a&amp;b&lt;c&gt;&quot;d&quot;');
});

test('JUnit: 節が testcase、失敗は failure、notRun は skipped', () => {
  const xml = junitXml(summary);
  assert.match(xml, /<testsuites name="p&lt;1&gt;" tests="3" failures="1" errors="0" skipped="1">/);
  assert.match(xml, /<testsuite name="b@mobile" tests="2" failures="1" errors="0" skipped="1">/);
  assert.match(xml, /<failure message="見つからない &lt;x&gt;">見つからない &lt;x&gt;\n詳細<\/failure>/);
  assert.match(xml, /<skipped\/>/);
});

test('JUnit: 節に失敗が無い失敗テストは全体で 1 件の failure / 異常は error', () => {
  const xml = junitXml({
    ...summary,
    cases: [{ caseId: 'c', title: 'C', status: 'error', steps: [], logs: ['落ちた\nstack'] }],
  });
  assert.match(xml, /<error message="落ちた">落ちた<\/error>/);
});

test('Summary: 表に結果・理由・証拠の置き場が出る。| は逃がす', () => {
  const md = summaryMarkdown(summary, { evidenceDir: 'out' });
  assert.match(md, /\| ✅ 成功 \| a A \| {2}\|/);
  assert.match(md, /\| ❌ 失敗 \| b@mobile B \\\| pipe \| 見つからない &lt;x&gt; \|/);
  assert.match(md, /`out`/);
});

test('JUnit: 1 テストで節が 2 つ落ちたら、全体の failures も節の数（2）になる', () => {
  const u = (key) => ({ key, title: key, kind: 'op', account: 'x', status: 'failed', error: 'e' });
  const xml = junitXml({ ...summary, failed: 1, cases: [{ caseId: 'd', title: 'D', status: 'failed', units: [u('a'), u('b')], steps: [], logs: [] }] });
  assert.match(xml, /<testsuites [^>]*tests="2" failures="2"/);
  assert.match(xml, /<testsuite name="d" tests="2" failures="2"/);
});

test('後始末の開始失敗は、最初の通常ログでなく後始末の失敗として出す', () => {
  const c = { caseId: 'e', title: 'E', status: 'failed', finallyFailed: true, units: [], steps: [], logs: ['ブラウザを開きました'] };
  const md = summaryMarkdown({ ...summary, cases: [c] });
  assert.doesNotMatch(md, /ブラウザを開きました/);
  assert.match(junitXml({ ...summary, cases: [c] }), /<failure message="後始末/);
});
