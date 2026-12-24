// ログインのメールのコードの取り出し・候補選び・伏せ字（#585）。
// 入れるのは候補が 1 つのときだけ。日付・時刻・電話・URL の中の数字は拾わない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractLoginCodes, pickLoginCode, maskCodes } from '../dist/index.js';

const msg = (over = {}) => ({ from: 'noreply@example.com', to: 'me@example.com', subject: '', at: new Date(), text: '', ...over });

test('コードらしい語の近くの 4〜8 桁を取り出す（空白・ハイフン区切りも 1 つ）', () => {
  assert.deepEqual(extractLoginCodes('認証コードは 482913 です'), ['482913']);
  assert.deepEqual(extractLoginCodes('Your verification code is 123456.'), ['123456']);
  assert.deepEqual(extractLoginCodes('code: 1234'), ['1234']);
  assert.deepEqual(extractLoginCodes('ワンタイムパスワード 12345678 を入力'), ['12345678']);
  assert.deepEqual(extractLoginCodes('Your code is 482 913'), ['482913']);
  assert.deepEqual(extractLoginCodes('確認コード 123-456'), ['123456']);
});

test('コードらしい語が無い数字は拾わない', () => {
  assert.deepEqual(extractLoginCodes('ご注文番号 482913 を承りました'), []);
  assert.deepEqual(extractLoginCodes('残り 3 個です。合計 4980 円'), []);
});

test('日付・時刻・電話番号・郵便番号・URL の中の数字は外す', () => {
  // 近くに「コード」があっても、日付・時刻・電話・URL は候補にしない
  assert.deepEqual(extractLoginCodes('認証コードの有効期限は 2026-01-02 12:34 です'), []);
  assert.deepEqual(extractLoginCodes('確認のお電話は 03-1234-5678 まで'), []);
  assert.deepEqual(extractLoginCodes('確認はこちら https://example.com/verify?code=445566'), []);
  assert.deepEqual(extractLoginCodes('認証は 2026年1月2日 に完了しました'), []);
});

test('4 桁の西暦らしい数字は、すぐ前に強いコード語が無ければ外す', () => {
  assert.deepEqual(extractLoginCodes('認証が 2026 年に更新されます'), []);
  assert.deepEqual(extractLoginCodes('コード: 2026'), ['2026']); // 強い語＋記号ならコード扱い
  assert.deepEqual(extractLoginCodes('your code is 2026'), ['2026']);
});

test('候補が 1 つのときだけ ok（新しい順に渡す）', () => {
  const only = pickLoginCode([msg({ subject: 'ログイン', text: '認証コードは 482913 です' })]);
  assert.equal(only.ok, true);
  assert.equal(only.code, '482913');
});

test('候補が 0 なら none、2 つ以上なら ambiguous', () => {
  const none = pickLoginCode([msg({ text: 'ようこそ。ご登録ありがとうございます' })]);
  assert.deepEqual(none, { ok: false, reason: 'none', candidates: [] });

  const two = pickLoginCode([
    msg({ text: '認証コードは 111111 です' }),
    msg({ text: 'another code 222222' }),
  ]);
  assert.equal(two.ok, false);
  assert.equal(two.reason, 'ambiguous');
  assert.deepEqual(two.candidates.sort(), ['111111', '222222']);
});

test('同じコードの再送（複数メール・同じ値）は 1 つとして ok、新しい方のメールを返す', () => {
  const newer = msg({ subject: '再送', text: 'code 333333' });
  const older = msg({ subject: '最初', text: 'code 333333' });
  const r = pickLoginCode([newer, older]); // readInbox は新しい順
  assert.equal(r.ok, true);
  assert.equal(r.code, '333333');
  assert.equal(r.message.subject, '再送');
});

test('from / subject / to で絞る', () => {
  const messages = [
    msg({ from: 'security@a.example', subject: 'A の確認コード', text: 'code 444444' }),
    msg({ from: 'security@b.example', subject: 'B の確認コード', text: 'code 555555' }),
  ];
  const r = pickLoginCode(messages, { from: 'b.example' });
  assert.equal(r.ok, true);
  assert.equal(r.code, '555555');
});

test('maskCodes はコードを桁数ぶんの ● に、日付などは残す', () => {
  assert.equal(maskCodes('認証コードは 482913 です'), '認証コードは ●●●●●● です');
  assert.equal(maskCodes('期限は 2026-01-02 まで、残り 3 件'), '期限は 2026-01-02 まで、残り 3 件');
});
