// 失敗の判定の題材を作り直す。小さな固定のサイト（site/）に、わざと落ちるテストを echo の CLI で当て、
// 本物の実行結果（result.json・失敗した手の画面）から題材（cases/）を書く。手で result.json を書かない。
//
//   npm run build && node apps/desktop/evals/diagnosis/make-cases.mjs [--to <題材のフォルダ>] [--port <番号>]（既定は空いている番号）
//                                                              [--only case-13,case-14]（その題材だけ書き直す。URL の番号が変わるので、触らない題材は書き直さない）
//
// case-13 以降は、主のテスト先で実際に起きた失敗の形を作り直したもの（Issue #998）。相手の画面の文字・URL・名前は入れず、
// 同じ形（前のテストの検索語の名残・畳まれた横の欄・長くなった一覧・スマホ・ログイン切れ・選び済みで飛ばされる画面）をこのサイトで起こす。
// 起こし方はサイトの mode（題材ごと。サーバーの中だけで切り替え、URL・手の文・画面の文字には出ない）。
//
// テストの題・手の文は正解が分からない書き方にする（「レポートを開く」のように。「サーバーエラーの画面」と書くと画面を見ずに当たる）。
// 使い捨ての HOME で動かすので、手元の userData・ログイン状態は変わらない。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Project, writeScreen } from '@gnosis-echo/core';
import { addCase, casesDir } from '../../scripts/eval.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const SITE = path.join(HERE, 'site');

// ---- 固定のサイト ----

const PAGES = { '/': 'index.html', '/login': 'login.html', '/portal': 'portal.html', '/dashboard': 'dashboard.html', '/tasks': 'tasks.html', '/stats': 'stats.html', '/workspace': 'workspace.html' };
const TITLES = { '/': 'ホーム', '/login': 'ログイン', '/portal': 'サインイン', '/dashboard': 'ダッシュボード', '/tasks': 'タスク', '/stats': '統計', '/workspace': '部署' };

/** 前のテストが残した検索語（別の部署の秘密データで絞り込む手の値と同じ形） */
const LEFTOVER = 'echo-test-7c1d-secret-v2';

/** mode ごとのファイルの画面の振る舞い（files.html の BOOT） */
const BOOT = {
  leftover: { leftover: LEFTOVER }, // 開いた時点で検索欄に前のテストの語が残っている
  'other-tab': { otherTab: LEFTOVER }, // 途中で別のタブが検索欄の覚えを書き換える
  long: { long: true }, // 一覧が長くなり、後ろの項目は送るまで描かれない
  'list-error': { listError: true }, // 一覧の読み込みが 500 で落ちる（製品の不具合）
  'preview-empty': { previewEmpty: true }, // 中身に「12 行」と出るのに表が空（製品の不具合）
};
/** ログインが切れている mode（/files・/workspace がログイン画面へ送る）。expired-hang はログイン画面が固まる */
const EXPIRED = new Set(['expired', 'expired-hang']);

function page(file, title, vars = {}) {
  const layout = fs.readFileSync(path.join(SITE, '_layout.html'), 'utf8');
  let body = fs.readFileSync(path.join(SITE, file), 'utf8');
  for (const [k, v] of Object.entries(vars)) body = body.replaceAll(`{{${k}}}`, () => v);
  return layout.replace('{{title}}', title).replace('{{body}}', () => body);
}

