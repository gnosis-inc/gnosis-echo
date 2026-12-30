// `npm test -w @gnosis-echo/desktop`。偽のランナーで、並列実行の順番（同時数・単独・人の手の順番待ち）を確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { Project } from '@gnosis-echo/core';
import { RunBook } from './run-book.ts';
import { RunController, untilStarted, type ControllerEvent, type RunCase } from './run-controller.ts';

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'testdata', 'fake-runner.mjs');

async function setup() {
  const server = http.createServer((_q, r) => r.end('ok'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-run-'));
  fs.writeFileSync(path.join(dir, 'project.yaml'), `name: t\nbaseUrl: http://127.0.0.1:${port}/\n`);
  fs.mkdirSync(path.join(dir, 'cases'));
  const logFile = path.join(dir, 'fake.log');
  fs.writeFileSync(logFile, '');
  return { server, ws: new Project(dir), logFile };
}

function runCase(caseId: string, exclusive = false): RunCase {
  return { caseId, account: { id: 'default', label: '既定' }, storagePath: '/nonexistent/x.json', requiresLogin: false, exclusive };
}

/** ログから「同時に走っていた数」の最大と、各ケースの区間を読む */
function readLog(file: string) {
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => l.split(' '));
  let cur = 0;
  let max = 0;
  const spans = new Map<string, { start: number; end: number }>();
  for (const [t, what, id] of lines) {
    if (what === 'start') {
      cur++;
      max = Math.max(max, cur);
      spans.set(id, { start: Number(t), end: Infinity });
    } else if (what === 'end') {
      cur--;
      spans.get(id)!.end = Number(t);
    }
  }
  return { max, spans, lines };
}

const loginStub = { start: async () => ({ saved: false }), cancel: () => undefined };

test('失敗だけを自動判定し、判定が落ちても成功に変えず実行を完了する', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const events: ControllerEvent[] = [];
  const judged: string[] = [];
  const c = new RunController((e) => events.push(e), loginStub, () => 0, undefined, () => 2,
    { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
    { diagnose: async (_p, _r, id) => { judged.push(id); throw new Error('AI unavailable'); } });
  await c.start(ws, [runCase('ok'), runCase('fail-test')]);
  assert.deepEqual(judged, ['fail-test']);
  const end = events.find((e) => e.type === 'queue:end');
  assert.ok(end && end.type === 'queue:end');
  assert.equal(end.failed, 1);
  assert.equal(end.passed, 1);
  assert.deepEqual(events.filter((e) => e.type === 'run:diagnosis').map((e) => e.type === 'run:diagnosis' && e.state), ['running', 'done']);
  assert.equal(c.busy, false);
});

test('AI の判定待ちでも次のテストを走らせ、全判定後にキューを終える', { timeout: 10_000 }, async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  let finishDiagnosis: (() => void) | undefined;
  let done = false;
  const c = new RunController((e) => {
    if (e.type === 'run:end' && e.caseId === 'ok-next') finishDiagnosis?.();
    if (e.type === 'queue:end') assert.equal(done, true);
  }, loginStub, () => 0, undefined, () => 1,
  { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
  { diagnose: async () => { await new Promise<void>((resolve) => { finishDiagnosis = resolve; }); done = true; } });
  await c.start(ws, [runCase('fail-first'), runCase('ok-next')]);
  assert.equal(done, true);
});

test('同時数の上限まで並列に走らせ、単独の印があるテストは 1 件だけで走らせる', async () => {
  const { server, ws, logFile } = await setup();
  const events: ControllerEvent[] = [];
  const c = new RunController((e) => events.push(e), loginStub, () => 0, undefined, () => 2, {
    entry: () => fake,
    env: () => ({ FAKE_LOG: logFile }),
  });
  await c.start(ws, [runCase('pair-a'), runCase('pair-b'), runCase('c'), runCase('solo', true), runCase('d')]);
  server.close();
  const { max, spans } = readLog(logFile);
  assert.equal(max, 2, '同時に 2 件まで');
  const solo = spans.get('solo')!;
  for (const [id, s] of spans) {
    if (id === 'solo') continue;
    assert.ok(s.end <= solo.start || s.start >= solo.end, `${id} は solo と重ならない`);
  }
  const end = events.find((e) => e.type === 'queue:end') as Extract<ControllerEvent, { type: 'queue:end' }>;
  assert.equal(end.passed, 5);
  // 知らせには caseId が付く（並列なので、どのケースのものか分かるように）
  assert.ok(events.filter((e) => e.type === 'step:start').every((e) => typeof (e as { caseId?: string }).caseId === 'string'));
  // manifest は渡された順
  const manifest = ws.listRuns()[0];
  assert.deepEqual(manifest.cases.map((x) => x.caseId), ['pair-a', 'pair-b', 'c', 'solo', 'd']);
});

test('人の手の待ちは一度に 1 件だけ前に出し、答えは前の 1 件に届く', async () => {
  const { server, ws, logFile } = await setup();
  const awaits: string[] = [];
  let c: RunController;
  c = new RunController(
    (e) => {
      if (e.type === 'await:input') {
        const id = (e as { caseId?: string }).caseId!;
        awaits.push(id);
        // 少し置いてから答える（その間にもう一方の待ちが来ても前に出ないこと）
        setTimeout(() => c.sendInput(`v-${id}`), 400);
      }
    },
    loginStub,
    () => 0,
    undefined,
    () => 3,
    { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
  );
  await c.start(ws, [runCase('human-1'), runCase('human-2'), runCase('plain')]);
  server.close();
  const { lines } = readLog(logFile);
  assert.equal(awaits.length, 2, '2 件とも順に前に出た');
  assert.notEqual(awaits[0], awaits[1]);
  // それぞれの答えは自分宛てに届いた
  const inputs = lines.filter(([, what]) => what.startsWith('input:')).map(([, what, id]) => [what.slice(6), id]);
  for (const [v, id] of inputs) assert.equal(v, `v-${id}`);
});

function graphCase(caseId: string, dir: string): RunCase {
  const accounts = [
    { id: 'admin', label: 'A', storagePath: path.join(dir, 'admin.json'), requiresLogin: true },
    { id: 'member', label: 'B', storagePath: path.join(dir, 'member.json'), requiresLogin: true },
  ];
  fs.writeFileSync(accounts[0].storagePath, '{}');
  return { caseId, account: { id: 'admin', label: 'A' }, storagePath: accounts[0].storagePath, requiresLogin: true, graph: { accounts } };
}

test('テストは中で使うアカウント全部を渡し、ログインが無いアカウントには始める前に頼む', async () => {
  const { server, ws, logFile } = await setup();
  const asked: string[] = [];
  const login = {
    start: async (_ws: Project, storagePath: string) => {
      asked.push(path.basename(storagePath));
      fs.writeFileSync(storagePath, '{}');
      return { saved: true };
    },
    cancel: () => undefined,
  };
  const c = new RunController(() => undefined, login, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) });
  await c.start(ws, [graphCase('g1', ws.root)]);
  server.close();
  assert.deepEqual(asked, ['member.json']);
  assert.ok(readLog(logFile).lines.some(([, what, id]) => what === 'storages:admin,member' && id === 'g1'));
});

