// 変更を開いた本文の純粋な部分（lib/change-overview.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pendingReason, screenOutcome, changeNotes, elapsedText, groupFiles, parsePatch, patchCounts, screensOfFile, changeTestCounts, codeReviewNotes, effectText, humanVerdict, impactSource, impactView, securityView, summaryLines, useCaseName, noScreenFiles, reviewNotesByScreen, sideImage, regressionItems, regressionDraft } from '../out-test/change-overview.js';

const target = (id, extra = {}) => ({ id, name: id, path: '/', sources: [], steps: '', expected: '', reasons: [], evidence: [], results: [], ...extra });
const run = (targets, automation, unmapped = []) => ({ targets, unmapped, automation });

test('付箋: 違った結果はデグレの疑い、再現した仮説も疑い、影響の大きい未検証の仮説は気づき', () => {
  const notes = changeNotes(target('a', {
    results: [{ state: 'expected', actual: '前' }, { state: 'different', actual: 'ロールが戻る' }],
    hypotheses: [
      { title: '保存後に何も出ない', impact: 'high' },
      { title: '低い', impact: 'low' },
      { title: '再現', impact: 'medium', verdict: { state: 'reproduced', reason: '通知が消えた' } },
    ],
  }));
  // 疑いを先に、気づきは後
  assert.deepEqual(notes.notes.map((n) => [n.kind, n.text]), [['warn', 'ロールが戻る'], ['warn', '通知が消えた'], ['idea', '保存後に何も出ない']]);
  assert.equal(notes.more, 0);
  assert.deepEqual(changeNotes(target('b', { results: [{ state: 'expected', actual: 'そのとおり' }] })), { notes: [], more: 0 });
});

test('付箋: 版を確かめられなかった AI の観測（judgement + observed）も疑いとして出し、版が不明と添える', () => {
  const { notes } = changeNotes(target('a', { results: [{ state: 'judgement', observed: 'different', actual: 'ロールが戻る' }] }));
  assert.deepEqual(notes.map((n) => [n.kind, n.label, n.text]), [['warn', 'デグレの疑い（確かめた版は不明）', 'ロールが戻る']]);
  assert.equal(changeNotes(target('b', { results: [{ state: 'judgement', observed: 'blocked', actual: 'ログインできない' }] })).notes[0].kind, 'info');
  assert.deepEqual(changeNotes(target('c', { results: [{ state: 'judgement', observed: 'expected', actual: 'そのとおり' }] })).notes, []);
});

test('付箋: 省くのは気づきから。再現した疑いは気づきが多くても残り、省いた数を返す', () => {
  const ideas = Array.from({ length: 4 }, (_, i) => ({ title: `気づき ${i}`, impact: 'high' }));
  const r = changeNotes(target('a', { hypotheses: [...ideas, { title: '再現', impact: 'low', verdict: { state: 'reproduced', reason: '消えた' } }] }));
  assert.equal(r.notes[0].text, '消えた');
  assert.equal(r.notes.length, 3);
  assert.equal(r.more, 2);
  assert.equal(changeNotes(target('a', { hypotheses: ideas }), Infinity).notes.length, 4);
});

test('写真はその側の最後のもの', () => {
  const t1 = target('a', { evidence: [{ side: 'after', image: 'data:1', at: '1' }, { side: 'before', image: 'data:b', at: '2' }, { side: 'after', image: 'data:2', at: '3' }] });
  assert.equal(sideImage(t1, 'after').image, 'data:2');
  assert.equal(sideImage(t1, 'before').image, 'data:b');
  assert.equal(sideImage(target('c'), 'before'), undefined);
});

test('画面の無い変更は飛ばした理由つきと結べなかったファイルを重ねずに', () => {
  const r = run([], { skipped: [{ file: 'jobs/mail.ts', reason: '裏の仕事' }], tests: [] }, ['jobs/mail.ts', 'lib/x.ts']);
  assert.deepEqual(noScreenFiles(r), [{ file: 'jobs/mail.ts', reason: '裏の仕事' }, { file: 'lib/x.ts', reason: '' }]);
});

test('テストの数', () => {
  const r = run([], { skipped: [], tests: [{ state: 'passed', title: 'a' }, { state: 'failed', title: 'b' }, { state: 'pending', title: 'c' }] });
  assert.deepEqual(changeTestCounts(r), { total: 3, passed: 1, failed: ['b'], other: 1 });
  assert.deepEqual(changeTestCounts(null), { total: 0, passed: 0, failed: [], other: 0 });
});