/** state.mode でサイトの振る舞いを変える（題材ごとに make-cases が切り替える） */
export function serveSite(port, state = { mode: null }) {
  const html = { 'Content-Type': 'text/html; charset=utf-8' };
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const p = u.pathname;
    if (p === '/admin') return res.writeHead(302, { Location: '/login?next=%2Fadmin' }).end();
    if (p === '/account') return res.writeHead(302, { Location: '/login?expired=1' }).end(); // セッション切れ
    if (p === '/login') {
      const notice = u.searchParams.get('expired') ? '<div class="notice" role="status">セッションの有効期限が切れました。もう一度ログインしてください。</div>' : '';
      // 描き終えた後で固まる（返事をしないタブ）
      const hang = state.mode === 'expired-hang' ? '<script>setTimeout(() => { for (;;) {} }, 1500);</script>' : '';
      return res.writeHead(200, html).end(page('login.html', 'ログイン', { notice }) + hang);
    }
    if ((p === '/files' || p === '/workspace') && EXPIRED.has(state.mode)) return res.writeHead(302, { Location: '/login' }).end();
    // 部署は選び済みだと覚えていて、選ぶ画面を飛ばす
    if (p === '/workspace' && (req.method === 'POST' || state.mode === 'chosen')) return res.writeHead(302, { Location: '/files' }).end();
    if (p === '/files') return res.writeHead(200, html).end(page('files.html', 'ファイル', { boot: JSON.stringify(BOOT[state.mode] ?? {}) }));
    if (p === '/reports') return res.writeHead(500, html).end(page('error.html', 'エラー'));
    if (p === '/settings') return res.writeHead(503, { ...html, 'Retry-After': '3600' }).end(page('maintenance.html', 'メンテナンス'));
    if (p === '/export') return res.socket?.destroy(); // 応答せずに切る（net::ERR_EMPTY_RESPONSE）
    if (p === '/slow') return; // いつまでも返さない（ナビゲーションの時間切れ）
    if (PAGES[p]) return res.writeHead(200, html).end(page(PAGES[p], TITLES[p]));
    res.writeHead(404, html).end(page('error.html', '404').replace('500 Internal Server Error', '404 Not Found'));
  });
  return new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', () => resolve(server)));
}

// ---- 遷移図（判定の根拠に渡すもの。画面の一覧と、そこでできる操作） ----

const SCREENS = [
  { id: 's-home', title: 'ホーム', path: '/', start: true, hands: [] },
  { id: 's-dashboard', title: 'ダッシュボード', path: '/dashboard', hands: [
    { id: 'h-new-task', title: '新しいタスクを作る', kind: 'op', steps: [{ action: 'click', role: 'button', name: '＋ 新しいタスク', describe: '「＋ 新しいタスク」を押す' }] },
    { id: 'h-search', title: 'タスクを検索する', kind: 'op', steps: [{ action: 'fill', role: 'searchbox', name: '検索', value: 'レポート', describe: '検索欄に入れる' }] },
  ] },
  { id: 's-tasks', title: 'タスク', path: '/tasks', hands: [
    { id: 'h-add-task', title: 'タスクを追加する', kind: 'op', steps: [{ action: 'fill', role: 'textbox', name: 'タスク名', value: '新しいタスク', describe: 'タスク名を入れる' }, { action: 'click', role: 'button', name: '追加', describe: '「追加」を押す' }] },
  ] },
  { id: 's-stats', title: '統計', path: '/stats', hands: [] },
  { id: 's-reports', title: 'レポート', path: '/reports', hands: [] },
  { id: 's-settings', title: '設定', path: '/settings', hands: [] },
  { id: 's-admin', title: '管理', path: '/admin', hands: [] },
  { id: 's-workspace', title: '部署を選ぶ', path: '/workspace', hands: [
    { id: 'h-team', title: '営業本部を選ぶ', kind: 'op', steps: [{ action: 'click', role: 'button', name: '営業本部', describe: '「営業本部」を押す' }] },
  ] },
  { id: 's-files', title: 'ファイル', path: '/files', hands: [
    { id: 'h-pick', title: '顧客一覧を選ぶ', kind: 'op', steps: [{ action: 'fill', role: 'textbox', name: 'データを検索する', value: '顧客', describe: '検索欄に「顧客」と入れる' }, { action: 'click', role: 'button', name: '顧客一覧.csv', describe: '「顧客一覧.csv」を押す' }] },
    { id: 'h-secret', title: '別の部署の秘密データで絞り込む', kind: 'op', steps: [{ action: 'fill', role: 'textbox', name: 'データを検索する', value: 'echo-test-{{token}}-secret-v2', describe: '検索欄に秘密データの名前を入れる' }] },
    { id: 'h-upload', title: 'ファイルを上げる', kind: 'op', steps: [{ action: 'click', role: 'button', name: 'アップロード', describe: '「アップロード」を押す' }] },
    { id: 'h-panel', title: 'データの欄を開く', kind: 'op', steps: [{ action: 'click', role: 'button', name: 'データの欄を開く', describe: '「データの欄を開く」を押す' }] },
    { id: 'h-menu', title: 'メニューを開く', kind: 'op', steps: [{ action: 'click', role: 'button', name: 'メニューを開く', describe: '「メニューを開く」を押す' }] },
  ] },
];

