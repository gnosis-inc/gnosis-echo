// echo 共通のセッション（echo 本体の userData/common-sessions。端末に 1 つ、プロジェクトをまたぐ）と新しいセッションの一時の置き場のテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_COMMON_ID, commonSessionPath, freshSessionIdOf, freshSessionPath, migrateCommonSessions, newFreshSessionId, pruneFreshSessions } from '../dist/index.js';

test('共通のセッションは 1 つ: 保存ファイルは default.json、名前に区切りは入らない', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cs-'));
  assert.equal(commonSessionPath(root), path.join(root, 'common-sessions', `${DEFAULT_COMMON_ID}.json`));
});

test('名前付きの共通があった置き場は default.json へまとめる（同じ Cookie・origin は default を残す）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cs-'));
  const dir = path.join(root, 'common-sessions');
  fs.mkdirSync(dir);
  const ck = (name, value, domain) => ({ name, value, domain, path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' });
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify([{ id: 'default', label: '既定', url: 'https://www.google.com/', t: '' }, { id: 'c-1', label: 'mail', url: 'https://mail.example.test/', t: '' }]));
  fs.writeFileSync(path.join(dir, 'default.json'), JSON.stringify({ cookies: [ck('SID', 'a', '.google.com')], origins: [{ origin: 'https://www.google.com', localStorage: [{ name: 'k', value: 'a' }] }] }));
  fs.writeFileSync(path.join(dir, 'c-1.json'), JSON.stringify({ cookies: [ck('SID', 'b', '.google.com'), ck('sid', 'm', 'mail.example.test')], origins: [{ origin: 'https://www.google.com', localStorage: [{ name: 'k', value: 'b' }] }, { origin: 'https://mail.example.test', localStorage: [] }] }));
  fs.writeFileSync(path.join(dir, 'c-1.meta.json'), '{}');
  migrateCommonSessions(root);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['default.json']);
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'default.json'), 'utf8'));
  assert.deepEqual(st.cookies.map((c) => `${c.name}=${c.value}`), ['SID=a', 'sid=m']);
  assert.deepEqual(st.origins.map((o) => o.origin).sort(), ['https://mail.example.test', 'https://www.google.com']);
  assert.equal(st.origins.find((o) => o.origin === 'https://www.google.com').localStorage[0].value, 'a');
  // 2 度目は何もしない
  migrateCommonSessions(root);
  assert.deepEqual(fs.readdirSync(dir), ['default.json']);
});

test('新しいセッションの一時の置き場: id はファイル名と行き来でき、区切りを入れさせない。古いものだけ消す', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cs-'));
  const id = newFreshSessionId();
  const file = freshSessionPath(root, id);
  assert.equal(freshSessionIdOf(file), id);
  assert.equal(freshSessionIdOf(commonSessionPath(root)), null);
  assert.equal(path.dirname(freshSessionPath(root, '../common-sessions/default')), path.join(root, 'fresh-sessions'));
  const old = freshSessionPath(root, newFreshSessionId());
  fs.writeFileSync(file, '{}');
  fs.writeFileSync(old, '{}');
  const day = 24 * 60 * 60 * 1000;
  fs.utimesSync(old, new Date(Date.now() - 40 * day), new Date(Date.now() - 40 * day));
  pruneFreshSessions(root, 30);
  assert.ok(fs.existsSync(file));
  assert.ok(!fs.existsSync(old));
});