const codeReview = (over = {}) => ({ risk: 1, complete: true, userFacingChanges: [], mustFix: [], followUps: [], pendingOwner: [], findings: [], unstated: [], ...over });

test('codeReviewNotes: 直すもの・承認待ち → 重い → 中 → 説明に無い変化 → 後で。軽い指摘は出さない', () => {
  const r = codeReview({
    mustFix: ['保存し損ねる'], pendingOwner: ['承認が要る'], followUps: ['あとで'],
    findings: [{ reviewer: 'ux', severity: 'low', file: 'a.ts', line: 1, summary: '軽い' }, { reviewer: 'ux', severity: 'medium', file: '', line: null, summary: '中' }, { reviewer: 'ux', severity: 'high', file: 'src/b.ts', line: 9, summary: '重い件' }],
    unstated: [{ reviewer: 'ux', text: '通知の既定が変わった' }],
  });
  const { notes, more } = codeReviewNotes(r, 10);
  assert.deepEqual(notes.map((n) => [n.kind, n.label, n.text]), [
    ['warn', '直すもの', '保存し損ねる'], ['warn', '承認待ち', '承認が要る'], ['warn', '重い', 'src/b.ts:9 重い件'],
    ['idea', '指摘', '中'], ['idea', '説明に無い変化', '通知の既定が変わった'], ['info', '後で', 'あとで'],
  ]);
  assert.equal(more, 0);
  assert.deepEqual([codeReviewNotes(r, 2).notes.length, codeReviewNotes(r, 2).more], [2, 4]);
  assert.deepEqual(codeReviewNotes(codeReview()).notes, []);
});

test('summaryLines: AI の要約を先に。無ければコードレビューの「利用者に何が変わるか」を重ねず 3 行まで。確認の理由やパスは出さない', () => {
  assert.deepEqual(summaryLines('  一覧に列が増えます。  ', codeReview({ userFacingChanges: ['別の文'] })), ['一覧に列が増えます。']);
  assert.deepEqual(summaryLines(null, codeReview({ userFacingChanges: ['a', 'a', 'b', 'c', 'd'] })), ['a', 'b', 'c']);
  assert.deepEqual(summaryLines('', null), []);
});

test('変わったファイルはフォルダごと、多い順', () => {
  assert.deepEqual(groupFiles([{ path: 'src/a.ts', status: 'modified' }, { path: 'README.md', status: 'modified' }, { path: 'src/b.ts', status: 'added' }, { path: 'jobs/m.ts', status: 'modified' }]),
    [{ dir: 'src', names: ['a.ts', 'b.ts'] }, { dir: '', names: ['README.md'] }, { dir: 'jobs', names: ['m.ts'] }]);
});

test('経過は秒、1 分からは分と秒', () => {
  const at = '2026-11-09T00:00:00.000Z', base = Date.parse(at);
  assert.equal(elapsedText(at, base + 42_000), '42 秒');
  assert.equal(elapsedText(at, base + 125_000), '2 分 5 秒');
  assert.equal(elapsedText(at, base - 5_000), '0 秒');
});

test('差分を行に: 見出しから行番号を数え、git の前置きは出さない', () => {
  const lines = parsePatch('diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -3,3 +3,4 @@ fn\n a\n-b\n+c\n+d\n e\n\\ No newline at end of file\n');
  assert.deepEqual(lines.map((l) => [l.kind, l.text, l.oldNo ?? null, l.newNo ?? null]), [
    ['hunk', '@@ -3,3 +3,4 @@ fn', null, null], ['ctx', 'a', 3, 3], ['del', 'b', 4, null], ['add', 'c', null, 4], ['add', 'd', null, 5], ['ctx', 'e', 5, 6],
  ]);
  assert.deepEqual(patchCounts(lines), { add: 2, del: 1 });
});

test('ファイルが関わる画面は関連ファイルかフォルダで', () => {
  const r = run([target('a', { sources: ['src/members/bulk.tsx'] }), target('b', { sources: ['src/settings/'] }), target('c', { sources: [] })], { skipped: [], tests: [] });
  assert.deepEqual(screensOfFile(r, 'src/members/bulk.tsx').map((x) => x.id), ['a']);
  assert.deepEqual(screensOfFile(r, 'src/settings/notify.tsx').map((x) => x.id), ['b']);
  assert.deepEqual(screensOfFile(null, 'x'), []);
});

