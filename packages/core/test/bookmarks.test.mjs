// ブックマーク（echo 本体の userData/bookmarks。プロジェクトをまたぐ）の足す・外す・アイコンのテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addBookmark, addBookmarkFolder, bookmarkOrder, bookmarkTree, changeBookmarks, listBookmarkFolders, moveBookmark, removeBookmarkFolder, renameBookmarkFolder, updateBookmark, bookmarkIconPath, bookmarkInitial, bookmarksDir, listBookmarks, removeBookmark, setBookmarkIcon } from '../dist/index.js';

test('足す: 同じ URL は増えない、題が無ければ host。外せばアイコンも消える', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bm-'));
  const a = addBookmark(root, { title: 'Gmail', url: 'https://mail.google.com/mail/u/0/' });
  const b = addBookmark(root, { url: 'https://example.test/admin' });
  assert.equal(addBookmark(root, { title: 'x', url: 'https://mail.google.com/mail/u/0/' }).id, a.id);
  assert.equal(b.title, 'example.test');
  assert.deepEqual(listBookmarks(root).map((x) => x.title), ['Gmail', 'example.test']);
  const icon = bookmarkIconPath(root, a.id, 'image/png');
  fs.writeFileSync(icon.file, 'png');
  setBookmarkIcon(root, a.id, icon.name);
  assert.equal(listBookmarks(root)[0].icon, `${a.id}.png`);
  assert.equal(removeBookmark(root, a.id), true);
  assert.equal(removeBookmark(root, a.id), false);
  assert.ok(!fs.existsSync(icon.file));
  assert.deepEqual(listBookmarks(root).map((x) => x.id), [b.id]);
});

test('アイコンの拡張子と頭文字', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bm-'));
  assert.equal(bookmarkIconPath(root, 'bm-1', 'image/x-icon')?.name, 'bm-1.ico');
  assert.equal(bookmarkIconPath(root, 'bm-1', 'image/svg+xml')?.name, 'bm-1.svg');
  assert.equal(bookmarkIconPath(root, 'bm-1', 'text/html'), null);
  assert.equal(bookmarksDir(root), path.join(root, 'bookmarks'));
  assert.ok(!fs.existsSync(path.join(root, '_local')));
  assert.equal(bookmarkInitial({ title: 'gmail', url: 'https://x' }), 'G');
  assert.equal(bookmarkInitial({ title: '', url: 'https://www.example.test/' }), 'E');
  assert.equal(bookmarkInitial({ title: '', url: 'nope' }), '?');
});

test('お気に入り: 同じ URL は増やさない。元のページを替えられる', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bm-'));
  const a = addBookmark(root, { title: 'Gmail', url: 'https://mail.google.com/' });
  assert.equal(addBookmark(root, { title: 'Gmail 2', url: 'https://mail.google.com/' }).id, a.id);
  assert.equal(updateBookmark(root, a.id, { url: 'https://mail.google.com/mail/u/0/#inbox' })?.url, 'https://mail.google.com/mail/u/0/#inbox');
  assert.equal(updateBookmark(root, 'nope', { title: 'x' }), null);
});

