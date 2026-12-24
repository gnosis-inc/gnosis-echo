// URL が指す資料を 1 件取る処理（AI への依頼に添える用）のテスト。
// 実際のサービスには繋がない。fetch を差し替え、認証ヘッダーは偽の値を直接渡す
//（キーチェーンの本物のトークンを読む口は通らない）。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  driveDocument,
  driveFileId,
  driveList,
  notionDocument,
  remoteService,
  webDocument,
} from '../dist/index.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** 経路ごとの応答を返す fetch。呼ばれた URL を記録する。 */
function stubFetch(routes) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    for (const [pattern, reply] of routes) {
      if (!url.includes(pattern)) continue;
      const r = typeof reply === 'function' ? reply(url, init) : reply;
      if (r instanceof Response) return r;
      return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{"message":"not found"}', { status: 404, statusText: 'Not Found' });
  };
  return calls;
}

const HEADERS = { Authorization: 'Bearer test-token' };
const rt = (s) => [{ plain_text: s }];
const PAGE_ID = '0123456789abcdef0123456789abcdef';
const PAGE_UUID = '01234567-89ab-cdef-0123-456789abcdef';

test('remoteService: ホストでサービスを見分け、http(s) 以外は断る', () => {
  assert.equal(remoteService('https://www.notion.so/ws/Spec-0123456789abcdef0123456789abcdef'), 'notion');
  assert.equal(remoteService('https://team.notion.site/Spec-0123456789abcdef0123456789abcdef'), 'notion');
  assert.equal(remoteService('https://docs.google.com/spreadsheets/d/abcDEF_123-x/edit#gid=0'), 'gdrive');
  assert.equal(remoteService('https://drive.google.com/drive/folders/abcDEF_123-x'), 'gdrive');
  assert.equal(remoteService('https://example.com/spec.pdf'), 'web');
  // 似た名前のホストは Notion 扱いしない
  assert.equal(remoteService('https://evilnotion.so/x'), 'web');
  assert.throws(() => remoteService('file:///etc/passwd'), /http\(s\)/);
  assert.throws(() => remoteService('not a url'), /URL として読めません/);
});

test('driveFileId: ドキュメント・スプレッドシート・スライド・ファイル・フォルダの URL から id を取る', () => {
  assert.equal(driveFileId('https://docs.google.com/document/d/doc_ID-1/edit'), 'doc_ID-1');
  assert.equal(driveFileId('https://docs.google.com/spreadsheets/d/sheet_ID-1/edit#gid=0'), 'sheet_ID-1');
  assert.equal(driveFileId('https://docs.google.com/presentation/d/slide_ID-1/edit'), 'slide_ID-1');
  assert.equal(driveFileId('https://drive.google.com/file/d/file_ID-1/view?usp=sharing'), 'file_ID-1');
  assert.equal(driveFileId('https://drive.google.com/drive/u/0/folders/folder_ID-1'), 'folder_ID-1');
  assert.equal(driveFileId('https://drive.google.com/open?id=open_ID-1'), 'open_ID-1');
  assert.throws(() => driveFileId('https://drive.google.com/drive/my-drive'), /読み取れません/);
});

