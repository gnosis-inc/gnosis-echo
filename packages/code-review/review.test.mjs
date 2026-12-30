import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { MAX_RISK3_ROUNDS, OWNER_MERGES, REVIEW_STATUS, ownerLine, reviewStatus, admitNew, countRisk3, handedOver, handoverNote, refreshComment, authorOf, briefCell, carryOver, decodeState, encodeState, factsOf, hideDeep, inputLeaks, finalLevel, hidePaths, mergeable, opinionOf, report, reviewersFor, sensitivePatterns, unchangedSince, floorLevel, gatedLevel, seenFor, newItemOnly, blockingChecks, pickReviewers, assessSchema, ASSESS_SCHEMA, ALWAYS } from './index.mjs';

const ok = (over = {}) => ({ effect: 'advances', summary: '良い', changesUseCase: false, reasons: [], unstatedChanges: [], findings: [], ...over });

test('作った AI は本文の「AI の使用」を先に見て、無ければコミットの Co-Authored-By', () => {
  assert.equal(authorOf({ body: '## 概要\n\nCodex の話をする\n\n## AI の使用 / AI usage\n\nClaude Opus 5.5（Claude Code）\n' }), 'claude');
  assert.equal(authorOf({ body: '## AI の使用 / AI usage\n\n<!-- 使ったならモデル名 -->\nCodex（gpt-6.1）' }), 'codex');
  assert.equal(authorOf({ body: '本文だけ', trailers: ['Claude Opus 5.5 <noreply@anthropic.com>'] }), 'claude');
  assert.equal(authorOf({ body: '## AI の使用\n\nなし', trailers: [''] }), 'unknown');
  // 両方の名前が出たら決めない（コミットに片方しか無くても、両方で見る）
  assert.equal(authorOf({ body: '## AI の使用\n\nClaude と Codex' }), 'unknown');
  assert.equal(authorOf({ body: '## AI の使用\n\nClaude と Codex', trailers: ['Claude Opus 5.5 <noreply@anthropic.com>'] }), 'unknown');
});

test('見る AI は作った AI の逆。分からなければ両方', () => {
  assert.deepEqual(reviewersFor('claude'), ['codex']);
  assert.deepEqual(reviewersFor('codex'), ['claude']);
  assert.deepEqual(reviewersFor('unknown'), ['claude', 'codex']);
});

test('CODEOWNERS の特に見る場所に当てる（* の行は数えない）', () => {
  const p = sensitivePatterns('* @a\n# コメント\n/.github/ @a\n/packages/core/src/blocked-sites* @a\n/package-lock.json @a\n');
  const hit = (f) => p.some((x) => x.test(f));
  assert.ok(hit('.github/workflows/ci.yml'));
  assert.ok(hit('packages/core/src/blocked-sites-list.ts'));
  assert.ok(hit('package-lock.json'));
  assert.ok(!hit('apps/site/package-lock.json')); // 先頭の / は根元だけ
  assert.ok(!hit('packages/core/src/model.ts'));
  assert.ok(!hit('README.md'));
});

test('リポジトリの CODEOWNERS で、レビュー役とスクリプト自身も特に見る場所', () => {
  const p = sensitivePatterns(readFileSync(new URL('../../.github/CODEOWNERS', import.meta.url), 'utf8'));
  for (const f of ['packages/code-review/workflow.mjs', 'packages/code-review/github.mjs', 'scripts/review.mjs', 'docs/review/reviewers/security.md', 'apps/desktop/src/preload/index.ts']) assert.ok(p.some((x) => x.test(f)), f);
});

test('ファイルの場所と大きさは、リスクを付ける役への材料として渡す（決める規則ではない）', () => {
  const patterns = sensitivePatterns('/.github/ @a');
  const facts = factsOf({ files: [{ filename: '.github/x.yml', additions: 600, deletions: 0 }, { filename: 'a.ts', additions: 1, deletions: 0 }], patterns });
  assert.deepEqual(facts.sensitive, ['/.github/']);
  assert.equal(facts.size, 'L');
  assert.deepEqual(facts.files, ['.github/x.yml', 'a.ts']);
});

test('最終のリスクは決める役の判断。守りに当たる外の人の PR だけは機械的に 3（externalHold は external.test.mjs）', () => {
  assert.equal(finalLevel({ decided: { level: 0 } }), 0);
  assert.equal(finalLevel({ decided: { level: 1 }, hold: null }), 1);
  assert.equal(finalLevel({ decided: { level: 0 }, hold: '理由' }), 3);
});

