import assert from 'node:assert/strict';
import test from 'node:test';
import { admitNew, carryOver, countRisk3, mergeable, report, reviewAll, reviewSchema, reviewersFor, pickReviewers, finalLevel } from './index.mjs';
import { visibleLevel, changesOf } from './policy-parity.mjs';

const quiet = { effect: 'neutral', brief: '変わらない', summary: '変わらない', changesUseCase: false, touches: true, reasons: [],
  unstatedChanges: [], findings: [], riskOpinion: { level: 1, why: '変わらない' } };
const reviewers = ['security', 'ux', 'billing'].map((id) => ({ id, text: `${id} の知識` }));
const assessment = { level: 1, why: '改善', useCases: [{ useCase: 'ux', level: 1 }] };
const pr = { tree: '/tmp/review-fixture', title: '変更', body: '', diff: '記録した差分' };

test('選んだ担当を AI ごとに一度だけ呼び、全部必須の答えを担当ごとに分ける', async () => {
  const picked = pickReviewers(reviewers, assessment).picked;
  assert.deepEqual(picked.map((r) => r.id), ['security', 'ux']);
  assert.deepEqual(reviewSchema(picked).required, ['security', 'ux']);
  assert.equal(reviewSchema(picked).additionalProperties, false);
  for (const author of ['codex', 'claude', 'unknown']) {
    const engines = reviewersFor(author);
    const calls = [];
    const providers = Object.fromEntries(engines.map((engine) => [engine, async (prompt, tree, schema) => {
      calls.push(engine);
      assert.equal(prompt.split(pr.diff).length - 1, 1);
      assert.equal(tree, pr.tree);
      assert.deepEqual(schema.required, ['security', 'ux']);
      return { security: quiet, ux: quiet };
    }]));
    const results = await reviewAll(picked, engines, pr, assessment, providers);
    assert.deepEqual(calls, engines);
    assert.equal(results.length, picked.length * engines.length);
    assert.ok(results.every((r) => r.output === quiet));
  }
});

test('まとめた答えの一部欠落と AI の失敗は未完了としてマージを止める', async () => {
  for (const answer of [{ security: quiet }, null, { security: quiet, ux: quiet, billing: { ...quiet, riskOpinion: {} } }]) {
    const results = await reviewAll(reviewers, ['mock'], pr, assessment, { mock: async () => answer });
    assert.equal(results.filter((r) => r.error).length, 3);
    assert.equal(mergeable({ level: 1, mustFix: [], errors: results.length }).ok, false);
  }
  const results = await reviewAll(reviewers, ['mock'], pr, assessment, { mock: async () => { throw new Error('失敗'); } });
  assert.ok(results.every((r) => r.error));
});

// Python 版 admit_new / carry_over / visible_level / mergeable の記録済み入力を再生。
test('同じ判定入力に同じ最終リスク・必須修正・マージ可否を返す', () => {
  const cases = [
    { input: { level: 1, userVisible: true, userFacingChanges: ['操作が増える'] }, expected: [2, [], true] },
    { input: { level: 2, userVisible: false }, expected: [1, [], true] },
    { input: { level: 2, userVisible: true, userFacingChanges: ['  '] }, expected: [2, [], false] },
    { input: { level: 1, mustFix: [{ item: '直す', critical: false }] }, expected: [1, ['直す'], false] },
    { input: { level: 1 }, external: true, expected: [3, [], false] },
    { input: { level: 1, previous: [{ item: '前回', status: 'fixed' }] }, outstanding: ['前回'], sameHead: true, expected: [1, ['前回'], false] },
    { input: { level: 1 }, outstanding: ['前回'], expected: [1, ['前回'], false] },
    { input: { level: 1, previous: [{ item: '前回', status: 'fixed' }] }, outstanding: ['前回'], expected: [1, [], true] },
    { input: { level: 1, previous: [{ item: '前回', status: 'declined' }] }, outstanding: ['前回'], expected: [3, [], false] },
    { input: { level: 1, mustFix: [{ item: '新しい重大な件', critical: true }] }, recheck: true, expected: [3, [], false] },
    { input: { level: 1, mustFix: [{ item: '軽い件', critical: false }] }, recheck: true, expected: [1, [], true] },
  ];
  for (const c of cases) {
    const input = visibleLevel({ why: '記録した判断', ...c.input });
    const admitted = admitNew(input.mustFix ?? [], { later: Boolean(c.outstanding), recheck: c.recheck });
    const decided = carryOver(c.outstanding ?? [], { ...input, ...admitted }, { sameHead: c.sameHead });
    const level = decided.toOwner?.length ? 3 : finalLevel({ decided, external: c.external });
    assert.deepEqual([level, decided.mustFix, mergeable({ level, mustFix: decided.mustFix, errors: 0, userFacingChanges: changesOf(decided) }).ok], c.expected);
  }
  assert.equal(countRisk3({ state: { risk3Rounds: 1 }, level: 3, errors: 0, external: false, mustFix: ['直す'] }), 1);
});

test('利用者に見える変更は判断の経過より上に出し、未完了ではマージ案内を出さない', () => {
  const base = { external: false, assessment, results: [], author: 'codex', engines: ['claude'], head: 'a'.repeat(40), since: 't', state: {} };
  const text = report({ ...base, level: 2, decided: { level: 2, why: '改善', answers: [], userFacingChanges: ['操作が増える'] } });
  assert.ok(text.indexOf('### この PR で変わること') < text.indexOf('### 最初の判断'));
  const failed = report({ ...base, level: 3, errors: 1, decided: { level: 3, why: '未完了', answers: [] } });
  assert.ok(failed.includes('レビューが終わっていません'));
  assert.ok(!failed.includes('承認する人がマージします'));
});

test('外の人: フォークは外、同じリポジトリなら CODEOWNERS か組織のメンバーは内、Dependabot は外', async () => {
  const { isExternal } = await import('./core.mjs');
  const trusted = ['owner'];
  assert.equal(isExternal({ cross: true, login: 'owner', association: 'OWNER', trusted }), true);
  assert.equal(isExternal({ cross: false, login: 'owner', association: 'NONE', trusted }), false);
  assert.equal(isExternal({ cross: false, login: 'teammate', association: 'MEMBER', trusted }), false);
  assert.equal(isExternal({ cross: false, login: 'dependabot[bot]', association: 'NONE', trusted }), true);
  assert.equal(isExternal({ cross: false, login: 'someone', association: 'CONTRIBUTOR', trusted }), true);
  // 設定に書いた App だけが内。フォーク・ほかの App・同じ名前の人のアカウントは外のまま
  const agentApps = ['helper'];
  assert.equal(isExternal({ cross: false, login: 'app/helper', association: 'NONE', trusted, agentApps }), false);
  assert.equal(isExternal({ cross: false, login: 'app/helper', association: 'NONE', trusted }), true);
  assert.equal(isExternal({ cross: true, login: 'app/helper', association: 'NONE', trusted, agentApps }), true);
  assert.equal(isExternal({ cross: false, login: 'app/dependabot', association: 'NONE', trusted, agentApps }), true);
  assert.equal(isExternal({ cross: false, login: 'helper', association: 'NONE', trusted, agentApps }), true);
  assert.equal(isExternal({ cross: false, login: 'someone', association: 'COLLABORATOR', trusted }), true);
});
