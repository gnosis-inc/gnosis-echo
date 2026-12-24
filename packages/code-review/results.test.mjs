import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changeUrlOf, recordOf, readResult, resultsDir, saveResult, validRecord } from './src/results.mjs';

const head = 'a'.repeat(40);
const url = 'https://github.com/example/widget/pull/7';
const review = (over = {}) => ({ effect: 'neutral', brief: '', summary: '', changesUseCase: false, reasons: [], unstatedChanges: ['説明に無い変化'], findings: [{ severity: 'high', file: 'src/a.ts', line: 3, summary: '重い', why: '理由' }, { severity: 'odd', file: '', line: 0, summary: '形の違う', why: '' }], riskOpinion: { level: 1, why: '' }, ...over });

function repo(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-results-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  return dir;
}

test('変更の URL は echo の変更と同じ形（GitHub は /pull/N、GitLab は /-/merge_requests/N）', () => {
  assert.equal(changeUrlOf({ provider: 'github', host: 'github.com', project: 'example/widget', number: 7 }), url);
  assert.equal(changeUrlOf({ provider: 'gitlab', host: 'gitlab.example.com', project: 'g/s/p', number: 3 }), 'https://gitlab.example.com/g/s/p/-/merge_requests/3');
  assert.equal(changeUrlOf({ provider: 'github', host: 'github.com', project: 'a/b' }), null);
});

test('残すのは要約と指摘だけ。形の違う指摘はそろえ、見られなかった担当を分ける', () => {
  const r = recordOf({ url, head, at: '2026-11-09T00:00:00.000Z', level: 2, decided: { why: '理由', userFacingChanges: ['通知の文言が変わる', ''], mustFix: ['直す'], followUps: [] },
    results: [{ reviewer: 'ux', engine: 'claude', output: review() }, { reviewer: 'security', engine: 'codex', error: '上限' }], called: ['ux', 'security'], skipped: ['billing'], errors: 1, pendingOwner: [] });
  assert.ok(validRecord(r));
  assert.deepEqual(r.userFacingChanges, ['通知の文言が変わる']);
  assert.equal(r.complete, false);
  assert.deepEqual(r.reviewers, { called: ['ux', 'security'], skipped: ['billing'], failed: ['security'] });
  assert.deepEqual(r.findings.map((f) => [f.severity, f.file, f.line]), [['high', 'src/a.ts', 3], ['low', '', null]]);
  assert.deepEqual(r.unstated, [{ reviewer: 'ux', text: '説明に無い変化' }]);
  assert.ok(!JSON.stringify(r).includes('riskOpinion'), '担当の答えの全文は残さない');
});

test('影響を画面で見るため、ユースケースごとのリスクと担当ごとの見立てを残す。形の違うものは落とし、無い古い記録も読む', () => {
  const assessment = { level: 2, why: '', useCases: [{ useCase: 'test-runs', level: 2, brief: '結果の見え方が変わる', why: '全文' }, { useCase: 'sharing', level: 0, brief: '', why: '共有は変わらない' }, { useCase: 'odd', level: 9, brief: '' }] };
  const r = recordOf({ url, head, level: 2, assessment, results: [
    { reviewer: 'security', engine: 'codex', output: review({ effect: 'regresses', brief: '秘密が外へ出うる' }) },
    { reviewer: 'ux', engine: 'claude', output: review({ effect: 'advances', brief: '', riskOpinion: { level: 1, why: '見やすくなる' } }) },
    { reviewer: 'odd', engine: 'claude', output: review({ effect: 'unknown' }) },
    { reviewer: 'billing', engine: 'codex', error: '上限' },
  ] });
  assert.ok(validRecord(r));
  assert.deepEqual(r.useCases, [{ useCase: 'test-runs', level: 2, brief: '結果の見え方が変わる', why: '全文' }, { useCase: 'sharing', level: 0, brief: '共有は変わらない', why: '共有は変わらない' }]);
  assert.deepEqual(r.opinions.map(({ reviewer, effect, brief }) => [reviewer, effect, brief]), [['security', 'regresses', '秘密が外へ出うる'], ['ux', 'advances', '見やすくなる']]);
  assert.deepEqual([r.opinions[1].why, r.opinions[1].summary], ['見やすくなる', ''], '行を開くと読む理由');
  const { useCases: _u, opinions: _o, ...old } = r;
  assert.ok(validRecord(old), '足す前の記録も読める');
  assert.ok(!validRecord({ ...r, opinions: [{ reviewer: 'ux', ai: 'claude', effect: 'odd', brief: '' }] }));
});

test('git の共有フォルダに残し、worktree をまたいで同じ結果を読む。版を指定すればその版だけ', (t) => {
  const root = repo(t);
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: root });
  const wt = path.join(mkdtempSync(path.join(os.tmpdir(), 'echo-results-wt-')), 'w');
  t.after(() => rmSync(path.dirname(wt), { recursive: true, force: true }));
  execFileSync('git', ['worktree', 'add', '-q', '--detach', wt], { cwd: root });
  assert.equal(resultsDir(root), resultsDir(wt));
  const older = recordOf({ url, head, at: '2026-11-08T00:00:00.000Z', level: 3 });
  const newer = recordOf({ url, head: 'b'.repeat(40), at: '2026-11-09T00:00:00.000Z', level: 1 });
  saveResult(root, older);
  saveResult(wt, newer);
  assert.equal(readResult(root, url).risk, 1, '一番新しい回');
  assert.equal(readResult(wt, url, head).risk, 3, '指定した版');
  assert.equal(readResult(root, 'https://github.com/example/other/pull/7'), null);
  saveResult(root, { ...older, risk: 0 });
  assert.equal(readResult(root, url, head).risk, 0, '同じ版は上書き');
  assert.equal(readdirSync(resultsDir(root)).length, 2);
});

test('壊れた・形の違う・リンクのファイルは読まない。置き場がリンクなら書かない', (t) => {
  const root = repo(t);
  const dir = resultsDir(root);
  saveResult(root, recordOf({ url, head, level: 1 }));
  const [name] = readdirSync(dir);
  writeFileSync(path.join(dir, name), '{"version":1,"url":"x"}');
  assert.equal(readResult(root, url), null);
  rmSync(path.join(dir, name));
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'echo-results-elsewhere-'));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  writeFileSync(path.join(elsewhere, 'r.json'), JSON.stringify(recordOf({ url, head, level: 1 })));
  symlinkSync(path.join(elsewhere, 'r.json'), path.join(dir, name));
  assert.equal(readResult(root, url), null, 'リンクのファイル');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.dirname(dir), { recursive: true });
  symlinkSync(elsewhere, dir);
  assert.throws(() => resultsDir(root), /リンク/);
  assert.throws(() => saveResult(root, { ...recordOf({ url, head, level: 1 }), risk: 9 }, { dir: elsewhere }), /形/);
});