test('Notion のページ: 題・プロパティ・本文・表・入れ子・中のデータベースを文字にする', async () => {
  const calls = stubFetch([
    [`/v1/pages/${PAGE_UUID}`, {
      properties: {
        名前: { type: 'title', title: rt('経費申請の仕様') },
        状態: { type: 'status', status: { name: 'レビュー中' } },
        担当: { type: 'people', people: [{ name: '最上' }, { name: '谷本' }] },
        空: { type: 'rich_text', rich_text: [] },
      },
    }],
    [`/v1/blocks/${PAGE_UUID}/children`, {
      results: [
        { id: 'b1', type: 'heading_2', heading_2: { rich_text: rt('申請') } },
        { id: 'b2', type: 'to_do', to_do: { rich_text: rt('金額は必須'), checked: true } },
        { id: 'b3', type: 'toggle', toggle: { rich_text: rt('補足') }, has_children: true },
        { id: 'tbl', type: 'table', table: {}, has_children: true },
        { id: 'child', type: 'child_page', child_page: { title: '画面遷移' } },
        { id: 'db1', type: 'child_database', child_database: { title: '検証項目' } },
      ],
    }],
    ['/v1/blocks/b3/children', { results: [{ id: 'b4', type: 'paragraph', paragraph: { rich_text: rt('承認後は編集不可') } }] }],
    ['/v1/blocks/tbl/children', {
      results: [
        { id: 'r1', type: 'table_row', table_row: { cells: [rt('項目'), rt('期待')] } },
        { id: 'r2', type: 'table_row', table_row: { cells: [rt('保存'), rt('一覧に出る')] } },
      ],
    }],
    ['/v1/databases/db1/query', {
      results: [
        {
          properties: {
            結果: { type: 'select', select: { name: '済' } },
            項目: { type: 'title', title: rt('ログイン\nできる') },
            実施日: { type: 'date', date: { start: '2026-08-24', end: null } },
            件数: { type: 'formula', formula: { type: 'number', number: 3 } },
          },
        },
        { properties: { 結果: { type: 'select', select: null }, 項目: { type: 'title', title: rt('招待') } } },
      ],
      has_more: false,
    }],
  ]);
  const doc = await notionDocument(`https://www.notion.so/ws/Spec-${PAGE_ID}?pvs=4`, HEADERS);
  assert.equal(doc.kind, 'text');
  assert.equal(doc.name, '経費申請の仕様');
  assert.equal(
    doc.text,
    [
      '# 経費申請の仕様',
      '- 状態: レビュー中',
      '- 担当: 最上, 谷本',
      '',
      '## 申請',
      '- [x] 金額は必須',
      '補足',
      '  承認後は編集不可',
      '  項目 | 期待',
      '  保存 | 一覧に出る',
      '→ 子ページ「画面遷移」（中身は含めていません）',
      '',
      '## データベース「検証項目」',
      '項目\t結果\t実施日\t件数',
      'ログイン ⏎ できる\t済\t2026-08-24\t3',
      '招待\t\t\t',
    ].join('\n'),
  );
  // トークンは Notion の API にだけ付く
  assert.ok(calls.every((c) => c.url.startsWith('https://api.notion.com/')));
  assert.ok(calls.every((c) => c.init.headers.Authorization === 'Bearer test-token'));
});

test('Notion のデータベースの URL: ページとして引けなければ表として読む', async () => {
  stubFetch([
    [`/v1/databases/${PAGE_UUID}/query`, { results: [{ properties: { 名前: { type: 'title', title: rt('A') } } }], has_more: false }],
    [`/v1/databases/${PAGE_UUID}`, { title: rt('やりたいこと') }],
  ]);
  const doc = await notionDocument(`https://www.notion.so/ws/${PAGE_ID}?v=aaaa`, HEADERS);
  assert.deepEqual(doc, { kind: 'text', name: 'やりたいこと', text: '# やりたいこと\n\n名前\nA' });
});

test('Notion: 読めないページは、Integration の追加を案内する', async () => {
  stubFetch([]);
  await assert.rejects(notionDocument(`https://www.notion.so/${PAGE_ID}`, HEADERS), /Integration を追加/);
  await assert.rejects(notionDocument('https://www.notion.so/product', HEADERS), /id を読み取れません/);
});

test('Google ドライブ: 種類ごとに読める形式で書き出す', async () => {
  const bin = (bytes, type) => new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': type } });
  const calls = stubFetch([
    ['/files/doc_ID/export', (url) => {
      assert.match(url, /mimeType=text%2Fmarkdown/);
      return new Response('# 仕様\n本文', { status: 200 });
    }],
    ['/files/doc_ID', { id: 'doc_ID', name: '仕様書', mimeType: 'application/vnd.google-apps.document' }],
    ['/files/sheet_ID/export', (url) => {
      assert.match(url, /spreadsheetml\.sheet/);
      return bin([0x50, 0x4b, 3, 4], 'application/octet-stream');
    }],
    ['/files/sheet_ID', { id: 'sheet_ID', name: '検証シート', mimeType: 'application/vnd.google-apps.spreadsheet' }],
    ['/files/slide_ID/export', (url) => {
      assert.match(url, /mimeType=application%2Fpdf/);
      return bin([0x25, 0x50, 0x44, 0x46], 'application/pdf');
    }],
    ['/files/slide_ID', { id: 'slide_ID', name: '画面設計', mimeType: 'application/vnd.google-apps.presentation' }],
    ['/files/pdf_ID?alt=media', bin([0x25, 0x50, 0x44, 0x46, 1], 'application/pdf')],
    ['/files/pdf_ID', { id: 'pdf_ID', name: '要件.pdf', mimeType: 'application/pdf', size: '5' }],
    ['/files/dir_ID', { id: 'dir_ID', name: '設計資料', mimeType: 'application/vnd.google-apps.folder' }],
    ['/files/form_ID', { id: 'form_ID', name: 'アンケート', mimeType: 'application/vnd.google-apps.form' }],
    ['/files/huge_ID', { id: 'huge_ID', name: 'movie.mp4', mimeType: 'video/mp4', size: String(500 * 1024 * 1024) }],
  ]);
  assert.deepEqual(await driveDocument('doc_ID', HEADERS), { kind: 'text', name: '仕様書', text: '# 仕様\n本文' });

  const sheet = await driveDocument('sheet_ID', HEADERS);
  assert.equal(sheet.name, '検証シート.xlsx');
  assert.deepEqual([...sheet.bytes], [0x50, 0x4b, 3, 4]);

  const slide = await driveDocument('slide_ID', HEADERS);
  assert.equal(slide.name, '画面設計.pdf');
  assert.equal(slide.contentType, 'application/pdf');

  const pdf = await driveDocument('pdf_ID', HEADERS);
  assert.equal(pdf.name, '要件.pdf');
  assert.equal(pdf.bytes.length, 5);

  // フォルダは 1 件の資料ではない（中から選んでもらう）
  assert.deepEqual(await driveDocument('dir_ID', HEADERS), { kind: 'folder', id: 'dir_ID', name: '設計資料' });
  await assert.rejects(driveDocument('form_ID', HEADERS), /読めません/);
  await assert.rejects(driveDocument('huge_ID', HEADERS), /大きすぎます/);
  await assert.rejects(driveDocument('none_ID', HEADERS), /サービスアカウントに共有/);
  await assert.rejects(driveDocument("x' or '1", HEADERS), /id として読めません/);
  assert.ok(calls.every((c) => c.url.startsWith('https://www.googleapis.com/drive/v3/')));
});

