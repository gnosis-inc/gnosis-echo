import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, ProjectConfig, writeScreen, writeTestGraph } from '@gnosis-echo/core';
import { decideRelated, readRelatedCheckItems, relatedRows, screensFromImpact, screensFromRun } from './related.ts';
import type { ReviewPr, ReviewRun } from './types.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const pr = (): ReviewPr => ({ url: 'https://github.com/example/app/pull/12', repo: 'example/app', number: 12, title: 'Bulk notify', head: B, base: C, ancestor: A, files: [
  { path: 'src/admin/members/BulkEdit.tsx', status: 'modified' }, { path: 'src/api/settings/notify.ts', status: 'modified' }, { path: 'src/api/settings/notify.test.ts', status: 'modified' }, { path: 'src/jobs/notify-mailer.ts', status: 'modified' }, { path: 'docs/notify.md', status: 'modified' },
] });
function project(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-related-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: 'Example', baseUrl: 'https://app.test' }));
  writeScreen(p, { id: 'members', title: 'メンバー管理', path: '/admin/members', hands: [] });
  writeScreen(p, { id: 'bulk-edit', title: '一括編集', path: '/admin/members/bulk', hands: [] });
  writeScreen(p, { id: 'dashboard', title: 'ダッシュボード', path: '/dashboard', hands: [] });
  // 行 = テスト。t0016 は自動化済み（節がある。通る画面は人が書いた screens）、t0032・t0083 も節のあるテスト
  writeTestGraph(p, { id: 't0016', title: '複数メンバーで一斉にロールを編集できる', purpose: 'x', features: ['管理者画面'], number: 16, screens: ['members'], nodes: [{ id: 'n1', after: [], steps: [{ action: 'goto', path: '/admin/members', describe: 'open' }] }] });
  writeTestGraph(p, { id: 't0032', title: 'ダッシュボードを作成・閲覧できる', purpose: 'x', features: ['メイン'], number: 32, nodes: [{ id: 'n1', after: [], steps: [{ action: 'goto', path: '/', describe: 'open' }] }], screens: ['dashboard'] });
  writeTestGraph(p, { id: 't0083', title: '監視の通知が届く', purpose: 'x', features: ['監視'], number: 83, nodes: [{ id: 'n1', after: [], steps: [{ action: 'goto', path: '/', describe: 'open' }] }] });
  fs.writeFileSync(path.join(root, 'tests', 'broken.yaml'), 'content: [');
  return root;
}
const run = (overrides: Partial<ReviewRun> = {}): ReviewRun => ({
  id: '11111111-1111-4111-8111-111111111111', at: '2026-11-08T02:00:00.000Z', pr: pr(), settings: { after: 'https://app.test', afterSha: '', role: '', data: '', screens: [] },
  targets: [
    { id: 't1', name: 'メンバー管理', path: '/admin/members', sources: ['src/admin/members/BulkEdit.tsx'], steps: '', expected: '一括編集の列が出る', screenId: 'members', reasons: ['src/admin/members/BulkEdit.tsx'], evidence: [], results: [{ at: '2026-11-08T02:01:00.000Z', state: 'expected', actual: '', evidence: [], method: 'ai', observed: 'expected', versionSource: 'user' }] },
    { id: 't2', name: 'ダッシュボード', path: '/dashboard', sources: ['src/api/settings/notify.ts'], steps: '', expected: '', screenId: 'dashboard', reasons: ['src/api/settings/notify.ts'], evidence: [], results: [{ at: '2026-11-08T02:02:00.000Z', state: 'blocked', actual: '', evidence: [], method: 'ai', observed: 'blocked', versionSource: 'user' }] },
    { id: 't3', name: '新しい画面', path: '/new', sources: [], steps: '', expected: '', reasons: [], evidence: [], results: [] },
  ],
  unmapped: ['src/jobs/notify-mailer.ts'],
  automation: { status: 'done', message: '', model: 'test-model', account: 'default', skipped: [], tests: [{ id: 't0016', title: '一括ロール編集', reason: '', state: 'failed', runId: 'run-1', detail: '保存ボタンが見つからない', attempts: [{ at: '2026-11-08T02:03:00.000Z', state: 'failed' }] }], log: [] },
  ...overrides,
});

