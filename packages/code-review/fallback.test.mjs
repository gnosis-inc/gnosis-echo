// 自動レビューで使える AI に切り替える（#1396）。段ごとの切り替え・未応答の扱い・担当外の意見なし・前の回の引き継ぎ
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from './workflow.mjs';
import { aiOrder, candidates, decodeState, failureKind, noOpinion, opinionOf, planAI, report, silent } from './core.mjs';
import { decidePrompt } from './prompts.mjs';
import { claudeReason, codexReason } from './engine/index.mjs';
import { carriedFrom, carriedSection, changedFiles } from './src/previous-round.mjs';
import { recordOf, validRecord } from './src/results.mjs';

const head = 'a'.repeat(40);
const gate = { changesExisting: true, changedWhat: '前は…、後は…', harms: [], why: '比較用' };
const answer = (level, over = {}) => ({ effect: 'neutral', brief: '比較用', summary: '比較用', changesUseCase: false, touches: true, reasons: [], unstatedChanges: [], findings: [], riskOpinion: { level, why: '比較用' }, ...over });
const down = (reason) => Object.assign(new Error('答えなかった'), { reason });

function quiet(t) {
  const argv = process.argv;
  const exitCode = process.exitCode;
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const actual = cp.execFileSync;
  t.mock.method(cp, 'execFileSync', (cmd, args, opts) => (cmd === 'gitleaks' ? '' : actual(cmd, args, opts)));
  syncBuiltinESMExports();
  t.after(() => { process.argv = argv; process.exitCode = exitCode; t.mock.restoreAll(); syncBuiltinESMExports(); });
}

/**
 * 1 回のレビューを流す。fail[ai] は段（assess / review / decide）→ 失敗の理由。levels は段ごとの答えのリスク
 */
async function run(t, { body = '## AI の使用\nCodex', fail = {}, level = 1, decideLevel = level, reviewOutput, previous = null, argv = ['--merge'] } = {}) {
  quiet(t);
  const tree = mkdtempSync(path.join(os.tmpdir(), 'echo-review-fallback-'));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  process.argv = ['node', 'review.mjs', '1396', ...argv];
  const calls = [];
  const engine = (ai) => async (prompt, _tree, schema) => {
    const stage = schema.properties.useCases ? 'assess' : schema.properties.answers ? 'decide' : 'review';
    calls.push(`${stage}:${ai}`);
    if (fail[ai]?.[stage]) throw down(fail[ai][stage]);
    if (stage === 'assess') return { gate, userVisible: level === 2, level, why: '最初', useCases: [{ useCase: 'security', level, brief: 'b', why: 'w' }] };
    if (stage === 'decide') return { gate, userVisible: false, level: decideLevel, why: '最終', answers: [], previous: [], mustFix: [], userFacingChanges: [], offScreenChanges: [], testedChanges: [], prompt };
    return Object.fromEntries(schema.required.map((id) => [id, reviewOutput ? reviewOutput(id) : answer(level)]));
  };
  let written = null;
  let can = null;
  let record = null;
  const result = await main({ engines: { claude: engine('claude'), codex: engine('codex') }, forge: {
    loadPr: () => ({ head, title: '比較用', body, diff: '+example', files: [{ filename: 'README.md', additions: 1, deletions: 0 }], external: false, tree, cleanup() {} }),
    previousReview: () => previous,
    writeBack: (_n, text, lvl, _p, _h, _c, extra) => { written = { text, level: lvl, state: decodeState(/<!-- state: ([A-Za-z0-9_-]+) -->/.exec(text)[1]) }; record = extra?.record ?? null; },
    mergeIfAllowed: (args) => { can = args.can; },
    handover: () => assert.fail('承認に回していない'),
  } });
  return { calls, written, can, record, result };
}

test('逆の AI の認証が切れていたら、許可された別の AI（作った AI を含む）に同じ段を頼んで最後まで見る', async (t) => {
  // Codex が作った PR は Claude が先。Claude はどの段も認証切れ
  const auth = { assess: 'auth', review: 'auth', decide: 'auth' };
  const { calls, written, can } = await run(t, { fail: { claude: auth } });
  // 一度答えなかった Claude は次の段では後ろに回す（同じ上限・認証切れを何度も待たない）
  assert.deepEqual(calls, ['assess:claude', 'assess:codex', 'review:codex', 'decide:codex']);
  assert.equal(written.level, 1);
  assert.equal(can.ok, true, '使える AI で見終えたのでマージを止めない');
  assert.match(written.text, /作った AI: codex → 見た AI: codex/);
  assert.match(written.text, /\*\*作った AI と同じ codex が見ました\*\*/);
  assert.match(written.text, /\| リスクを付ける \| claude \| 答えなかった: 認証 \|/);
  assert.doesNotMatch(written.text, /答えなかった。$/m);
});