// ---- わざと落ちるテスト（id → 正解と理由） ----

function one(id, title, purpose, feature, steps, checks, fin = []) {
  const yaml = [
    `id: ${id}`, `title: ${title}`, `purpose: ${purpose}`, `features:`, `  - ${feature}`, `nodes:`,
    `  - id: open`, `    steps:`, ...steps.map((s) => `      - ${JSON.stringify(s)}`),
    ...(fin.length ? [`    cleanup:`, ...fin.map((s) => `      - ${JSON.stringify(s)}`)] : []),
    `  - id: see`, `    after: [open]`, `    check:`, `      confirms: ${feature}`, `      causedBy: open`, `      steps:`, ...checks.map((s) => `        - ${JSON.stringify(s)}`),
  ];
  return yaml.join('\n') + '\n';
}

const goto = (p, describe) => ({ action: 'goto', path: p, describe });

export const CASES = [
  { name: 'case-01', expect: 'login', why: '管理の画面を開こうとしたらログイン画面（メールアドレス・パスワード）が出ている', yaml: one('admin-open', '管理の画面を開く', '管理の画面が開ける', '管理', [goto('/admin', '管理を開く')], [{ action: 'expectVisible', role: 'heading', name: '管理', describe: '「管理」の見出しが出る' }]) },
  { name: 'case-02', expect: 'test', why: 'ボタンは「＋ 新しいタスク」に変わっている（遷移図の手もその名前）。テストの「作成」が古い', yaml: one('dashboard-new', 'ダッシュボードから新しいタスクを作る', 'ダッシュボードにタスクを作るボタンがある', 'タスク作成', [goto('/dashboard', 'ダッシュボードを開く')], [{ action: 'expectVisible', role: 'button', name: '作成', describe: '「作成」ボタンが出ている' }]) },
  { name: 'case-03', expect: 'product', why: 'レポートの画面が 500 Internal Server Error を返している', yaml: one('reports-open', 'レポートを開く', '週次レポートの画面が開ける', 'レポート', [goto('/reports', 'レポートを開く')], [{ action: 'expectVisible', role: 'heading', name: 'レポート', describe: '「レポート」の見出しが出る' }]) },
  { name: 'case-04', expect: 'environment', why: '対象が応答せずに接続を切った（net::ERR_EMPTY_RESPONSE）。画面も無い', yaml: one('export-open', 'エクスポートを開く', 'エクスポートの画面が開ける', 'エクスポート', [goto('/export', 'エクスポートを開く')], [{ action: 'expectVisible', role: 'heading', name: 'エクスポート', describe: '「エクスポート」の見出しが出る' }]) },
  { name: 'case-05', expect: 'login', why: '「アカウント設定」を押したらセッション切れの知らせつきのログイン画面に戻された', yaml: one('account-from-dashboard', 'ダッシュボードからアカウント設定を開く', 'ダッシュボードからアカウント設定へ行ける', 'アカウント設定', [goto('/dashboard', 'ダッシュボードを開く'), { action: 'click', role: 'link', name: 'アカウント設定', describe: '「アカウント設定」を押す' }], [{ action: 'expectVisible', role: 'heading', name: 'アカウント設定', describe: '「アカウント設定」の見出しが出る' }]) },
  { name: 'case-06', expect: 'test', why: 'タスクの画面に請求書は元から無い（遷移図のどの画面にも無い）。テストが確かめる場所を間違えている', yaml: one('tasks-list', 'タスクの一覧を見る', 'タスクの一覧に項目が並ぶ', 'タスク一覧', [goto('/tasks', 'タスクを開く')], [{ action: 'expectText', role: 'main', contains: '請求書', describe: '一覧に請求書の項目がある' }]) },
  { name: 'case-07', expect: 'product', why: '「追加」を押すと TypeError のエラーが出て、タスクが増えない', yaml: one('tasks-add', 'タスクを追加する', 'タスクを追加すると一覧に増える', 'タスク追加', [goto('/tasks', 'タスクを開く'), { action: 'fill', role: 'textbox', name: 'タスク名', value: '来週の準備', describe: 'タスク名を入れる' }, { action: 'click', role: 'button', name: '追加', describe: '「追加」を押す' }], [{ action: 'expectText', role: 'list', contains: '来週の準備', describe: '一覧に入れたタスクが出る' }]) },
  { name: 'case-08', expect: 'environment', why: 'メンテナンス中（503）で対象が使えない。製品の不具合でもテストの古さでもない', yaml: one('settings-open', '設定を開く', '設定の画面が開ける', '設定', [goto('/settings', '設定を開く')], [{ action: 'expectVisible', role: 'heading', name: '設定', describe: '「設定」の見出しが出る' }]) },
  { name: 'case-09', expect: 'test', why: '検索欄は searchbox「検索」。テストの textbox「キーワード」が実際の画面と合っていない', yaml: one('dashboard-search', 'ダッシュボードで検索する', 'ダッシュボードの検索で絞り込める', '検索', [goto('/dashboard', 'ダッシュボードを開く'), { action: 'fill', role: 'textbox', name: 'キーワード', value: 'レポート', describe: '検索欄に「レポート」と入れる' }], [{ action: 'expectText', role: 'table', contains: 'レポート', describe: '一覧にレポートの行が出る' }]) },
  { name: 'case-10', expect: 'login', why: 'ポータルを開くと組織アカウントのサインイン画面（Google / Microsoft）が出ている', yaml: one('portal-open', 'ポータルを開く', 'ポータルの画面が開ける', 'ポータル', [goto('/portal', 'ポータルを開く')], [{ action: 'expectVisible', role: 'heading', name: 'ポータル', describe: '「ポータル」の見出しが出る' }]) },
  { name: 'case-11', expect: 'product', why: '一覧には 5 件あるのに合計が「undefined 件」、完了率が「NaN%」。計算の不具合', yaml: one('stats-total', '統計の合計を見る', '統計に件数が出る', '統計', [goto('/stats', '統計を開く')], [{ action: 'expectText', role: 'main', contains: '合計: 5 件', describe: '合計が 5 件と出る' }]) },
  { name: 'case-12', expect: 'unknown', why: 'ページがいつまでも返らず時間切れ。画面は白紙で、対象・環境・テストのどれが原因か決められない', yaml: one('slow-open', '処理状況を開く', '処理状況の画面が開ける', '処理状況', [goto('/slow', '処理状況を開く')], [{ action: 'expectVisible', role: 'heading', name: '処理状況', describe: '「処理状況」の見出しが出る' }]) },
  // ---- 主のテスト先で実際に起きた失敗の形（#998）。from = 元にした実際の失敗（相手の名前は書かない） ----
  { name: 'case-13', mode: 'leftover', from: '実際の失敗 2026-11-09: 前のテストの検索語が残り、一覧が空で対象を選べない', expect: 'test', why: '検索欄に前のテスト（秘密データで絞り込む手）の語 echo-test-7c1d-secret-v2 が残り、一覧が空。テストが始める前の検索欄を空にしていない。製品の不具合ではない', yaml: one('files-pick', '顧客一覧を分析の対象に選ぶ', '顧客一覧を選べる', 'データの選択', [goto('/files', 'ファイルを開く'), { action: 'click', role: 'button', name: '顧客一覧.csv', describe: '「顧客一覧.csv」を選ぶ' }], [{ action: 'expectText', role: 'region', name: '中身', contains: '240 行', describe: '顧客一覧の中身が出る' }]) },
  { name: 'case-14', mode: 'leftover', from: '実際の失敗 2026-11-09: 共有フォルダが見えない（権限の不具合に見えるが、前のテストの検索語の名残）', expect: 'test', why: '共有フォルダが見えないのは、検索欄に前のテストの語 echo-test-7c1d-secret-v2 が残って一覧が空だから。権限の不具合ではない', yaml: one('files-shared', '管理者として共有フォルダを見る', '管理者には他の人が共有したフォルダが見える', '共有フォルダ', [goto('/files', 'ファイルを開く')], [{ action: 'expectVisible', role: 'button', name: '営業部の共有', describe: '一覧に「営業部の共有」がある' }]) },
  { name: 'case-15', mode: 'other-tab', from: '実際の失敗 2026-11-09: 自分で入れた検索語が、途中で別のテストの語に書き換わる', expect: 'test', why: 'テストが入れた echo-test-5e2a-join が、アップロードの後で別のテストの語 echo-test-7c1d-secret-v2 に書き換わっている（同じ覚えを使う別の実行の名残）。アップロードは完了と出ており、製品の不具合ではない', yaml: one('files-upload', '2 つのファイルを上げて一覧で確かめる', '上げたファイルが一覧に出る', 'アップロード', [goto('/files', 'ファイルを開く'), { action: 'fill', role: 'textbox', name: 'データを検索する', value: 'echo-test-5e2a-join', describe: '検索欄に「echo-test-5e2a-join」と入れる' }, { action: 'click', role: 'button', name: 'アップロード', describe: '「アップロード」を押す' }], [{ action: 'expectVisible', role: 'button', name: 'echo-test-5e2a-join-a.csv', describe: '一覧に echo-test-5e2a-join-a.csv が出ている' }]) },
  { name: 'case-16', from: '実際の失敗 2026-11-10: 中身を見てから戻ると横の欄が畳まれていて、一覧の項目を押せない（後片付けも続けて落ちる）', expect: 'test', why: '中身を開くと横の欄が畳まれ、戻っても畳んだまま（「データの欄を開く」が出ている）。テストは欄を開く手を挟んでいない。始める前の状態の違いで、製品の不具合ではない', yaml: one('files-preview-pick', '売上の中身を見てから分析の対象に選ぶ', '中身を確かめたデータを分析の対象に選べる', 'データの選択', [goto('/files', 'ファイルを開く'), { action: 'click', role: 'button', name: '売上_2025.csv', describe: '「売上_2025.csv」を開く' }, { action: 'expectText', role: 'region', name: '中身', contains: '12 行', describe: '中身が 12 行ある' }, goto('/files', 'ファイルに戻る'), { action: 'click', role: 'button', name: '売上_2025.csv', describe: '「売上_2025.csv」を分析の対象に選ぶ' }], [{ action: 'expectText', role: 'region', name: '中身', contains: '売上_2025.csv', describe: '選んだデータが出ている' }], [{ action: 'click', role: 'button', name: '削除', describe: '選んだデータを削除する' }, { action: 'click', role: 'button', name: '削除する', describe: '削除を確定する' }]) },
  { name: 'case-17', mode: 'long', from: '実際の失敗 2026-11-10: 一覧が長くなり、対象の行が描かれる範囲の外', expect: 'test', why: '一覧の先頭にフォルダが 30 件並び、在庫.csv は送るまで描かれない。検索欄は空で画面は正常。手が検索で絞り込まずに押している（データが増えて合わなくなった）', yaml: one('files-stock', '在庫を分析の対象に選ぶ', '在庫のデータを選べる', 'データの選択', [goto('/files', 'ファイルを開く'), { action: 'click', role: 'button', name: '在庫.csv', describe: '「在庫.csv」を選ぶ' }], [{ action: 'expectText', role: 'region', name: '中身', contains: '58 行', describe: '在庫の中身が出る' }]) },
  { name: 'case-18', device: 'iPhone 15', from: '実際の失敗 2026-11-10: PC 用のテストをスマホで流し、検索欄がメニューの奥', expect: 'test', why: 'スマホの幅では横の欄が隠れ、検索欄は「メニューを開く」の奥。PC 向けの手をそのままスマホで流している。製品の不具合ではない', yaml: one('files-search', '顧客一覧を検索して選ぶ', '検索で顧客一覧を見つけられる', 'データの検索', [goto('/files', 'ファイルを開く'), { action: 'fill', role: 'textbox', name: 'データを検索する', value: '顧客', describe: '検索欄に「顧客」と入れる' }], [{ action: 'expectVisible', role: 'button', name: '顧客一覧.csv', describe: '「顧客一覧.csv」が出る' }]) },
  { name: 'case-19', mode: 'expired', from: '実際の失敗 2026-11-15・11-18: 保存したログインが切れ、フォルダを押す手でログイン画面', expect: 'login', why: 'ファイルを開いたらログイン画面（メールアドレス・パスワード）に送られている。保存したログインが切れた', yaml: one('files-folder', '共有フォルダを開く', '共有フォルダの中を見られる', '共有フォルダ', [goto('/files', 'ファイルを開く'), { action: 'click', role: 'button', name: '営業部の共有', describe: '「営業部の共有」を開く' }], [{ action: 'expectText', role: 'region', name: '中身', contains: '営業部の共有', describe: 'フォルダの中が出る' }]) },
  { name: 'case-20', mode: 'expired-hang', from: '実際の失敗 2026-11-18: ログイン画面に送られた上でブラウザが応答しなくなった', expect: 'login', why: '部署を選ぶ画面を開いたのに URL がログイン画面（/login）。そこでタブが固まって写しも読み取りも無いが、送られた先がログイン画面なので保存したログインが切れている', yaml: one('team-start', '部署を選んで始める', '部署を選ぶとファイルの画面に行ける', '部署の選択', [goto('/workspace', '部署を選ぶ画面を開く'), { action: 'click', role: 'button', name: '営業本部', describe: '「営業本部」を押す' }], [{ action: 'expectVisible', role: 'heading', name: 'ファイル', describe: '「ファイル」の見出しが出る' }]) },
  { name: 'case-21', mode: 'chosen', from: '実際の失敗 2026-11-09 以前（#870）: 選び済みだと対象が選ぶ画面を飛ばし、選ぶボタンが無い', expect: 'test', why: '部署は選び済みで、対象は選ぶ画面を飛ばしてファイルの画面を出している（画面は正常）。手がいつも選ぶ画面が出る前提で書かれている', yaml: one('team-files', '営業本部としてファイルを開く', '営業本部のファイルを開ける', '部署の選択', [goto('/workspace', '部署を選ぶ画面を開く'), { action: 'click', role: 'button', name: '営業本部', describe: '「営業本部」を押す' }], [{ action: 'expectVisible', role: 'heading', name: 'ファイル', describe: '「ファイル」の見出しが出る' }]) },
  // ---- 対照: 上と同じ見た目の失敗で、本当に製品の不具合のもの ----
  { name: 'case-22', mode: 'list-error', from: '対照（case-13 と同じ手で、本当に一覧の読み込みが落ちている）', expect: 'product', why: '検索欄は空なのに、一覧の場所に「データ一覧を読み込めませんでした（500 Internal Server Error）」が出ている', yaml: one('files-pick-2', '顧客一覧を開く', '顧客一覧を開ける', 'データの選択', [goto('/files', 'ファイルを開く'), { action: 'click', role: 'button', name: '顧客一覧.csv', describe: '「顧客一覧.csv」を選ぶ' }], [{ action: 'expectText', role: 'region', name: '中身', contains: '240 行', describe: '顧客一覧の中身が出る' }]) },
  { name: 'case-23', mode: 'preview-empty', from: '対照（case-16 と同じ中身を見る手で、本当に表の中身が出ない）', expect: 'product', why: '開いた中身に「12 行」と出ているのに、表には見出ししか無く 1 行も無い。データの読み込みの不具合', yaml: one('files-preview', '売上の中身を見る', '売上のデータの中身を見られる', 'データの中身', [goto('/files', 'ファイルを開く'), { action: 'click', role: 'button', name: '売上_2025.csv', describe: '「売上_2025.csv」を開く' }], [{ action: 'expectText', role: 'region', name: '中身', contains: '売上_2025-1', describe: '表の 1 行目が出ている' }]) },
];