test('時間切れの延長の判断を頼まれたら、画面を判断役に渡して答えを返す。その間は黙っていても強制終了しない', async () => {
  const { server, ws, logFile } = await setup();
  const asked: string[] = [];
  const judgeProgress = async (_p: Project, q: { describe: string; aria: string; shot?: string }) => {
    asked.push(`${q.describe}:${q.aria}:${q.shot}`);
    // 判断は黙っている上限より長くかかる（その間に強制終了しないことを確かめる）
    await new Promise((r) => setTimeout(r, 6000));
    return { progressing: true, reason: '分析中' };
  };
  const events: ControllerEvent[] = [];
  // 上限は判断の外（ランナーの起動・答えの後の続き）では超えない長さにする。遅い PC（社内の Windows の CI）では
  // ランナーの起動や答えの後の 1 手だけで 1 秒を超え、判断と関係なく「なにも届かない」が出ていた
  const c = new RunController((e) => events.push(e), loginStub, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, { silenceMs: 4000, judgeProgress });
  fs.writeFileSync(path.join(ws.root, 'member.json'), '{}');
  await c.start(ws, [graphCase('slow-1', ws.root)]);
  server.close();
  assert.deepEqual(asked, ['one:- text: 分析中:AAAA']);
  assert.ok(readLog(logFile).lines.some(([, what]) => what === 'judge:j1:true:分析中'));
  // 写しは画面に流さない
  assert.ok(!events.some((e) => e.type === 'judge:progress'));
  assert.ok(!events.some((e) => e.type === 'log' && e.message.includes('なにも届かない')));
});

