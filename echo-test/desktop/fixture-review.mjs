// echo-test/desktop の使い捨てのテスト先に、最初のコミットのコードレビューの結果（例）を置く（fixture.mjs が別のプロセスで呼ぶ）。
// 変更を開いた画面の「影響」「セキュリティ」を確かめる（tests/change-impact.yaml）。レビューと同じ recordOf / saveResult で、
// git の共有フォルダ（.git/gnosis-echo/code-reviews/）に残す。中身は試験の例で、AI は呼ばない。
// あわせて、変わった画面 1 つ（前と後の写真つき）の AI の確認と、その変更の行を _local/ に置く（tests/change-compare.yaml の、写真を大きく見る）
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordOf, saveResult } from '../../packages/code-review/src/results.mjs';

function saveSampleReview(dir, head) {
  const output = (effect, brief, why, summary, reasons, findings = []) => ({ effect, brief, summary, reasons, findings, unstatedChanges: [], riskOpinion: { level: 2, why } });
  saveResult(dir, recordOf({
    url: `echo-change:${head}`, head, level: 2,
    decided: { why: '試験の例', userFacingChanges: ['メモに最初の行が入る'] },
    assessment: { useCases: [{ useCase: 'test-runs', level: 2, brief: '試験の例: 結果の見え方が変わる', why: '試験の例: 落ちたテストの理由の出し方が変わる' }, { useCase: 'sharing', level: 0, brief: '', why: '' }] },
    results: [
      { reviewer: 'ux', engine: 'claude', output: output('advances', '試験の例: メモが読みやすくなる', '試験の例: 見出しの下に行がそろう', '試験の例: メモを開いた人が迷わなくなる', ['試験の例: 見出しの下に行がそろうという理由で、メモを開いた人が迷わなくなるという影響が出る']) },
      { reviewer: 'security', engine: 'claude', output: output('regresses', '試験の例: メモに秘密らしい文字が入りうる', '試験の例: メモがそのままチームに共有される', '', ['試験の例: メモがそのままチームに共有されるという理由で、鍵らしい文字が共有した相手に見えるという影響が出る'], [{ severity: 'high', file: 'notes.md', line: 3, summary: '試験の例: 鍵らしい文字を書いている', why: '試験の例: メモに鍵らしい文字を書いたという理由で、共有した相手に鍵が見えるという影響が出る' }]) },
    ],
    called: ['ux', 'security'],
  }));
}

/**
 * 変わった画面「設定」の AI の確認（保存ボタンの位置が変わった）。新しい画面は fixture-shots/ の写真（fixture-site.mjs の本物のページを撮ったもの）。
 * 置き場は apps/desktop の review/store.ts・changes.ts と同じ（git の本体の作業ツリーの _local/reviews・_local/changes）
 */
function saveSampleRun(dir, head) {
  const shot = (side) => `data:image/jpeg;base64,${readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixture-shots', `${side}.jpg`)).toString('base64')}`;
  const at = new Date().toISOString(), url = `echo-change:${head}`, base = 'http://127.0.0.1:4390';
  const conditions = JSON.stringify({ role: 'default', data: '' });
  // 後の写真はこの変更の版で撮ったもの（sha と versionSource: user）。人が「想定どおり / 問題あり」を残せる
  const after = { id: randomUUID(), side: 'after', at, url: `${base}/settings`, sha: head, versionSource: 'user', image: shot('after'), width: 480, height: 240, conditions, history: [] };
  const screen = { id: 'settings', name: '設定', path: '/settings', sources: ['notes.md'], expected: '試験の例: 保存ボタンが右へ移る', steps: '試験の例: 設定を開く' };
  // 画面で観測したが版を確認できなかったものと、未着手のものを成功から区別する。
  const pending = { ...screen, id: 'profile', name: 'プロフィール', path: '/profile', expected: '名前が出る', steps: 'プロフィールを開く' };
  const uncertain = { ...screen, id: 'menu', name: 'メニュー', path: '/menu', expected: '設定へのリンクが出る', steps: 'メニューを開く' };
  const run = {
    id: randomUUID(), at,
    pr: { url, repo: '', number: 0, title: '最初', head, base: head, ancestor: head, change: { branch: 'main', ref: '#12' }, files: [{ path: 'notes.md', status: 'added' }] },
    settings: { after: base, afterSha: head, role: 'default', data: '', screens: [screen, uncertain, pending] },
    targets: [{ ...screen, reasons: ['notes.md'], evidence: [after], results: [{ at, state: 'different', observed: 'different', actual: '試験の例: 保存ボタンの位置が変わった', evidence: [after.id], method: 'ai', versionSource: 'user' }] },
      { ...uncertain, reasons: ['notes.md'], evidence: [], results: [{ at, state: 'judgement', observed: 'expected', actual: '設定へのリンクが出た', evidence: [], method: 'ai', versionSource: 'unknown' }] },
      { ...pending, reasons: ['notes.md'], evidence: [], results: [] }],
    unmapped: [],
    automation: { status: 'done', message: 'AI の確認が終わりました', model: '試験の例', account: 'default', skipped: [], tests: [
      { id: 'sample-save', title: 'メモの保存', reason: 'メモの変更', state: 'passed' },
      { id: 'sample-list', title: 'メモの一覧', reason: 'メモの変更', state: 'failed' },
    ], log: [] },
  };
  const change = { id: randomUUID(), at, url, head, label: '#12', title: '最初', branch: 'main', root: path.resolve(dir), baseUrl: base, trigger: 'ui', run: run.id };
  for (const [sub, value] of [['reviews', run], ['changes', change]]) {
    mkdirSync(path.join(dir, '_local', sub), { recursive: true });
    writeFileSync(path.join(dir, '_local', sub, `${value.id}.json`), JSON.stringify(value));
  }
  return run;
}

