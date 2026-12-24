import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, ProjectConfig, writeScreen, readScreen, addInsight, loadModel, withoutLocalInsights } from '@gnosis-echo/core';
import { AiOutputLimitError, type AiProvider, type StructuredRequest } from './ai-provider.ts';
import { diagnoseFailure, diagnosisText, judgeFailure, resolveDiagnosis } from './failure-diagnosis.ts';

function setup(t: { after: (fn: () => void) => void }, git = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-diagnosis-'));
  if (git) execFileSync('git', ['init', '-q', root]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '診断', baseUrl: 'http://localhost:1', accounts: [] }));
  writeScreen(p, { id: 's-start', title: '開始', path: '/', start: true, hands: [] });
  writeScreen(p, { id: 's-home', title: 'ホーム', path: '/home', hands: [{ id: 'h-select', title: '選択', kind: 'op', steps: [{ action: 'click', role: 'button', name: '選択', describe: '選択' }] }] });
  const dir = p.caseResultDir('r-1', 't-1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'failure.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lV8AAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ caseId: 't-1', title: '選択', status: 'failed', startedAt: '2026-10-22', finishedAt: '2026-10-22', steps: [{ index: 0, action: 'click', describe: '選択', status: 'failed', tStartMs: 0, tEndMs: 10, handId: 'h-select', aria: '- heading ホーム', url: 'http://localhost:1/home', screenshot: 'failure.png', error: 'Timeout' }] }));
  return p;
}

const answer = { category: 'test', summary: '選択が二重になっています', evidence: '既にホーム画面です', fixes: [{ handId: 'h-select', toScreenId: 's-start', changes: ['テナント選択'], reason: '選択前の画面から始める' }] };
function ai(value: unknown, inspect?: (r: StructuredRequest) => void): AiProvider {
  return { label: 'fake', model: 'fake', structured: async (r) => { inspect?.(r); return { refused: false, text: JSON.stringify(value) }; }, turn: async () => { throw new Error('unused'); } };
}

test('画面を根拠に判定し、承認まで遷移図は変更しない。適用後も失敗を保持する', async (t) => {
  const p = setup(t);
  addInsight(p, { on: 's-home', kind: 'danger', effect: 'allow', title: '秘密の未確認許可', source: { by: 'ai' } });
  await diagnoseFailure(p, 'r-1', 't-1', ai(answer, (r) => {
    assert.match(r.text, /heading ホーム/);
    assert.equal(r.attachments?.[0].kind, 'image');
    assert.doesNotMatch(r.text, /秘密の未確認許可/);
  }));
  assert.equal(readScreen(p, 's-home').hands.length, 1);
  assert.equal(p.readCaseResult('r-1', 't-1')?.diagnosis?.status, 'pending');
  resolveDiagnosis(p, 'r-1', 't-1', 'apply');
  assert.equal(readScreen(p, 's-home').hands.length, 0);
  assert.deepEqual(readScreen(p, 's-start').hands[0].changes, ['テナント選択']);
  assert.equal(p.readCaseResult('r-1', 't-1')?.status, 'failed');
  assert.equal(p.readCaseResult('r-1', 't-1')?.diagnosis?.status, 'applied');
  assert.throws(() => resolveDiagnosis(p, 'r-1', 't-1', 'apply'), /対応済み/);
});

test('判定の中止は AI の返事を待たず、遅れて返った案を保存しない', async (t) => {
  const p = setup(t);
  let resolve!: (value: { refused: false; text: string }) => void;
  const provider = ai(answer);
  let calls = 0;
  provider.structured = () => { calls++; return new Promise((r) => { resolve = r; }); };
  const abort = new AbortController();
  const first = diagnoseFailure(p, 'r-1', 't-1', provider, abort.signal);
  const second = diagnoseFailure(p, 'r-1', 't-1', provider);
  assert.equal(calls, 1);
  abort.abort();
  await first; await second;
  resolve({ refused: false, text: JSON.stringify(answer) });
  await new Promise((r) => setImmediate(r));
  assert.equal(p.readCaseResult('r-1', 't-1')?.diagnosis, undefined);
  assert.equal(p.readCaseResult('r-1', 't-1')?.status, 'failed');
});