test('tests/ の行を読む: 壊れたファイルは飛ばす', (t) => {
  const items = readRelatedCheckItems(new Project(project(t)));
  assert.deepEqual(items.map((i) => [i.id, i.number, i.screens]), [['t0016', '16', ['members']], ['t0032', '32', ['dashboard']], ['t0083', '83', []]]);
});

test('影響する画面から関係する行: 部品は確か、API は推定、未特定は裏の仕事だけ、項目が無い変わった画面は聞く', (t) => {
  const root = project(t);
  const related = relatedRows(root, { pr: pr(), screens: screensFromImpact([
    { id: 'members', name: 'メンバー管理', path: '/admin/members', reason: '一括編集の列', file: 'src/admin/members/BulkEdit.tsx', quote: '+x' },
    { id: 'dashboard', name: 'ダッシュボード', path: '/dashboard', reason: '同じ設定 API', file: 'src/api/settings/notify.ts', quote: '+y' },
    { id: 'bulk-edit', name: '一括編集', path: '/admin/members/bulk', reason: '通知の列が増える', file: 'src/admin/members/BulkEdit.tsx', quote: '+x' },
    { id: 'visited:3', name: 'よその頁', path: '/x', reason: '', file: 'src/admin/members/BulkEdit.tsx', quote: '+x' },
  ]) });
  assert.equal(related.items, 3);
  assert.deepEqual(related.rows.map((r) => [r.item.id, r.estimated]), [['t0016', false], ['t0032', true]]);
  assert.deepEqual(related.rows[0].evidence, [{ kind: 'route', detail: 'メンバー管理' }, { kind: 'part', detail: 'BulkEdit' }]);
  assert.deepEqual(related.unmapped, ['src/jobs/notify-mailer.ts']);
  assert.deepEqual(related.orphans.map((o) => [o.id, o.suggestion]), [['bulk-edit', '通知の列が増える']], '遷移図に無い visited: の頁は聞かない');
  assert.deepEqual(related.candidates.map((c) => c.number), ['16', '32', '83']);
});

test('AI 確認の確認対象からも関係する行を出す。判定の案は付けない', (t) => {
  const root = project(t), r = run();
  const fromRun = relatedRows(root, { pr: pr(), screens: screensFromRun(r), run: r });
  assert.deepEqual(fromRun.rows.map((x) => x.item.id), ['t0016', 't0032']);
  assert.ok(fromRun.rows.every((x) => !('proposal' in x)));
  assert.deepEqual(fromRun.unmapped, ['src/jobs/notify-mailer.ts']);
});