test('フォルダ: 足す・名前を替える・動かす・消すと中身は列に戻る', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bm-'));
  const a = addBookmark(root, { title: 'A', url: 'https://a.test/' });
  const b = addBookmark(root, { title: 'B', url: 'https://b.test/' });
  const c = addBookmark(root, { title: 'C', url: 'https://c.test/' });
  const f = addBookmarkFolder(root, '  仕事 ');
  assert.equal(f.title, '仕事');
  assert.deepEqual(listBookmarkFolders(root).map((x) => x.id), [f.id]);
  // お気に入りの一覧にフォルダは混ざらない
  assert.deepEqual(listBookmarks(root).map((x) => x.id), [a.id, b.id, c.id]);
  assert.equal(renameBookmarkFolder(root, f.id, '外部')?.title, '外部');
  assert.equal(listBookmarkFolders(root)[0].title, '外部');
  assert.equal(renameBookmarkFolder(root, f.id, '  '), null);
  assert.equal(renameBookmarkFolder(root, 'nope', 'x'), null);

  // フォルダを先頭へ、A と C を中へ（C を A の前に）
  assert.equal(moveBookmark(root, f.id, { folder: null, before: a.id }), true);
  assert.equal(moveBookmark(root, a.id, { folder: f.id, before: null }), true);
  assert.equal(moveBookmark(root, c.id, { folder: f.id, before: a.id }), true);
  const order = () => JSON.parse(fs.readFileSync(path.join(root, 'bookmarks', 'index.json'), 'utf8')).map((e) => `${e.title}${e.folder ? '@' : ''}`);
  assert.deepEqual(order(), ['外部', 'B', 'C@', 'A@']);
  assert.equal(listBookmarks(root).find((x) => x.id === a.id).folder, f.id);
  // フォルダはフォルダに入らない。無いフォルダ・無い id・自分の前は動かさない
  const g = addBookmarkFolder(root, 'g');
  assert.equal(moveBookmark(root, g.id, { folder: f.id, before: null }), false);
  assert.equal(moveBookmark(root, b.id, { folder: 'nope', before: null }), false);
  assert.equal(moveBookmark(root, 'nope', { folder: null, before: null }), false);
  assert.equal(moveBookmark(root, b.id, { folder: null, before: b.id }), false);
  // 外へ出す（最後へ）
  assert.equal(moveBookmark(root, c.id, { folder: null, before: null }), true);
  assert.equal(listBookmarks(root).find((x) => x.id === c.id).folder, undefined);
  assert.deepEqual(order(), ['外部', 'B', 'A@', 'g', 'C']);

  // フォルダを消すと、中身はその場所に列にじかに戻る
  assert.equal(removeBookmarkFolder(root, f.id), true);
  assert.equal(removeBookmarkFolder(root, f.id), false);
  assert.deepEqual(order(), ['A', 'B', 'g', 'C']);
  assert.deepEqual(listBookmarkFolders(root).map((x) => x.id), [g.id]);
  assert.deepEqual(bookmarkOrder(root), [a.id, b.id, g.id, c.id]);
});

test('フォルダ: 消えたフォルダを指すお気に入りは列にじかに。古い形式（フォルダ無し）もそのまま読める', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bm-'));
  fs.mkdirSync(path.join(root, 'bookmarks'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'bookmarks', 'index.json'),
    JSON.stringify([
      { id: 'bm-1', title: 'A', url: 'https://a.test/', t: '2026-11-04T00:00:00.000Z', folder: 'bf-gone' },
      { id: 'bm-2', title: 'B', url: 'https://b.test/', t: '2026-11-04T00:00:00.000Z' },
      { id: 'x', kind: 'other' },
    ]),
  );
  assert.deepEqual(listBookmarks(root).map((x) => [x.id, x.folder]), [['bm-1', undefined], ['bm-2', undefined]]);
  assert.deepEqual(listBookmarkFolders(root), []);
  // 足しても既存の URL は増えない（フォルダの中にあっても）
  const f = addBookmarkFolder(root, 'f');
  moveBookmark(root, 'bm-2', { folder: f.id, before: null });
  assert.equal(addBookmark(root, { url: 'https://b.test/' }).id, 'bm-2');
  assert.equal(removeBookmark(root, 'bm-2'), true);
  assert.deepEqual(listBookmarkFolders(root).map((x) => x.id), [f.id]);
  // 知らない行（先の版で増えた種類）は書き戻しても残す
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'bookmarks', 'index.json'), 'utf8'));
  assert.deepEqual(raw.at(-1), { id: 'x', kind: 'other' });
});

