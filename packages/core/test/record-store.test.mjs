// 実行記録（誰が・どこで・いつ・どの定義で・どの環境に・どうだった）の保存と導出。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Project,
  RecordStore,
  actorLabel,
  evidenceLocation,
  evidenceOfCaseDir,
  migrateLegacyRuns,
  actorOf,
  hostOf,
  latestStatusByTest,
  loadOrCreateIdentity,
  saveIdentity,
} from '../dist/index.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-records-'));

test('identity: 無ければ作り、次回も同じ id。名前と PC の名前は後から変えられる', () => {
  const dir = tmp();
  const a = loadOrCreateIdentity(dir);
  const b = loadOrCreateIdentity(dir);
  assert.equal(a.actorId, b.actorId);
  assert.equal(a.hostId, b.hostId);
  assert.ok(a.hostLabel.length > 0, 'PC の名前はホスト名で埋まる');
  const c = saveIdentity(dir, { name: '  山田 ', hostLabel: '山田の MacBook' });
  assert.equal(c.name, '山田');
  assert.equal(c.hostLabel, '山田の MacBook');
  assert.deepEqual(actorOf(c), { kind: 'local', id: a.actorId, name: '山田' });
  assert.deepEqual(hostOf(c, 'cli'), { kind: 'cli', id: a.hostId, label: '山田の MacBook' });
  // 名前を空にすると消える → 表には PC の名前が出る
  const d = saveIdentity(dir, { name: '' });
  assert.equal(d.name, undefined);
  assert.equal(actorLabel(actorOf(d), hostOf(d, 'desktop')), '山田の MacBook');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store: 実行 → 記録 → 証拠 を書いて読み戻す。記録は実行の actor / host を引き継ぐ', () => {
  const dir = tmp();
  const store = RecordStore.open(dir);
  const run = store.insertRun({
    project: 'p1',
    runId: '2026-10-07T00-00-00-000Z',
    trigger: 'manual',
    actor: { kind: 'local', id: 'a1', name: '山田' },
    host: { kind: 'desktop', id: 'h1', label: 'MacBook' },
    definition: { commit: 'abc123', branch: 'main', dirty: false },
    environment: { baseUrl: 'https://example.com', label: 'staging' },
    startedAt: '2026-10-07T00:00:00.000Z',
  });
  const rec = store.insertRecord(run, {
    test: 'login',
    testTitle: 'ログインできる',
    as: 'admin',
    startedAt: '2026-10-07T00:00:01.000Z',
    finishedAt: '2026-10-07T00:00:09.000Z',
    status: 'passed',
    evidence: [
      { kind: 'video', location: 'project', path: 'runs/r/login/video.webm', bytes: 1000, createdAt: '2026-10-07T00:00:09.000Z' },
      { kind: 'trace', location: 'project', path: 'runs/r/login/trace.zip', bytes: 500, createdAt: '2026-10-07T00:00:09.000Z' },
    ],
  });
  store.insertRecord(run, {
    test: 'invite',
    testTitle: '招待できる',
    startedAt: '2026-10-07T00:00:10.000Z',
    status: 'failed',
  });
  store.finishRun(run.id, '2026-10-07T00:00:20.000Z', false);

  const runs = store.listRuns('p1');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].finishedAt, '2026-10-07T00:00:20.000Z');
  assert.deepEqual(runs[0].definition, { commit: 'abc123', branch: 'main', dirty: false });
  assert.deepEqual(runs[0].environment, { baseUrl: 'https://example.com', label: 'staging' });
  assert.equal(runs[0].records.length, 2);
  const login = runs[0].records.find((r) => r.test === 'login');
  assert.equal(login.as, 'admin');
  assert.deepEqual(login.actor, { kind: 'local', id: 'a1', name: '山田' });
  assert.deepEqual(login.host, { kind: 'desktop', id: 'h1', label: 'MacBook' });
  assert.equal(login.evidence.length, 2);
  assert.equal(rec.evidence.length, 2);
  assert.deepEqual(store.evidenceBytes('p1'), { bytes: 1500, runs: 1 });

  // 別プロジェクトには見えない
  assert.deepEqual(store.listRuns('p2'), []);
  // 同じ project + runId は二重に入らない
  const again = store.insertRun({ ...run, id: undefined });
  assert.equal(store.listRuns('p1').length, 1);
  assert.ok(again.id);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store: 最新結果の導出と、証拠だけ消しても記録は残ること', () => {
  const dir = tmp();
  const store = RecordStore.open(dir);
  const base = {
    project: 'p',
    trigger: 'manual',
    actor: { kind: 'system' },
    host: { kind: 'server' },
    definition: {},
    environment: { baseUrl: 'https://x' },
  };
  const r1 = store.insertRun({ ...base, runId: 'r1', startedAt: '2026-10-01T00:00:00.000Z' });
  store.insertRecord(r1, { test: 'a', testTitle: 'A', startedAt: '2026-10-01T00:00:01.000Z', status: 'passed',
    evidence: [{ kind: 'video', location: 'project', path: 'runs/r1/a/video.webm', bytes: 10, createdAt: '2026-10-01T00:00:01.000Z' }] });
  store.insertRecord(r1, { test: 'b', testTitle: 'B', startedAt: '2026-10-01T00:00:02.000Z', status: 'passed' });
  const r2 = store.insertRun({ ...base, runId: 'r2', startedAt: '2026-10-02T00:00:00.000Z' });
  store.insertRecord(r2, { test: 'a', testTitle: 'A', startedAt: '2026-10-02T00:00:01.000Z', status: 'failed' });

  const latest = latestStatusByTest(store.listRecords('p'));
  assert.equal(latest.get('a').status, 'failed');
  assert.equal(latest.get('a').run, r2.id);
  assert.equal(latest.get('b').status, 'passed');
  assert.equal(latest.get('b').run, r1.id);

  assert.equal(store.evidenceBytes('p').bytes, 10);
  store.deleteEvidenceOfRun(r1.id);
  assert.equal(store.evidenceBytes('p').bytes, 0);
  assert.equal(store.listRecords('p').length, 3, '記録は残る');

  store.linkIdentity('local-1', 'user-9');
  assert.equal(store.linkedUser('local-1'), 'user-9');
  assert.equal(store.linkedUser('nope'), null);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store: 旧 runs/ の取り込み。actor / host は不明、同じ runId は二度入らない', () => {
  const dir = tmp();
  const proj = tmp();
  const caseDir = path.join(proj, 'runs', 'r-old', 'top');
  fs.mkdirSync(path.join(caseDir, 'steps'), { recursive: true });
  fs.writeFileSync(path.join(caseDir, 'video.webm'), Buffer.alloc(300));
  fs.writeFileSync(path.join(caseDir, 'steps', '0.png'), Buffer.alloc(20));
  const store = RecordStore.open(dir);
  const manifest = {
    runId: 'r-old',
    startedAt: '2026-09-01T00:00:00.000Z',
    finishedAt: '2026-09-01T00:01:00.000Z',
    baseUrl: 'https://old.example.com',
    trigger: 'manual',
    cases: [
      { caseId: 'top', status: 'passed' },
      { caseId: 'gone', status: 'failed', cancelled: true },
    ],
  };
  const results = [
    {
      caseId: 'top',
      dir: caseDir,
      result: {
        caseId: 'top', title: 'トップが開く', status: 'passed',
        startedAt: '2026-09-01T00:00:01.000Z', finishedAt: '2026-09-01T00:00:05.000Z',
        video: path.join(caseDir, 'video.webm'), steps: [],
      },
    },
    { caseId: 'gone', dir: null, result: null },
  ];
  assert.equal(store.importLegacyRun('p', { manifest, results }), true);
  assert.equal(store.importLegacyRun('p', { manifest, results }), false, '二度目は飛ばす');
  const [run] = store.listRuns('p');
  assert.equal(run.trigger, 'import');
  assert.deepEqual(run.actor, { kind: 'unknown' });
  assert.equal(run.cancelled, true);
  const top = run.records.find((r) => r.test === 'top');
  assert.equal(top.testTitle, 'トップが開く');
  assert.deepEqual(top.evidence.map((e) => e.kind).sort(), ['screenshot', 'video']);
  assert.equal(top.evidence.find((e) => e.kind === 'video').path, 'runs/r-old/top/video.webm');
  const gone = run.records.find((r) => r.test === 'gone');
  assert.equal(gone.status, 'cancelled');
  assert.equal(gone.testTitle, 'gone', 'result.json が無ければ id で代用');
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(proj, { recursive: true, force: true });
});

