// 英語化の抜け（../../../scripts/i18n-check.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { i18nProblems } from '../../../scripts/i18n-check.mjs';
import { CORE_PARTS as PARTS } from '../dist/i18n.js';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');

/** 日本語のままでよいもの（画面に出さない・日本語の入力を読むための文字列）。相対パスごとに、その文字列を含む断片 */
const ALLOW = {
  // 対象のページ・人の入力・前の版のデータの日本語を読む（言語に関わらず日本語のサイトもある）
  'file-text.ts': ['/[ 　\\r]+/g'],
  'history-ai.ts': ['/「(.+?)」に入力する/'],
  'model-reflect.ts': ['/「(.+?)」に入力する/'],
  'model-text.ts': ['/[\\s　、,]+/'],
  // 押すと戻れなさそうなボタンの名前（日本語のサイトも読む）
  'site-map.ts': ['/[\\s　、,]+/', '削除|消去|消す|送信|保存|登録|作成|追加|新規|実行|開始|購入|支払|決済|ログアウト|サインアウト|退会|解除|停止|中止|アップロード|投稿|公開|承認|却下|リセット|変更|更新|編集|招待|'],
  'report.ts': ['/する$/'],
  // コードの後のボタンが送信でないか（日本語のサイトの再送・別の方法）と、新規登録のボタンの名前（登録をログインの手順として覚えない）
  'login-recipe.ts': ['再送|送り直|別の方法|ほかの方法|他の方法|戻る|キャンセル|', '新規登録|会員登録|ユーザー登録|アカウント(?:を)?作成|^登録(?:する)?$|登録して'],
  'recorder-script.ts': ['ワンタイム|認証コード|確認コード|検証コード|セキュリティコード', '// 経路の自動再生中は記録しない', '// IME の変換中', '// 離した後に出る click は操作ではない', '// 文字の範囲選択'],
  // メールの本文からログインのコードらしい日本語の近くの数字を取り出す（画面に出さない。日本語のメールを読む）
  'inbox.ts': ['コード|ワンタイム|パスコード|暗証|認証|確認|本人確認|セキュリティ', 'コード|ワンタイム|パスコード|暗証|認証(?:コード)?|確認(?:コード)?', '年', '月', '日'],
  // 入力欄の見分け（日本語の欄名）と、わざと日本語にしてあるテスト用のデータ
  'testdata.ts': ['*'],
  // 日本語のページの欄の名前・ボタンの文字から、ログインの欄・登録・送信を見分ける（ページの文字を読む入力）
  'login-form-script.ts': ['*'],
  // ランナーが残した日本語のエラー文を読んで、落ちた理由を分ける（画面に出さない。前に日本語で流した記録も読む）
  'failure-patterns.ts': ['*'],
  // テストの文（日本語で書かれる）から、秘密の語とその後ろの値を見分ける
  // 表の「新機能」列の真の印（日本語の表を読む）
};

const p = i18nProblems({ roots: [src], skip: ['blocked-sites-list.ts', 'task-prompts.ts'], parts: PARTS, shared: {}, allow: ALLOW });

for (const [name, list] of Object.entries(p)) {
  test(`core の英語化: ${name} が無い`, () => assert.deepEqual(list, []));
}

test('t: GNOSIS_ECHO_LANG が en のときだけ英語。辞書に無ければ日本語のまま、{名前} を差し込む', async () => {
  const { makeT, setLang } = await import('../dist/i18n.js');
  const { t, tc } = makeT({ x: { 中止: 'Stop', '中止#status': 'Stopped', '{n} 件': '{n} items' } });
  setLang('en');
  assert.equal(t('中止'), 'Stop');
  assert.equal(tc('status', '中止'), 'Stopped');
  assert.equal(tc('other', '中止'), 'Stop');
  assert.equal(t('{n} 件', { n: 3 }), '3 items');
  assert.equal(t('無い文 {n}', { n: 1 }), '無い文 1');
  setLang('ja');
  assert.equal(t('中止'), '中止');
  assert.equal(t('{n} 件', { n: 3 }), '3 件');
});
