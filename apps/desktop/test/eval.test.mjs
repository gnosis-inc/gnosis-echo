// AI の精度を測る道具（scripts/eval.mjs）のうち、AI を呼ばずに確かめられるところ。
// 題材がスキーマで読めること（core の形が変わって題材が古くなったら気づく）と、採点・比較・題材の書き出し。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIES, addCase, casesDir, compare, formatSummary, loadCases, loadVerdictCases, maskStep, score } from '../scripts/eval.mjs';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('失敗の判定の題材は全部スキーマで読め、正解と理由があり、分類が偏っていない', () => {
  const cases = loadCases(casesDir('diagnosis'));
  assert.ok(cases.length >= 10, `題材が ${cases.length} 件しかありません`);
  assert.equal(new Set(cases.map((c) => c.name)).size, cases.length);
  const seen = new Set(cases.map((c) => c.expected.category));
  for (const cat of CATEGORIES) assert.ok(seen.has(cat), `${cat} の題材がありません`);
  for (const c of cases) {
    assert.ok(c.sent.steps.length > 0, `${c.name}: 手がありません`);
    assert.ok(c.sent.model.screens.length > 0, `${c.name}: 遷移図がありません`);
    for (const s of c.sent.steps) {
      assert.equal(s.aria, undefined, `${c.name}: steps に aria が残っています（失敗した手にだけ残す）`);
      assert.equal(s.took, undefined, `${c.name}: 取り出した値が残っています`);
      if (s.url) assert.doesNotMatch(s.url, /[?#]/, `${c.name}: URL に query が残っています`);
    }
    // 題・手の文に正解が書いてあると、画面を見ずに当たる
    const text = [c.sent.title, ...c.sent.steps.map((s) => s.describe)].join(' ');
    assert.doesNotMatch(text, /ログイン画面|サーバーエラー|メンテナンス|不具合|古い/, `${c.name}: 題や手の文が正解を明かしています`);
  }
});

