// 対象が Electron のアプリのときの組み立て（#1748）: 台本どおりに答える偽の AI で、本物のアプリ（packages/runner の electron-app）を
// 起動して手を試し、まっさらな起動で通し直してからテストとして保存するところまで。会話の起動の確認は OS のダイアログなので echo-test では通せず、ここで確かめる。
// Electron の本体が無い所と、画面の無い Linux では飛ばす。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Project, emptyModelLocal, listTestGraphs, loadModel } from '@gnosis-echo/core';
import type { AgentToolCall, AgentTurnRequest, AiProvider } from '@gnosis-echo/ai';
import { newJob } from './job-store.ts';
import { HOLD_CHOICE } from './job-types.ts';
import type { JobContext } from './job-runner.ts';
import type { AgentJobDeps } from './agent-job.ts';

const require = createRequire(import.meta.url);
const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const runner = path.join(repo, 'packages/runner/dist/index.js');
// アプリの写しはリポジトリの中に置く（Electron の本体は、テスト先のリポジトリの内側にあるものしか使わない）。out-test は git に入らない
const work = path.join(repo, 'apps/desktop/out-test');
fs.mkdirSync(work, { recursive: true });
const dir = fs.mkdtempSync(path.join(work, 'app-job-'));
// Windows では、閉じたばかりのアプリがしばらくフォルダを掴んでいて EBUSY になる。検査は済んでいるので、待っても消せなければ残して知らせる（out-test は git に入らない）
after(async () => {
  try {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 500 });
  } catch (e) {
    console.error(`could not remove ${path.basename(dir)} (${(e as NodeJS.ErrnoException).code ?? 'error'}); left in place`);
  }
});

const skip = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
  ? '画面が無い'
  : !fs.existsSync(path.join(repo, 'node_modules/electron/path.txt')) ? 'Electron の本体が無い' : false;

(globalThis as unknown as { __runner: string }).__runner = runner;
const stubs: Record<string, string> = {
  electron: `module.exports = { app: { getVersion: () => '0.0.0-test', getPath: () => ${JSON.stringify(dir)}, isPackaged: false, getAppPath: () => ${JSON.stringify(dir)}, on() {} } };`,
  'net-relays': 'module.exports = { netEnvFor: async () => ({}) };',
  'runner-path': 'module.exports = { resolveRunnerEntry: () => globalThis.__runner, runnerEnv: () => ({}), resolvePlaywrightCli: () => null };',
};
// 仕事と試し走りは同じ ExploreSession を使うので、1 つに束ねる
await build({
  stdin: { contents: "export { runAgentJob } from './agent-job.ts'; export { ExploreSession } from '../browser/explore-session.ts'; export { LiveConsults } from './live-consults.ts';", resolveDir: path.dirname(fileURLToPath(import.meta.url)), loader: 'ts' },
  outfile: path.join(dir, 'job.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /^electron$|(^|\/)(net-relays|runner-path)(\.ts)?$/ }, (a) => ({ path: a.path.replace(/^.*\//, '').replace(/\.ts$/, ''), namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path] }));
  } }],
});
const { runAgentJob, ExploreSession, LiveConsults } = require(path.join(dir, 'job.cjs'));

/** 使い捨てのテスト先（メモのアプリの写し） */
function memo(name: string): Project {
  const root = path.join(dir, name);
  fs.cpSync(path.join(repo, 'packages/runner/test/electron-app'), root, { recursive: true });
  return new Project(root);
}

const call = (name: string, input: Record<string, unknown>): AgentToolCall => ({ id: `${name}-${Math.random()}`, name, input });

