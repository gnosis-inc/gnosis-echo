// billing の本文の検査（GET /v1/workspaces/<id>/billing）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billingStatusProblem } from '../dist/index.js';

const ok = {
  plan: 'team',
  status: 'past_due',
  active: true,
  until: '2026-12-08T00:00:00Z',
  customer: true,
  canManage: false,
  plans: [{ id: 'team', name: 'Team', features: ['storage', 'mail'], price: { amount: 5000, currency: 'jpy', interval: 'month' } }],
};

test('サーバーの返す形を受ける', () => {
  assert.equal(billingStatusProblem(ok), null);
  assert.equal(billingStatusProblem({ ...ok, plan: null, status: 'none', until: undefined, plans: [] }), null);
});

test('形の違う本文は何が違うかを返す', () => {
  for (const bad of [null, [], { ...ok, plan: 1 }, { ...ok, status: '' }, { ...ok, active: 'yes' }, { ...ok, until: 'someday' }, { ...ok, plans: [{ id: 'x', name: 'X', features: ['ai'] }] }, { ...ok, plans: [{ id: 'x', name: 'X', features: [], price: { amount: '5000' } }] }]) {
    assert.notEqual(billingStatusProblem(bad), null, JSON.stringify(bad));
  }
});
