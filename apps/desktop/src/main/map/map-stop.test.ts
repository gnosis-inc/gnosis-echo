// 探検が必ず止まること（#1669）を、Electron もブラウザも開かずに確かめる。ランナーは偽の子プロセスに差し替える
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Project } from '@gnosis-echo/core';

const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(fileURLToPath(new URL('./.map-stop-test-', import.meta.url)));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const stubs: Record<string, string> = {
  electron: 'module.exports = {};',
  'net-relays': 'module.exports = { netEnvFor: async () => ({}) };',
  'runner-path': "module.exports = { resolveRunnerEntry: async () => 'runner.js', runnerEnv: () => ({}) };",
};
await build({
  stdin: { contents: "export * from './map-controller.ts'; export { aiBrowsers } from '../browser/ai-browsers.ts';", resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts' },
  outfile: path.join(dir, 'map.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /^electron$|(^|\/)(net-relays|runner-path)(\.ts)?$/ }, (a) => ({ path: a.path.replace(/^.*\//, '').replace(/\.ts$/, ''), namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path] }));
  } }],
});
const { MapController, aiBrowsers } = require(path.join(dir, 'map.cjs'));

class Child extends EventEmitter {
  stdin = Object.assign(new EventEmitter(), { destroyed: false, write: () => true });
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  signals: string[] = [];
  /** SIGTERM を聞かない（固まったブラウザを抱えている） */
  deaf = false;
  args: string[];
  constructor(args: string[]) { super(); this.args = args; }
  kill(sig = 'SIGTERM'): boolean {
    this.signals.push(sig);
    if (!this.deaf || sig === 'SIGKILL') queueMicrotask(() => this.emit('close', null));
    return true;
  }
  say(event: unknown): void { this.stdout.emit('data', Buffer.from(`${JSON.stringify(event)}\n`)); }
}
const children: Child[] = [];
const cp = require('node:child_process') as { spawn: unknown };
const realSpawn = cp.spawn;
cp.spawn = (_c: string, args: string[]) => { const c = new Child(args); children.push(c); return c; };
after(() => { cp.spawn = realSpawn; });
beforeEach(() => { children.length = 0; });

let n = 0;
const project = () => {
  const root = path.join(dir, `p${++n}`);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'project.yaml'), 'name: t\nbaseUrl: http://127.0.0.1:1\n');
  return new Project(root);
};
type P = { status: string; message?: string; states: number };
const make = () => { const seen: P[] = []; return { seen, maps: new MapController({ emit: (p: P) => seen.push(p) }) }; };
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const state = { id: 'a', url: 'http://127.0.0.1:1/', path: '/', title: 'トップ', depth: 0, fingerprint: 'a', signature: '/\n- heading "トップ"', ariaExcerpt: '- heading "トップ"', controls: [], via: [], storage: { cookies: [], localStorage: {}, sessionStorage: {} } };

test('続けて頼まれても、同時に走る探検は 1 つだけ（起動の支度中に来た頼みも数える）', async () => {
  const { maps } = make();
  const a = project();
  const b = project();
  maps.exploreIfMissing(a, 'default', undefined);
  maps.exploreIfMissing(a, 'default', undefined);
  maps.exploreIfMissing(b, 'default', undefined);
  await flush();
  assert.equal(children.filter((c) => c.signals.length === 0).length, 1);
  maps.cancel();
  await flush();
  assert.equal(maps.busy, false);
});

test('「止める」を押したら、待っていた自動の探検も続けて始めない', async () => {
  const { maps } = make();
  const a = project();
  maps.exploreIfMissing(a, 'default', undefined);
  await flush();
  maps.exploreIfMissing(a, 'member', undefined);
  maps.cancel();
  await flush();
  assert.equal(children.length, 1);
  assert.equal(maps.busy, false);
});

test('起動の支度中に「止める」を押したら、ランナーを起動しない', async () => {
  const { maps } = make();
  maps.exploreIfMissing(project(), 'default', undefined);
  maps.cancel();
  await flush();
  assert.equal(children.length, 0);
  assert.equal(maps.busy, false);
});

test('上限を過ぎても終わらず、止める合図も聞かないランナーは強制で落とし、見つけた画面は遷移図に残す', async (c) => {
  c.mock.timers.enable({ apis: ['setTimeout'] });
  const { maps, seen } = make();
  const a = project();
  maps.exploreIfMissing(a, 'default', undefined);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  const [child] = children;
  child.deaf = true;
  child.say({ type: 'map:state', state });
  // 探検の上限 8 分 + 見張りの猶予 1 分
  const limitMs = 9 * 60_000;
  c.mock.timers.tick(limitMs + 29_000);
  assert.deepEqual(child.signals, []);
  c.mock.timers.tick(1_000);
  assert.deepEqual(child.signals, ['SIGTERM']);
  c.mock.timers.tick(10_000);
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(maps.busy, false);
  assert.equal(seen.at(-1)?.status, 'done');
  // 探検した記録が付くので、次に開いたときに初めから繰り返さない
  assert.equal(maps.load(a, 'default').local.explored.partial, true);
  assert.equal(maps.load(a, 'default').model.screens.length, 1);
});

test('強制で落としても終わりの知らせが来なければ、終わったことにして次を始められる', async (c) => {
  c.mock.timers.enable({ apis: ['setTimeout'] });
  const { maps, seen } = make();
  maps.exploreIfMissing(project(), 'default', undefined);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  children[0].kill = () => true;
  maps.cancel();
  c.mock.timers.tick(10_000);
  c.mock.timers.tick(5_000);
  assert.equal(maps.busy, false);
  assert.equal(seen.at(-1)?.status, 'stopped');
});

test('開いたテスト先に譲ったら、そのテスト先の探検だけが続く', async () => {
  const { maps } = make();
  const b = project();
  maps.exploreIfMissing(project(), 'default', undefined);
  await flush();
  maps.exploreIfMissing(b, 'default', undefined);
  await flush();
  await flush();
  assert.equal(children.length, 2);
  assert.deepEqual(children[1].signals, []);
  assert.equal(maps.running.projectRoot, b.root);
  maps.cancel();
  await flush();
});

test('探検は裏の作業なので、画面に出す AI の作業の一覧（左の欄・テスト先のアイコンの印）には載せない', async () => {
  const { maps } = make();
  const run = maps.explore(project(), 'default', undefined);
  await flush();
  children[0].say({ type: 'map:state', state });
  assert.equal(maps.busy, true);
  assert.deepEqual(aiBrowsers.list(), []);
  maps.cancel();
  await run;
  assert.deepEqual(aiBrowsers.list(), []);
});