test('reviewNotesByScreen: 指摘をそのファイルが関わる画面に付け、結べないものは箱に残す', () => {
  const r = run([target('list', { sources: ['src/list.ts'] }), target('edit', { sources: ['src/edit/'] })]);
  const f = (file, severity, summary, line = 3) => ({ reviewer: 'ux', severity, file, line, summary });
  const review = { risk: 2, complete: true, userFacingChanges: [], mustFix: [], followUps: [], pendingOwner: [], unstated: [], findings: [f('src/list.ts', 'medium', '空のとき崩れる'), f('src/list.ts', 'high', '保存が消える', null), f('src/edit/a.ts', 'low', '軽い'), f('README.md', 'high', '画面に結べない')] };
  const by = reviewNotesByScreen(review, r);
  assert.deepEqual(Object.keys(by), ['list']);
  assert.deepEqual(by.list.notes.map((n) => [n.kind, n.where]), [['warn', { file: 'src/list.ts', line: null }], ['idea', { file: 'src/list.ts', line: 3 }]]);
  assert.equal(reviewNotesByScreen(review, r, 1).list.more, 1);
  assert.equal(reviewNotesByScreen(review, r, 1, new Set(['list'])).list.notes.length, 2);
  assert.deepEqual(reviewNotesByScreen(null, r), {});
  // 付けた指摘は箱から外れ、結べなかったものだけ残る
  assert.deepEqual(codeReviewNotes(review, 10, r).notes.map((n) => n.text), ['README.md:3 画面に結べない']);
  assert.equal(codeReviewNotes(review, 10).notes.length, 3);
});

const record = (over = {}) => ({ risk: 2, complete: true, userFacingChanges: [], mustFix: [], followUps: [], pendingOwner: [], findings: [], unstated: [], ...over });

test('影響: ユースケースごとに 1 行（リスクの高い順 → 悪くなる → 良くなる）。理由は行を開くと読む。影響の無いものはまとめる', () => {
  const v = impactView(record({
    userFacingChanges: ['結果に影響が出る', ' 結果に影響が出る ', ''],
    useCases: [{ useCase: 'sharing', level: 0, brief: '' }, { useCase: 'ux', level: 1, brief: '見た目', why: '一覧の見た目が変わる' }, { useCase: 'test-runs', level: 2, brief: '結果の見え方', why: '落ちた理由の出し方が変わる' }, { useCase: 'security', level: 2, brief: '秘密' }],
    opinions: [
      { reviewer: 'ux', effect: 'advances', brief: '見やすい', why: '迷わなくなる', summary: '一覧が読みやすくなる' },
      { reviewer: 'billing', effect: 'neutral', brief: '' },
      { reviewer: 'agents', effect: 'regresses', brief: 'CLI に無い', why: '画面だけの機能になる', reasons: ['画面にだけ足したという理由で、エージェントからは使えないという影響が出る'] },
      { reviewer: 'security', effect: 'regresses', brief: '秘密' },
    ],
  }));
  assert.deepEqual(v.changes, ['結果に影響が出る']);
  assert.deepEqual(v.rows.map((r) => [r.useCase, r.level, r.effect, r.brief]), [['test-runs', 2, undefined, '結果の見え方'], ['ux', 1, 'advances', '見やすい'], ['agents', undefined, 'regresses', 'CLI に無い']], 'セキュリティは別の箱');
  // 理由と影響の文（reasons）があればそれ、無い古い記録はリスクの理由・担当の判断・この変更の説明
  assert.deepEqual(v.rows[1].reasons, ['一覧の見た目が変わる', '迷わなくなる', '一覧が読みやすくなる']);
  assert.deepEqual(v.rows[2].reasons, ['画面にだけ足したという理由で、エージェントからは使えないという影響が出る']);
  assert.deepEqual(v.quiet, ['sharing', 'billing']);
});