function run(project: Project, script: (memoName: string) => AgentToolCall[][]) {
  const job = newJob({ chatId: 'c', chatTitle: '会話', item: { no: '1', title: 'メモを足せる', request: 'メモを足すと一覧に出る', features: ['メモ'] }, accountId: 'default' });
  const turns = script(`echo-test-${job.token}-memo`);
  const seen: AgentTurnRequest[] = [];
  const ai: AiProvider = {
    label: '偽物',
    model: 'fake',
    structured: async () => ({ refused: true }),
    turn: async (req) => {
      seen.push(JSON.parse(JSON.stringify(req)) as AgentTurnRequest);
      const calls = turns[seen.length - 1];
      if (!calls) throw new Error(`台本が尽きました: ${JSON.stringify(req.messages.at(-1)).slice(0, 2000)}`);
      return { text: '', calls, raw: { calls }, usage: { input: 1, output: 1 }, stop: 'tool' };
    },
  };
  const nope = () => { throw new Error('アプリでは呼ばない'); };
  const deps = {
    ai, project, dir: path.join(dir, 'jobs'),
    session: nope, account: () => ({ label: '既定' }),
    maps: { load: nope, addScreen: nope, markBroken: nope, explore: nope },
    live: new LiveConsults(1),
  } as unknown as AgentJobDeps;
  const ctx: JobContext = { stage: () => {}, save: () => {}, consult: nope, login: nope, alone: async () => false, stopped: () => false, checkStop: () => {}, root: project.root };
  return { seen, done: runAgentJob(job, ctx, deps, { userMessages: ['メモを足せるか確かめたい'], attachments: [], steering: () => [] }) as Promise<{ status: string; testId?: string; note?: string }> };
}

test('Electron のアプリ: 起動して手を試し、まっさらな起動で通ったテストを保存する（遷移図・ログインは使わない）', { skip, timeout: 120_000 }, async () => {
  const project = memo('memo');
  ExploreSession.appAllowed = () => true;
  const { seen, done } = run(project, (name) => [
    [call('make_value', { name: 'memo', text: name })],
    [call('act', { steps: [
      { action: 'fill', describe: 'メモを書く', role: 'textbox', name: 'メモの内容', value: name },
      { action: 'click', describe: '足す', role: 'button', name: '足す' },
    ] })],
    [call('check', { confirms: 'メモ', title: '足したメモが一覧に出る', close_title: 'メモを足す', caused_by: 1, steps: [{ action: 'expectVisible', describe: '足したメモがある', selector: '#list li', text: name }] })],
    [call('finish', { summary: 'メモを足すと一覧に出る', commit: 'メモのテストを足す', features: ['メモ'] })],
  ]);
  const r = await done;
  assert.equal(r.status, 'passed', JSON.stringify(r));
  const yaml = fs.readFileSync(path.join(project.root, 'tests', `${r.testId}.yaml`), 'utf8');
  assert.deepEqual(listTestGraphs(project).map((x) => x.ok), [true], '保存したテストは読める形');
  assert.match(yaml, /action: fill/);
  assert.match(yaml, /\{\{memo\}\}/, '作ったものの名前は値にする');
  assert.doesNotMatch(yaml, /goto|start:/);
  assert.equal(fs.existsSync(path.join(project.root, 'model')), false, '遷移図は作らない');
  const names = seen[0].tools.map((x) => x.name);
  for (const gone of ['map_find', 'go_screen', 'switch_account', 'use_op', 'state_reset']) assert.ok(!names.includes(gone), gone);
  const first = JSON.stringify(seen[0].messages);
  assert.match(first, /デスクトップのアプリ（Electron）/);
  assert.doesNotMatch(first, /baseUrl/);
  assert.ok(!first.includes(dir), '手元の絶対パスを AI に渡さない');
});

test('Electron のアプリ: 人が起動を確かめていなければ、裏の仕事でも起動しない', async () => {
  for (const allowed of [null, () => false]) {
    ExploreSession.appAllowed = allowed;
    await assert.rejects(ExploreSession.start(memo(`no-${Boolean(allowed)}`), {}), /起動を確かめていません/);
  }
});