test('CLI からの変更: 足す・フォルダ・名前・動かす・外すを木で読める。できないものはわけを返す', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bm-'));
  const tree = () => bookmarkTree(root).map((x) => (x.kind === 'folder' ? `${x.title}[${x.items.map((b) => b.title).join(',')}]` : x.title));
  const mail = changeBookmarks(root, { kind: 'add', url: 'https://mail.example.test/', title: 'Mail' });
  const work = changeBookmarks(root, { kind: 'folder', title: '  仕事  ' });
  assert.ok(mail.ok && work.ok);
  const chat = changeBookmarks(root, { kind: 'add', url: 'https://chat.example.test/', title: 'Chat', folder: work.id });
  const doc = changeBookmarks(root, { kind: 'add', url: 'https://doc.example.test/', title: 'Doc', folder: work.id });
  assert.ok(chat.ok && doc.ok);
  assert.deepEqual(tree(), ['Mail', '仕事[Chat,Doc]']);

  // --before だけなら相手と同じところ（フォルダの中）へ
  assert.ok(changeBookmarks(root, { kind: 'move', id: mail.id, before: chat.id }).ok);
  assert.deepEqual(tree(), ['仕事[Mail,Chat,Doc]']);
  // --top で列にじかに、最後へ。名前はお気に入りもフォルダも変えられる
  assert.ok(changeBookmarks(root, { kind: 'move', id: doc.id, folder: null }).ok);
  assert.ok(changeBookmarks(root, { kind: 'rename', id: doc.id, title: 'Docs' }).ok);
  assert.ok(changeBookmarks(root, { kind: 'rename', id: work.id, title: 'Work' }).ok);
  assert.deepEqual(tree(), ['Work[Mail,Chat]', 'Docs']);
  // フォルダ・列のお気に入りを動かす（--before の相手が列にあれば列のその前へ）
  assert.ok(changeBookmarks(root, { kind: 'move', id: work.id, before: null }).ok);
  assert.deepEqual(tree(), ['Docs', 'Work[Mail,Chat]']);
  assert.ok(changeBookmarks(root, { kind: 'move', id: work.id, before: doc.id }).ok);
  assert.deepEqual(tree(), ['Work[Mail,Chat]', 'Docs']);
  assert.ok(changeBookmarks(root, { kind: 'move', id: doc.id, before: work.id }).ok);
  assert.deepEqual(tree(), ['Docs', 'Work[Mail,Chat]']);

  assert.equal(changeBookmarks(root, { kind: 'move', id: work.id, folder: work.id }).ok, false);
  assert.equal(changeBookmarks(root, { kind: 'move', id: mail.id, folder: 'bf-none' }).ok, false);
  assert.equal(changeBookmarks(root, { kind: 'move', id: mail.id, before: mail.id }).ok, false);
  // 行き先と --before の相手が別のところなら断る（列のお気に入りをフォルダの中の前へ・フォルダをフォルダの中の前へ）
  assert.equal(changeBookmarks(root, { kind: 'move', id: doc.id, folder: null, before: chat.id }).ok, false);
  assert.equal(changeBookmarks(root, { kind: 'move', id: mail.id, folder: work.id, before: doc.id }).ok, false);
  assert.equal(changeBookmarks(root, { kind: 'move', id: work.id, before: chat.id }).ok, false);
  assert.equal(changeBookmarks(root, { kind: 'rename', id: 'bm-none', title: 'x' }).ok, false);
  assert.equal(changeBookmarks(root, { kind: 'rename', id: mail.id, title: '  ' }).ok, false);
  assert.equal(changeBookmarks(root, { kind: 'add', url: 'file:///etc/passwd' }).ok, false);
  assert.equal(changeBookmarks(root, { kind: 'add', url: 'not a url' }).ok, false);
  assert.equal(changeBookmarks(root, { kind: 'add', url: 'https://x.example.test/', folder: 'bf-none' }).ok, false);
  assert.equal(listBookmarks(root).length, 3);

  // フォルダを外すと中身は列のその位置に戻る
  assert.ok(changeBookmarks(root, { kind: 'rm', id: work.id }).ok);
  assert.deepEqual(tree(), ['Docs', 'Mail', 'Chat']);
  assert.ok(changeBookmarks(root, { kind: 'rm', id: mail.id }).ok);
  assert.deepEqual(tree(), ['Docs', 'Chat']);
});
