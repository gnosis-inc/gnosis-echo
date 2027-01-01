// 対象が Electron のアプリのテストの実行（#1810）。アプリ（echo）が --screen で流すとき、対象の窓を人の前に出さず、
// 画面は実況（frame）で渡す。人の操作を待つ手は、映した画面の上の操作（user:screen）で進められる。
// Electron の本体が無い所と、画面の無い Linux では飛ばす
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Project, writeTestGraph } from '@gnosis-echo/core';
import { resolveElectronBin } from '../dist/drivers/electron.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, '..', 'dist', 'index.js');
// アプリの写しはリポジトリの中に置く（Electron の本体は、テスト先のリポジトリの内側にあるものしか使わない）。out-test は git に入らない
const work = path.join(here, '..', '..', '..', 'apps', 'desktop', 'out-test');

const skip = (() => {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return '画面が無い';
  try {
    resolveElectronBin(path.join(here, 'electron-app'), path.join(here, 'electron-app'));
    return false;
  } catch {
    return 'Electron の本体が無い';
  }
})();

test('アプリの窓を出さずにテストを流し、人の操作は映した画面の上で受ける', { skip, timeout: 120_000 }, async (t) => {
  fs.mkdirSync(work, { recursive: true });
  const root = fs.mkdtempSync(path.join(work, 'app-run-'));
  // Windows では閉じたばかりのアプリがフォルダを掴んでいることがある。消せなくても結果は変わらない
  t.after(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }).catch(() => undefined));
  fs.cpSync(path.join(here, 'electron-app'), root, { recursive: true });
  // 「足す」を右下の 4 分の 1 に広げる（窓の大きさを取り違えると、押した所が窓の外になる）
  const html = path.join(root, 'index.html');
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('</head>', '<style>#add { position: fixed; right: 0; bottom: 0; width: 50%; height: 50%; }</style></head>'));
  writeTestGraph(new Project(root), {
    id: 'hand-over',
    title: '人がメモを足す',
    purpose: '人がメモを足せる',
    features: ['メモ'],
    nodes: [
      {
        id: 'n1',
        after: [],
        steps: [
          { action: 'click', describe: '窓の濃さを読む', role: 'button', name: '窓の濃さ' },
          // Linux は窓の透明が効かない
          { action: 'expectVisible', describe: '窓の濃さ', text: process.platform === 'linux' ? '濃さ' : '濃さ 0', exact: process.platform !== 'linux' },
          { action: 'awaitUser', describe: '人が足す', message: '「足す」を押してください' },
        ],
      },
      { id: 'n2', after: ['n1'], check: { confirms: 'メモ', waiver: '人の操作の結果を見る', steps: [{ action: 'expectVisible', describe: '足した', selector: '#list li', timeoutMs: 3000 }] } },
    ],
  });

  const child = spawn(process.execPath, [entry, '--workspace', root, '--test', 'hand-over', '--run', 'r1', '--runs-dir', path.join(root, 'runs'), '--screen'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const send = (cmd) => child.stdin.write(`${JSON.stringify(cmd)}\n`);
  const events = [];
  let err = '';
  let buf = '';
  let touched = false;
  child.stderr.on('data', (c) => (err += c));
  child.stdout.on('data', (c) => {
    const lines = (buf + c).split('\n');
    buf = lines.pop();
    for (const l of lines) if (l.trim()) events.push(JSON.parse(l));
    // 人の番になり、画面も届いたら、映した画面の右下を押して続ける
    if (!touched && events.some((e) => e.type === 'await:user') && events.some((e) => e.type === 'frame')) {
      touched = true;
      send({ type: 'user:screen', input: { kind: 'mouse', event: 'down', x: 0.75, y: 0.75, button: 'left', clickCount: 1 } });
      send({ type: 'user:screen', input: { kind: 'mouse', event: 'up', x: 0.75, y: 0.75, button: 'left', clickCount: 1 } });
      setTimeout(() => send({ type: 'user:continue' }), 500);
    }
  });
  const code = await new Promise((r) => child.on('close', r));
  const failed = events.filter((e) => e.type === 'step:end' && e.record.status === 'failed').map((e) => e.record.error);
  assert.equal(code, 0, [...failed, ...events.filter((e) => e.type === 'log').map((e) => e.message), err].join('\n'));
  const frame = events.find((e) => e.type === 'frame');
  // 窓の内側の大きさが付く（無いと、echo の画面は映すだけで操作を受けない）
  assert.ok(frame.width > 0 && frame.width <= 640 && frame.height > 0 && frame.height <= 480, `${frame.width}x${frame.height}`);
});