/** ログインの要る小さなサイト。signedIn を外から倒すと、途中でログインが切れたことになる */
async function webJob(script: AgentToolCall[][], onTurn: (n: number, site: { signedIn: boolean }) => void, alone: () => Promise<boolean>, signedIn = true) {
  const site = { signedIn };
  const server = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    // 文字が少ないページは「まだ描いている途中」と見て長く待つので、本文を足す
    res.end(`<p>${'試しのサイトの説明。'.repeat(30)}</p>` + (site.signedIn ? '<h1>一覧</h1><button>足す</button>' : '<h1>ログイン</h1><form><input type="email" aria-label="メール"><input type="password" aria-label="パスワード"><button>ログイン</button></form>'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const root = fs.mkdtempSync(path.join(dir, 'web-'));
  fs.writeFileSync(path.join(root, 'project.yaml'), `name: web\nbaseUrl: http://127.0.0.1:${(server.address() as { port: number }).port}\n`);
  const project = new Project(root);
  const job = newJob({ chatId: 'c', chatTitle: '会話', item: { no: '1', title: '足せる', request: '足せる' }, accountId: 'default' });
  const replies: string[] = [];
  const consults: string[] = [];
  const logins: string[] = [];
  let n = 0;
  const ai: AiProvider = {
    label: '偽物', model: 'fake', structured: async () => ({ refused: true }),
    turn: async (req) => {
      replies.push(JSON.stringify(req.messages.at(-1)));
      const calls = script[n++];
      if (!calls) throw new Error(`台本が尽きました: ${replies.at(-1)?.slice(0, 2000)}`);
      onTurn(n, site);
      return { text: '', calls, raw: { calls }, usage: { input: 1, output: 1 }, stop: 'tool' };
    },
  };
  const deps = {
    ai, project, dir: path.join(dir, 'jobs'),
    session: () => ({ accountId: 'default' }), account: () => ({ label: '既定' }),
    maps: { load: () => ({ model: loadModel(project).model, local: emptyModelLocal('default'), problems: [] }), addScreen: () => { throw new Error('足さない'); }, markBroken: () => {}, explore: async () => '' },
    live: new LiveConsults({ max: 1, idleMs: 60_000, emitFrame: () => {}, changed: () => {} }),
  } as unknown as AgentJobDeps;
  const ctx: JobContext = {
    stage: () => {}, save: () => {}, stopped: () => false, checkStop: () => {}, root, alone,
    login: async () => { logins.push('default'); site.signedIn = true; return { saved: true }; },
    consult: async (c) => {
      consults.push(c.title);
      job.consultations.push({ ...c, id: String(consults.length), askedAt: new Date().toISOString() });
      // ブラウザを預け終えてから返事が来る
      await new Promise((r) => setTimeout(r, 50));
      return { choice: HOLD_CHOICE };
    },
  };
  try {
    const out = (await runAgentJob(job, ctx, deps, { userMessages: [], attachments: [], steering: () => [] })) as { status: string };
    return { out, replies, consults, logins };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
const reload = { action: 'reload', describe: '開き直す' };

test('途中でログインが切れても相談にせず、ログインを頼んで開き直して続ける（2 度目は相談する）', { timeout: 120_000 }, async () => {
  const r = await webJob(
    [
      [call('act', { steps: [reload] })],
      [call('ask_human', { title: 'ログイン', question: 'ログインし直していただけますか。', kind: 'missing' })],
      [call('act', { steps: [reload] })],
      [call('ask_human', { title: '2 度目', question: 'またログイン画面です。', kind: 'missing' })],
    ],
    (n, site) => { if (n === 1 || n === 3) site.signedIn = false; },
    async () => false,
  );
  assert.deepEqual(r.logins, ['default']);
  assert.match(r.replies[2], /まだ利用者には相談していません/);
  assert.match(r.replies[2], /足す/, 'ログインした後の画面を AI に返す');
  assert.deepEqual(r.consults, ['2 度目']);
  assert.equal(r.out.status, 'held');
});

test('ほかの仕事と重なって止まったら、1 件だけで試し直してから相談する。判断の相談はすぐ出す', { timeout: 120_000 }, async () => {
  const left = [true, false];
  const ask = (title: string, kind: string) => [call('ask_human', { title, question: 'どうしますか。', kind })];
  const stuck = await webJob([ask('1 度目', 'stuck'), ask('2 度目', 'stuck')], () => {}, async () => left.shift() ?? false);
  assert.match(stuck.replies[1], /ここからは 1 件だけで動きます/);
  assert.deepEqual(stuck.consults, ['2 度目']);
  let asked = 0;
  const decision = await webJob([ask('判断', 'decision')], () => {}, async () => { asked++; return true; });
  assert.deepEqual(decision.consults, ['判断']);
  assert.equal(asked, 0);
});
