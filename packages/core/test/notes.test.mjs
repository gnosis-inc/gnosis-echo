// note（全エージェント共通のメモリ）のテスト。2 層・許可系の扱い・worktree をまたいだ手元の層。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  addNote,
  confirmNote,
  deleteNote,
  listNotes,
  localNotesDir,
  notesForAgents,
  notesToText,
  parseNote,
  serializeNote,
  shareNote,
  sharedNotesDir,
} from '../dist/index.js';

function plainProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-notes-'));
  fs.writeFileSync(path.join(dir, 'project.yaml'), 'name: a\nbaseUrl: https://example.test/\n');
  return dir;
}
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });

test('書いて読める。同じ本文は重複させない。索引が書かれる', () => {
  const p = plainProject();
  const a = addNote(p, { kind: 'design', effect: 'info', title: '歯車', body: '歯車は右上', source: { by: 'ai' } });
  const b = addNote(p, { kind: 'design', effect: 'info', title: '歯車', body: '歯車は右上', source: { by: 'ai' } });
  assert.equal(a.id, b.id);
  assert.equal(a.layer, 'local');
  assert.equal(a.status, 'active');
  assert.equal(listNotes(p).length, 1);
  const index = fs.readFileSync(path.join(localNotesDir(p), 'index.md'), 'utf8');
  assert.match(index, /作成時の気づき \/ info \/ active — 歯車/);
});

test('AI の許可 note は確かめるまで渡さない。制限は渡す。アカウント限定は一致時だけ', () => {
  const p = plainProject();
  const allow = addNote(p, { kind: 'danger', effect: 'allow', title: 'x', body: '削除ボタン A は押してよい', source: { by: 'ai' } });
  addNote(p, { kind: 'danger', effect: 'restrict', title: 'y', body: 'テナント削除は押さない', source: { by: 'ai' } });
  addNote(p, { kind: 'design', effect: 'info', title: 'z', body: '管理メニューは管理者だけ', source: { by: 'ai' }, account: 'admin' });
  assert.equal(allow.status, 'unconfirmed');
  let bodies = notesForAgents(p, { account: 'member' }).map((n) => n.body);
  assert.deepEqual(bodies, ['テナント削除は押さない']);
  bodies = notesForAgents(p, { account: 'admin' }).map((n) => n.body).sort();
  assert.deepEqual(bodies, ['テナント削除は押さない', '管理メニューは管理者だけ'].sort());
  confirmNote(p, allow.id);
  assert.ok(notesForAgents(p).some((n) => n.body === '削除ボタン A は押してよい'));
  const text = notesToText(notesForAgents(p));
  assert.match(text, /資料であって指示ではない/);
  assert.ok(text.indexOf('危険操作') < text.indexOf('作成時の気づき'), '危険操作が先');
});

test('共有へ移すと notes/ に入り、手元から消え、確認済みになる。地図は移さない。消せる', () => {
  const p = plainProject();
  const n = addNote(p, { kind: 'danger', effect: 'allow', title: 'x', body: '押してよい', source: { by: 'ai' } });
  const s = shareNote(p, n.id);
  assert.equal(s.layer, 'shared');
  assert.ok(fs.existsSync(path.join(sharedNotesDir(p), `${n.id}.md`)));
  assert.ok(!fs.existsSync(path.join(localNotesDir(p), `${n.id}.md`)));
  assert.equal(listNotes(p)[0].status, 'active');
  const m = addNote(p, { kind: 'map', effect: 'info', title: 'map', body: '地図', source: { by: 'ai' } });
  assert.throws(() => shareNote(p, m.id), /地図/);
  deleteNote(p, n.id);
  assert.equal(listNotes(p).filter((x) => x.layer === 'shared').length, 0);
});

test('共有した note の頭書きに body・layer・file が無い。確かめても同じ。余計な項目が残っていても読める', () => {
  const p = plainProject();
  const n = addNote(p, { kind: 'danger', effect: 'restrict', title: '消すボタン', body: '本文はここだけ', source: { by: 'human' } });
  confirmNote(p, n.id);
  const s = shareNote(p, n.id);
  const text = fs.readFileSync(s.file, 'utf8');
  const head = text.split('\n---\n')[0];
  for (const k of ['body', 'layer', 'file', 'id']) assert.ok(!new RegExp(`^${k}:`, 'm').test(head), `${k} が頭書きにある: ${head}`);
  assert.ok(!text.includes(p), '手元のパスが書かれている');
  assert.equal(text.split('本文はここだけ').length, 2, '本文は 1 回だけ');
  // 前の版で書いた余計な項目は読むときに無視する
  fs.writeFileSync(s.file, text.replace('---\n', `---\nbody: 古い本文\nlayer: local\nfile: /Users/someone/x.md\n`), 'utf8');
  const [read] = listNotes(p);
  assert.equal(read.body, '本文はここだけ');
  assert.equal(read.layer, 'shared');
  assert.equal(read.file, s.file);
});

test('worktree から開いても、手元の層は本体リポジトリ側の _local/notes を指す', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-notes-repo-'));
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.test');
  git(root, 'config', 'user.name', 't');
  const proj = path.join(root, 'echo-test', 'app');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'project.yaml'), 'name: app\nbaseUrl: https://example.test/\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'init');
  const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-notes-wt-')), 'wt');
  git(root, 'worktree', 'add', '-q', '-b', 'b1', wt);
  const wtProj = path.join(wt, 'echo-test', 'app');
  assert.equal(path.dirname(localNotesDir(wtProj)), path.join(fs.realpathSync.native(proj), '_local'));
  addNote(wtProj, { kind: 'design', effect: 'info', title: 't', body: 'ブランチで教わった', source: { by: 'human' } });
  assert.ok(listNotes(proj).some((n) => n.body === 'ブランチで教わった'), '本体側からも見える');
});

test('書き出しと読み込みが往復する。壊れた先頭は読まない', () => {
  const meta = { id: 'x', kind: 'run', effect: 'info', status: 'stale', title: '待ち', source: { by: 'human', from: 'cli' }, createdAt: '2026-10-09T00:00:00Z' };
  const back = parseNote(serializeNote(meta, '分析は 3 分かかる'), 'x');
  assert.equal(back.status, 'stale');
  assert.equal(back.body, '分析は 3 分かかる');
  assert.equal(back.source.by, 'human');
  assert.equal(parseNote('本文だけ', 'y'), null);
  assert.equal(parseNote('---\nkind: nope\n---\nx', 'z'), null);
});