/**
 * コードレビューの記録が無い変更（土台のコミット）の行と、アプリの AI の見立て（apps/desktop の review/assess.ts が _local/changes/<id>.assess.json に残す形）。
 * 記録が無くても「影響」「セキュリティ」が出ることを確かめる（tests/change-assessed.yaml）。中身は試験の例で、AI は呼ばない
 */
function saveSampleAssessment(dir, head, run) {
  const at = new Date().toISOString(), change = { id: randomUUID(), at, url: `echo-change:${head}`, head, label: head.slice(0, 7), title: '土台', branch: 'main', root: path.resolve(dir), baseUrl: 'http://127.0.0.1:4390', trigger: 'ui' };
  const assessment = {
    risk: 2,
    userFacingChanges: ['試験の例: 見立ての例の変化'],
    findings: [{ reviewer: 'security', severity: 'medium', file: 'project.yaml', line: 2, summary: '試験の例: 見立ての指摘', why: '試験の例: 見立ての指摘の理由' }],
    useCases: [{ useCase: '試験の例: メモを書く', level: 2, brief: '試験の例: 見立ての影響' }, { useCase: 'security', level: 2, brief: '試験の例: 見立てのセキュリティ' }],
    opinions: [
      { reviewer: '試験の例: メモを書く', effect: 'regresses', brief: '試験の例: 見立ての影響', reasons: ['試験の例: 見立ての理由'] },
      { reviewer: 'security', effect: 'neutral', brief: '試験の例: 見立てのセキュリティ', reasons: [] },
    ],
    reviewers: { called: ['試験の例: メモを書く', 'security'], skipped: [], failed: [] },
  };
  mkdirSync(path.join(dir, '_local', 'changes'), { recursive: true });
  writeFileSync(path.join(dir, '_local', 'changes', `${change.id}.json`), JSON.stringify(change));
  writeFileSync(path.join(dir, '_local', 'changes', `${change.id}.assess.json`), JSON.stringify({ head, lang: 'ja', assessment }));
  // ローカルの origin だけでも「変更」の2ページ目を開けるよう、土台より古い履歴を用意する。
  for (let n = 1; n <= 100; n++) {
    // 98 番目だけは本物のコミット（ブランチには載せない）。AI の確認を始められ、ほかのテストが見る「最初」の確認を替えない（tests/change-two-tabs.yaml）
    const sha = n === 98 ? commitOutside(dir, run.pr.head, head) : createHash('sha1').update(`fixture-change-${n}`).digest('hex');
    const row = {
      ...change, id: randomUUID(), url: `echo-change:${sha}`, head: sha, label: sha.slice(0, 7),
      title: `過去の変更 ${n}`, at: new Date(Date.parse(at) - n * 86_400_000).toISOString(),
    };
    // 2 番目に古い行（一覧の 2 ページ目）には、スマホで判断を付けた後の確認を付ける（tests/change-phone-verdict.yaml。#1440）
    if (n === 99) row.run = saveJudgedRun(dir, row);
    // 一番古い 1 件（一覧の 2 ページ目）は別の PR の確認も持つ。2 つの PR のタブを並べて、左の欄でまとまることを確かめる（tests/change-tabs-group.yaml）
    if (n === 100) {
      const other = { ...run, id: randomUUID(), at: row.at, pr: { ...run.pr, url: row.url, title: row.title, head: sha, change: { branch: 'main', ref: '#11' } } };
      Object.assign(row, { label: '#11', run: other.id });
      writeFileSync(path.join(dir, '_local', 'reviews', `${other.id}.json`), JSON.stringify(other));
    }
    writeFileSync(path.join(dir, '_local', 'changes', `${row.id}.json`), JSON.stringify(row));
  }
}