test('影響: 見立ては、そのユースケースの言葉で一言にする', () => {
  assert.equal(effectText('security', 'regresses'), '脆弱性リスク上昇');
  assert.equal(effectText('security', 'advances'), '脆弱性リスク低下');
  assert.equal(effectText('ux', 'neutral'), '操作性変化なし');
  assert.equal(effectText('知らない担当', 'regresses'), '悪化');
  assert.equal(useCaseName('test-runs'), 'テストの作成と実行');
  assert.equal(useCaseName('知らない担当'), '知らない担当');
});

test('影響: 足す前の古い記録（useCases・opinions なし）は変わることだけ', () => {
  assert.deepEqual(impactView(record({ userFacingChanges: ['a'] })), { changes: ['a'], rows: [], quiet: [] });
});

test('セキュリティ: 見立てと指摘（重い順、軽いものも）。見られなかった・呼んでいない・古い記録を分ける', () => {
  const findings = [
    { reviewer: 'security', severity: 'low', file: '', line: null, summary: '軽い' },
    { reviewer: 'ux', severity: 'high', file: 'a.ts', line: 1, summary: 'UX の重い' },
    { reviewer: 'security', severity: 'high', file: 'src/key.ts', line: 3, summary: '鍵が出る', why: '画面に鍵が残る' },
  ];
  const v = securityView(record({ findings, opinions: [{ reviewer: 'security', effect: 'regresses', brief: '秘密が外へ出うる', reasons: ['鍵を画面に出すという理由で、画面写しから鍵が漏れるという影響が出る'] }], reviewers: { called: ['security', 'ux'], skipped: [], failed: [] } }));
  assert.equal(v.state, 'seen');
  assert.equal(v.effect, 'regresses');
  assert.equal(v.brief, '秘密が外へ出うる');
  assert.deepEqual(v.reasons, ['鍵を画面に出すという理由で、画面写しから鍵が漏れるという影響が出る']);
  assert.deepEqual(v.findings.map((n) => [n.kind, n.text]), [['warn', 'src/key.ts:3 鍵が出る'], ['info', '軽い']]);
  assert.deepEqual(v.findings[0].where, { file: 'src/key.ts', line: 3 });
  assert.equal(v.findings[0].why, '画面に鍵が残る', '押すと起きうることが読める');
  assert.equal(securityView(record({ reviewers: { called: ['security'], skipped: [], failed: ['security'] } })).state, 'failed');
  assert.equal(securityView(record({ reviewers: { called: [], skipped: ['ux'], failed: [] } })).state, 'skipped');
  assert.equal(securityView(record()).state, 'unknown');
});

test('コードを読んで: セキュリティの担当の指摘はセキュリティの箱に出すので、ここには出さない', () => {
  const { notes } = codeReviewNotes(record({ findings: [{ reviewer: 'security', severity: 'high', file: '', line: null, summary: '鍵' }, { reviewer: 'ux', severity: 'high', file: '', line: null, summary: '崩れる' }] }));
  assert.deepEqual(notes.map((n) => n.text), ['崩れる']);
});

test('前に人が画面を見て付けた最後の判断だけを返す（AI の結果・除外の後なら無し）', () => {
  const manual = (state, actual = '見た') => ({ at: '2026-12-07T00:00:00Z', state, actual, evidence: [], method: 'manual', versionSource: 'user' });
  assert.deepEqual(humanVerdict(target('a', { results: [manual('different', 'ボタンがずれた')] })), { state: 'different', actual: 'ボタンがずれた', at: '2026-12-07T00:00:00Z' });
  assert.equal(humanVerdict(target('a', { results: [manual('expected'), { ...manual('expected'), method: 'ai' }] })), null);
  assert.equal(humanVerdict(target('a', { results: [manual('excluded')] })), null);
  assert.equal(humanVerdict(target('a')), null);
  assert.deepEqual(humanVerdict(target('a', { results: [{ ...manual('judgement'), observed: 'expected' }] })), { state: 'expected', actual: '見た', at: '2026-12-07T00:00:00Z', unknownVersion: true }, 'スマホで付けた、版の分からない判断');
  assert.equal(humanVerdict(target('a', { results: [manual('judgement')] })), null);
});