test('途中で上限に当たったら、その段から別の AI に切り替え、記録に段・AI・理由の分類を残す', async (t) => {
  const { calls, can, written } = await run(t, { fail: { claude: { review: 'rate-limit' } } });
  assert.deepEqual(calls, ['assess:claude', 'review:claude', 'review:codex', 'decide:codex']);
  assert.equal(can.ok, true);
  assert.match(written.text, /\| 担当 \| claude \| 答えなかった: 利用上限 \|/);
  assert.match(written.text, /\| 担当 \| codex \| 答えた \|/);
});

test('逆の AI の答えの形が違う（差分の中身で崩せる）ときは、作った AI に回さず未完了にする', async (t) => {
  const { calls, written, can } = await run(t, { fail: { claude: { review: 'invalid-schema' } } });
  assert.deepEqual(calls, ['assess:claude', 'review:claude']);
  assert.equal(written.level, 1, '答えないことだけでは 3 にしない');
  assert.equal(can.ok, false);
  assert.match(written.text, /\| 担当 \| claude \| 答えなかった: 答えの形が違う \|/);
  // 人が作った（作った AI が分からない）PR は、どちらも逆の AI なので切り替える
  assert.deepEqual(candidates({ author: 'unknown', preferred: ['claude', 'codex'], pool: ['claude', 'codex'] }, new Set(['claude']), [{ ok: false, kind: 'invalid' }]), ['codex', 'claude']);
});

test('記録にはどの段でどの AI が答えたか・理由の分類・作った AI と同じかだけを残す（生のエラーは残さない）', () => {
  const ai = { author: 'codex', answered: ['codex'], sameAsAuthor: true, attempts: [{ stage: 'assess', ai: 'claude', ok: false, kind: 'auth', detail: 'token sk-…' }, { stage: 'assess', ai: 'codex', ok: true }] };
  const r = recordOf({ url: 'https://github.com/o/r/pull/1', head, level: 1, ai });
  assert.deepEqual(r.ai, { author: 'codex', answered: ['codex'], sameAsAuthor: true, attempts: [{ stage: 'assess', ai: 'claude', ok: false, kind: 'auth' }, { stage: 'assess', ai: 'codex', ok: true }] });
  assert.ok(validRecord(r));
  assert.ok(validRecord(recordOf({ url: 'https://github.com/o/r/pull/1', head, level: 1 })), 'ai の無い古い形も読む');
  assert.ok(!validRecord({ ...r, ai: { ...r.ai, attempts: [{ stage: 'assess', ai: 'claude', ok: false, kind: 'raw error' }] } }));
});

test('リスクを付ける段でどの AI も答えなければ、評価を書かずに止める', async (t) => {
  const both = { assess: 'auth' };
  await assert.rejects(run(t, { fail: { claude: both, codex: { assess: 'cli-unavailable' } } }), /答えられる AI がありません（claude（認証）、codex（未導入））。評価は書いていません/);
});

test('担当を頼める AI が無ければ、決める役は呼ばず「未完了」。未応答だけでは 3 にせず、リスク 3 の回数にも数えない', async (t) => {
  const { calls, written, can } = await run(t, { level: 2, fail: { claude: { review: 'rate-limit' }, codex: { review: 'timeout' } } });
  assert.deepEqual(calls, ['assess:claude', 'review:claude', 'review:codex']);
  assert.equal(written.level, 2);
  assert.equal(written.state.risk3Rounds, 0);
  assert.equal(written.state.seen, null, '見終えていない回を「見た版」にしない（古い成功を引き継がない）');
  assert.equal(can.ok, false);
  assert.match(written.text, /レビューが終わっていません/);
});

test('決める役を頼める AI が無くても 3 に上げず、最初の判断のまま未完了でマージしない', async (t) => {
  const { written, can } = await run(t, { fail: { claude: { decide: 'rate-limit' }, codex: { decide: 'auth' } } });
  assert.equal(written.level, 1);
  assert.equal(can.ok, false);
  assert.match(written.state.why, /決める役を頼める AI がありませんでした/);
});

