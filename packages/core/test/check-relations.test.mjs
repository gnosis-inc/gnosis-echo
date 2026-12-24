// 変更（PR）→ 関係するテスト。根拠（通る画面・部品・API・推定）、未特定のファイル、項目が無い変わった画面、人の決定
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRelationDecisions, classifyChangedFile, relateChecks } from '../dist/index.js';

const items = [
  { id: 'c16', number: '16', content: '複数メンバーで一斉にロール・権限を編集できる', screens: ['members', 'bulk-edit'] },
  { id: 'c14', number: '14', content: '複数招待できる', screens: ['members'] },
  { id: 'c32', number: '32', content: 'ダッシュボードを作成・閲覧できる', screens: ['dashboard'] },
  { id: 'c4', number: '4', content: 'メールが届く', screens: ['login'] },
  { id: 'c83', number: '83', content: '監視の通知' },
];
const screens = [
  { id: 'members', name: 'メンバー管理', file: 'src/admin/members/BulkEdit.tsx', reason: '一括編集の列' },
  { id: 'bulk-edit', name: '一括編集', file: 'src/admin/members/NotifyField.tsx', reason: '通知の列が増える' },
  { id: 'dashboard', name: 'ダッシュボード', file: 'src/api/settings/notify.ts', reason: '同じ設定 API を使う' },
  { id: 'profile', name: 'プロフィール', file: 'src/pages/Profile.tsx', reason: '通知の表示が変わる' },
];
const files = ['src/admin/members/BulkEdit.tsx', 'src/admin/members/NotifyField.tsx', 'src/api/settings/notify.ts', 'src/api/settings/notify.test.ts', 'src/jobs/notify-mailer.ts', 'docs/notify.md', 'src/pages/Profile.tsx'];

test('ファイルの種類: 部品・API・テスト・その他', () => {
  assert.equal(classifyChangedFile('src/admin/members/BulkEdit.tsx'), 'part');
  assert.equal(classifyChangedFile('app/views/users/show.html.erb'), 'part');
  assert.equal(classifyChangedFile('src/api/settings/notify.ts'), 'api');
  assert.equal(classifyChangedFile('internal/handler/user.go'), 'api');
  assert.equal(classifyChangedFile('src/api/settings/notify.test.ts'), 'test');
  assert.equal(classifyChangedFile('spec/models/user_spec.rb'), 'test');
  assert.equal(classifyChangedFile('src/jobs/notify-mailer.ts'), 'api');
  assert.equal(classifyChangedFile('README.md'), 'other');
  // 部品のフォルダはフォルダ名で閉じる（screenshot・uix のような前方一致は部品ではない）
  assert.equal(classifyChangedFile('scripts/screenshot.ts'), 'other');
  assert.equal(classifyChangedFile('src/uix/x.ts'), 'other');
  assert.equal(classifyChangedFile('src/ui/x.ts'), 'part');
});

test('変わった画面を通る行が並び、根拠が付く。部品は確か、API は推定。確かな行が先、番号順', () => {
  const r = relateChecks(items, screens, files);
  assert.deepEqual(r.rows.map((x) => x.item.number), ['14', '16', '32']);
  const c16 = r.rows.find((x) => x.item.id === 'c16');
  assert.deepEqual(c16.screens, ['members', 'bulk-edit']);
  assert.equal(c16.estimated, false);
  assert.deepEqual(c16.evidence, [
    { kind: 'route', detail: 'メンバー管理' }, { kind: 'part', detail: 'BulkEdit' },
    { kind: 'route', detail: '一括編集' }, { kind: 'part', detail: 'NotifyField' },
  ]);
  const c32 = r.rows.find((x) => x.item.id === 'c32');
  assert.equal(c32.estimated, true);
  assert.deepEqual(c32.evidence, [{ kind: 'route', detail: 'ダッシュボード' }, { kind: 'api', detail: 'notify' }, { kind: 'estimate', detail: 'src/api/settings/notify.ts' }]);
});

test('項目が無い変わった画面は orphans（推定だけの画面は聞かない）。未特定はテスト・文書を除いた、画面に結ばれなかったコード', () => {
  const r = relateChecks(items, screens, files);
  assert.deepEqual(r.orphans.map((o) => [o.id, o.suggestion]), [['profile', '通知の表示が変わる']]);
  assert.deepEqual(r.unmapped, ['src/jobs/notify-mailer.ts']);
  // 推定だけで結ばれた画面に項目が無くても、行を足すかは聞かない。代わりにそのファイルは未特定に残る（確認候補から消えない）
  const est = relateChecks([], [{ id: 'x', name: 'X', file: 'src/api/x.ts' }], ['src/api/x.ts']);
  assert.deepEqual(est.orphans, []);
  assert.deepEqual(est.unmapped, ['src/api/x.ts']);
});

test('人の決定: 推定の行を足す・外す、未特定のファイルを行に結ぶ・関係ないとする、画面の問いに答える', () => {
  const base = relateChecks(items, screens, files);
  const r = applyRelationDecisions(base, items, {
    rows: { c32: 'added', c14: 'removed' },
    unmapped: { 'src/jobs/notify-mailer.ts': 'c83' },
    orphans: { profile: 'skip' },
  });
  assert.deepEqual(r.rows.map((x) => [x.item.number, x.estimated]), [['16', false], ['32', false], ['83', false]]);
  assert.ok(!r.rows.find((x) => x.item.id === 'c32').evidence.some((e) => e.kind === 'estimate'));
  assert.deepEqual(r.rows.find((x) => x.item.id === 'c83').evidence, [{ kind: 'part', detail: 'notify-mailer' }]);
  assert.deepEqual(r.unmapped, []);
  assert.deepEqual(r.orphans, []);
  // 未特定から結んだ行も「外す」で外せる（結び付けは残るので、戻せば行に戻る）
  const unlinked = applyRelationDecisions(base, items, { unmapped: { 'src/jobs/notify-mailer.ts': 'c83' }, rows: { c83: 'removed' } });
  assert.ok(!unlinked.rows.some((x) => x.item.id === 'c83'));
  assert.deepEqual(unlinked.unmapped, []);
  // 「関係ない」は結ばずに未特定から消える
  const none = applyRelationDecisions(base, items, { unmapped: { 'src/jobs/notify-mailer.ts': 'none' } });
  assert.deepEqual(none.unmapped, []);
  // 結んだ先のテストが消えていたら、未特定に戻す（決め直せる）。入力の行は書き換えない
  const gone = applyRelationDecisions(base, items, { unmapped: { 'src/jobs/notify-mailer.ts': 'gone' } });
  assert.deepEqual(gone.unmapped, ['src/jobs/notify-mailer.ts']);
  const before = JSON.stringify(base);
  applyRelationDecisions(base, items, { unmapped: { 'src/jobs/notify-mailer.ts': 'c83' }, rows: { c83: 'added' } });
  assert.equal(JSON.stringify(base), before, 'base は変わらない');
  assert.equal(none.rows.length, base.rows.length);
});

test('通る画面を外から渡せる（段 4 の route からの対応）', () => {
  const r = relateChecks([{ id: 'c1', number: '1', content: 'ログインできる', tests: ['login'] }], [{ id: 'login', name: 'ログイン', file: 'src/pages/Login.tsx' }], [], (item) => (item.tests?.includes('login') ? ['login'] : []));
  assert.deepEqual(r.rows.map((x) => x.item.id), ['c1']);
  assert.deepEqual(r.orphans, []);
});