test('Google ドライブの一覧: 入口は共有ドライブ + 共有されているもの。探す・フォルダの中', async () => {
  const seen = [];
  stubFetch([
    ['/drive/v3/drives', { drives: [{ id: 'drive_1', name: '開発チーム' }] }],
    ['/drive/v3/files?', (url) => {
      seen.push(new URL(url).searchParams.get('q'));
      return {
        files: [
          { id: 'dir_1', name: '設計', mimeType: 'application/vnd.google-apps.folder' },
          { id: 'f_1', name: '検証', mimeType: 'application/vnd.google-apps.spreadsheet', modifiedTime: '2026-10-01T00:00:00Z' },
        ],
      };
    }],
  ]);
  const root = await driveList({}, HEADERS);
  assert.deepEqual(root.map((f) => [f.name, f.folder]), [['開発チーム', true], ['設計', true], ['検証', false]]);
  assert.equal((await driveList({ folderId: 'dir_1' }, HEADERS)).length, 2);
  await driveList({ query: "it's" }, HEADERS);
  assert.deepEqual(seen, [
    'sharedWithMe = true and trashed = false',
    "'dir_1' in parents and trashed = false",
    "name contains 'it\\'s' and trashed = false",
  ]);
  await assert.rejects(driveList({ folderId: "a' or name contains '" }, HEADERS), /id として読めません/);
});

test('Web ページ: 中身と種類を返す。ログイン画面に飛ばされたら資料にしない', async () => {
  const page = (body, url, type = 'text/html; charset=utf-8', status = 200) => {
    const res = new Response(body, { status, headers: { 'content-type': type } });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  };
  stubFetch([
    ['example.com/docs/spec', page('<html><title>仕様</title></html>', 'https://example.com/docs/spec')],
    ['wiki.example.com', page('<html>Sign in</html>', 'https://wiki.example.com/login?next=%2Fpage')],
    ['sso.example.com', page('<html></html>', 'https://login.microsoftonline.com/common/oauth2/authorize')],
    ['private.example.com', page('no', 'https://private.example.com/x', 'text/plain', 403)],
    ['gone.example.com', page('no', 'https://gone.example.com/x', 'text/plain', 500)],
  ]);
  const doc = await webDocument('https://example.com/docs/spec');
  assert.equal(doc.kind, 'bytes');
  assert.equal(doc.name, 'spec');
  assert.match(doc.contentType, /text\/html/);
  assert.equal(new TextDecoder().decode(doc.bytes), '<html><title>仕様</title></html>');
  await assert.rejects(webDocument('https://wiki.example.com/page'), /ログインが必要/);
  await assert.rejects(webDocument('https://sso.example.com/page'), /ログインが必要/);
  await assert.rejects(webDocument('https://private.example.com/x'), /ログインが必要/);
  await assert.rejects(webDocument('https://gone.example.com/x'), /取得できませんでした: 500/);
});