test('人が作った PR は両方に頼み、どちらか一方が担当全員分を見終えれば完了（見終えた方の指摘は残す）', async (t) => {
  const { calls, written, can } = await run(t, { body: '', fail: { codex: { review: 'auth' } }, reviewOutput: () => answer(1, { findings: [{ severity: 'medium', file: 'a.js', line: 1, summary: '気づき', why: '理由' }] }) });
  assert.deepEqual(calls.filter((c) => c.startsWith('review')).sort(), ['review:claude', 'review:codex']);
  assert.equal(can.ok, true);
  assert.match(written.text, /気づき/);
  assert.doesNotMatch(written.text, /が見られなかった理由/);
});

test('実際にリスク 3 と答えたら、別の AI にやり直させずに 3 のまま', async (t) => {
  const { calls, written, can } = await run(t, { level: 3, decideLevel: 3, reviewOutput: () => answer(3) });
  assert.deepEqual(calls, ['assess:claude', 'review:claude', 'decide:claude']);
  assert.equal(written.level, 3);
  assert.equal(written.state.risk3Rounds, 1);
  assert.equal(can.ok, false);
});

test('許可された AI が一つなら、作った AI と同じでもその AI で見る。--with の試しは選んだ AI の中だけ', () => {
  assert.deepEqual(planAI({ author: 'claude', allowed: ['claude'] }), { preferred: ['claude'], pool: ['claude'] });
  assert.deepEqual(planAI({ author: 'claude', allowed: ['claude', 'codex'] }), { preferred: ['codex'], pool: ['claude', 'codex'] });
  assert.deepEqual(planAI({ author: 'unknown' }), { preferred: ['claude', 'codex'], pool: ['claude', 'codex'] });
  assert.deepEqual(planAI({ author: 'claude', chosen: ['claude'] }), { preferred: ['claude'], pool: ['claude'] });
  assert.deepEqual(planAI({ author: 'claude', external: true }), { preferred: ['claude'], pool: ['claude'] }, '外の人の PR は Claude だけ');
  assert.throws(() => planAI({ author: 'claude', chosen: ['codex'], allowed: ['claude'] }), /使える AI に含まれていません/);
  assert.throws(() => planAI({ author: 'claude', external: true, chosen: ['codex'] }), /Claude だけ/);
  assert.throws(() => planAI({ author: 'codex', external: true, allowed: ['codex'] }), /Claude）が/);
  assert.deepEqual(aiOrder({ preferred: ['codex'], pool: ['claude', 'codex'] }, new Set(['codex'])), ['claude', 'codex']);
});

test('答えなかった理由は分類だけにする（認証・上限・未導入・時間切れ・形が違う）', () => {
  assert.equal(failureKind({ reason: 'auth' }), 'auth');
  assert.equal(failureKind({ reason: 'rate-limit' }), 'limit');
  assert.equal(failureKind({ reason: 'cli-unavailable' }), 'missing');
  assert.equal(failureKind({ reason: 'timeout' }), 'timeout');
  assert.equal(failureKind({ invalid: true }), 'invalid');
  assert.equal(failureKind(new Error('x')), 'other');
  assert.equal(claudeReason({ api_error_status: 401 }), 'auth');
  assert.equal(claudeReason({ result: 'Invalid API key · Please run /login' }), 'auth');
  assert.equal(claudeReason({ api_error_status: 429 }), 'rate-limit');
  assert.equal(claudeReason({ result: 'unexpected' }), 'claude-error');
  assert.equal(codexReason({ type: 'error', message: 'unexpected status 401 Unauthorized' }), 'auth');
  assert.equal(codexReason({ type: 'error', message: "You've hit your usage limit" }), 'rate-limit');
  assert.equal(codexReason({ type: 'turn.failed' }), null);
});

