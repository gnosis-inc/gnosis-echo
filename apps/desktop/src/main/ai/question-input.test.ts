import test from 'node:test';
import assert from 'node:assert/strict';
import { readQuestionInput } from './question-input.ts';

test('画像のように閉じタグのない choices パラメータが question に混入しても復元する', () => {
  assert.deepEqual(readQuestionInput('調査結果です。\nどう進めましょうか。 </question>\n<parameter name="choices">["A) 既存チャットで確認", "B) 分析を実行", "C) Web検索のみ", "D) その他"]', undefined), {
    question: '調査結果です。\nどう進めましょうか。',
    choices: ['A) 既存チャットで確認', 'B) 分析を実行', 'C) Web検索のみ', 'D) その他'],
  });
});

test('閉じた XML パラメータも復元し、構造化された choices があれば優先する', () => {
  assert.deepEqual(readQuestionInput('<parameter name="question">続けますか？</parameter><parameter name="choices">["はい", "いいえ"]</parameter>', ['続ける']), {
    question: '続けますか？', choices: ['続ける'],
  });
});

test('通常の質問・コード・HTML は削らない', () => {
  const text = '<question> のタグと <button> を表示しますか？';
  assert.deepEqual(readQuestionInput(text, ['はい']), { question: text, choices: ['はい'] });
});

test('壊れた配列や後続の別パラメータを推測せず、再送を求める', () => {
  for (const tail of ['["はい",', '[1, 2]', '["はい"]</parameter><parameter name="refs">["e1"]']) {
    const text = `質問</question><parameter name="choices">${tail}`;
    const result = readQuestionInput(text, undefined);
    assert.ok(result.error);
    assert.equal(result.question, text);
  }
});