test('マージしてよいか: 0・1 で必ず直すものが無いとき。3 はマージせず承認する人に渡す。見られなかった担当がいればしない', () => {
  assert.equal(mergeable({ level: 0, mustFix: [], errors: 0 }).ok, true);
  assert.equal(mergeable({ level: 1, mustFix: [], errors: 0 }).ok, true);
  assert.equal(mergeable({ level: 1, mustFix: ['保存が消える'], errors: 0 }).ok, false);
  assert.deepEqual(mergeable({ level: 3, mustFix: [], errors: 0 }), { ok: false, why: OWNER_MERGES });
  assert.equal(mergeable({ level: 3, mustFix: ['x'], errors: 0 }).ok, false);
  assert.equal(mergeable({ level: 0, mustFix: [], errors: 1 }).ok, false);
});

test('担当の提案は、最初の判断から上げるか下げるかで見せる', () => {
  assert.equal(opinionOf(1, { level: 3 }), '上げる（→ 3）');
  assert.equal(opinionOf(3, { level: 0 }), '下げる（→ 0）');
  assert.equal(opinionOf(1, { level: 1 }), 'そのまま');
});

test('結果のコメントは印で始まり、最初の判断・担当の提案・最終の判断・必ず直すものを出す', () => {
  const assessment = { level: 1, why: '画面の手直し', useCases: [{ useCase: 'ux', level: 1, why: '狭い幅 | 崩れ' }] };
  const results = [
    { reviewer: 'ux', engine: 'codex', output: { ...ok({ findings: [{ severity: 'medium', file: 'a.tsx', line: 3, summary: '崩れる', why: '押せない' }] }), riskOpinion: { level: 3, why: '送れなくなる' } } },
    { reviewer: 'security', engine: 'codex', error: 'timeout' },
  ];
  const decided = { level: 3, why: '送るボタンが押せなくなる', answers: [{ reviewer: 'ux', answer: '受け入れる' }], mustFix: ['狭い幅で送るボタンを押せるように'] };
  const text = report({ level: 3, external: false, assessment, decided, results, author: 'claude', engines: ['codex'], head: 'c'.repeat(40), since: 't1' });
  assert.ok(text.startsWith('<!-- echo:review -->'));
  assert.ok(text.includes(`<!-- head: ${'c'.repeat(40)} since: t1 -->`));
  assert.ok(text.includes('リスク **3**'));
  assert.ok(text.includes('### 最初の判断: 1'));
  assert.ok(text.includes('| ux | 1 | 狭い幅 \\| 崩れ |'));
  assert.ok(text.includes('| ux | codex | 上げる（→ 3） | 前に進める | 送れなくなる |'));
  assert.ok(text.includes('| security | codex | — | — | 見られなかった: timeout |'));
  assert.ok(text.includes('### 最終の判断: 3'));
  assert.ok(text.includes('- ux: 受け入れる'));
  assert.ok(text.includes('- 狭い幅で送るボタンを押せるように'));
  assert.ok(text.includes('`a.tsx:3` 崩れる — 押せない'));
  // 0 は担当がいないので、最初の判断だけ
  const zero = { level: 0, why: '文言だけ', useCases: [], answers: [], mustFix: [] };
  const z = report({ level: 0, external: false, assessment: zero, decided: zero, results: [], author: 'claude', engines: ['codex'] });
  assert.ok(!/最終の判断|担当の提案|<!-- head:/.test(z));
});

test('表には短い文だけを載せ、全文は畳んだ中に残す', () => {
  const long = 'あ'.repeat(300);
  const assessment = { level: 1, why: 'w', useCases: [{ useCase: 'ux', level: 1, brief: '狭い幅で崩れうる', why: long }] };
  const results = [
    { reviewer: 'ux', engine: 'codex', output: { ...ok(), brief: '送るボタンは残る', summary: `要約${long}`, riskOpinion: { level: 1, why: `理由${long}` } } },
    { reviewer: 'agents', engine: 'codex', output: { ...ok(), brief: 'い'.repeat(300), riskOpinion: { level: 1, why: 'w' } } }, // AI が短くしなくても表は伸びない
    { reviewer: 'security', engine: 'codex', error: `落ちた${long}` },
  ];
  const text = report({ level: 1, external: false, assessment, decided: assessment, results, author: 'claude', engines: ['codex'] });
  const rows = text.split('\n').filter((l) => l.startsWith('|'));
  assert.ok(rows.length >= 6);
  for (const row of rows) assert.ok(Array.from(row).length < 140, row);
  assert.ok(text.includes(`- ux: ${long}`));
  assert.ok(text.includes(`理由${long}`));
  assert.ok(text.includes(`要約${long}`));
  assert.ok(text.includes(`落ちた${long}`));
});

