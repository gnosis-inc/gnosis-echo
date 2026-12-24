import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failedChecks, render, reviewOf, sharedIssues, triage } from './pr-triage.mjs';
import { countRisk3, encodeState, report, seenFor } from './review.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const owner = 'owner';
const review = (state, login = owner, head = HEAD) => ({ author: { login }, body: `<!-- echo:review -->\n<!-- head: ${head} since: 2026-11-08T00:00:00Z -->\n<!-- state: ${encodeState(state)} -->\n本文` });
const pr = (over = {}) => ({ number: 1, title: 't', isDraft: false, mergeable: 'MERGEABLE', headRefOid: HEAD, closingIssues: [], checks: [], comments: [], ...over });
const opts = { trusted: [owner] };

test('同じ Issue を閉じる PR は、draft や衝突より先に重複として出す', () => {
  const prs = [pr({ number: 1, closingIssues: [9] }), pr({ number: 2, closingIssues: [9], isDraft: true, mergeable: 'CONFLICTING' }), pr({ number: 3, closingIssues: [8] })];
  const shared = sharedIssues(prs);
  assert.deepEqual([...shared], [[9, [1, 2]]]);
  assert.deepEqual(triage(prs[1], { ...opts, shared }), { action: 'duplicate', detail: '#9 を #1 も閉じる' });
  assert.equal(triage(prs[2], { ...opts, shared }).action, 'review');
});

test('draft → 衝突 → CI の順に止める', () => {
  assert.equal(triage(pr({ isDraft: true, mergeable: 'CONFLICTING' }), opts).action, 'draft');
  assert.equal(triage(pr({ mergeable: 'CONFLICTING', checks: [{ name: 'CI', conclusion: 'FAILURE' }] }), opts).action, 'conflict');
  assert.deepEqual(triage(pr({ checks: [{ name: 'CI', conclusion: 'FAILURE' }, { name: 'Trivy', conclusion: 'SUCCESS' }] }), opts), { action: 'ci', detail: 'CI' });
});

test('落ちたチェックに echo/review と走っている最中のものは数えない', () => {
  assert.deepEqual(failedChecks([{ context: 'echo/review', state: 'FAILURE' }, { name: 'CI', conclusion: null, status: 'IN_PROGRESS' }, { context: 'x', state: 'ERROR' }]), ['x']);
});

test('最後まで見られなかった回は、ラベルが 3 でも承認待ちでなくレビューのやり直し', () => {
  const failed = review({ level: 3, why: '決める役が答えられなかった', mustFix: [], seen: null });
  assert.match(triage(pr({ comments: [failed] }), opts).detail, /最後まで見られなかった/);
  assert.equal(triage(pr({ comments: [failed] }), opts).action, 'review');
});

test('前に同じ版を見終えていても、最後の回が途中で止まっていればマージに出さない', () => {
  // 見終えた回（リスク 1）の後に同じ版で回し直し、決める役が答えられずに 3 になった回
  const failed = review({ level: 3, mustFix: [], aiHead: HEAD, seen: { head: HEAD, level: 1 } });
  assert.equal(triage(pr({ comments: [failed] }), opts).action, 'review');
  // 新しい版で回して止まった回（seen は前の版のまま）
  const moved = review({ level: 1, mustFix: [], aiHead: HEAD, seen: { head: OLD, level: 1 } });
  assert.match(triage(pr({ comments: [moved] }), opts).detail, /最後まで見られなかった/);
  // 見終えた回は seen がその回の版とリスクのまま
  const done = review({ level: 1, mustFix: [], aiHead: HEAD, seen: { head: HEAD, level: 1 } });
  assert.equal(triage(pr({ comments: [done] }), opts).action, 'merge');
});

test('同じ版をリスク 3 で見終えた後の回し直しが途中で止まったら、承認でなくレビュー（本物の report で作ったコメント）', () => {
  const seen = seenFor({ previous: null, head: HEAD, level: 3, errors: 0 });
  const before = { level: 3, why: 'w', mustFix: [], risk3Rounds: countRisk3({ state: null, level: 3, errors: 0, external: false }), aiHead: HEAD, seen };
  const assessment = { level: 3, why: 'a', useCases: [] };
  const comment = (state, results, decided) => ({ author: { login: owner }, body: report({ level: 3, external: false, assessment, decided, results, author: 'claude', engines: ['codex'], head: HEAD, since: 't', state }) });
  const okResult = [{ reviewer: 'ux', engine: 'codex', output: { effect: 'advances', summary: 's', changesUseCase: false, reasons: [], unstatedChanges: [], findings: [], riskOpinion: { level: 3, why: 'w' } } }];
  // 見終えた回
  assert.equal(triage(pr({ comments: [comment(before, okResult, { level: 3, why: 'w', answers: [], mustFix: [] })] }), opts).action, 'owner');
  // 同じ版で回し直し、決める役が答えられなかった回（seen も aiHead も level も前と同じになる）
  const decideFailed = { level: 3, why: '決める役が答えられなかった: claude が終了コード 1', answers: [], mustFix: [] };
  const again = { ...before, why: decideFailed.why, risk3Rounds: countRisk3({ state: before, level: 3, errors: 1, external: false }), seen: seenFor({ previous: { state: before }, head: HEAD, level: 3, errors: 1 }) };
  assert.equal(triage(pr({ comments: [comment(again, okResult, decideFailed)] }), opts).action, 'review');
  // 担当が見られなかった回
  const reviewerFailed = [{ reviewer: 'security', engine: 'claude', error: 'timeout' }];
  const r = triage(pr({ comments: [comment({ ...before, why: 'w' }, reviewerFailed, { level: 3, why: 'w', answers: [], mustFix: [] })] }), opts);
  assert.deepEqual(r, { action: 'review', detail: '最後まで見られなかった（AI の上限など）' });
});