test('expectAi の判断を頼まれたら、文字と写しを判断役に渡して答えを返す（画面には流さない）', async () => {
  const { server, ws, logFile } = await setup();
  const asked: string[] = [];
  const judgeCheck = async (_p: Project, q: { describe: string; text: string; points: string[] }) => {
    asked.push(`${q.describe}:${q.text}`);
    return { points: q.points.map((point) => ({ point, ok: true, reason: 'ok' })) };
  };
  const events: ControllerEvent[] = [];
  const c = new RunController((e) => events.push(e), loginStub, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, { judgeCheck });
  fs.writeFileSync(path.join(ws.root, 'member.json'), '{}');
  await c.start(ws, [graphCase('ai-1', ws.root)]);
  server.close();
  assert.deepEqual(asked, ['one:結果']);
  assert.ok(readLog(logFile).lines.some(([, what]) => what === 'check:k1:出ている=true'));
  assert.ok(!events.some((e) => e.type === 'judge:check'));
});

test('判断役が無ければ延長を頼ませない（--judge-progress を付けない）', async () => {
  const { server, ws, logFile } = await setup();
  const c = new RunController(() => undefined, loginStub, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) });
  fs.writeFileSync(path.join(ws.root, 'member.json'), '{}');
  await c.start(ws, [graphCase('slow-2', ws.root)]);
  server.close();
  assert.ok(!readLog(logFile).lines.some(([, what]) => what.startsWith('judge:')));
});

test('テストがあるアカウントのログイン画面で止まったら、そのアカウントに頼んで最初からやり直す', async () => {
  const { server, ws, logFile } = await setup();
  const asked: string[] = [];
  const login = {
    start: async (_ws: Project, storagePath: string) => {
      asked.push(path.basename(storagePath));
      fs.writeFileSync(storagePath, '{}');
      return { saved: true };
    },
    cancel: () => undefined,
  };
  const g = graphCase('wall-g', ws.root);
  fs.writeFileSync(g.graph!.accounts[1].storagePath, '{}');
  const events: ControllerEvent[] = [];
  const c = new RunController((e) => events.push(e), login, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) });
  await c.start(ws, [g]);
  server.close();
  assert.deepEqual(asked, ['member.json']);
  assert.equal(readLog(logFile).lines.filter(([, what]) => what === 'start').length, 2);
  const end = events.find((e) => e.type === 'queue:end') as Extract<ControllerEvent, { type: 'queue:end' }>;
  assert.equal(end.passed, 1);
});

test('時刻のきっかけはログインを頼まず、保存が無いアカウントのテストは飛ばして記録のきっかけを残す', async () => {
  const { server, ws, logFile } = await setup();
  const asked: string[] = [];
  const login = {
    start: async (_ws: Project, storagePath: string) => {
      asked.push(path.basename(storagePath));
      return { saved: true };
    },
    cancel: () => undefined,
  };
  const events: ControllerEvent[] = [];
  const triggers: string[] = [];
  const recorder = {
    begin: (_ws: Project, input: { trigger: string }) => {
      triggers.push(input.trigger);
      return null;
    },
  };
  const c = new RunController((e) => events.push(e), login, () => 0, recorder, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) });
  const runId = await c.start(ws, [graphCase('g1', ws.root)], { trigger: 'schedule' });
  server.close();
  assert.deepEqual(asked, []);
  assert.deepEqual(triggers, ['schedule']);
  assert.equal(ws.listRuns().find((r) => r.runId === runId)?.trigger, 'schedule');
  const skipped = events.find((e) => e.type === 'run:skipped') as Extract<ControllerEvent, { type: 'run:skipped' }>;
  assert.match(skipped.reason, /時刻のきっかけなので、「B」のログインを頼まずに/);
});