test('migrateLegacyRuns: 旧 runs/ を取り込み、実体を userData へ移し、行の置き場を付け替え、runs/ を消す', () => {
  const ud = tmp();
  const root = tmp();
  const runDir = path.join(root, 'runs', 'r1', 'top');
  fs.mkdirSync(path.join(runDir, 'steps'), { recursive: true });
  fs.writeFileSync(path.join(runDir, 'video.webm'), Buffer.alloc(100));
  fs.writeFileSync(path.join(runDir, 'steps', '0.png'), Buffer.alloc(5));
  fs.writeFileSync(
    path.join(root, 'runs', 'r1', 'manifest.json'),
    JSON.stringify({ runId: 'r1', startedAt: '2026-09-01T00:00:00.000Z', baseUrl: 'https://x', trigger: 'manual',
      cases: [{ caseId: 'top', status: 'passed' }] }),
  );
  const store = RecordStore.open(ud);
  const key = 'k1';
  const evidenceDir = path.join(ud, 'evidence', key);
  const r = migrateLegacyRuns(store, key, new Project(root), evidenceDir, evidenceLocation(key));
  assert.deepEqual(r, { imported: 1, moved: 1 });
  assert.equal(fs.existsSync(path.join(root, 'runs')), false, 'runs/ は消える');
  assert.equal(fs.existsSync(path.join(evidenceDir, 'r1', 'top', 'video.webm')), true);
  const [run] = store.listRuns(key);
  const ev = run.records[0].evidence.find((e) => e.kind === 'video');
  assert.equal(ev.location, 'userData');
  assert.equal(ev.path, 'evidence/k1/r1/top/video.webm');
  // 行の path から実体に辿れる
  assert.equal(fs.existsSync(path.join(ud, ev.path)), true);
  // 二度目は何もしない
  assert.deepEqual(migrateLegacyRuns(store, key, new Project(root), evidenceDir, evidenceLocation(key)), { imported: 0, moved: 0 });
  // 証拠を置き場つきで作る側（新しい実行）
  const fresh = evidenceOfCaseDir(path.join(evidenceDir, 'r1', 'top'), 'r1', 'top', null, evidenceLocation(key));
  assert.ok(fresh.every((e) => e.location === 'userData' && e.path.startsWith('evidence/k1/r1/top/')));
  // 画面向けの形
  const [view] = store.listRunViews(key);
  assert.equal(view.runId, 'r1');
  assert.equal(view.by, '不明');
  assert.deepEqual(view.cases, [{ caseId: 'top', status: 'passed', hasEvidence: true }]);
  // runId で証拠行だけ消す
  store.deleteEvidenceOfRunIds(key, ['r1']);
  assert.equal(store.listRunViews(key)[0].cases[0].hasEvidence, false);
  assert.equal(store.listRecords(key).length, 1);
  store.close();
  fs.rmSync(ud, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});


test('端末ごとの記録: 画面の実行履歴と最新の結果は テスト × 端末 の名前で分かれる（PC はテストの id のまま）', () => {
  const ud = tmp();
  const store = RecordStore.open(ud);
  const identity = loadOrCreateIdentity(ud);
  const run = store.insertRun({
    project: 'k',
    runId: 'r1',
    trigger: 'manual',
    actor: actorOf(identity),
    host: hostOf(identity, 'desktop'),
    definition: {},
    environment: { baseUrl: 'https://example.test' },
    startedAt: '2026-10-22T00:00:00Z',
  });
  const at = '2026-10-22T00:00:01Z';
  store.insertRecord(run, { test: 'menu', testTitle: 'メニュー', device: 'pc', startedAt: at, status: 'failed' });
  store.insertRecord(run, { test: 'menu', testTitle: 'メニュー', device: 'iPhone 15', startedAt: at, status: 'passed' });
  store.insertRecord(run, { test: 'cross', testTitle: '端末をまたぐ', startedAt: at, status: 'passed' });
  assert.deepEqual(store.listRunViews('k')[0].cases.map((c) => `${c.caseId}:${c.status}`), ['menu:failed', 'menu@iPhone 15:passed', 'cross:passed']);
  const latest = latestStatusByTest(store.listRecords('k'));
  assert.equal(latest.get('menu').status, 'failed');
  assert.equal(latest.get('menu@iPhone 15').status, 'passed');
  store.close();
  fs.rmSync(ud, { recursive: true, force: true });
});