test('AI が画面で確かめたもの: 数と印、紙芝居は AI の手を枠に・人が挟んだ手は注記に・画は枠の番号で（#1271）', async () => {
  const { screenCheckCounts, screenItemMark, storyboardOf } = await import('../out-test/change-overview.js');
  assert.deepEqual(screenCheckCounts({ items: [{ result: 'done' }, { result: 'not-done' }, { result: 'not-judged' }] }), { done: 1, total: 3 });
  assert.deepEqual(['done', 'not-done', 'not-judged'].map(screenItemMark), ['✔', '✖', '?']);
  const sb = storyboardOf({ story: { frames: [
    { action: 'goto', describe: '開く', status: 'passed', by: 'ai', shot: 'a'.repeat(32) + '.png' },
    { action: 'click', describe: '人が押した', status: 'passed', by: 'human' },
    { action: 'click', describe: '保存を押す', status: 'failed', by: 'ai', why: '保存できるか', error: '出ない', target: { x: 1, y: 2, w: 3, h: 4 }, shot: 'b'.repeat(32) + '.png' },
  ] } });
  assert.deepEqual(sb.steps.map((s) => s.step.describe), ['開く', '保存を押す（保存できるか）']);
  assert.deepEqual(sb.recs.map((r) => [r.index, r.status, r.by ?? '']), [[0, 'passed', 'ai'], [1, 'passed', 'human'], [1, 'failed', 'ai']]);
  assert.equal(sb.recs[2].error, '出ない');
  assert.deepEqual(sb.shots.map((s) => s.index), [0, 1]);
  assert.deepEqual(storyboardOf({}), { steps: [], recs: [], shots: [] });
});

test('決め手は審判が見た最後の画面のコマ、詰まった所はコマ番号、自分で辿る手順は URL が替わった所だけ出す（#1271）', async () => {
  const { decisiveOf, stuckOf, followSteps } = await import('../out-test/change-overview.js');
  const story = {
    frames: [
      { action: 'goto', describe: '開く', status: 'passed', by: 'ai', url: 'http://h/', shot: 'a'.repeat(32) + '.png' },
      { action: 'click', describe: '人の手', status: 'passed', by: 'human', url: 'http://h/x' },
      { action: 'click', describe: 'メモへ', status: 'passed', by: 'ai', url: 'http://h/', shot: 'b'.repeat(32) + '.png' },
      { action: 'fill', describe: '書く', status: 'failed', by: 'ai', url: 'http://h/notes' },
    ],
    verdict: { ok: true, reason: '足した行が出ている' },
    stuck: [{ hand: 2, kind: 'error', note: '入らない' }, { hand: 9, kind: 'other', note: '範囲外' }],
  };
  assert.deepEqual(decisiveOf({ story }), { n: 3, ok: true, reason: '足した行が出ている' }, '最後のコマ。画が無くても前のコマへ遡らない');
  const withShot = { ...story, frames: [...story.frames.slice(0, 3), { ...story.frames[3], shot: 'c'.repeat(32) + '.png' }] };
  assert.equal(decisiveOf({ story: withShot }).shot, 'c'.repeat(32) + '.png');
  assert.equal(decisiveOf({ story: { frames: story.frames } }), null, '審判の判断が無ければ出さない');
  assert.deepEqual(stuckOf({ story }), [{ n: 3, note: '入らない' }]);
  assert.deepEqual(followSteps({ story }), [
    { n: 1, describe: '開く', url: 'http://h/', failed: false },
    { n: 2, describe: 'メモへ', failed: false },
    { n: 3, describe: '書く', url: 'http://h/notes', failed: true },
  ]);  // アプリは URL が変わらない。画面の名前が替わった所だけ出す
  const app = { frames: [
    { action: 'click', describe: '設定を開く', status: 'passed', by: 'ai', screen: 'ホーム' },
    { action: 'click', describe: '保存', status: 'passed', by: 'ai', screen: '設定' },
    { action: 'click', describe: 'もう一度', status: 'passed', by: 'ai', screen: '設定' },
  ], verdict: { ok: false, reason: 'x' } };
  assert.deepEqual(followSteps({ story: app }).map((x) => x.screen), ['ホーム', '設定', undefined]);
  assert.equal(decisiveOf({ story: app }).screen, '設定', '決め手にも画面の名前');
});