test('表の文は切っても文字を割らず、線の記号を逃がす', () => {
  assert.equal(briefCell('短い | 文'), '短い \\| 文');
  const clipped = briefCell('😀'.repeat(200));
  assert.equal(Array.from(clipped).length, 80);
  assert.ok(clipped.endsWith('😀…'));
});

test('共有するエラーから手元の絶対パスを消す', () => {
  const tree = '/private/tmp/gnosis-echo-review-1-abc';
  assert.equal(hidePaths(`${tree}/a.ts、${os.homedir()}/x`, tree), '<作業フォルダ>/a.ts、<手元のパス>');
});

test('別の場所の絶対パスも消す（相対パスや URL は残す）', () => {
  assert.equal(hidePaths('/Volumes/team-work/p/private.txt、scripts/a.mjs、https://x.dev/home/a', '/nowhere'), '<手元のパス>、scripts/a.mjs、https://x.dev/home/a');
  assert.equal(hidePaths('D:\\work\\p\\a.txt、/srv/p/b.json', '/nowhere'), '<手元のパス>、<手元のパス>');
  assert.equal(hidePaths('D:/work/customer/report.txt。', '/nowhere'), '<手元のパス>。');
  assert.equal(hidePaths('\\\\server\\team\\private.txt', '/nowhere'), '<手元のパス>');
  // 空白を含むパスも最後まで（案件名やファイル名を残さない）
  assert.equal(hidePaths('`/Users/me/My Project/customer/a.txt` を読んだ', '/nowhere'), '`<手元のパス>` を読んだ');
  assert.equal(hidePaths(`（${os.homedir()}/Work Files/x.txt）`, '/nowhere'), '（<手元のパス>）');
  // file://・一覧にない場所・括弧を含むパスも
  assert.equal(hidePaths('`file:///Users/me/customer/a.txt` を開く', '/nowhere'), '`<手元のパス>` を開く');
  // 日本語・空白・全角括弧を含むパス、日本語で始まるパスも全部
  assert.equal(hidePaths('/Users/山田/案件 A（顧客）/見積.txt、', '/nowhere'), '<手元のパス>、');
  assert.equal(hidePaths('「/案件/顧客名/a.txt」', '/nowhere'), '「<手元のパス>」');
  assert.equal(hidePaths('/projects/customer-x/a.txt、', '/nowhere'), '<手元のパス>、');
  assert.equal(hidePaths('(/Users/me/Project (A)/a.txt)', '/nowhere'), '(<手元のパス>)');
  // リポジトリの中の書き方（/scripts/ など）は残す
  assert.equal(hidePaths('/scripts/review.mjs、/.github/', '/nowhere'), '/scripts/review.mjs、/.github/');
});

test('一時フォルダのパスも消す', () => {
  assert.equal(hidePaths(`${os.tmpdir()}/gnosis-echo-review-x/last.json`, '/nowhere'), '<一時フォルダ>/gnosis-echo-review-x/last.json');
});