test('受け持ちに触れない担当は「意見なし」。表に出し、決める役には名前だけ渡す', async (t) => {
  const reviewOutput = (id) => (id === 'security' ? answer(2, { findings: [{ severity: 'high', file: 'a', line: 1, summary: '穴', why: '理由' }] }) : answer(1, { touches: false }));
  const { written } = await run(t, { argv: ['--merge', '--only', 'security,ux'], reviewOutput });
  assert.equal(written, null, '--only は試しなので書かない');
  const results = [{ reviewer: 'security', engine: 'codex', output: noOpinion(reviewOutput('security')) }, { reviewer: 'ux', engine: 'codex', output: noOpinion(reviewOutput('ux')) }];
  assert.equal(results[1].output.riskOpinion.level, null);
  assert.ok(silent(results[1]) && !silent(results[0]));
  assert.equal(opinionOf(1, results[1].output.riskOpinion), '意見なし');
  const text = report({ level: 1, external: false, assessment: { level: 1, why: 'w', useCases: [] }, decided: { level: 1, why: 'w', answers: [] }, results, author: 'claude', engines: ['codex'] });
  assert.match(text, /\| ux \| codex \| 意見なし \|/);
  assert.match(text, /意見なし（受け持ちに触れない。決める役は数えない）: ux/);
  const prompt = decidePrompt({ tree: '/tmp/x', title: 't', body: '', diff: '' }, { level: 1, why: 'w', useCases: [] }, results, [], null);
  assert.match(prompt, /意見なしの担当（数えない）: ux/);
  assert.doesNotMatch(prompt, /"reviewer":"ux"/);
});

test('回し直しでは前の回の理由と、PR 自体の差分が変わったファイルを渡す。main の取り込みだけで評価が変わったら見落としの訂正と書く', () => {
  const file = (name, body, at = 1) => `diff --git a/${name} b/${name}\nindex 111..222 100644\n--- a/${name}\n+++ b/${name}\n@@ -${at},1 +${at},1 @@\n${body}\n`;
  // 行番号だけずれたもの（main の取り込み）は変化と見ない
  assert.deepEqual(changedFiles(file('a.js', '+x') + file('b.js', '+y'), file('a.js', '+x', 9) + file('b.js', '+z')), { changed: ['b.js'], same: ['a.js'] });
  const previous = { state: { aiHead: 'b'.repeat(40), why: '前の理由', seen: { head: 'b'.repeat(40), level: 1 } } };
  const diffs = { ['b'.repeat(40)]: file('a.js', '+x'), [head]: file('a.js', '+x', 30) };
  const carried = carriedFrom({ previous, head, diffAt: (h) => diffs[h] });
  assert.equal(carried.onlyBase, true);
  const section = carriedSection(carried);
  assert.match(section, /前の回（版 bbbbbbb）の最終のリスク: 1/);
  assert.match(section, /理由: 前の理由/);
  assert.match(section, /main の取り込みだけ/);
  const text = report({ level: 3, external: false, assessment: { level: 3, why: 'w', useCases: [] }, decided: { level: 3, why: '見落としていた', answers: [] }, results: [], author: 'claude', engines: ['codex'], carried });
  assert.match(text, /前回の 1 から 3 に変わりました。\*\* 前回の判断の見落としを直したもの/);
  // 版が手元に無ければ、変わったファイルは出せないと書く
  assert.match(carriedSection(carriedFrom({ previous, head, diffAt: () => null })), /変わったファイルを出せませんでした/);
  assert.equal(carriedFrom({ previous: { state: { seen: null } }, head }), null, '見終えた回が無ければ引き継がない');
});

test('回し直しの各段に前の回の判断を渡す', async (t) => {
  const prompts = [];
  quiet(t);
  const tree = mkdtempSync(path.join(os.tmpdir(), 'echo-review-fallback-'));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  process.argv = ['node', 'review.mjs', '1396', '--dry-run'];
  const engine = async (prompt, _tree, schema) => {
    prompts.push(prompt);
    if (schema.properties.useCases) return { gate, userVisible: false, level: 1, why: 'w', useCases: [{ useCase: 'security', level: 1, brief: 'b', why: 'w' }] };
    if (schema.properties.answers) return { gate, userVisible: false, level: 1, why: 'w', answers: [], previous: [], mustFix: [] };
    return Object.fromEntries(schema.required.map((id) => [id, answer(1)]));
  };
  const state = { level: 1, why: '前の理由', aiHead: head, seen: { head, level: 1 }, mustFix: [], pendingOwner: [] };
  await main({ engines: { claude: engine }, forge: {
    loadPr: () => ({ head, title: 't', body: '## AI の使用\nCodex', diff: '+x', files: [{ filename: 'README.md', additions: 1, deletions: 0 }], external: false, tree, cleanup() {} }),
    previousReview: () => ({ head, state, decided: state, replies: [] }),
  } });
  assert.equal(prompts.length, 3);
  for (const p of prompts) assert.match(p, /# 前の回の判断（引き継ぎ）[\s\S]*理由: 前の理由[\s\S]*同じ版を見ています/);
});