test('impactSource: その版の記録（ユースケースつき）が先、無ければアプリの AI の見立て、それも無ければ前の版の記録', () => {
  const rec = (over = {}) => ({ risk: 1, complete: true, userFacingChanges: [], mustFix: [], followUps: [], pendingOwner: [], findings: [], unstated: [], ...over });
  const detailed = rec({ useCases: [{ useCase: 'ux', level: 1, brief: 'b' }] });
  const assessed = { risk: 2, userFacingChanges: ['x'], findings: [], useCases: [{ useCase: 'ログイン', level: 2, brief: 'b' }], opinions: [], reviewers: { called: ['ログイン'], skipped: [], failed: [] } };
  assert.deepEqual(impactSource({ record: detailed, sameHead: true }, assessed), { record: detailed, assessed: false });
  const a = impactSource({ record: detailed, sameHead: false }, assessed);
  assert.equal(a.assessed, true);
  assert.equal(impactView(a.record).rows[0].useCase, 'ログイン');
  assert.equal(securityView(a.record).state, 'skipped');
  assert.equal(impactSource({ record: rec(), sameHead: true }, assessed).assessed, true, 'ユースケースの無い記録より見立て');
  assert.deepEqual(impactSource({ record: detailed, sameHead: false }, null), { record: detailed, assessed: false });
  assert.equal(impactSource(null, null), null);
});

test('確認の結果は画面ごとの最新判断だけを数え、保留や未確認を成功としない', () => {
  const rows = ['blocked', 'judgement', 'different', 'excluded'].map((state) => target(state, { results: [{ state, observed: 'expected' }] }));
  rows.push(target('未確認'), target('再確認', { results: [{ state: 'different' }, { state: 'expected', method: 'manual' }] }));
  const { counts, attention } = screenOutcome(rows);
  assert.deepEqual(counts, { expected: 1, different: 1, blocked: 1, judgement: 1, excluded: 1, pending: 1 });
  assert.equal(attention.name, 'different');
  assert.equal(screenOutcome([]).counts.expected, 0);
  assert.equal(screenOutcome([]).attention, undefined);
});

test('保留の理由を当時の写真と版から出し、人が判断したら保留を消す', () => {
  const t = target('a', { results: [{ state: 'judgement', method: 'ai', evidence: [] }] });
  const r = { settings: { afterSha: '' }, pr: { head: 'a' } };
  assert.match(pendingReason(r, t), /写真がありません/);
  t.results[0].evidence.push('id');
  assert.match(pendingReason(r, t), /一致/);
  assert.match(pendingReason({ ...r, environment: {} }, t), /申告/);
  t.results.push({ state: 'expected', method: 'manual' });
  assert.equal(pendingReason(r, t), null);
});

test('デグレの書き出し: 違った画面・版不明で違って見えた画面・再現した仮説だけを拾い、下書きにする', () => {
  const shot = { side: 'after', image: 'data:image/jpeg;base64,AA', at: '2026-12-22T00:00:00Z' };
  const items = regressionItems(run([
    target('ok', { results: [{ state: 'expected', actual: '同じ', method: 'ai' }] }),
    target('ng', { expected: '保存できる', evidence: [shot], results: [{ state: 'different', actual: '保存できない', method: 'manual' }] }),
    target('unknown', { results: [{ state: 'judgement', observed: 'different', actual: '案内が無い', method: 'ai' }] }),
    target('unknown-ok', { results: [{ state: 'judgement', observed: 'expected', actual: '同じ', method: 'ai' }] }),
    target('blocked', { results: [{ state: 'blocked', actual: '入れない', method: 'ai' }] }),
    target('hyp', { hypotheses: [{ title: '通知が消える', impact: 'high', verdict: { state: 'reproduced', reason: '' } }, { title: '未検証', impact: 'high' }] }),
  ]));
  assert.deepEqual(items.map((x) => [x.targetId, x.found, x.unknownVersion, x.byHuman, x.shot]), [
    ['ng', ['保存できない'], false, true, true],
    ['unknown', ['案内が無い'], true, false, false],
    ['hyp', ['通知が消える'], false, false, false],
  ]);
  const draft = regressionDraft({ title: '題', label: '#12', head: 'abcdef0123' }, items);
  assert.match(draft.title, /題/);
  assert.match(draft.body, /#12 題/);
  assert.match(draft.body, /abcdef0/);
  assert.match(draft.body, /### 1\. ng\n- \*\*期待する結果\*\*: 保存できる\n- \*\*見えたこと\*\*: 保存できない/);
  assert.match(draft.body, /### 2\. unknown[\s\S]*確かめた版は不明/);
  assert.equal(regressionItems(null).length, 0);
});
