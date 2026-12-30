// スマホへ送る変更の判断待ちと、その記録（#1440）
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { newChange, saveChange } from './changes.ts';
import { changeUrl } from './github.ts';
import { newPastShots, pendingVerdicts } from './phone-verdict.ts';
import { reviewTargetPending } from './state.ts';
import { readReview, recordSeenVerdict, saveReview } from './store.ts';
import type { ReviewEvidence, ReviewPr, ReviewRun, ReviewTarget } from './types.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const JPEG = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')}`;
const pr = (sha: string): ReviewPr => ({ url: changeUrl(sha), repo: '', number: 0, title: '並びを変える', head: sha, base: C, ancestor: C, merged: false, state: 'open', change: { branch: 'feat/x' }, files: [{ path: 'src/x.ts', status: 'modified' }] });
const shot = (sha: string, at: string, known: boolean): ReviewEvidence => ({ id: randomUUID(), side: 'after', url: 'http://localhost:3000/list', at, account: 'default', role: '', data: '', sha: known ? sha : '', versionSource: known ? 'user' : 'unknown', image: JPEG, width: 10, height: 10, conditions: '', history: [] } as unknown as ReviewEvidence);

const screen = { id: 'list', name: '一覧', path: '/list', sources: ['src/x.ts'], steps: '開く', expected: '新しい順に並ぶ' };

function save(root: string, sha: string, at: string, o: { known?: boolean; observed?: 'expected' | 'different' } = {}): ReviewRun {
  const e = shot(sha, at, o.known === true);
  const target = {
    ...screen, reasons: ['src/x.ts'], evidence: [e],
    results: [{ state: 'judgement', observed: o.observed ?? 'different', actual: '古い順だった', at, evidence: [e.id], method: 'ai', versionSource: 'unknown' }],
  } as unknown as ReviewTarget;
  return saveReview(root, { id: randomUUID(), at, pr: pr(sha), settings: { after: 'http://localhost:3000', afterSha: o.known ? sha : '', role: 'default', data: '', screens: [screen] }, targets: [target], unmapped: [] });
}
function temp(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-phone-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const idle = () => false;

test('判断待ち: AI が見終わった画面が、前の版で撮った写真つきで出る。判断を付けると消え、PC に残る', (t) => {
  const root = temp(t);
  const old = save(root, B, '2026-12-01T00:00:00.000Z');
  const run = save(root, A, '2026-12-20T00:00:00.000Z');
  saveChange(root, { ...newChange(pr(A), root, 'http://localhost:3000', 'ui'), run: run.id });
  const past = newPastShots();
  assert.deepEqual(pendingVerdicts(root, past, (id) => id === run.id), [], '確かめている最中は出さない');
  const [p, ...rest] = pendingVerdicts(root, past, idle);
  assert.equal(rest.length, 0);
  assert.equal(p!.observed, 'different');
  assert.equal(p!.expected, '新しい順に並ぶ');
  assert.equal(p!.before?.at, old.at);
  assert.equal(p!.after.at, '2026-12-20T00:00:00.000Z');

  assert.throws(() => recordSeenVerdict(readReview(root, run.id), 'list', '2026-12-19T00:00:00.000Z', 'expected', ''), /終了した/, '見た結果より後に別の結果が付いた');
  saveReview(root, recordSeenVerdict(readReview(root, run.id), 'list', p!.resultAt, 'different', '並びが逆'));
  assert.deepEqual(pendingVerdicts(root, past, idle), []);
  const target = readReview(root, run.id).targets[0]!;
  assert.equal(target.results.at(-1)!.state, 'judgement', '版が分からない判断を成功・失敗に数えない');
  const { observed, actual, method, versionSource } = target.results.at(-1)!;
  assert.deepEqual({ observed, actual, method, versionSource }, { observed: 'different', actual: '並びが逆', method: 'manual', versionSource: 'unknown' });
  assert.equal(reviewTargetPending(target), false, '残りの確認に戻らない');
});

test('版が分かっている写真なら、想定どおり / 異なる として残す', (t) => {
  const root = temp(t);
  const run = save(root, A, '2026-12-20T00:00:00.000Z', { known: true });
  saveReview(root, recordSeenVerdict(readReview(root, run.id), 'list', run.at, 'expected', ''));
  const target = readReview(root, run.id).targets[0]!;
  assert.equal(target.results.at(-1)!.state, 'expected');
  assert.equal(target.results.at(-1)!.actual, 'スマホで画面を見て判断しました', 'AI の観測と違う判断には、AI の文を付けない');
  assert.equal(reviewTargetPending(target), false, '版が分かる判断でも、残りの確認に戻らない');
  const same = recordSeenVerdict(save(root, B, '2026-12-21T00:00:00.000Z'), 'list', '2026-12-21T00:00:00.000Z', 'different', ' ');
  assert.equal(same.targets[0]!.results.at(-1)!.actual, '古い順だった', '一言が無ければ AI が見たことを引き継ぐ');
});

test('PC で「見た」を付けた画面・終わった確認は出さない', (t) => {
  const root = temp(t);
  const run = save(root, A, '2026-12-20T00:00:00.000Z');
  const change = saveChange(root, { ...newChange(pr(A), root, 'http://localhost:3000', 'ui'), run: run.id, seen: ['list'] });
  assert.deepEqual(pendingVerdicts(root, newPastShots(), idle), []);
  saveChange(root, { ...change, seen: [] });
  assert.equal(pendingVerdicts(root, newPastShots(), idle).length, 1);
  saveReview(root, { ...run, ended: { at: run.at, reason: '終わり', unresolved: 0 } });
  assert.deepEqual(pendingVerdicts(root, newPastShots(), idle), []);
});

test('まとめて確かめた変更は、同じ画面を 1 回だけ聞く。どれかで「見た」を付ければ出さない（#1701）', (t) => {
  const root = temp(t);
  const run = save(root, A, '2026-12-20T00:00:00.000Z');
  const [one] = [A, B, C].map((sha) => saveChange(root, { ...newChange(pr(sha), root, 'http://localhost:3000', 'watch'), run: run.id, batch: ['#1', '#2', '#3'] }));
  assert.equal(pendingVerdicts(root, newPastShots(), idle).length, 1);
  saveChange(root, { ...one!, seen: ['list'] });
  assert.deepEqual(pendingVerdicts(root, newPastShots(), idle), []);
});
