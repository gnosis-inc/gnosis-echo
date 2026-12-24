import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RC_MARK, SLOT_MARK, alreadyRan, devBuild, lastCompleteDev, nextVersion, pickPromotion, planActions, scheduledAt, slotOf, touchesApp } from './release-cut.mjs';

test('枠は日本時間の日付', () => {
  assert.equal(slotOf(new Date('2026-12-14T04:07:00Z')), '2026-12-14'); // 13:07 JST
  assert.equal(slotOf(new Date('2026-12-14T15:30:00Z')), '2026-12-15'); // 翌 0:30 JST
});

test('遅れて届いた schedule は、本来起きるはずだった時刻の日の枠にする', () => {
  // 12/15 13:07 JST の回が 12/16 09:14 JST に届いた（2026-12-16 に実際に起きた遅れ）
  const late = new Date('2026-12-16T00:14:30Z');
  assert.equal(scheduledAt('7 4 * * *', late).toISOString(), '2026-12-15T04:07:00.000Z');
  assert.equal(slotOf(scheduledAt('7 4 * * *', late)), '2026-12-15');
  assert.equal(slotOf(scheduledAt('7 6 * * *', new Date('2026-12-16T02:13:16Z'))), '2026-12-15');
  // 遅れずに届けば、その日の枠
  assert.equal(slotOf(scheduledAt('7 4 * * *', new Date('2026-12-16T04:09:00Z'))), '2026-12-16');
  // 毎日の形でない cron・未設定は届いた時刻
  const now = new Date('2026-12-16T00:00:00Z');
  assert.equal(scheduledAt('', now), now);
  assert.equal(scheduledAt('*/5 * * * *', now), now);
});

test('次の版は使ったタグ（rc も正式も）の一番大きいものから。ci- などは数えない', () => {
  const tags = ['v0.2.4', 'v0.2.3', 'v0.10.0', 'ci-main', 'v0.2.5-rc.1', 'mobile-v9.0.0'];
  assert.equal(nextVersion(tags), '0.10.1');
  assert.equal(nextVersion(tags, 'minor'), '0.11.0');
  assert.equal(nextVersion(tags, 'major'), '1.0.0');
  assert.equal(nextVersion([]), '0.0.1');
  assert.equal(nextVersion(tags, 'patch', '0.11.3'), '0.11.3');
  assert.throws(() => nextVersion(tags, 'patch', '0.10.0'), /以下/);
  assert.throws(() => nextVersion(tags, 'patch', '0.11'), /形/);
  assert.throws(() => nextVersion(tags, 'huge'), /bump/);
});

test('同じ枠の 2 回目は何もしない。落ちて draft のまま残った回は数えない（予備の回がやり直す）', () => {
  const releases = [{ body: `x ${SLOT_MARK('2026-12-14')}` }, { body: null }, { draft: true, body: SLOT_MARK('2026-12-15') }];
  assert.equal(alreadyRan(releases, '2026-12-14'), true);
  assert.equal(alreadyRan(releases, '2026-12-15'), false);
});

test('schedule は ECHO_AUTO_RELEASE で止まる。未設定は止める', () => {
  assert.deepEqual(planActions({ event: 'schedule', auto: 'on' }), { promote: true, cut: true });
  assert.deepEqual(planActions({ event: 'schedule', auto: 'RC' }), { promote: false, cut: true });
  assert.equal(planActions({ event: 'schedule', auto: '' }).cut, false);
  assert.equal(planActions({ event: 'schedule', auto: 'off' }).promote, false);
  // launchd が起こす daily は schedule と同じく ECHO_AUTO_RELEASE に従う
  assert.deepEqual(planActions({ event: 'workflow_dispatch', kind: 'daily', auto: 'on' }), { promote: true, cut: true });
  assert.equal(planActions({ event: 'workflow_dispatch', kind: 'daily', auto: 'off' }).cut, false);
  assert.deepEqual(planActions({ event: 'workflow_dispatch', kind: 'promote' }), { promote: true, cut: false });
  assert.deepEqual(planActions({ event: 'workflow_dispatch', kind: 'rc' }), { promote: false, cut: true });
  assert.throws(() => planActions({ event: 'workflow_dispatch', kind: 'major' }), /kind/);
});

