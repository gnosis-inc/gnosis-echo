// 環境ごとの値 {{env.X}}（#1072）: 書ける所の検査と、走らせる前の値のそろえ方
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { Project, planTest, resolveEnvValues, envValuesUsed, writeTestGraph, bindStep, ProjectConfig } from '../dist/index.js';

function project(steps, extra = {}) {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-env-`));
  p.writeConfig({ name: 'env', baseUrl: 'https://staging.test', ...extra });
  writeTestGraph(p, { id: 't', title: 'T', purpose: 'p', features: ['f'], nodes: [
    { id: 'a', steps },
    { id: 'c', after: ['a'], check: { confirms: 'f', causedBy: 'a', steps: [{ action: 'expectVisible', describe: 'd', text: 'x' }] } },
  ] });
  return p;
}

test('{{env.X}} は前の節が作らなくても、手のどの文字にも書ける', () => {
  const p = project([
    { action: 'goto', describe: '案件を開く', path: '/cases/{{env.CASE_ID}}' },
    { action: 'expectText', describe: '案件 {{env.CASE_ID}}', contains: '{{env.CASE_ID}}', selector: '#case-{{env.ORG}}' },
  ]);
  const { plan, problems } = planTest(p, 't');
  assert.deepEqual(problems, []);
  assert.deepEqual(envValuesUsed(plan), ['CASE_ID', 'ORG']);
  const bound = bindStep(plan.units[0].steps[1].step, { 'env.CASE_ID': '42', 'env.ORG': 'acme' });
  assert.equal(bound.contains, '42');
  assert.equal(bound.selector, '#case-acme');
});

test('秘密は {{}} で差し込めない（valueFrom へ案内する）', () => {
  for (const step of [
    { action: 'goto', describe: 'd', path: '/?k={{secret.BYPASS}}' },
    { action: 'fill', describe: '入れる', role: 'textbox', name: 'k', value: '{{secret.PW}}' },
  ]) {
    const { problems } = planTest(project([step]), 't');
    assert.ok(problems.some((m) => m.includes('valueFrom')), JSON.stringify(problems));
  }
});

test('値は環境変数 GNOSIS_ECHO_ENV_ → project.yaml の env の順。同名の環境変数は読まず、足りなければ入れ先を返す', () => {
  const p = project([{ action: 'goto', describe: 'd', path: '/{{env.CASE_ID}}/{{env.ORG}}/{{env.MISSING}}' }], { env: { CASE_ID: 1, ORG: 'acme' } });
  const { plan } = planTest(p, 't');
  const env = p.readConfig().env;
  assert.deepEqual(env, { CASE_ID: '1', ORG: 'acme' });
  const r = resolveEnvValues(plan, env, { GNOSIS_ECHO_ENV_CASE_ID: '777', CASE_ID: 'ignored', MISSING: 'not-read' });
  assert.deepEqual(r.values, { 'env.CASE_ID': '777', 'env.ORG': 'acme' });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /GNOSIS_ECHO_ENV_MISSING/);
});

test('project.yaml の env の名前は環境変数に使える形だけ', () => {
  assert.throws(() => ProjectConfig.parse({ name: 'x', baseUrl: '', env: { 'a-b': '1' } }));
});

test('伏せる口: 秘密そのものが {{ }} を含んでも素通りさせず、ふつうの {{名前}} の参照は残す', async () => {
  const { createMailRedactor } = await import('../dist/index.js');
  const r = createMailRedactor();
  r.capture('{{example-password}}');
  r.capture('pw-7f3a9c');
  assert.deepEqual(r.redact({ error: 'typed {{example-password}} and pw-7f3a9c into {{user}}', status: 'passed' }), { error: 'typed [redacted] and [redacted] into {{user}}', status: 'passed' });
});
