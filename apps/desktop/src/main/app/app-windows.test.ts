import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppWindows, readDevToolsPort, type AppWindowState } from './app-windows.ts';

/** 本物の Electron の代わりに、受け取った引数と HOME・鍵を書き出して待つだけの本体を置いたリポジトリ */
function fakeRepo(): { root: string; out: string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-appwin-')));
  const out = path.join(root, 'out.txt');
  const dist = path.join(root, 'node_modules', 'electron', 'dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'electron', 'path.txt'), 'fake');
  const bin = path.join(dist, 'fake');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" > "${out}"\necho "$HOME" >> "${out}"\necho "$GNOSIS_ECHO_SESSION_KEY" >> "${out}"\nexec sleep 30\n`, { mode: 0o755 });
  return { root, out };
}

const waitFor = async (ok: () => boolean) => {
  for (let i = 0; i < 750 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ok());
};

test('アカウントごとの置き場で開き、閉じても次に同じデータ・同じ鍵で開く', { skip: process.platform === 'win32' }, async () => {
  const { root, out } = fakeRepo();
  const data = path.join(root, 'data');
  const seen: AppWindowState[] = [];
  const wins = new AppWindows({ dataDir: (_r, account) => path.join(data, account), crypt: null, onChange: (_r, s) => seen.push(s), onFrame: () => undefined });
  try {
    const target = { kind: 'electron' as const, cwd: '.', args: ['.'] };
    // CDP のポートが書かれるまでは起動中
    assert.equal((await wins.open(root, target, 'default')).status, 'starting');
    await waitFor(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8').split('\n').length >= 4);
    const [args, home, key] = fs.readFileSync(out, 'utf8').split('\n');
    const dir = path.join(data, 'default');
    assert.equal(args, `-r ${path.join(dir, 'echo-app-hook.cjs')} . --user-data-dir=${path.join(dir, 'userData')} --remote-debugging-port=0 --disable-backgrounding-occluded-windows --disable-renderer-backgrounding${process.platform === 'darwin' ? ' --use-mock-keychain' : ''}`);
    assert.equal(home, path.join(data, 'default', 'home'));
    // 2 つ目は開かない（同じデータを 2 つのアプリが触らない）
    await wins.open(root, target, 'default');
    assert.equal(seen.filter((s) => s.status === 'starting').length, 1);

    wins.close(root);
    await waitFor(() => !wins.isOpen(root));
    // echo が閉じたのは「落ちた」ではない
    assert.deepEqual(wins.state(root, 'default'), { status: 'closed', account: 'default' });

    fs.rmSync(out);
    await wins.open(root, target, 'default');
    await waitFor(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8').split('\n').length >= 4);
    assert.equal(fs.readFileSync(out, 'utf8').split('\n')[2], key);
  } finally {
    wins.closeAll();
    await waitFor(() => !wins.isOpen(root));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('起動できないときは閉じたまま理由を返す', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-appwin-')));
  const wins = new AppWindows({ dataDir: () => path.join(root, 'data'), crypt: null, onChange: () => undefined, onFrame: () => undefined });
  try {
    const s = await wins.open(root, { kind: 'electron', cwd: '../..', args: ['.'] }, 'default');
    assert.equal(s.status, 'closed');
    assert.match(s.error ?? '', /target\.cwd/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('DevToolsActivePort の 1 行目をポートとして読む', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-appwin-'));
  try {
    assert.equal(readDevToolsPort(dir), null);
    fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), '53211\n/devtools/browser/x\n');
    assert.equal(readDevToolsPort(dir), 53211);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('準備のコマンドをリポジトリの一番上で順に流し、落ちたらそこで止めて出力の終わりを返す', { skip: process.platform === 'win32' }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-appwin-')));
  const seen: AppWindowState[] = [];
  const wins = new AppWindows({ dataDir: () => path.join(root, 'data'), crypt: null, onChange: (_r, s) => seen.push(s), onFrame: () => undefined });
  try {
    const target = { kind: 'electron' as const, cwd: '.', args: ['.'], prepare: ['pwd > where.txt', 'echo built', 'echo boom >&2; exit 3', 'touch never.txt'] };
    const s = await wins.prepare(root, target, 'default');
    assert.equal(fs.readFileSync(path.join(root, 'where.txt'), 'utf8').trim(), root);
    assert.equal(fs.existsSync(path.join(root, 'never.txt')), false);
    assert.equal(s.status, 'closed');
    assert.equal(s.preparing, undefined);
    assert.match(s.error ?? '', /exit 3/);
    assert.match(s.error ?? '', /boom/);
    // 流している間は準備中として届く
    assert.ok(seen.some((x) => x.preparing === true));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('準備をやめると、その先で起こされた処理まで止まり、止まるまで準備中のまま', { skip: process.platform === 'win32' }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-appwin-')));
  const wins = new AppWindows({ dataDir: () => path.join(root, 'data'), crypt: null, onChange: () => undefined, onFrame: () => undefined });
  try {
    // シェルの先で起こした処理が、2 秒後に印を書く
    const target = { kind: 'electron' as const, cwd: '.', args: ['.'], prepare: ['sh -c "sleep 2; touch late.txt" & echo started; wait'] };
    const done = wins.prepare(root, target, 'default');
    await waitFor(() => wins.state(root, 'default').log?.some((l) => l.includes('started')) === true);
    wins.stopPrepare(root);
    const s = await done;
    assert.match(s.error ?? '', /準備をやめました|Stopped preparing/);
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(fs.existsSync(path.join(root, 'late.txt')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('準備の出力は長さを切り、手元のホームの場所を伏せる', { skip: process.platform === 'win32' }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-appwin-')));
  const wins = new AppWindows({ dataDir: () => path.join(root, 'data'), crypt: null, onChange: () => undefined, onFrame: () => undefined });
  try {
    const target = { kind: 'electron' as const, cwd: '.', args: ['.'], prepare: ['echo "$HOME/x"; head -c 5000 /dev/zero | tr "\\\\0" a; exit 1'] };
    const s = await wins.prepare(root, target, 'default');
    assert.match(s.error ?? '', /~\/x/);
    assert.ok(!(s.error ?? '').includes(os.homedir() + '/x'));
    assert.ok((s.error ?? '').split('\n').every((l) => l.length <= 501));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('止めても終わらない処理や、出力を閉じて裏に残った処理も、まとまりごと落としてから準備中を解く', { skip: process.platform === 'win32' }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-appwin-')));
  const wins = new AppWindows({ dataDir: () => path.join(root, 'data'), crypt: null, onChange: () => undefined, onFrame: () => undefined });
  try {
    // 出力を閉じて裏に残り、SIGTERM を無視して 7 秒後に印を書く処理
    const target = { kind: 'electron' as const, cwd: '.', args: ['.'], prepare: [`node -e "process.on('SIGTERM', () => {}); setTimeout(() => require('fs').writeFileSync('late.txt', ''), 7000)" >/dev/null 2>&1 </dev/null & sleep 1; echo started`] };
    const t0 = Date.now();
    const s = await wins.prepare(root, target, 'default');
    // 裏に残った処理が落ちるまで（5 秒の猶予のあと）準備中のまま
    assert.ok(Date.now() - t0 >= 4500);
    assert.equal(s.error, undefined);
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(fs.existsSync(path.join(root, 'late.txt')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