test('正式に上げるのは一番新しい rc だけ。寝かせ終えて、配っている版より新しいこと', () => {
  const now = new Date('2026-12-15T04:10:00Z');
  const rc = (tag, at, extra = {}) => ({ tag_name: tag, draft: false, prerelease: true, published_at: at, body: `${RC_MARK}`, target_commitish: `sha-${tag}`, ...extra });
  const releases = [
    rc('v0.2.5', '2026-12-13T05:00:00Z'),
    rc('v0.2.6', '2026-12-14T05:00:00Z'),
    rc('v0.2.7', '2026-12-14T06:00:00Z', { draft: true }), // 作りかけは見ない
    { tag_name: 'ci-main', draft: false, prerelease: true, published_at: '2026-12-14T00:00:00Z', body: RC_MARK },
    { tag_name: 'v0.2.4', draft: false, prerelease: false, published_at: '2026-12-04T00:00:00Z', body: '' },
  ];
  const p = pickPromotion(releases, '0.2.4', now);
  assert.equal(p.tag, 'v0.2.6');
  assert.equal(p.sha, 'sha-v0.2.6');
  assert.equal(pickPromotion(releases, '0.2.4', now, { soakHours: 30 }).tag, null);
  assert.equal(pickPromotion(releases, '0.2.4', now, { soakHours: 30, force: true }).tag, 'v0.2.6');
  assert.equal(pickPromotion(releases, '0.2.6', now).tag, null);
  assert.equal(pickPromotion([], null, now).tag, null);
  // 本文に rc の印が無い pre-release（人が作ったもの）は上げない
  assert.equal(pickPromotion([rc('v0.2.6', '2026-12-13T00:00:00Z', { body: '' })], null, now).tag, null);
});

test('アプリの中身に触れた変更だけ数える', () => {
  assert.equal(touchesApp([{ filename: 'apps/site/src/index.md' }, { filename: 'docs/release.md' }]), false);
  assert.equal(touchesApp([{ filename: 'packages/core/src/a.ts' }]), true);
  assert.equal(touchesApp([{ filename: 'package-lock.json' }]), true);
  assert.equal(touchesApp([{ filename: 'apps/desktopx/a' }]), false);
  assert.equal(touchesApp(Array.from({ length: 300 }, () => ({ filename: 'docs/x.md' }))), true);
});

test('毎晩の開発版は次の patch の pre-release（正式より小さい）で、タグは日付とコミット', () => {
  const d = devBuild(['v0.2.4', 'v0.2.5'], 'abcdef1234567', new Date('2026-12-14T18:07:00Z'));
  assert.deepEqual(d, { version: '0.2.6-dev.20261215', tag: 'dev-20261215-abcdef1' });
});

test('開発版の比べる基準は、配布物がそろって公開まで届いた一番新しい回だけ', () => {
  const full = ['a.dmg', 'a Setup.exe', 'gnosis-echo-cli-0.2.5-dev.1-linux-x64.tar.gz'].map((name) => ({ name }));
  const releases = [
    { tag_name: 'dev-20261214-aaa', created_at: '2026-12-14T18:10:00Z', assets: full },
    { tag_name: 'dev-20261215-bbb', created_at: '2026-12-15T18:10:00Z', assets: full.slice(0, 1) }, // 途中で落ちた
    { tag_name: 'ci-main', created_at: '2026-12-16T00:00:00Z', assets: full },
    { tag_name: 'dev-20261216-ccc', created_at: '2026-12-16T18:10:00Z', assets: full, draft: true }, // そろったが公開で落ちた
  ];
  assert.equal(lastCompleteDev(releases).tag_name, 'dev-20261214-aaa');
  assert.equal(lastCompleteDev([]), undefined);
});

test('作り直したリポジトリでは、古い方で使った一番大きい版（ECHO_VERSION_FLOOR）より上から数える', async () => {
  const { usedTags, nextVersion, devBuild } = await import('./release-cut.mjs');
  assert.equal(nextVersion(usedTags([], '0.2.8')), '0.2.9');
  assert.equal(nextVersion(usedTags(['v0.2.9'], '0.2.8')), '0.2.10');
  assert.equal(nextVersion(usedTags([], 'v0.2.8')), '0.2.9');
  // 下限が無い・読めないときは今までどおり
  assert.equal(nextVersion(usedTags([], '')), '0.0.1');
  assert.equal(nextVersion(usedTags(['v0.1.0'], 'x')), '0.1.1');
  assert.match(devBuild(usedTags([], '0.2.8'), 'abcdef0123', new Date('2026-12-22T05:00:00Z')).version, /^0\.2\.9-dev\./);
});