// 無通信の時計は差し替えて、こちらで進める（負荷で子の起動が遅れても、起動の間に上限が過ぎたことにならない）。
// 差し替えている間は止まっても強制終了が動かないので、上限を付けて落ちるようにする
test('黙ったままのランナーは強制終了して失敗にし、結果の知らせ（run:end）をこちらで流す', { timeout: 30_000 }, async (t) => {
  const { server, ws, logFile } = await setup();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ControllerEvent[] = [];
  const seen = new Set<string>();
  let c: RunController;
  c = new RunController((e) => {
    events.push(e);
    const id = (e as { caseId?: string }).caseId;
    // 隣（human-2）は人の手を待たせて並べておく。両方がそろったら上限ぶん進め、黙った方だけが止められることを見る
    if (e.type === 'step:start' && id === 'silent-1') seen.add('silent');
    if (e.type === 'await:input' && id === 'human-2') seen.add('human');
    if (seen.size === 2 && !seen.has('ticked')) {
      seen.add('ticked');
      t.mock.timers.tick(1500);
    }
    // 黙った方が片付いてから隣に答え、隣は最後まで走る
    if (e.type === 'run:end' && id === 'silent-1') c.sendInput('v');
  }, loginStub, () => 0, undefined, () => 2, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, { silenceMs: 1500 });
  const t0 = Date.now();
  await c.start(ws, [runCase('silent-1'), runCase('human-2')]);
  server.close();
  assert.ok(Date.now() - t0 < 15_000, '黙ったランナーを待ち続けない');
  const ends = events.filter((e): e is Extract<ControllerEvent, { type: 'run:end' }> => e.type === 'run:end');
  assert.deepEqual(
    ends.map((e) => `${e.caseId}:${e.status}`).sort(),
    ['human-2:passed', 'silent-1:failed'],
    '返さなかった run:end をこちらで失敗として流し、並んで走る隣は巻き込まない',
  );
  assert.equal(readLog(logFile).max, 2, '並んで走っていた');
  assert.ok(events.some((e) => e.type === 'log' && e.message.includes('なにも届かない')), '強制終了の理由をログに残す');
  const end = events.find((e) => e.type === 'queue:end') as Extract<ControllerEvent, { type: 'queue:end' }>;
  assert.equal(end.failed, 1);
  assert.equal(end.passed, 1);
  const manifest = ws.listRuns()[0];
  assert.equal(manifest.cases.find((x) => x.caseId === 'silent-1')?.status, 'failed');
});