const hasGitleaks = (() => {
  try {
    execFileSync('gitleaks', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('AI に送る前に、送る中身の秘密を調べる（まだ git add していないファイルの差分も含む。設定の除外を引き継がない）', { skip: !hasGitleaks && 'gitleaks が無い' }, () => {
  // 本物に見えるが架空のトークン（実在の秘密の名前は使わない）
  const token = `ghp_${'aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4'.slice(0, 36)}`;
  assert.equal(inputLeaks({ title: 't', body: '', diff: `+++ b/.env\n+TOKEN=${token}` }), true);
  assert.equal(inputLeaks({ title: 't', body: '', diff: `+++ b/a.ts\n+const a = 1; // gitleaks:allow ${token}` }), true); // 許可の印でも素通りさせない
  assert.equal(inputLeaks({ title: 't', body: '本文', diff: '+++ b/a.ts\n+const a = 1;' }), false);
  // 環境変数で除外の設定を渡されても引き継がない
  const saved = process.env.GITLEAKS_CONFIG_TOML;
  process.env.GITLEAKS_CONFIG_TOML = '[allowlist]\nregexes = [".*"]';
  try {
    assert.equal(inputLeaks({ title: 't', body: '', diff: `+TOKEN=${token}` }), true);
  } finally {
    if (saved === undefined) delete process.env.GITLEAKS_CONFIG_TOML;
    else process.env.GITLEAKS_CONFIG_TOML = saved;
  }
});

test('前回の必ず直すものはコードで引き継ぐ: 答えの無いもの・まだのものは残り、直さないを受け入れたら 3', () => {
  const prev = ['A を直す', 'B を直す', 'C を直す'];
  const decided = {
    level: 1,
    why: 'w',
    previous: [
      { item: 'A を直す', status: 'fixed', why: '直った' },
      { item: 'B を直す', status: 'open', why: 'まだ' },
    ],
    mustFix: ['D を直す'],
  };
  const c = carryOver(prev, decided);
  assert.deepEqual(c.mustFix, ['B を直す', 'C を直す', 'D を直す']); // C は答えが無いので残る
  assert.equal(c.level, 1);
  const d = carryOver(['A を直す'], { level: 0, why: 'w', previous: [{ item: 'A を直す', status: 'declined', why: '理由が確か' }], mustFix: [] });
  assert.deepEqual(d.mustFix, []);
  assert.equal(d.level, 3); // 作り手の「直さない」を受け入れたら、承認する人が確かめる
  // 決める役が失敗した回も、前回の項目は消えない
  assert.deepEqual(carryOver(['A を直す'], { level: 3, why: 'x', previous: [], mustFix: [] }).mustFix, ['A を直す']);
});

test('引き継ぐ状態は、パスを伏せる処理を通っても壊れない（base64url は / を含まない）', () => {
  // / を多く含む base64 になりやすい中身
  const state = { level: 3, why: '???>>>???', mustFix: ['A'.repeat(50) + '?>?>'], pendingOwner: ['直さない件'], repliesUntil: 't' };
  const marker = `<!-- state: ${encodeState(state)} -->`;
  assert.ok(!marker.includes('/'));
  const back = /<!-- state: ([A-Za-z0-9_-]+) -->/.exec(hidePaths(marker, '/nowhere'))[1];
  assert.deepEqual(decodeState(back), state);
});

test('承認待ち（直さないを受け入れた件）を結果に出す', () => {
  const zero = { level: 0, why: 'w', useCases: [], answers: [], mustFix: [] };
  const text = report({ level: 3, external: false, assessment: zero, decided: zero, results: [], author: 'claude', engines: ['codex'], head: 'b'.repeat(40), since: 't', state: { pendingOwner: ['X は直さない'] } });
  assert.ok(text.includes('承認待ち'));
  assert.ok(text.includes('- X は直さない'));
});

test('パスは中の文字列ごとに伏せる（JSON にしてから伏せると、引用符の前の \\ が消えて壊れる）', () => {
  const v = { why: '"/Users/me/a b/x.txt" を読んだ', list: ['D:\\work\\'] };
  const out = hideDeep(v, '/nowhere');
  assert.equal(out.why, '"<手元のパス>" を読んだ');
  assert.equal(out.list[0], '<手元のパス>');
  JSON.parse(JSON.stringify(out)); // 壊れない
});

test('版が変わっていないのに「直った」は受け入れない（返事だけで必ず直すものを消させない）', () => {
  const decided = { level: 1, why: 'w', previous: [{ item: 'A を直す', status: 'fixed', why: '直した' }], mustFix: [] };
  assert.deepEqual(carryOver(['A を直す'], decided, { sameHead: true }).mustFix, ['A を直す']);
  assert.deepEqual(carryOver(['A を直す'], decided, { sameHead: false }).mustFix, []);
});

test('2 回目以降に新しく足せる必ず直すものは、リスク 3 のユースケースを今まさに壊すものだけ', () => {
  const items = [
    { item: '秘密が外に出る', critical: true, why: 'w' },
    { item: '秒の精度で返事を取りこぼす', critical: false, why: 'w' },
  ];
  // 1 回目は全部止める
  assert.deepEqual(admitNew(items, { later: false }).mustFix, ['秘密が外に出る', '秒の精度で返事を取りこぼす']);
  // 2 回目以降は critical だけ止め、ほかは後で直すもの
  assert.deepEqual(admitNew(items, { later: true }), { mustFix: ['秘密が外に出る'], followUps: ['秒の精度で返事を取りこぼす'] });
});

test('リスク 3 で AI が見るのは 2 回まで。見られなかった回と外の人の PR は数えない', () => {
  assert.equal(MAX_RISK3_ROUNDS, 2);
  assert.equal(countRisk3({ state: {}, level: 3, errors: 0, external: false }), 1);
  assert.equal(countRisk3({ state: { risk3Rounds: 1 }, level: 3, errors: 0, external: false }), 2);
  assert.equal(countRisk3({ state: { risk3Rounds: 1 }, level: 1, errors: 0, external: false }), 1); // 1 の回は数えない
  assert.equal(countRisk3({ state: { risk3Rounds: 1 }, level: 3, errors: 1, external: false }), 1); // 枠切れで誰も見ないまま上限に入らない
  assert.equal(countRisk3({ state: {}, level: 3, errors: 0, external: true }), 0);
  assert.equal(countRisk3({ state: { risk3Rounds: 'x' }, level: 3, errors: 0, external: false }), 1); // 読めなければ AI を呼ぶ側に
  assert.equal(handedOver({ risk3Rounds: 1 }), false);
  assert.equal(handedOver({ risk3Rounds: 2 }), true);
  assert.equal(handedOver({ risk3Rounds: '2' }), false);
  assert.equal(handedOver(null), false);
});

test('承認に回した後の変化: 版が変わった・返事が来たら知らせ、見た版を今にする。AI の指摘は消さない', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  assert.equal(handoverNote({ head: a, previousHead: a, aiHead: a, unseen: null, replies: [] }), null);
  assert.equal(handoverNote({ head: b, previousHead: b, aiHead: a, unseen: null, replies: [] }), null); // 前回もう知らせた版
  // A → B → A と戻しても知らせる（記録を今の版にしないと、承認する人が見比べる版がずれる）
  assert.ok(handoverNote({ head: a, previousHead: b, aiHead: a, unseen: null, replies: [] }).includes('戻りました'));
  const note = handoverNote({ head: b, previousHead: a, aiHead: a, unseen: { stat: 'x.ts | 1 +', sensitive: ['/scripts/review.mjs'] }, replies: ['直さない。理由は…'] });
  assert.ok(note.includes('AI が見ていない版'));
  assert.ok(note.includes('/scripts/review.mjs'));
  assert.ok(note.includes('x.ts | 1 +'));
  assert.ok(note.includes('直さない。理由は…'));
  assert.ok(handoverNote({ head: b, previousHead: a, aiHead: a, unseen: null, replies: [] }).includes('差分を出せませんでした'));

  const state = { risk3Rounds: 2, mustFix: ['x'], repliesUntil: 't2', aiHead: a };
  const body = `<!-- echo:review -->\n<!-- head: ${a} since: t1 -->\n<!-- state: ${encodeState({ old: 1 })} -->\n**マージの前に必ず直すもの**`;
  const out = refreshComment(body, { head: b, since: 't2', state, note: '### 変化' });
  assert.ok(out.includes(`<!-- head: ${b} since: t2 -->`));
  assert.deepEqual(decodeState(/<!-- state: (\S+) -->/.exec(out)[1]), state);
  assert.ok(out.includes('**マージの前に必ず直すもの**'));
  assert.ok(out.includes('### 変化'));
});

test('上限に入った回のコメントは、承認に回したことと残りの件数を出す', () => {
  const zero = { level: 3, why: 'w', useCases: [], answers: [], mustFix: ['x'] };
  const text = report({ level: 3, external: false, assessment: zero, decided: zero, results: [], author: 'claude', engines: ['codex'], head: 'b'.repeat(40), since: 't', state: { risk3Rounds: 2, mustFix: ['x'] } });
  assert.ok(text.includes('リスク 3 が 2 回'));
  assert.ok(text.includes('必ず直すもの 1 件'));
  assert.ok(!report({ level: 3, external: false, assessment: zero, decided: zero, results: [], author: 'claude', engines: ['codex'], head: 'b'.repeat(40), since: 't', state: { risk3Rounds: 1 } }).includes('回で終わり'));
});

test('リスク 3 のコメントは、承認する人が見た版を確かめて GitHub でマージすると書く（risk-ok は使わない）', () => {
  const d = { level: 3, why: 'w', useCases: [], answers: [], mustFix: [] };
  const text = report({ level: 3, external: false, assessment: d, decided: d, results: [], author: 'claude', engines: ['codex'], head: 'c'.repeat(40), since: 't', state: {} });
  assert.ok(text.includes('承認する人がマージします'));
  assert.ok(text.includes(`検査を通した版 \`${'c'.repeat(40)}\``)); // 頭 7 桁は揃えて作れるので全桁
  assert.ok(text.includes(REVIEW_STATUS));
  assert.ok(!text.includes('risk-ok'));
  // 0・1 には出さない
  assert.ok(!report({ level: 1, external: false, assessment: d, decided: d, results: [], author: 'claude', engines: ['codex'], head: 'c'.repeat(40), since: 't', state: {} }).includes('承認する人がマージします'));
});

test('見た版の印は commit status（成功・決まった名前）。必須のチェックにすれば、見ていない版はボタンでも入らない', () => {
  assert.deepEqual(reviewStatus(3), { state: 'success', context: 'echo/review', description: 'リスク 3 として見た版（gitleaks 済み）' });
});

test('承認に回した後に版が変わったら、承認する人が見比べる版も今の版に書き換える（前の形式のコメントには足す）', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const d = { level: 3, why: 'w', useCases: [], answers: [], mustFix: [] };
  const body = report({ level: 3, external: false, assessment: d, decided: d, results: [], author: 'claude', engines: ['codex'], head: a, since: 't', state: { risk3Rounds: 2 } });
  const out = refreshComment(body, { head: b, since: 't2', state: {}, note: '### 変化' });
  assert.ok(out.includes(ownerLine(b)));
  assert.ok(!out.includes(ownerLine(a)));
  assert.equal(out.split('承認する人がマージします').length, 2); // 1 行だけ
  const legacy = refreshComment(`<!-- echo:review -->\n<!-- head: ${a} since: t1 -->`, { head: b, since: 't2', state: {}, note: '### 変化' });
  assert.ok(legacy.endsWith(ownerLine(b)));
});

test('最後に見終えた版のままで返事も無い回は、3 の回数に数えない（直す前に回し直して使い切らない）', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const previous = { head: a, state: { level: 3, risk3Rounds: 1, aiHead: a, seen: { head: a, level: 3 } }, replies: [] };
  assert.equal(unchangedSince(previous, a), true);
  assert.equal(countRisk3({ state: previous.state, level: 3, errors: 0, external: false, unchanged: unchangedSince(previous, a) }), 1);
  // コミットが増えた・返事が来たなら数える
  assert.equal(unchangedSince(previous, b), false);
  assert.equal(unchangedSince({ ...previous, replies: ['直した'] }, a), false);
  assert.equal(countRisk3({ state: previous.state, level: 3, errors: 0, external: false, unchanged: false }), 2);
  // 前回が無い・前の形式（seen が無い）は、今までどおり数える
  assert.equal(unchangedSince(null, a), false);
  assert.equal(unchangedSince({ head: a, state: { level: 3, risk3Rounds: 1, aiHead: a }, replies: [] }, a), false);
});

test('見終えなかった回し直しでは、最後に見終えた版とリスクを上書きしない（下げない基準を失敗で消さない）', () => {
  const a = 'a'.repeat(40);
  const previous = { state: { level: 3, seen: { head: a, level: 3 } }, replies: [] };
  // 担当が見られなかった回: 前の seen を引き継ぐ
  const failed = { state: { level: 1, seen: seenFor({ previous, head: a, level: 1, errors: 1 }) }, replies: [] };
  assert.deepEqual(failed.state.seen, { head: a, level: 3 });
  // その次の回し直しも、3 より下げない
  assert.equal(floorLevel({ level: 1, previous: failed, unchanged: unchangedSince(failed, a) }), 3);
  // 見終えた回は今の版とリスクにする
  assert.deepEqual(seenFor({ previous, head: a, level: 1, errors: 0 }), { head: a, level: 1 });
});

test('何も変わっていない回し直しでは、前回のリスクより下げない（引き直しで 3 を 1 にしてマージさせない）', () => {
  const previous = { state: { seen: { head: 'a', level: 3 } } };
  assert.equal(floorLevel({ level: 1, previous, unchanged: true }), 3);
  assert.equal(floorLevel({ level: 0, previous, unchanged: true }), 3);
  assert.equal(floorLevel({ level: 1, previous, unchanged: false }), 1); // 直した・返事をした後は下げられる
  assert.equal(floorLevel({ level: 3, previous: { state: { seen: { head: 'a', level: 1 } } }, unchanged: true }), 3); // 上げるのは止めない
  assert.equal(floorLevel({ level: 1, previous: null, unchanged: true }), 1);
});

test('前回 3 でも、決める役が 1 にして前回の必ず直すものが open なら、最終は 1 のままマージは止まる', () => {
  const decided = carryOver(['画像のページを読み残しにする'], { level: 1, why: 'w', previous: [{ item: '画像のページを読み残しにする', status: 'open', why: 'まだ' }], mustFix: [] }, { sameHead: true });
  assert.equal(finalLevel({ decided, external: false }), 1);
  assert.deepEqual(decided.mustFix, ['画像のページを読み残しにする']);
  assert.equal(mergeable({ level: 1, mustFix: decided.mustFix, errors: 0, approved: false }).ok, false);
});

test('2 つの問いのどちらにも当たらないと答えた 3 は 1 にする（新しい項目の中の不具合は必ず直すもので止める）', () => {
  const no = { changesExisting: false, changedWhat: '', harms: [], why: 'w' };
  assert.equal(gatedLevel({ level: 3, why: 'w', gate: no }).level, 1);
  assert.equal(gatedLevel({ level: 3, why: 'w', gate: { ...no, changesExisting: true } }).level, 3); // 今ある動きが変わる
  assert.equal(gatedLevel({ level: 3, why: 'w', gate: { ...no, harms: ['secret-out'] } }).level, 3); // echo 自身が害のあることをしうる
  assert.equal(gatedLevel({ level: 3, why: 'w' }).level, 3); // 答えが無ければ下げない（決める役が答えられなかった回など）
  assert.equal(gatedLevel({ level: 1, why: 'w', gate: { ...no, harms: ['secret-out'] } }).level, 1); // 上げはしない
  assert.equal(gatedLevel({ level: 3, why: 'w', gate: { ...no, harms: ['other'] } }).level, 3); // 当てはまるか分からない害
  // 担当の誰かが 3 を提案した・見られなかった担当がいたら、食い違いなので下げない
  const ok = { output: { riskOpinion: { level: 1 } } };
  assert.equal(gatedLevel({ level: 3, why: 'w', gate: no }, [ok, { output: { riskOpinion: { level: 3 } } }]).level, 3);
  assert.equal(gatedLevel({ level: 3, why: 'w', gate: no }, [ok, { error: 'x' }]).level, 3);
  assert.equal(gatedLevel({ level: 3, why: 'w', gate: no }, [ok]).gated, true);
  // 1 にしても、前回の必ず直すものは残りマージは止まる。直さないを受け入れたら 3 に戻る
  const d = carryOver(['読み残しを失敗にする'], gatedLevel({ level: 3, why: 'w', gate: no, previous: [], mustFix: [] }));
  assert.equal(d.level, 1);
  assert.equal(mergeable({ level: d.level, mustFix: d.mustFix, errors: 0, approved: false }).ok, false);
  assert.equal(carryOver(['x'], gatedLevel({ level: 3, why: 'w', gate: no, previous: [{ item: 'x', status: 'declined', why: 'w' }], mustFix: [] })).level, 3);
});

test('足した項目の中の不具合として 1 にした回は、2 回目以降の新しい必ず直すものも後回しにせず止める', () => {
  const no = { changesExisting: false, changedWhat: '', harms: [], why: 'w' };
  const found = [{ item: '画像の中を読まずに合格する', critical: false, why: 'w' }];
  const run = (decided) => {
    const d = gatedLevel(decided, [{ output: { riskOpinion: { level: 1 } } }]);
    const admitted = admitNew(d.mustFix, { later: true && !newItemOnly(d) });
    const c = carryOver([], { ...d, mustFix: admitted.mustFix, previous: [] });
    return mergeable({ level: c.level, mustFix: c.mustFix, errors: 0, approved: false }).ok;
  };
  assert.equal(run({ level: 3, why: 'w', gate: no, mustFix: found }), false); // スクリプトが 3 を 1 にした回
  assert.equal(run({ level: 1, why: 'w', gate: no, mustFix: found }), false); // 決める役が初めから 1 と答えた回
  // 今ある動きが変わる 1 は、今までどおり後回しにできる（回すたびに細部が出て終わらないのを防ぐ）
  assert.equal(run({ level: 1, why: 'w', gate: { ...no, changesExisting: true }, mustFix: found }), true);
  assert.equal(newItemOnly({ level: 0, gate: no }), false);
});

test('必須のチェック（result）の成功を待つ。無い・途中・失敗ならマージしない', () => {
  assert.equal(blockingChecks([{ __typename: 'CheckRun', name: 'result', status: 'COMPLETED', conclusion: 'FAILURE' }]).length, 1);
  assert.equal(blockingChecks([{ __typename: 'CheckRun', name: 'result', status: 'IN_PROGRESS', conclusion: null }]).length, 1);
  assert.equal(blockingChecks([{ __typename: 'CheckRun', name: 'result', status: 'COMPLETED', conclusion: 'SUCCESS' }]).length, 0);
  assert.equal(blockingChecks([{ __typename: 'CheckRun', name: 'test (ubuntu-latest)', status: 'COMPLETED', conclusion: 'FAILURE' }]).length, 1);
  assert.equal(blockingChecks([{ __typename: 'StatusContext', context: 'result', state: 'FAILURE' }]).length, 1);
  assert.equal(blockingChecks([]).length, 1);
  assert.equal(blockingChecks(null).length, 1);
  assert.equal(blockingChecks([{ name: 'result', conclusion: 'SKIPPED' }]).length, 1);
  assert.equal(blockingChecks([{ name: 'result', conclusion: 'SUCCESS' }, { name: 'other', conclusion: 'FAILURE' }]).length, 0);
});

test('担当は、触れるユースケース（1 以上）と全部にかかる security だけを呼ぶ（#747）', () => {
  const reviewers = ['agents', 'billing', 'security', 'ux', 'sharing'].map((id) => ({ id, text: '' }));
  const assessment = { level: 1, useCases: [{ useCase: 'ux', level: 1 }, { useCase: 'sharing', level: 0 }] };
  const { picked, skipped } = pickReviewers(reviewers, assessment);
  assert.deepEqual(picked.map((r) => r.id), ['security', 'ux']);
  assert.deepEqual(skipped, ['agents', 'billing', 'sharing']);
  assert.ok(ALWAYS.every((id) => picked.some((r) => r.id === id)));
  // 前回の必ず直すものが残っている間は、前回見た担当も呼ぶ
  assert.deepEqual(pickReviewers(reviewers, assessment, { carry: ['billing'] }).picked.map((r) => r.id), ['billing', 'security', 'ux']);
  // 選び損ねて見落とさない方を取る: 外の人・試しの絞り込み・一つも挙げない・知らない名前は全員
  for (const [a, o] of [
    [assessment, { external: true }],
    [assessment, { only: true }],
    [{ level: 3, useCases: [] }, {}],
    [{ level: 1, useCases: [{ useCase: 'UX の画面', level: 1 }] }, {}],
    [assessment, { truncated: true }],
    [assessment, { sensitive: true }],
    [assessment, { carry: null }],
  ]) {
    const r = pickReviewers(reviewers, a, o);
    assert.equal(r.picked.length, reviewers.length);
    assert.deepEqual(r.skipped, []);
  }
});

test('リスクを付ける役のユースケースの名前は担当の名前に縛る（元の形は書き換えない）', () => {
  const s = assessSchema(['ux', 'security']);
  assert.deepEqual(s.properties.useCases.items.properties.useCase.enum, ['ux', 'security']);
  assert.equal(ASSESS_SCHEMA.properties.useCases.items.properties.useCase.enum, undefined);
});

test('呼ばなかった担当はコメントに出す（見られなかったのとは分ける）', () => {
  const a = { level: 1, why: 'w', useCases: [{ useCase: 'ux', level: 1, brief: 'b', why: 'w' }] };
  const results = [{ reviewer: 'ux', engine: 'codex', output: { effect: 'neutral', brief: 'b', summary: 's', changesUseCase: false, reasons: [], unstatedChanges: [], findings: [], riskOpinion: { level: 1, why: 'w' } } }];
  const text = report({ level: 1, external: false, assessment: a, decided: { ...a, answers: [], mustFix: [] }, results, author: 'claude', engines: ['codex'], skipped: ['billing', 'agents'] });
  assert.match(text, /呼ばなかった担当（触れないユースケース）: billing・agents/);
  assert.doesNotMatch(text, /見られなかった/);
});

test('この PR で変わることに、確かめ方の印を付ける（画面に出ない／テストで確かめる＋根拠のテスト）', () => {
  const decided = {
    level: 1, why: '直した', mustFix: [], answers: [], previous: [],
    userFacingChanges: ['画面で使う', 'CLI が変わる', '途中の画面を取り違えない'],
    offScreenChanges: ['CLI が変わる'],
    testedChanges: [{ change: '途中の画面を取り違えない', tests: ['packages/runner/test/task.test.mjs'], why: 'AI の接続が要る' }],
  };
  const text = report({ level: 1, external: false, assessment: { level: 1, why: '', useCases: [] }, decided, results: [], author: 'claude', engines: ['codex'] });
  assert.match(text, /- 画面で使う\n/);
  assert.match(text, /- CLI が変わる（画面に出ない）/);
  assert.match(text, /- 途中の画面を取り違えない（テストで確かめる: `packages\/runner\/test\/task\.test\.mjs`。画面で起こせない理由: AI の接続が要る）/);
});