test('承認に回した後は、AI が見た版でなくコメントの見た版（引き継いだ版）で比べる', () => {
  const state = { level: 3, mustFix: ['x'], risk3Rounds: 2, aiHead: OLD, seen: { head: OLD, level: 3 } };
  // 足したコミットを回し直しで引き継ぎ済み（コメントの見た版が今の版）
  assert.equal(triage(pr({ comments: [review(state)] }), opts).action, 'owner');
  // まだ引き継いでいない
  const r = triage(pr({ comments: [review(state, owner, OLD)] }), opts);
  assert.equal(r.action, 'review');
  assert.match(r.detail, /承認に回した後/);
});

test('見た版より後にコミットがあれば回し直す', () => {
  const r = triage(pr({ comments: [review({ level: 1, mustFix: [], seen: { head: OLD, level: 1 } })] }), opts);
  assert.deepEqual(r, { action: 'review', detail: '見た版 bbbbbbb より後にコミットがある' });
});

test('見終えた版のまま: 0・1 はマージ、必ず直すものがあれば直す、3 は承認', () => {
  const at = (state) => triage(pr({ comments: [review({ mustFix: [], ...state, seen: { head: HEAD, level: state.level } })] }), opts);
  assert.deepEqual(at({ level: 1 }), { action: 'merge', detail: 'リスク 1' });
  assert.deepEqual(at({ level: 1, mustFix: ['x'] }), { action: 'fix', detail: '必ず直すもの 1 件' });
  assert.equal(at({ level: 2, userFacingChanges: ['変更'] }).action, 'merge');
  assert.equal(at({ level: 2, userFacingChanges: [' '] }).action, 'review');
  assert.equal(at({ level: 3 }).action, 'owner');
  assert.equal(at({ level: 3, mustFix: ['x'] }).action, 'fix'); // 2 回目が残っているなら直して見せる
  assert.equal(at({ level: 3, mustFix: ['x'], risk3Rounds: 2 }).action, 'owner'); // AI は見終えた。人が決める
});

test('衝突の有無がまだ分からないうちはマージに出さない', () => {
  const r = triage(pr({ mergeable: 'UNKNOWN', comments: [review({ level: 0, mustFix: [], seen: { head: HEAD, level: 0 } })] }), opts);
  assert.equal(r.action, 'review');
  assert.match(r.detail, /まだ分からない/);
});

test('前の形式の記録はコメントを消させず、回し直しへ案内する', () => {
  const legacy = { author: { login: owner }, body: `<!-- echo:review -->\n<!-- decided: ${Buffer.from(JSON.stringify({ mustFix: ['x'] })).toString('base64')} -->\n本文` };
  const r = triage(pr({ comments: [legacy] }), opts);
  assert.equal(r.action, 'review');
  assert.match(r.detail, /前の形式/);
  assert.doesNotMatch(r.detail, /消して/);
  const bullets = { author: { login: owner }, body: '<!-- echo:review -->\n**マージの前に必ず直すもの**\n\n- x\n' };
  assert.match(triage(pr({ comments: [bullets] }), opts).detail, /前の形式/);
});

test('承認する人以外が書いた印のコメントは読まない。壊れた記録は読めないと出す', () => {
  assert.equal(reviewOf([review({ level: 0, seen: { head: HEAD, level: 0 } }, 'someone')], [owner]), null);
  assert.deepEqual(reviewOf([{ author: { login: owner }, body: '<!-- echo:review -->\n<!-- state: AAAA -->' }], [owner]), { broken: true });
  assert.deepEqual(reviewOf([{ author: { login: owner }, body: '<!-- echo:review -->\n<!-- state: e30 -->' }, review({ level: 1 })], [owner]), { level: 1, commentHead: HEAD, failed: false }); // 最後の 1 件
});

test('次にやることの順に並べ、無い区分は出さない', () => {
  const text = render([
    { number: 2, title: 'b', action: 'merge', detail: 'リスク 0' },
    { number: 1, title: 'a', action: 'conflict', detail: '' },
  ]);
  assert.ok(text.indexOf('衝突（1）') < text.indexOf('マージ（1）'));
  assert.doesNotMatch(text, /下書き/);
  assert.match(text, /開いている PR 2 本/);
});

test('status だけの設定の PR は共有の場所の記録で仕分ける。記録が無ければコメントから', () => {
  const head = 'c'.repeat(40);
  const record = { head, complete: true, state: { level: 1, mustFix: [], seen: { head, level: 1 }, aiHead: head } };
  const pr = { number: 9, mergeable: 'MERGEABLE', checks: [], comments: [], headRefOid: head };
  assert.equal(triage({ ...pr, record }, { trusted: ['alice'] }).action, 'merge');
  assert.equal(triage({ ...pr, record: { ...record, state: { ...record.state, mustFix: ['直す'] } } }, { trusted: ['alice'] }).action, 'fix');
  assert.equal(triage({ ...pr, record: { ...record, complete: false } }, { trusted: ['alice'] }).action, 'review', '見られなかった担当がいた');
  assert.equal(triage({ ...pr, record: null }, { trusted: ['alice'] }).action, 'review', 'まだ見ていない');
});