test('人の手を待っている間は、黙っていても強制終了しない', { timeout: 30_000 }, async (t) => {
  const { server, ws, logFile } = await setup();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: ControllerEvent[] = [];
  let c: RunController;
  c = new RunController(
    (e) => {
      events.push(e);
      if (e.type === 'await:input') {
        // 上限（1 秒）の 3 回ぶん黙らせてから答える。時計は待っている間にだけ進める
        for (let i = 0; i < 3; i++) t.mock.timers.tick(1000);
        c.sendInput('v');
      }
    },
    loginStub,
    () => 0,
    undefined,
    () => 1,
    { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
    { silenceMs: 1000 },
  );
  await c.start(ws, [runCase('human-1')]);
  server.close();
  const end = events.find((e) => e.type === 'queue:end') as Extract<ControllerEvent, { type: 'queue:end' }>;
  assert.equal(end.passed, 1, JSON.stringify(events.filter((e) => e.type === 'log')));
  assert.ok(!events.some((e) => e.type === 'log' && e.message.includes('なにも届かない')));
});

test('テストの結果が決まるたびに知らせる（止まったあと続きから流すとき飛ばす分）', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const done: string[] = [];
  const c = new RunController(() => undefined, loginStub, () => 0, undefined, () => 1,
    { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
    { onCaseDone: (id) => done.push(id) });
  await c.start(ws, [runCase('a'), runCase('fail-b'), runCase('c')]);
  assert.deepEqual(done, ['a', 'fail-b', 'c']);
});

/** 中継に渡す偽のタブ（ブラウザ階層の命令は中継が答えるので、タブには触れない） */
function fakeTab(id: number) {
  return {
    id,
    getURL: () => 'about:blank',
    getTitle: () => '',
    isDestroyed: () => false,
    once: () => undefined,
    removeListener: () => undefined,
    debugger: { isAttached: () => false, attach: () => undefined, sendCommand: async () => ({}), on: () => undefined, removeListener: () => undefined },
  } as never;
}

test('テストは echo のタブを借りて、そのタブに CDP を中継し、終わったら返す', async () => {
  const { server, ws, logFile } = await setup();
  const g = graphCase('g1', ws.root);
  fs.writeFileSync(g.graph!.accounts[1].storagePath, '{}');
  const asked: Array<{ key: string; account: string; device: string }> = [];
  let ended = 0;
  const events: ControllerEvent[] = [];
  const c = new RunController((e) => events.push(e), loginStub, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, {
    echoTabs: async ({ key, account, device }) => {
      asked.push({ key, account, device });
      return { id: `${key}#1`, tabId: 't1', tab: fakeTab(1), end: () => { ended++; }, closeTab: () => undefined };
    },
  });
  const runId = await c.start(ws, [g, runCase('old')]);
  server.close();
  const lines = readLog(logFile).lines.map(([, what, id]) => `${what} ${id}`);
  assert.ok(lines.includes('tab:ready:member#1 g1'));
  assert.ok(lines.includes('cdp:member#1:1 g1'));
  // 古い形の操作（cases/）は頼まない（自前のブラウザ）
  assert.ok(!lines.some((l) => l.endsWith(' old') && l.startsWith('tab:')));
  assert.deepEqual(asked, [{ key: `run:${runId}:g1`, account: 'member', device: 'pc' }]);
  assert.equal(ended, 1);
  const tab = events.find((e) => e.type === 'run:tab') as Extract<ControllerEvent, { type: 'run:tab' }>;
  assert.equal(tab.tabId, 't1');
});

test('echo のタブを開けなければ、ランナーに理由を返す', async () => {
  const { server, ws, logFile } = await setup();
  const g = graphCase('g1', ws.root);
  fs.writeFileSync(g.graph!.accounts[1].storagePath, '{}');
  const c = new RunController(() => undefined, loginStub, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, {
    echoTabs: async () => {
      throw new Error('no window');
    },
  });
  await c.start(ws, [g]);
  server.close();
  assert.ok(readLog(logFile).lines.some(([, what]) => what === 'tab:failed:member#1'));
});

test('echo の窓が無い間は、タブを頼まず自前のブラウザで走らせる', async () => {
  const { server, ws, logFile } = await setup();
  const g = graphCase('g1', ws.root);
  fs.writeFileSync(g.graph!.accounts[1].storagePath, '{}');
  let asked = 0;
  const c = new RunController(() => undefined, loginStub, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, {
    echoTabs: async () => {
      asked++;
      throw new Error('unused');
    },
    echoTabsReady: () => false,
  });
  await c.start(ws, [g]);
  server.close();
  assert.equal(asked, 0);
  assert.ok(!readLog(logFile).lines.some(([, what]) => what.startsWith('tab:')));
});

test('実行中は眠らせない印を取り、終わったら外す。人の手を待っている間だけ外し、答えが来たら取り直す', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const awake: boolean[] = [];
  let c: RunController;
  c = new RunController(
    (e) => {
      if (e.type === 'await:input') setTimeout(() => c.sendInput('v'), 300);
    },
    loginStub,
    () => 0,
    undefined,
    () => 1,
    { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
    { keepAwake: (on) => awake.push(on) },
  );
  await c.start(ws, [runCase('human-1')]);
  // 取る → 人の手を待つ間は外す → 答えが来て取り直す → 終わって外す
  assert.deepEqual(awake, [true, false, true, false]);
});

test('並列で他のテストが走っている間は、1 件が人の手を待っていても眠らせない印を外さない', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const awake: boolean[] = [];
  let c: RunController;
  c = new RunController(
    (e) => {
      // 待ちの間に plain が走り終わるのを待ってから答える
      if (e.type === 'await:input') setTimeout(() => c.sendInput('v'), 900);
    },
    loginStub,
    () => 0,
    undefined,
    () => 2,
    { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
    { keepAwake: (on) => awake.push(on) },
  );
  await c.start(ws, [runCase('human-1'), runCase('plain')]);
  const { spans } = readLog(logFile);
  assert.ok(spans.get('plain')!.end < spans.get('human-1')!.end, 'plain は human-1 の待ちの間に終わった');
  // plain が走っている間は取ったまま。plain が終わって human-1 だけ（人待ち）になったら外し、答えが来て取り直し、終わって外す
  assert.deepEqual(awake, [true, false, true, false]);
});

test('中止でも眠らせない印は外れる', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const awake: boolean[] = [];
  const c = new RunController(() => undefined, loginStub, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, {
    keepAwake: (on) => awake.push(on),
  });
  const p = c.start(ws, [runCase('ok'), runCase('ok-2')]);
  await new Promise((r) => setTimeout(r, 100));
  c.cancel();
  await p;
  assert.deepEqual(awake, [true, false]);
});