test('タスクの節の審判の題材は全部読め、ok と ng の両方があり、端末の場所や名前が入っていない（#1208）', () => {
  const cases = loadVerdictCases(casesDir('task-verdict'));
  assert.ok(cases.length >= 4, `題材が ${cases.length} 件しかありません`);
  // 「画面に写らないだけで ng にしない」と「目的と明らかに違う画面は ng」の両方を測る
  assert.ok(cases.some((c) => c.expected.ok) && cases.some((c) => !c.expected.ok));
  for (const c of cases) {
    assert.doesNotMatch(c.sent.text, /\/Users\/|\/private\/|\/var\/folders|[A-Za-z]:\\\\/, `${c.name}: 端末の場所が残っています`);
    assert.equal(JSON.parse(c.sent.text).last.screen.length > 0, true);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-eval-'));
  try {
    fs.mkdirSync(path.join(dir, 'case-01'));
    fs.writeFileSync(path.join(dir, 'case-01', 'input.json'), JSON.stringify({ goal: 'x', path: [], last: { url: 'u', screen: 's' } }));
    fs.writeFileSync(path.join(dir, 'case-01', 'expected.json'), JSON.stringify({ ok: 'yes', why: 'x' }));
    assert.throws(() => loadVerdictCases(dir), /ok は true か false/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('題材の形が崩れていれば読まない', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-eval-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bad = path.join(dir, 'case-01');
  fs.mkdirSync(bad);
  fs.writeFileSync(path.join(bad, 'input.json'), JSON.stringify({ title: 't', steps: [{ index: 0 }], model: { screens: [] } }));
  fs.writeFileSync(path.join(bad, 'expected.json'), JSON.stringify({ category: 'login', why: 'x' }));
  assert.throws(() => loadCases(dir));
  fs.writeFileSync(path.join(bad, 'input.json'), JSON.stringify({ title: 't', steps: [], model: { screens: [] } }));
  fs.writeFileSync(path.join(bad, 'expected.json'), JSON.stringify({ category: 'broken', why: 'x' }));
  assert.throws(() => loadCases(dir), /category/);
});

test('採点は正解率と混同表を出し、判定失敗は外れに数える', () => {
  const s = score([
    { name: 'a', digest: 'a', expected: 'login', got: 'login', ok: true },
    { name: 'b', digest: 'b', expected: 'test', got: 'product', ok: false },
    { name: 'c', expected: 'test', got: null, ok: false, error: '修正案の手が無い' },
  ]);
  assert.equal(s.total, 3);
  assert.equal(s.correct, 1);
  assert.equal(s.errors, 1);
  assert.deepEqual(s.confusion, { login: { login: 1 }, test: { product: 1, error: 1 } });
  // 不具合でない test を product と言ったのは誤認。判定失敗は見分けられたことにしない
  assert.deepEqual(s.product, { hit: 0, missed: 0, falseAlarm: 1, cleared: 1, unjudged: 1 });
  assert.match(formatSummary({ model: 'm', kind: 'k', lang: 'ja', promptSha256: 'x'.repeat(64), ...s }), /不具合でない 2 件中 1 件を product と誤った（判定失敗 1 件は数えていない）/);
  const text = compare(
    { model: 'A', at: '1', correct: 1, total: 2, cases: [{ name: 'a', digest: 'a', expected: 'login', got: 'login', ok: true }, { name: 'b', digest: 'b', expected: 'test', got: 'product', ok: false }] },
    { model: 'B', at: '2', correct: 1, total: 2, cases: [{ name: 'a', digest: 'a', expected: 'login', got: 'test', ok: false }, { name: 'b', digest: 'b', expected: 'test', got: 'test', ok: true }] },
  );
  assert.match(text, /↓ a /);
  assert.match(text, /↑ b /);
  assert.match(text, /直った 1・壊れた 1/);
});

test('compare は中身の違う題材・片方にしか無い題材を数えない', () => {
  const text = compare(
    { model: 'A', at: '1', correct: 0, total: 2, cases: [{ name: 'a', digest: 'x1', expected: 'test', got: 'unknown', ok: false }, { name: 'c', digest: 'z', expected: 'login', got: 'login', ok: true }] },
    { model: 'B', at: '2', correct: 1, total: 2, cases: [{ name: 'a', digest: 'x2', expected: 'unknown', got: 'unknown', ok: true }, { name: 'd', digest: 'w', expected: 'login', got: 'login', ok: true }] },
  );
  assert.match(text, /≠ a .*違う題材/);
  assert.match(text, /同じ題材 0 件: A 0\/0 → B 0\/0/);
  assert.match(text, /直った 0・壊れた 0/);
  assert.match(text, /中身の違う題材（数えていない）: a/);
  assert.match(text, /A にだけある: c/);
  assert.match(text, /B にだけある: d/);
  const subset = compare(
    { model: 'A', at: '1', correct: 1, total: 2, cases: [{ name: 'same', digest: 'x', expected: 'test', got: 'unknown', ok: false }, { name: 'extra', digest: 'y', expected: 'login', got: 'login', ok: true }] },
    { model: 'B', at: '2', correct: 1, total: 1, cases: [{ name: 'same', digest: 'x', expected: 'test', got: 'test', ok: true }] },
  );
  assert.match(subset, /同じ題材 1 件: A 0\/1 → B 1\/1（直った 1・壊れた 0）/);
  const legacy = compare(
    { model: 'A', at: '1', cases: [{ name: 'a', expected: 'test', got: 'unknown', ok: false }] },
    { model: 'B', at: '2', cases: [{ name: 'a', digest: 'x', expected: 'test', got: 'test', ok: true }] },
  );
  assert.match(legacy, /同じ題材 0 件/);
  assert.match(legacy, /直った 0・壊れた 0/);
});

test('題材のフォルダの外を指すリンクは読まない', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-eval-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const secret = path.join(dir, 'secret.txt');
  fs.writeFileSync(secret, 'API_KEY=xxx');
  const cases = path.join(dir, 'cases');
  const [good] = loadCases(casesDir('diagnosis'));
  fs.mkdirSync(path.join(cases, 'case-01'), { recursive: true });
  fs.copyFileSync(path.join(good.dir, 'input.json'), path.join(cases, 'case-01', 'input.json'));
  fs.copyFileSync(path.join(good.dir, 'expected.json'), path.join(cases, 'case-01', 'expected.json'));
  fs.symlinkSync(secret, path.join(cases, 'case-01', 'screenshot.png'));
  assert.throws(() => loadCases(cases), /外を指しています/);
  fs.unlinkSync(path.join(cases, 'case-01', 'screenshot.png'));
  const [c] = loadCases(cases);
  assert.equal(c.screenshot, undefined);
  assert.equal(typeof c.digest, 'string');
  // 実行結果の画面がリンクなら題材に持ち込まない
  const run = path.join(dir, 'run');
  fs.mkdirSync(run);
  fs.symlinkSync(secret, path.join(run, 'shot.png'));
  fs.writeFileSync(path.join(run, 'result.json'), JSON.stringify({ caseId: 'c', title: '開く', status: 'failed', startedAt: '', finishedAt: '', steps: [
    { index: 0, action: 'goto', describe: '開く', status: 'failed', tStartMs: 0, tEndMs: 1, screenshot: 'shot.png' },
  ] }));
  assert.throws(() => addCase('diagnosis', run, { expect: 'unknown', why: '白紙', to: path.join(dir, 'out'), yes: true }), /外を指しています/);
  assert.ok(!fs.existsSync(path.join(dir, 'out')));
  fs.unlinkSync(path.join(run, 'shot.png'));
  fs.mkdirSync(path.join(dir, 'outside'));
  fs.writeFileSync(path.join(dir, 'outside', 'shot.png'), 'private');
  fs.symlinkSync(path.join(dir, 'outside'), path.join(run, 'shots'), 'junction');
  const result = JSON.parse(fs.readFileSync(path.join(run, 'result.json'), 'utf8'));
  result.steps[0].screenshot = 'shots/shot.png';
  fs.writeFileSync(path.join(run, 'result.json'), JSON.stringify(result));
  assert.throws(() => addCase('diagnosis', run, { expect: 'unknown', why: '白紙', yes: true }), /外を指しています/);
  fs.symlinkSync(secret, path.join(cases, 'case-01', 'input.json.link'));
  fs.renameSync(path.join(cases, 'case-01', 'input.json.link'), path.join(cases, 'case-01', 'input.json'));
  assert.throws(() => loadCases(cases), /外を指しています/);
});

test('題材に書くときは取り出した値・メッセージ・URL の query を落とし、--yes が無ければ書かない', (t) => {
  assert.deepEqual(maskStep({ index: 0, url: 'https://x.test/a?token=1#top', took: { code: '123' }, message: { from: 'a', to: 'b', subject: 's', at: '', excerpt: 'secret' } }), { index: 0, url: 'https://x.test/a' });
  assert.deepEqual(maskStep({ index: 1, url: 'about:blank' }), { index: 1, url: 'about:blank' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-eval-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = path.join(dir, 'run');
  fs.mkdirSync(path.join(run, 'steps'), { recursive: true });
  fs.writeFileSync(path.join(run, 'steps', '000.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lV8AAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(path.join(run, 'result.json'), JSON.stringify({ caseId: 'c', title: '開く', status: 'failed', startedAt: '', finishedAt: '', steps: [
    { index: 0, action: 'goto', describe: '開く', status: 'failed', tStartMs: 0, tEndMs: 1, aria: '- heading ログイン', url: 'http://x.test/login?next=%2Fadmin', screenshot: 'steps/000.png', took: { code: '1' } },
  ] }));
  const to = path.join(dir, 'cases');
  const dry = addCase('diagnosis', run, { expect: 'login', why: 'ログイン画面', to });
  assert.equal(dry.written, false);
  assert.ok(!fs.existsSync(to));
  const r = addCase('diagnosis', run, { expect: 'login', why: 'ログイン画面', from: '実際の失敗: ログイン切れ', to, yes: true });
  assert.equal(r.dir, path.join(to, 'case-01'));
  const [c] = loadCases(to);
  assert.equal(c.expected.from, '実際の失敗: ログイン切れ');
  assert.equal(c.sent.failed.url, 'http://x.test/login');
  assert.equal(c.sent.failed.aria, '- heading ログイン');
  assert.equal(c.sent.steps[0].aria, undefined);
  assert.equal(c.sent.steps[0].took, undefined);
  assert.ok(c.screenshot);
  assert.equal(c.expected.category, 'login');
  assert.throws(() => addCase('diagnosis', run, { expect: 'maybe', why: 'x', to, yes: true }), /--expect/);
  assert.throws(() => addCase('diagnosis', run, { expect: 'login', to, yes: true }), /--why/);
  assert.throws(() => addCase('diagnosis', run, { expect: 'login', why: ' ', to, yes: true }), /--why/);
  assert.ok(fs.existsSync(path.join(DESKTOP, 'evals', 'diagnosis', 'make-cases.mjs')));
});