test('人の決定: 推定の行を足す・外す、未特定を行に結ぶ、行が無い画面は今回は見ない', async (t) => {
  const root = project(t);
  const source = { pr: pr(), screens: screensFromImpact([
    { id: 'members', name: 'メンバー管理', path: '/', reason: '一括編集の列', file: 'src/admin/members/BulkEdit.tsx', quote: '+x' },
    { id: 'dashboard', name: 'ダッシュボード', path: '/', reason: '同じ設定 API', file: 'src/api/settings/notify.ts', quote: '+y' },
    { id: 'bulk-edit', name: '一括編集', path: '/', reason: '通知の列が増える', file: 'src/admin/members/BulkEdit.tsx', quote: '+x' },
  ]) };
  let related = decideRelated(root, source, { kind: 'row', item: 't0032', decision: 'added' });
  assert.deepEqual(related.rows.find((r) => r.item.id === 't0032')!.decision, 'added');
  assert.equal(related.rows.find((r) => r.item.id === 't0032')!.estimated, false);
  related = decideRelated(root, source, { kind: 'row', item: 't0016', decision: 'removed' });
  assert.deepEqual(related.rows.map((r) => r.item.id), ['t0032']);
  assert.deepEqual(related.dismissed.rows.map((r) => [r.item.id, r.decision]), [['t0016', 'removed']], '外した行は畳んで残る');
  assert.deepEqual(decideRelated(root, source, { kind: 'row', item: 't0016', decision: null }).rows.map((r) => r.item.id), ['t0016', 't0032'], '元に戻せる');
  decideRelated(root, source, { kind: 'row', item: 't0016', decision: 'removed' });
  related = decideRelated(root, source, { kind: 'unmapped', file: 'src/jobs/notify-mailer.ts', item: 't0083' });
  assert.deepEqual(related.unmapped, []);
  assert.deepEqual(related.rows.find((r) => r.item.id === 't0083')!.evidence, [{ kind: 'part', detail: 'notify-mailer' }]);
  // 名前付きパイプが tests/ にあっても待たずに飛ばす
  const { execFileSync } = await import('node:child_process');
  execFileSync('mkfifo', [path.join(root, 'tests', 'trap.yaml')]);
  assert.ok(relatedRows(root, source).rows.length > 0);
  // 未特定から結んだ行も「外す」で外せ、外した一覧から戻せる
  related = decideRelated(root, source, { kind: 'row', item: 't0083', decision: 'removed' });
  assert.ok(!related.rows.some((r) => r.item.id === 't0083'));
  assert.deepEqual(related.dismissed.rows.map((r) => r.item.id), ['t0016', 't0083']);
  assert.ok(decideRelated(root, source, { kind: 'row', item: 't0083', decision: null }).rows.some((r) => r.item.id === 't0083'));
  assert.throws(() => decideRelated(root, source, { kind: 'unmapped', file: 'not/in/pr.ts', item: 't0083' }));
  // 決定の値域と保存データの形は確かめる（壊れた JSON・知らない値は断る、前に保存した判定の案は読まない）
  assert.throws(() => decideRelated(root, source, { kind: 'row', item: 't0083', decision: 'anything' as never }), /正しくありません/);
  const changes = path.join(root, '_local', 'changes');
  const changeFiles = fs.readdirSync(changes).filter((n) => n.endsWith('.json'));
  const keepChange = fs.readFileSync(path.join(changes, changeFiles[0]), 'utf8');
  fs.writeFileSync(path.join(changes, changeFiles[0]), JSON.stringify({ ...JSON.parse(keepChange), proposals: { t0083: { verdict: 'zzz' }, 'bad id!': { verdict: 'done' } } }));
  assert.ok(relatedRows(root, source).rows.every((r) => !('proposal' in r)));
  fs.writeFileSync(path.join(changes, changeFiles[0]), '{ broken');
  assert.throws(() => relatedRows(root, source), /正しくありません/);
  fs.writeFileSync(path.join(changes, changeFiles[0]), keepChange);
  // 「今回は見ない」は項目を作らず、問いだけ消える
  const skipped = decideRelated(project(t), source, { kind: 'orphan', screen: 'bulk-edit', decision: 'skip' });
  assert.deepEqual(skipped.orphans, []);
  assert.deepEqual(skipped.dismissed.orphans.map((o) => o.id), ['bulk-edit']);
});

test('通る画面は人が確定した screens に加えて、節のあるテストの route（遷移図の手）からも付く', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-related-route-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: 'Example', baseUrl: 'https://app.test' }));
  writeScreen(p, { id: 'top', title: 'トップ', path: '/', start: true, hands: [{ id: 'h-members', kind: 'move', title: 'メンバーへ', to: 'members', steps: [{ action: 'click', role: 'link', name: 'メンバー', describe: 'メンバーへ' }] }] });
  writeScreen(p, { id: 'members', title: 'メンバー管理', path: '/admin/members', hands: [] });
  // screens を書いていない自動テスト。遷移図の手を通るので members が通る画面になる
  writeTestGraph(p, { id: 't0005', title: 'メンバー管理を開ける', purpose: 'x', features: ['管理者画面'], number: 5, nodes: [{ id: 'a', after: [], use: 'h-members' }] });
  const related = relatedRows(root, { pr: pr(), screens: screensFromImpact([{ id: 'members', name: 'メンバー管理', path: '/admin/members', reason: '一括編集の列', file: 'src/admin/members/BulkEdit.tsx', quote: '+x' }]) });
  assert.deepEqual(related.rows.map((r) => [r.item.id, r.estimated]), [['t0005', false]]);
  assert.ok(related.rows[0].evidence.some((e) => e.kind === 'route'));
});