test('ログインの依頼で止まっている間は眠らせない印を外す', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const awake: boolean[] = [];
  let wanted: unknown;
  const login = { start: async () => { wanted = c.loginWanted; await new Promise((r) => setTimeout(r, 200)); return { saved: false }; }, cancel: () => undefined };
  const c: RunController = new RunController(() => undefined, login, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, {
    keepAwake: (on) => awake.push(on),
  });
  const needs: RunCase = { ...runCase('needs-login'), account: { id: 'member', label: 'メンバー' }, requiresLogin: true };
  await c.start(ws, [needs]);
  // 取る → ログインの依頼で外す → 断られて飛ばし、終わりまで子は無いので取り直してから外す
  assert.deepEqual(awake, [true, false, true, false]);
  // 待っている間だけ、どのアカウントのログインかを言える
  assert.deepEqual({ ...(wanted as object), title: undefined }, { account: 'member', label: 'メンバー', reason: 'missing', title: undefined });
  assert.equal(c.loginWanted, null);
});

test('時刻のきっかけ（人がいない）では awaitUser を待たず、そのテストを失敗にして次へ進む', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const events: ControllerEvent[] = [];
  const c = new RunController((e) => events.push(e), loginStub, () => 0, undefined, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) });
  const started = Date.now();
  await c.start(ws, [runCase('wait-user-1'), runCase('ok')], { trigger: 'schedule' });
  assert.ok(Date.now() - started < 5000, '待ち続けない');
  const end = events.find((e) => e.type === 'queue:end') as Extract<ControllerEvent, { type: 'queue:end' }>;
  assert.equal(end.failed, 1);
  assert.equal(end.passed, 1);
  assert.ok(readLog(logFile).lines.some(([, what]) => what === 'cancel:unattended'));
  assert.ok(!events.some((e) => e.type === 'await:user'), '画面に対応待ちを出さない');
  assert.ok(events.some((e) => e.type === 'log' && /時刻のきっかけなので、人の手を待たずに/.test(e.message)));
});

for (const failure of ['manifest', 'recorder'] as const) {
  test(`終了時に ${failure} の保存が失敗しても、眠らせない印と実行中の状態を外す`, async (t) => {
    const { server, ws, logFile } = await setup();
    t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
    const awake: boolean[] = [];
    const write = ws.writeManifest.bind(ws);
    ws.writeManifest = (manifest) => {
      if (failure === 'manifest' && manifest.finishedAt) throw new Error('disk full');
      write(manifest);
    };
    const c = new RunController(() => undefined, loginStub, () => 0,
      failure === 'recorder' ? { begin: () => ({ record: () => {}, finish: () => { throw new Error('disk full'); } }) } : undefined,
      () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, { keepAwake: (on) => awake.push(on) });
    await assert.rejects(c.start(ws, [runCase('ok')]), /disk full/);
    assert.equal(c.busy, false);
    assert.deepEqual(awake, [true, false]);
  });
}

test('開始の記録に失敗したら、後の実行を塞ぐ状態を残さない', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const c = new RunController(() => undefined, loginStub, () => 0,
    { begin: () => { throw new Error('cannot begin'); } },
    () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) });
  await assert.rejects(c.start(ws, [runCase('ok')]), /cannot begin/);
  assert.equal(c.busy, false);
});

test('対象を起こす確認は渡された送り方で送る（タブと同じ道を通す #1100）', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const sent: string[] = [];
  const c = new RunController(() => undefined, loginStub, () => 0, undefined, () => 1,
    { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
    { warmupFetch: async (url) => { sent.push(url); return { status: 200, body: null }; } });
  await c.start(ws, [runCase('ok')]);
  assert.deepEqual(sent, [ws.readConfig().baseUrl]);
});

test('接続（project.yaml の net）を開けなければ、テストを始めずに理由を言って断る（#1141）', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  ws.writeConfig({ ...ws.readConfig(), net: 'customer-vpn' });
  const events: ControllerEvent[] = [];
  const c = new RunController((e) => events.push(e), loginStub, () => 0, undefined, () => 1,
    { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
    { openNet: async (name) => { throw new Error(`接続「${name}」がこの PC にありません`); } });
  await assert.rejects(c.start(ws, [runCase('ok')]), /接続を使えないので、テストを始めません: 接続「customer-vpn」がこの PC にありません/);
  assert.equal(events.some((e) => e.type === 'queue:start'), false, '実行を始めていない');
  assert.equal(fs.readFileSync(logFile, 'utf8'), '', 'ランナーを起動していない');
  assert.equal(c.busy, false);
});

