// 対象が Electron のアプリのときの試し走り（#1748）。electron-app を本当に起動して、頼み（explore:op）を送る。
// Electron の本体が無い所と、画面の無い Linux では飛ばす（組み立てから保存までは apps/desktop の agent-job-app.test.ts）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appStepProblem, appUrl } from '../dist/explore.js';
import { resolveElectronBin } from '../dist/drivers/electron.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, '..', 'dist', 'index.js');
const app = path.join(here, 'electron-app');

const skip = (() => {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return '画面が無い';
  try {
    resolveElectronBin(app, app);
    return false;
  } catch {
    return 'Electron の本体が無い';
  }
})();

test('アプリの画面の場所には、手元の絶対パスを出さない', () => {
  assert.equal(appUrl('file:///Users/me/work/app/index.html'), 'app:index.html');
  assert.equal(appUrl('file:///C:/work/app/index.html?token=x#/settings'), 'app:index.html#/settings');
  assert.equal(appUrl('http://localhost:5173/a'), 'http://localhost:5173/a');
});

test('アプリに無い手（goto・closeTab・保存した秘密）は理由を付けて断る', () => {
  assert.match(appStepProblem({ action: 'goto', describe: 'x', path: '/' }), /goto/);
  assert.match(appStepProblem({ action: 'closeTab', describe: 'x' }), /closeTab/);
  assert.match(appStepProblem({ action: 'fill', describe: 'x', selector: 'input', valueFrom: 'PW' }), /PW/);
  assert.equal(appStepProblem({ action: 'fill', describe: 'x', selector: 'input', value: 'a' }), null);
});

test('アプリを見えない窓で起動し、画面を読んで、押した手をテストに残る形で返す', { skip }, async () => {
  const child = spawn(process.execPath, [entry, '--workspace', app, '--explore'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise((r) => child.on('close', r));
  const events = [];
  let wake = () => undefined;
  let buf = '';
  child.stdout.on('data', (c) => {
    const lines = (buf + c).split('\n');
    buf = lines.pop();
    for (const l of lines) if (l.trim()) events.push(JSON.parse(l));
    wake();
  });
  let ended = false;
  void closed.then(() => ((ended = true), wake()));
  const next = async (match) => {
    for (;;) {
      const hit = events.find(match);
      if (hit) return hit;
      if (ended) throw new Error(`ランナーが終わりました: ${events.filter((e) => e.type === 'log').at(-1)?.message ?? ''}`);
      await new Promise((r) => (wake = r));
    }
  };
  let n = 0;
  const op = async (o) => {
    const id = `r${++n}`;
    child.stdin.write(`${JSON.stringify({ type: 'explore:op', id, op: o })}\n`);
    return (await next((e) => e.type === 'explore:reply' && e.id === id)).reply;
  };
  try {
    const first = await next((e) => e.type === 'snapshot');
    assert.equal(first.login, false);
    assert.equal(first.url, 'app:index.html');
    const { view } = await op({ op: 'look', shot: true });
    assert.match(view.aria, /textbox "メモの内容"/);
    assert.ok(view.shot.length > 1000);
    assert.ok(view.viewport.width <= 640, '窓の内側の大きさ');
    assert.equal(view.login, false);
    const ref = /button "足す" \[ref=(e\d+)\]/.exec(view.aria)[1];
    const { act } = await op({
      op: 'act',
      steps: [
        { action: 'fill', describe: '書く', role: 'textbox', name: 'メモの内容', value: '牛乳' },
        { action: 'click', describe: '足す', ref },
        { action: 'expectVisible', describe: '出た', text: '牛乳' },
      ],
    });
    assert.equal(act.ok, true, act.error);
    assert.deepEqual(act.steps[1], { action: 'click', describe: '足す', role: 'button', name: '足す', exact: true });
    // 人の作業の前に窓を出さない（Linux は窓の透明が効かない）
    if (process.platform !== 'linux') {
      const quiet = await op({ op: 'act', steps: [{ action: 'click', describe: '濃さ', role: 'button', name: '窓の濃さ' }, { action: 'expectVisible', describe: '透明', text: '濃さ 0', exact: true }] });
      assert.equal(quiet.act.ok, true, quiet.act.error);
    }
    assert.match((await op({ op: 'act', steps: [{ action: 'goto', describe: '開く', path: '/' }] })).act.error, /goto/);
    assert.ok((await op({ op: 'zoom', box: { x: 0, y: 0, w: 100, h: 50 } })).image.length > 500);
    // 相談のときに画面を映し、人の操作を手として受け取る
    assert.equal((await op({ op: 'live', on: true })).ok, true);
    const frame = await next((e) => e.type === 'explore:frame');
    assert.ok(frame.width <= 640);
    assert.equal((await op({ op: 'record', on: true })).ok, true);
  } finally {
    if (!ended) {
      child.stdin.write(`${JSON.stringify({ type: 'explore:end' })}\n`);
      const t = setTimeout(() => child.kill(), 30_000);
      await closed;
      clearTimeout(t);
    }
  }
  assert.equal(child.exitCode, 0);
});
