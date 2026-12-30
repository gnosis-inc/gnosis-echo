// アプリの中のブラウザの並び（_local/browser/layout.json）の読み書きのテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keepTabUrl, migrateCommonSessions, readBrowserLayout, readCommonLayout, readOtherTargetLayouts, withCommonLayout, writeBrowserLayout, writeCommonLayout, writeOtherTargetLayouts } from '../dist/index.js';

const layout = (extra = {}) => ({
  a: {
    sessions: [
      { account: 'admin', device: 'pc', tabs: ['https://x.test/a', 'https://x.test/b'], active: 1 },
      { account: 'member', device: 'phone', tabs: ['https://x.test/'], active: 0 },
    ],
    active: 'member@phone',
  },
  t: '2026-10-26T00:00:00.000Z',
  ...extra,
});

test('書いた並びを読み戻せる。null で消える', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-layout-'));
  assert.equal(readBrowserLayout(root), null);
  writeBrowserLayout(root, layout());
  assert.deepEqual(readBrowserLayout(root), layout());
  writeBrowserLayout(root, null);
  assert.equal(readBrowserLayout(root), null);
});

test('並べた B と同期も残る。タブの無いセッション・壊れた行は落とす', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-layout-'));
  const b = { sessions: [{ account: 'admin', device: 'pc', tabs: [], active: 0 }, { account: 'x', device: 'pc', tabs: ['https://x.test/'], active: 0 }, { nope: 1 }], active: 'x@pc' };
  writeBrowserLayout(root, layout({ b, sync: true }));
  const got = readBrowserLayout(root);
  assert.deepEqual(got.b, { sessions: [{ account: 'x', device: 'pc', tabs: ['https://x.test/'], active: 0 }], active: 'x@pc' });
  assert.equal(got.sync, true);
});

test('壊れたファイルは無いのと同じ。書けば直る', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-layout-'));
  writeBrowserLayout(root, layout());
  fs.writeFileSync(path.join(root, '_local', 'browser', 'layout.json'), '{');
  assert.equal(readBrowserLayout(root), null);
  writeBrowserLayout(root, layout());
  assert.ok(readBrowserLayout(root));
});

test('開き直すタブは http(s) だけ', () => {
  assert.equal(keepTabUrl('https://x.test/'), true);
  assert.equal(keepTabUrl('http://localhost:3000/'), true);
  assert.equal(keepTabUrl('about:blank'), false);
  assert.equal(keepTabUrl('devtools://devtools/'), false);
  assert.equal(keepTabUrl(''), false);
});

test('新しいセッションの一時の置き場の id は残す。形の違うものは行ごと落とす', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-layout-'));
  const fresh = { account: 'default', device: 'pc', fresh: 1, stash: 'f-abc123', tabs: ['https://x.test/'], active: 0 };
  const bad = { ...fresh, fresh: 2, stash: '../common-sessions/default' };
  writeBrowserLayout(root, { a: { sessions: [fresh, bad], active: 'new-1@pc' }, t: '' });
  assert.deepEqual(readBrowserLayout(root)?.a.sessions, [fresh]);
});

test('共通のセッションの並びは echo 本体に。プロジェクトの並びと合わせて共通が先、無ければ前の版の分を使う', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cl-'));
  assert.equal(readCommonLayout(base), null);
  const common = { account: 'default', device: 'pc', common: true, tabs: ['https://mail.test/'], active: 0 };
  const proj = { account: 'admin', device: 'pc', tabs: ['http://x/'], active: 0 };
  writeCommonLayout(base, [common]);
  assert.deepEqual(readCommonLayout(base), [common]);
  // ログイン状態の置き場をまとめ直しても並びは消えない
  migrateCommonSessions(base);
  assert.deepEqual(readCommonLayout(base), [common]);
  const old = { a: { sessions: [proj, { ...common, tabs: ['https://old.test/'] }], active: 'admin@pc' }, t: 't' };
  assert.deepEqual(withCommonLayout(old, [common]).a, { sessions: [common, proj], active: 'admin@pc' });
  assert.deepEqual(withCommonLayout(old, null).a.sessions.map((s) => s.tabs[0]), ['https://old.test/', 'http://x/']);
  assert.deepEqual(withCommonLayout(null, [common]).a, { sessions: [common], active: 'common:default@pc' });
  assert.equal(withCommonLayout(null, []), null);
  writeCommonLayout(base, []);
  assert.deepEqual(readCommonLayout(base), []);
});

test('ほかのテスト先の並び（#1513）: 書いて読み戻せる。壊れた行・相対パス・重複は落とし、空で消える', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-other-'));
  assert.deepEqual(readOtherTargetLayouts(base), []);
  // 一度も書いていないときの空は、ファイルを作らない
  writeOtherTargetLayouts(base, []);
  assert.equal(fs.existsSync(path.join(base, 'browser', 'other-targets.json')), false);
  const a = layout().a;
  const root = path.join(base, 'x');
  writeOtherTargetLayouts(base, [{ root, a }]);
  assert.deepEqual(readOtherTargetLayouts(base), [{ root, a }]);
  fs.writeFileSync(
    path.join(base, 'browser', 'other-targets.json'),
    JSON.stringify({ targets: [{ root, a }, { root, a }, { root: 'rel', a }, { root: path.join(base, 'y'), a: { sessions: [] } }, null] }),
  );
  assert.deepEqual(readOtherTargetLayouts(base), [{ root, a }]);
  writeOtherTargetLayouts(base, []);
  assert.deepEqual(readOtherTargetLayouts(base), []);
});

test('名前の無いブラウザで選んだログイン情報の印が残る。形が違う行は落とす', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-layout-'));
  const chosen = { account: 'admin', device: 'pc', fresh: 1, stash: 'f-abc', login: true, tabs: ['https://x.test/'], active: 0 };
  const l = layout();
  l.a.sessions = [chosen, { ...chosen, fresh: 2, login: 'yes' }];
  writeBrowserLayout(root, l);
  assert.deepEqual(readBrowserLayout(root).a.sessions, [chosen]);
});