test('接続を開けたら、ランナーに中継口を渡し、起動の確認もその中継口を通す（#1141）', async (t) => {
  const { server, ws, logFile } = await setup();
  // 中継口の代わり: 届いた要求（プロキシへの絶対 URL と合言葉）を控えて 200 を返す
  const seen: Array<{ url: string; auth: string }> = [];
  const proxy = http.createServer((q, r) => { seen.push({ url: q.url ?? '', auth: String(q.headers['proxy-authorization'] ?? '') }); r.end('ok'); });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', () => r()));
  t.after(() => { server.close(); proxy.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  ws.writeConfig({ ...ws.readConfig(), net: 'customer-vpn' });
  const port = (proxy.address() as { port: number }).port;
  const relay = { name: 'customer-vpn', host: '127.0.0.1' as const, port, username: 'echo', password: 'pass-word', server: `http://127.0.0.1:${port}` };
  const c = new RunController(() => undefined, loginStub, () => 0, undefined, () => 1,
    { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) },
    { openNet: async () => relay, warmupFetch: async () => { throw new Error('接続を使うテスト先で OS の道を使った'); } });
  await c.start(ws, [runCase('ok')]);
  assert.deepEqual(seen, [{ url: ws.readConfig().baseUrl, auth: `Basic ${Buffer.from('echo:pass-word').toString('base64')}` }]);
  assert.match(fs.readFileSync(logFile, 'utf8'), new RegExp(`net:http://127\\.0\\.0\\.1:${port} ok`));
});

test('裏の実行（開いていないテスト先 #1196）は echo のタブを借りず、ログインを頼まずに飛ばし、awaitUser を待たずに失敗にする', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const g = graphCase('g1', ws.root);
  // 保存がある方（ログインを頼まずに走る）と、保存が無い方（飛ばす）
  const ready = graphCase('g2', ws.root);
  fs.writeFileSync(ready.graph!.accounts[1].storagePath, '{}');
  const skippedCase = { ...g, caseId: 'g3', graph: { accounts: [g.graph!.accounts[0], { ...g.graph!.accounts[1], id: 'nobody', storagePath: path.join(ws.root, 'nobody.json') }] } };
  const asked: string[] = [];
  let tabs = 0;
  const events: ControllerEvent[] = [];
  const triggers: string[] = [];
  const login = {
    start: async (_ws: Project, storagePath: string) => {
      asked.push(path.basename(storagePath));
      return { saved: true };
    },
    cancel: () => undefined,
  };
  const recorder = {
    begin: (_ws: Project, input: { trigger: string }) => {
      triggers.push(input.trigger);
      return null;
    },
  };
  const c = new RunController((e) => events.push(e), login, () => 0, recorder, () => 1, { entry: () => fake, env: () => ({ FAKE_LOG: logFile }) }, {
    echoTabs: async () => {
      tabs++;
      throw new Error('unused');
    },
  });
  const started = Date.now();
  await c.start(ws, [ready, skippedCase, runCase('wait-user-1')], { trigger: 'cli', unattended: 'background', ownBrowser: true });
  assert.ok(Date.now() - started < 5000, '待ち続けない');
  assert.equal(tabs, 0, '人が見ている左の欄にタブを開かない');
  assert.ok(!readLog(logFile).lines.some(([, what]) => what.startsWith('tab:')));
  assert.deepEqual(asked, [], 'ログインを頼まない');
  assert.deepEqual(triggers, ['cli'], '記録のきっかけはコマンドラインのまま');
  const skipped = events.find((e) => e.type === 'run:skipped') as Extract<ControllerEvent, { type: 'run:skipped' }>;
  assert.equal(skipped.caseId, 'g3');
  assert.match(skipped.reason, /裏の実行なので、「B」のログインを頼まずに飛ばしました/);
  assert.ok(readLog(logFile).lines.some(([, what]) => what === 'cancel:background'));
  assert.ok(!events.some((e) => e.type === 'await:user' || e.type === 'await:login'), '人の手を待たない');
  assert.ok(events.some((e) => e.type === 'log' && /裏の実行なので、人の手を待たずに/.test(e.message)));
  const end = events.find((e) => e.type === 'queue:end') as Extract<ControllerEvent, { type: 'queue:end' }>;
  assert.deepEqual({ passed: end.passed, failed: end.failed, skipped: end.skipped }, { passed: 1, failed: 1, skipped: 1 });

  // 次の実行は裏の印を持ち越さない（echo のタブを借りる）
  fs.writeFileSync(logFile, '');
  await c.start(ws, [ready]).catch(() => undefined);
  assert.equal(tabs, 1);
});