/** tree の中身を parent の次に置いた、どのブランチにも無いコミット */
function commitOutside(dir, tree, parent) {
  return execFileSync('git', ['-c', 'user.name=echo-test', '-c', 'user.email=echo-test@example.invalid', '-c', 'commit.gpgsign=false', 'commit-tree', `${tree}^{tree}`, '-p', parent, '-m', '過去の変更 98'], { cwd: dir, encoding: 'utf8' }).trim();
}

/** 新しい版に置き換わった変更 2 件（確かめずに替わったものと、結果があるもの）。一覧の「前の版」から開けることを確かめる（tests/change-old.yaml） */
function saveSampleOld(dir, head, run) {
  for (const [n, title] of [[1, '確かめる前に替わった版'], [2, '確かめた後に替わった版']]) {
    const sha = createHash('sha1').update(`fixture-old-${n}`).digest('hex');
    const at = new Date(Date.now() - n * 3_600_000).toISOString();
    const row = { id: randomUUID(), at, url: `echo-change:${sha}`, head: sha, label: sha.slice(0, 7), title, branch: 'main', root: path.resolve(dir), baseUrl: 'http://127.0.0.1:4390', trigger: 'watch', superseded: { head, at } };
    if (n === 2) {
      row.run = randomUUID();
      // 溜まった取り込みをまとめて 1 回で確かめた例
      row.batch = ['#21', '#22', '#23'];
      writeFileSync(path.join(dir, '_local', 'reviews', `${row.run}.json`), JSON.stringify({ ...run, id: row.run, at, pr: { ...run.pr, url: row.url, title, head: sha, change: { branch: 'main' } } }));
    }
    writeFileSync(path.join(dir, '_local', 'changes', `${row.id}.json`), JSON.stringify(row));
  }
}

/** AI が見た後に、人がスマホで写真を見て「異なる」とした確認。撮った版は分からないので judgement のまま observed に残る（review/store.ts の recordSeenVerdict） */
function saveJudgedRun(dir, change) {
  const { at, head } = change;
  const screen = { id: 'notice', name: 'お知らせ', path: '/notice', sources: ['notes.md'], expected: '試験の例: 新しい順に並ぶ', steps: '試験の例: お知らせを開く' };
  const result = (method, actual) => ({ at, state: 'judgement', observed: 'different', actual, evidence: [], method, versionSource: 'unknown' });
  const run = {
    id: randomUUID(), at,
    pr: { url: change.url, repo: '', number: 0, title: change.title, head, base: head, ancestor: head, change: { branch: 'main' }, files: [{ path: 'notes.md', status: 'modified' }] },
    settings: { after: change.baseUrl, afterSha: '', role: 'default', data: '', screens: [screen] },
    targets: [{ ...screen, reasons: ['notes.md'], evidence: [], results: [result('ai', '試験の例: 古い順に並んでいた'), result('manual', '試験の例: スマホで見て、並びが逆だった')] }],
    unmapped: [],
    automation: { status: 'done', message: 'AI の確認が終わりました', model: '試験の例', account: 'default', skipped: [], tests: [], log: [] },
  };
  mkdirSync(path.join(dir, '_local', 'reviews'), { recursive: true });
  writeFileSync(path.join(dir, '_local', 'reviews', `${run.id}.json`), JSON.stringify(run));
  return run.id;
}

saveSampleReview(process.argv[2], process.argv[3]);
const run = saveSampleRun(process.argv[2], process.argv[3]);
saveSampleOld(process.argv[2], process.argv[3], run);
if (process.argv[4]) saveSampleAssessment(process.argv[2], process.argv[4], run);