test('実行時の定義から作った修正案で、後から編集された手を上書きしない', async (t) => {
  const p = setup(t);
  fs.writeFileSync(path.join(p.caseResultDir('r-1', 't-1'), 'plan.json'), JSON.stringify({ model: loadModel(p).model, units: [] }));
  const screen = readScreen(p, 's-home');
  screen.hands[0].title = '人が書き直した';
  writeScreen(p, screen);
  await diagnoseFailure(p, 'r-1', 't-1', ai(answer));
  assert.throws(() => resolveDiagnosis(p, 'r-1', 't-1', 'apply'), /変更されています/);
  assert.equal(readScreen(p, 's-home').hands[0].title, '人が書き直した');
  assert.equal(readScreen(p, 's-start').hands.length, 0);
});

test('実行計画の手と読み直した手を同じ形で比べる。この PC だけの気づきや手書きの insights: [] では断らない', async (t) => {
  const p = setup(t);
  addInsight(p, { on: 'h-select', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' } });
  // 実行計画には withoutLocalInsights を通した手が残る。さらに人が insights: [] を手で書いていた
  const planned = withoutLocalInsights(loadModel(p).model);
  planned.screens = planned.screens.map((s) => ({ ...s, hands: s.hands.map((h) => ({ ...h, insights: [] })) }));
  fs.writeFileSync(path.join(p.caseResultDir('r-1', 't-1'), 'plan.json'), JSON.stringify({ model: planned, units: [] }));
  await diagnoseFailure(p, 'r-1', 't-1', ai(answer));
  resolveDiagnosis(p, 'r-1', 't-1', 'apply');
  assert.deepEqual(readScreen(p, 's-start').hands[0].changes, ['テナント選択']);
  assert.equal(readScreen(p, 's-start').hands[0].insights?.[0].kind, 'security', '手元の気づきは手と一緒に移る');
});

test('手元の気づきごと手を移すとき、手元に書けなければ遷移図も変えず未適用のまま', async (t) => {
  const p = setup(t, true);
  addInsight(p, { on: 'h-select', kind: 'security', effect: 'info', title: 'Cookie の属性', source: { by: 'echo' } });
  await diagnoseFailure(p, 'r-1', 't-1', ai(answer));
  // 後から除外が効かなくなった（!_local/）
  fs.appendFileSync(path.join(p.root, '.gitignore'), '!_local/\n');
  assert.throws(() => resolveDiagnosis(p, 'r-1', 't-1', 'apply'), /git/);
  assert.equal(p.readCaseResult('r-1', 't-1')?.diagnosis?.status, 'pending');
  assert.equal(readScreen(p, 's-home').hands[0].insights?.[0].kind, 'security');
  assert.equal(readScreen(p, 's-start').hands.length, 0);
});

test('AI を使えない理由を渡すと、未設定でなくその理由を結果に残す', async (t) => {
  const p = setup(t);
  await diagnoseFailure(p, 'r-1', 't-1', null, undefined, 'キーを読めません');
  assert.equal(p.readCaseResult('r-1', 't-1')!.diagnosisError, 'キーを読めません');
  assert.equal(p.readCaseResult('r-1', 't-1')?.status, 'failed');
});

test('却下は定義を変更しない。AI が無い・応答不正でも実行結果を失わない', async (t) => {
  const p = setup(t);
  await diagnoseFailure(p, 'r-1', 't-1', null);
  assert.match(p.readCaseResult('r-1', 't-1')!.diagnosisError!, /未設定/);
  await diagnoseFailure(p, 'r-1', 't-1', ai({ ...answer, fixes: [{ ...answer.fixes[0], toScreenId: 's-absent' }] }));
  assert.equal(p.readCaseResult('r-1', 't-1')?.status, 'failed');
  assert.equal(p.readCaseResult('r-1', 't-1')?.diagnosis, undefined);
  await diagnoseFailure(p, 'r-1', 't-1', ai(answer));
  resolveDiagnosis(p, 'r-1', 't-1', 'reject');
  assert.equal(readScreen(p, 's-home').hands.length, 1);
  assert.equal(p.readCaseResult('r-1', 't-1')?.diagnosis?.status, 'rejected');
});

test('製品・ログイン・環境の失敗をテストの修正に置き換えない', async (t) => {
  for (const category of ['product', 'login', 'environment', 'unknown']) {
    const p = setup(t);
    await diagnoseFailure(p, 'r-1', 't-1', ai({ ...answer, category }));
    assert.deepEqual(p.readCaseResult('r-1', 't-1')?.diagnosis?.fixes, []);
    assert.equal(p.readCaseResult('r-1', 't-1')?.status, 'failed');
  }
});

test('diagnosisText はスマホで流した実行にだけ端末（名前・幅）を載せる', (t) => {
  const p = setup(t);
  const { model } = loadModel(p);
  const result = p.readCaseResult('r-1', 't-1')!;
  assert.equal(diagnosisText(result, model).device, undefined);
  assert.equal(diagnosisText({ ...result, device: 'pc' }, model).device, undefined);
  assert.deepEqual(diagnosisText({ ...result, device: 'iPhone 15' }, model).device, { name: 'iPhone 15', width: 393, height: 659, touch: true });
  // 失敗した節が on で端末を決めていれば、実行全体の端末より先（実行全体に端末が無くてもスマホと伝わる）
  const failedKey = result.steps.find((x) => x.status === 'failed')?.sourceNode ?? 'u-1';
  const withUnit = (device: 'pc' | 'Pixel 7', run?: 'iPhone 15') => diagnosisText({ ...result, device: run, steps: result.steps.map((x) => ({ ...x, sourceNode: failedKey })), units: [{ key: failedKey, title: 'u', kind: 'op', account: 'default', device, status: 'failed' }] }, model).device;
  assert.equal(withUnit('Pixel 7')?.name, 'Pixel 7');
  assert.equal(withUnit('Pixel 7', 'iPhone 15')?.name, 'Pixel 7');
  assert.equal(withUnit('pc', 'iPhone 15'), undefined);
});

test('judgeFailure は材料をそのまま AI に渡し、遷移図に無い手の修正案は投げる（書き込みはしない）', async (t) => {
  const p = setup(t);
  const { model } = loadModel(p);
  const result = p.readCaseResult('r-1', 't-1')!;
  const sent = diagnosisText(result, model);
  assert.equal(sent.failed?.aria, '- heading ホーム');
  assert.equal(sent.steps[0].aria, undefined);
  let seen: StructuredRequest | undefined;
  const good = await judgeFailure(ai(answer, (r) => { seen = r; }), { sent, model, screenshot: Buffer.from('png') }, 'SYSTEM');
  assert.equal(seen?.system, 'SYSTEM');
  assert.equal(seen?.attachments?.[0].kind, 'image');
  assert.equal(JSON.parse(seen!.text).title, '選択');
  assert.equal(good.fixes[0].fromScreenId, 's-home');
  assert.equal(good.fixes[0].before, JSON.stringify(readScreen(p, 's-home').hands[0]));
  await assert.rejects(judgeFailure(ai({ ...answer, fixes: [{ handId: 'h-none', reason: 'x', changes: [] }] }), { sent }, 'SYSTEM'), /修正案の手が無い/);
  await assert.rejects(judgeFailure({ ...ai(answer), structured: async () => ({ refused: true }) }, { sent }, 'SYSTEM'), /判定を返しません/);
  assert.equal(readScreen(p, 's-home').hands.length, 1);
});

test('出力が上限で切れたら、短く頼み直して 1 回だけ再試行する。2 回切れたら投げる', async (t) => {
  const p = setup(t);
  const calls: string[] = [];
  const flaky: AiProvider = { label: 'fake', model: 'fake', turn: async () => { throw new Error('unused'); }, structured: async (r) => {
    calls.push(r.system);
    if (calls.length === 1) throw new AiOutputLimitError('cut');
    return { refused: false, text: JSON.stringify(answer) };
  } };
  await diagnoseFailure(p, 'r-1', 't-1', flaky);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /短く答えてください/);
  assert.equal(p.readCaseResult('r-1', 't-1')?.diagnosis?.status, 'pending');
  const always: AiProvider = { ...flaky, structured: async () => { throw new AiOutputLimitError('cut'); } };
  await assert.rejects(() => judgeFailure(always, { sent: diagnosisText({ title: 'x', steps: [] }, loadModel(p).model), model: loadModel(p).model }, 's'), AiOutputLimitError);
});