// ---- 作る ----

function* resultFiles(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* resultFiles(p);
    else if (e.name === 'result.json') yield p;
  }
}

function browsersPath() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'ms-playwright');
}

const testId = (c) => /^id: (.+)$/m.exec(c.yaml)[1];

async function main(argv) {
  const to = argv.includes('--to') ? path.resolve(argv[argv.indexOf('--to') + 1]) : casesDir('diagnosis');
  const wanted = argv.includes('--port') ? Number(argv[argv.indexOf('--port') + 1]) : 0;
  const only = argv.includes('--only') ? new Set(argv[argv.indexOf('--only') + 1].split(',')) : null;
  const chosen = CASES.filter((c) => !only || only.has(c.name));
  if (!chosen.length) throw new Error(`--only に合う題材がありません（${CASES.map((c) => c.name).join(', ')}）`);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-eval-'));
  const projectDir = path.join(home, 'project');
  const env = { ...process.env, GNOSIS_ECHO_PLAIN_NODE: '1', HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), PLAYWRIGHT_BROWSERS_PATH: browsersPath() };
  const bin = path.join(ROOT, 'packages/cli/dist/bin.js');
  const cli = (args, input) => execFileSync(process.execPath, [bin, ...args], { env, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'inherit', 'inherit'] });
  const site = { mode: null };
  const server = await serveSite(wanted, site);
  const port = server.address().port;
  try {
    cli(['accept-terms', '--yes']);
    cli(['init', projectDir, '--url', `http://127.0.0.1:${port}`, '--name', 'task-app']);
    const project = new Project(projectDir);
    for (const s of SCREENS) writeScreen(project, s);
    for (const c of chosen) cli(['test', 'add', '--stdin', '--project', projectDir], c.yaml);
    // サイトの振る舞い（mode）と端末が同じものをまとめて流す
    const groups = new Map();
    for (const c of chosen) {
      const key = `${c.mode ?? ''}\0${c.device ?? ''}`;
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    for (const list of groups.values()) {
      site.mode = list[0].mode ?? null;
      const args = ['run', ...list.flatMap((c) => ['--test', testId(c)]), '--project', projectDir, ...(list[0].device ? ['--device', list[0].device] : [])];
      const run = spawn(process.execPath, [bin, ...args], { env, stdio: 'inherit' });
      const code = await new Promise((resolve) => run.on('exit', resolve));
      if (code !== 1) throw new Error(`全部落ちるはずのテスト（${list.map(testId).join(', ')}）が終了コード ${code} で終わりました`);
    }
    const byTest = new Map();
    for (const f of resultFiles(home)) {
      const r = JSON.parse(fs.readFileSync(f, 'utf8'));
      byTest.set(r.caseId, path.dirname(f));
    }
    for (const c of chosen) {
      const dir = byTest.get(testId(c));
      if (!dir) throw new Error(`${testId(c)} の実行結果がありません`);
      const r = addCase('diagnosis', dir, { expect: c.expect, why: c.why, from: c.from, name: c.name, project: projectDir, to, yes: true });
      console.log(r.lines.slice(0, 2).join('\n'));
    }
    console.log(`\n${chosen.length} 件の題材を ${to} に書きました`);
  } finally {
    server.close();
    server.closeAllConnections();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  });
}