test('始まったら、終わりを待たずに runId を返す（#1694）', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const events: ControllerEvent[] = [];
  const c = new RunController((e) => events.push(e), loginStub, () => 0, undefined, () => 1,
    { entry: async () => fake, env: () => ({ FAKE_LOG: logFile }) });
  const run = await untilStarted((onStarted) => c.start(ws, [runCase('wait-user-a')], { onStarted }));
  assert.equal(run.runId, c.runId);
  assert.ok(events.some((e) => e.type === 'queue:start' && e.runId === run.runId));
  assert.equal(events.some((e) => e.type === 'queue:end'), false, '終わる前に返る');
  c.cancel();
  assert.equal(await run.finished, run.runId);
});

test('準備中も実行中として扱い、別の実行を割り込ませない（#1694）', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  let ready!: (entry: string) => void;
  const c = new RunController(() => undefined, loginStub, () => 0, undefined, () => 1,
    { entry: () => new Promise<string>((r) => { ready = r; }), env: () => ({ FAKE_LOG: logFile }) });
  const first = untilStarted((onStarted) => c.start(ws, [runCase('ok')], { onStarted }));
  assert.equal(c.busy, true);
  assert.equal(c.runId, undefined);
  await assert.rejects(c.start(ws, [runCase('other')]), /すでに実行中です/);
  assert.equal(c.busy, true, '断られた頼みが、先の実行の印を外さない');
  ready(fake);
  await (await first).finished;
  assert.deepEqual(ws.listRuns().map((r) => r.cases.map((x) => x.caseId)), [['ok']]);
  assert.equal(c.busy, false);
});

test('準備で断られた・準備中に中止したら、始めずに理由を返し、後の実行を塞がない（#1694）', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const events: ControllerEvent[] = [];
  let entry = async (): Promise<string> => { throw new Error('no runner'); };
  const c = new RunController((e) => events.push(e), loginStub, () => 0, undefined, () => 1,
    { entry: () => entry(), env: () => ({ FAKE_LOG: logFile }) });
  const begin = () => untilStarted((onStarted) => c.start(ws, [runCase('ok')], { onStarted }));
  await assert.rejects(begin(), /no runner/);
  assert.equal(c.busy, false);
  entry = async () => fake;
  const cancelled = begin();
  c.cancel();
  await assert.rejects(cancelled, /始める前に中止しました/);
  assert.equal(c.busy, false);
  assert.equal(events.some((e) => e.type === 'queue:start'), false);
  // 中止の印は次の実行に残らない
  await (await begin()).finished;
  assert.deepEqual(ws.listRuns()[0].cases, [{ caseId: 'ok', status: 'passed' }]);
});

test('裏の実行の知らせは、準備を待ってから始まっても、最後まで画面へ送らない（#1694）', async (t) => {
  const { server, ws, logFile } = await setup();
  t.after(() => { server.close(); fs.rmSync(ws.root, { recursive: true, force: true }); });
  const book = new RunBook();
  const shown: string[] = [];
  let entry = async (): Promise<string> => fake;
  const c = new RunController((e) => { if (!book.note(e)) shown.push(e.type); }, loginStub, () => 0, undefined, () => 1,
    { entry: () => entry(), env: () => ({ FAKE_LOG: logFile }) });
  const begin = () => untilStarted((onStarted) => book.inBackground(ws.root, onStarted, (started) => c.start(ws, [runCase('fail-a')], { onStarted: started })));
  const pending = begin();
  assert.equal(book.backgroundRoot, ws.root, '準備中も裏の実行');
  const run = await pending;
  assert.equal(book.running?.background, true);
  await run.finished;
  assert.equal(shown.length, 0, shown.join(','));
  assert.equal(book.finished[0]?.failed, 1);
  assert.equal(book.backgroundRoot, null, '終わったら印を外す');
  entry = async () => { throw new Error('no runner'); };
  await assert.rejects(begin(), /no runner/);
  assert.equal(book.backgroundRoot, null, '断られても印を残さない');
  // 画面の実行の知らせは今までどおり画面へ
  entry = async () => fake;
  await c.start(ws, [runCase('ok')]);
  assert.ok(shown.includes('queue:end'));
});
