import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from './workflow.mjs';
import { previousReview, writeBack, mergeIfAllowed } from './github.mjs';
import { encodeState, decodeState, mergeable } from './core.mjs';
import { trustedLogins } from './runtime.mjs';

const head = 'a'.repeat(40);
const gate = { changesExisting: true, changedWhat: '比較用', harms: [], why: '比較用' };

for (const scenario of ['codex', 'human', 'recheck', 'same-head', 'pending-owner', 'empty-changes']) {
  test(`段 2 の記録済み応答を流れ全体で再生: ${scenario}`, async (t) => {
    quiet(t);
    commands(t, (cmd) => { assert.equal(cmd, 'gitleaks'); return ''; });
    const tree = mkdtempSync(path.join(os.tmpdir(), 'echo-review-parity-'));
    t.after(() => rmSync(tree, { recursive: true, force: true }));
    process.argv = ['node', 'review.mjs', '797', '--merge'];
    const priorHead = scenario === 'same-head' ? head : 'b'.repeat(40);
    const prior = { level: 1, mustFix: ['前回'], pendingOwner: [], fixRounds: 3, risk3Rounds: 0, seen: { head: priorHead, level: 1 } };
    if (scenario === 'pending-owner') { prior.mustFix = []; prior.pendingOwner = ['承認待ち']; }
    const previous = ['recheck', 'same-head', 'pending-owner'].includes(scenario)
      ? { head: priorHead, decided: prior, state: prior, replies: [] } : null;
    let calls = 0;
    const engine = async (_prompt, _tree, schema) => {
      calls++;
      if (schema.properties.useCases) return { gate, level: 1, userVisible: true, why: '改善', useCases: [{ useCase: 'ux', level: 1 }] };
      if (schema.properties.answers) return { gate, level: 1, userVisible: true, why: '改善', answers: [],
        userFacingChanges: scenario === 'empty-changes' ? [] : ['利用者に見える変更'],
        previous: [{ item: '前回', status: 'fixed', why: '直った' }],
        mustFix: scenario === 'recheck' ? [{ item: '新しい重大な件', critical: true, why: '重大' }] : [] };
      return Object.fromEntries(schema.required.map((id) => [id, { effect: 'neutral', brief: '変わらない', summary: '変わらない',
        changesUseCase: false, touches: true, reasons: [], unstatedChanges: [], findings: [], riskOpinion: { level: 1, why: '改善' } }]));
    };
    let written;
    let can;
    await main({ engines: { claude: engine, codex: engine }, forge: {
      loadPr: () => ({ head, title: '比較用', body: scenario === 'human' ? '' : '## AI の使用\nCodex', diff: '+example',
        files: [{ filename: 'README.md', additions: 1, deletions: 0 }], external: false, tree, cleanup() {} }),
      previousReview: () => previous,
      writeBack: (_number, body, level) => { written = { body, level, state: decodeState(/<!-- state: ([A-Za-z0-9_-]+) -->/.exec(body)[1]) }; },
      mergeIfAllowed: (args) => { can = args.can; },
      handover: () => assert.fail('必須修正の確認を省略しない'),
    } });
    assert.equal(calls, scenario === 'human' ? 4 : 3);
    assert.equal(written.level, ['recheck', 'pending-owner'].includes(scenario) ? 3 : 2);
    assert.equal(can.ok, ['codex', 'human', 'same-head'].includes(scenario));
    if (scenario === 'recheck') {
      assert.deepEqual(written.state.mustFix, []);
      assert.deepEqual(written.state.pendingOwner, ['新しい重大な件']);
      assert.equal(written.state.fixRounds, 3);
      // 危険な変更（critical）は承認する人へ（3）。コメントの最終の判断と理由にも出す
      assert.match(written.body, /### 最終の判断: 3\n\n[^\n]*承認待ちの件が 1 件/);
    }
    if (scenario === 'same-head') {
      // 前回の指摘は引き継がず、マージを止めない（AI のレビューはリスクだけを決める）
      assert.deepEqual(written.state.mustFix, []);
      assert.equal(written.state.risk3Rounds, 0);
    }
    if (scenario === 'pending-owner') assert.deepEqual(written.state.pendingOwner, ['承認待ち']);
  });
}

// ネットワーク・AI・公開操作は実行せず、境界を越える引数と順序を検査する。
function commands(t, respond) {
  const actual = cp.execFileSync;
  const calls = [];
  t.mock.method(cp, 'execFileSync', (cmd, args, opts) => {
    if (cmd === 'gh' || cmd === 'gitleaks') {
      calls.push({ cmd, args, input: opts?.input });
      return respond(cmd, args, opts);
    }
    return actual(cmd, args, opts);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return calls;
}

function quiet(t) {
  const argv = process.argv;
  const exitCode = process.exitCode;
  const output = [];
  t.mock.method(console, 'log', (...args) => output.push(args.join(' ')));
  t.mock.method(console, 'error', () => {});
  t.after(() => { process.argv = argv; process.exitCode = exitCode; });
  return output;
}

for (const scenario of ['dry-run', 'trial', 'risk', 'risk3', 'failure', 'handover', 'external', 'secret']) {
  test(`流れとアダプターの境界: ${scenario}`, async (t) => {
    const output = quiet(t);
    const events = [];
    commands(t, (cmd) => {
      assert.equal(cmd, 'gitleaks', '注入した forge 以外から GitHub を呼ばない');
      events.push('leaks');
      if (scenario === 'secret') throw Object.assign(new Error('secret'), { status: 1 });
      return '';
    });
    const tree = mkdtempSync(path.join(os.tmpdir(), 'echo-review-test-'));
    t.after(() => rmSync(tree, { recursive: true, force: true }));
    const flags = {
      'dry-run': ['--dry-run'], trial: ['--with', 'claude', '--merge'], risk: ['--risk'],
      risk3: ['--merge'], failure: ['--merge'], handover: ['--dry-run'],
      external: ['--external', '--with', 'codex'], secret: ['--dry-run'],
    }[scenario];
    process.argv = ['node', 'review.mjs', '796', ...flags];
    let aiCalls = 0;
    const engine = async (_prompt, worktree, schema) => {
      assert.equal(worktree, tree);
      events.push('ai');
      aiCalls++;
      const level = scenario === 'risk3' ? 3 : 1;
      if (schema.properties.useCases) return { gate, level, why: '比較用', useCases: [{ useCase: 'security', level, brief: '比較用', why: '比較用' }] };
      if (schema.properties.answers) return { gate, level, why: '比較用', answers: [], previous: [], mustFix: [] };
      if (scenario === 'failure') throw new Error('AI unavailable');
      return Object.fromEntries(schema.required.map((id) => [id, { effect: 'neutral', brief: '比較用', summary: '比較用', changesUseCase: false, touches: true, reasons: [], unstatedChanges: [], findings: [], riskOpinion: { level, why: '比較用' } }]));
    };
    const writes = [];
    const forge = {
      loadPr: () => ({ head, title: '比較用', body: '## AI の使用\nCodex', diff: '+example', files: [{ filename: 'README.md', additions: 1, deletions: 0 }], external: scenario === 'external', tree, cleanup: () => events.push('cleanup') }),
      previousReview: () => scenario === 'handover' ? { state: { risk3Rounds: 2 } } : null,
      writeBack: (...args) => writes.push(args),
      markReviewed: () => assert.fail('workflow が直接 status を書かない'),
      mergeIfAllowed: ({ can }) => { assert.equal(can.ok, false); events.push('merge-blocked'); },
      handover: ({ dryRun }) => { assert.equal(dryRun, true); events.push('handover'); },
    };
    if (scenario === 'external' || scenario === 'secret') {
      await assert.rejects(main({ forge, engines: { claude: engine, codex: engine } }), scenario === 'external' ? /外の人の PR は Claude だけ/ : /秘密らしいもの/);
      assert.equal(aiCalls, 0);
    } else await main({ forge, engines: { claude: engine } });
    assert.equal(events.at(-1), 'cleanup');
    if (scenario === 'risk3' || scenario === 'failure') {
      assert.equal(writes.length, 1);
      assert.equal(writes[0][5], true, '通常の公開では版を再確認する');
      assert.equal(events.at(-2), 'merge-blocked');
      if (scenario === 'risk3') assert.equal(writes[0][2], 3);
      if (scenario === 'failure') assert.equal(process.exitCode, 1);
    } else assert.equal(writes.length, 0);
    if (scenario === 'handover') assert.equal(aiCalls, 0);
    if (scenario === 'risk') assert.equal(aiCalls, 1);
    if (aiCalls) {
      assert.equal(events[0], 'leaks', 'AI に送る前に秘密検査');
      assert.equal(events.at(-2 - (writes.length ? 1 : 0)), 'leaks', '結果を出す前にも秘密検査');
      assert.ok(output.length);
    }
  });
}

test('GitHub 公開: 版の照合 → コメント → ラベル → 見た版の status', (t) => {
  let body;
  const calls = commands(t, (_cmd, args) => {
    if (args[0] === 'pr' && args[1] === 'view') return `${head} main`;
    if (args.includes('--input')) {
      const file = args[args.indexOf('--input') + 1];
      body = JSON.parse(readFileSync(file, 'utf8'));
      t.after(() => rmSync(path.dirname(file), { recursive: true, force: true }));
    }
    return '';
  });
  writeBack(796, '<!-- echo:review -->\n本文', 1, { id: 42 }, head, true);
  assert.deepEqual(body, { body: '<!-- echo:review -->\n本文' });
  assert.deepEqual(calls.map((c) => c.args.slice(0, 2)), [['pr', 'view'], ['api', '-X'], ['label', 'create'], ['label', 'create'], ['label', 'create'], ['label', 'create'], ['pr', 'edit'], ['api', '-X']]);
  assert.ok(calls[1].args.includes('PATCH'));
  assert.ok(calls[1].args.includes('repos/{owner}/{repo}/issues/comments/42'));
  assert.ok(calls.at(-1).args.includes(`repos/{owner}/{repo}/statuses/${head}`));
  assert.ok(calls.at(-1).args.includes('context=echo/review'));
});

for (const current of [`${'b'.repeat(40)} main`, `${head} develop`]) {
  test(`GitHub 公開前に版・取り込み先が変わったら書かない: ${current}`, (t) => {
    const calls = commands(t, () => current);
    assert.throws(() => writeBack(796, '本文', 1, null, head, true), /更新されました|取り込み先/);
    assert.equal(calls.length, 1);
  });
}

test('過去の判断と返事は信頼する投稿者のものだけを引き継ぐ', (t) => {
  const trusted = trustedLogins();
  const state = { level: 3, mustFix: ['直すこと'], repliesUntil: '2026-11-08T00:00:00Z' };
  const review = { id: 42, body: `<!-- echo:review -->\n<!-- head: ${head} since: 2026-11-08T00:00:00Z -->\n<!-- state: ${encodeState(state)} -->`, updated_at: state.repliesUntil };
  commands(t, () => JSON.stringify([
    { ...review, id: 1, user: { login: 'untrusted' } },
    { ...review, user: { login: trusted[0] } },
    ...['untrusted', trusted[0]].map((login) => ({ body: '<!-- echo:reply -->\n直した', user: { login }, created_at: '2026-11-09T00:00:00Z' })),
  ]));
  const previous = previousReview(796, trusted);
  assert.equal(previous.id, 42);
  assert.deepEqual(previous.state, state);
  assert.deepEqual(previous.replies, ['直した']);
});

for (const scenario of ['late-reply', 'risk3', 'ci-red', 'allowed']) {
  test(`GitHub マージ直前の確認: ${scenario}`, (t) => {
    quiet(t);
    const trusted = trustedLogins();
    const calls = commands(t, (_cmd, args) => {
      if (args[0] === 'api') return JSON.stringify(scenario === 'late-reply' ? [{ body: '<!-- echo:reply -->返事', user: { login: trusted[0] }, created_at: '2026-11-09T00:00:00Z' }] : []);
      if (args[1] === 'view' && args.includes('statusCheckRollup')) return JSON.stringify([{ name: 'result', conclusion: scenario === 'ci-red' ? 'FAILURE' : 'SUCCESS' }]);
      if (args[1] === 'view') return 'main';
      return '';
    });
    mergeIfAllowed({ number: 796, pr: { head }, trusted, repliesUntil: '2026-11-08T00:00:00Z', can: mergeable({ level: scenario === 'risk3' ? 3 : 1, mustFix: [], errors: 0 }) });
    if (scenario === 'allowed') assert.deepEqual(calls.at(-1).args, ['pr', 'merge', '796', '--merge', '--match-head-commit', head]);
    else {
      assert.ok(!calls.some((c) => c.args[1] === 'merge'));
      assert.equal(process.exitCode, 1);
    }
  });
}
