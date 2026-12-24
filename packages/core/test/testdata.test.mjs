import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldKind, valueFor } from '../dist/index.js';

const now = new Date(2026, 9, 25);

test('種類の見分け: type 属性 → 名前の語 → 既定', () => {
  assert.equal(fieldKind({ tag: 'input', type: 'email' }), 'email');
  assert.equal(fieldKind({ tag: 'input', type: 'text', label: 'メールアドレス' }), 'email');
  assert.equal(fieldKind({ tag: 'input', type: 'text', name: 'user_tel' }), 'tel');
  assert.equal(fieldKind({ tag: 'input', type: 'text', placeholder: 'フリガナ' }), 'kana');
  assert.equal(fieldKind({ tag: 'input', type: 'text', id: 'company_name' }), 'company');
  assert.equal(fieldKind({ tag: 'input', type: 'text', label: '氏名' }), 'name');
  assert.equal(fieldKind({ tag: 'textarea', type: '' }), 'textarea');
  assert.equal(fieldKind({ tag: 'select', type: '' }), 'select');
  assert.equal(fieldKind({ tag: 'input', type: 'text' }), 'text');
});

test('正常な値は形が合い、maxLength を守る。seq で変わる', () => {
  assert.match(valueFor({ tag: 'input', type: 'email' }, 'normal', 0), /^test\+1@example\.test$/);
  assert.equal(valueFor({ tag: 'input', type: 'date' }, 'normal', 0, now), '2026-11-01');
  assert.notEqual(valueFor({ tag: 'input', type: 'text', label: '氏名' }, 'normal', 0), valueFor({ tag: 'input', type: 'text', label: '氏名' }, 'normal', 1));
  assert.equal(valueFor({ tag: 'input', type: 'text', maxLength: 3, label: '住所' }, 'normal', 0).length, 3);
  assert.equal(valueFor({ tag: 'select', type: '', options: ['', '東京', '大阪'] }, 'normal', 0), '東京');
});

test('境界の値は上限いっぱい、壊れた値は形が崩れている', () => {
  assert.equal(valueFor({ tag: 'input', type: 'text', maxLength: 10 }, 'edge', 0).length, 10);
  assert.equal(valueFor({ tag: 'input', type: 'text' }, 'edge', 0).length, 255);
  assert.equal(valueFor({ tag: 'input', type: 'number', max: '99' }, 'edge', 0), '99');
  assert.equal(valueFor({ tag: 'input', type: 'email' }, 'broken', 0), 'not-an-email@');
  assert.equal(valueFor({ tag: 'input', type: 'number' }, 'broken', 0), '-1');
  assert.match(valueFor({ tag: 'input', type: 'text' }, 'broken', 0), /OR 1=1/);
  assert.equal(valueFor({ tag: 'input', type: 'text', maxLength: 5 }, 'broken', 4).length, 5);
});
