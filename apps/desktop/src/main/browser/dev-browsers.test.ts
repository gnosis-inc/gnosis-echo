import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DevBrowsers } from './dev-browsers.ts';

/** 偽の playwright/cli.js。引数を記録して、環境変数 FAKE_EXIT の終了コードで終わる */
function fakeCli(): { cli: string; argsFile: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-browsers-'));
  const argsFile = path.join(dir, 'args.json');
  const cli = path.join(dir, 'cli.js');
  fs.writeFileSync(
    cli,
    `require('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));\n` +
      `process.exit(Number(process.env.FAKE_EXIT ?? 0));\n`,
  );
  return { cli, argsFile };
}

test('install chromium を呼び、0 で終われば ready', async () => {
  const { cli, argsFile } = fakeCli();
  const b = new DevBrowsers();
  const lines: string[] = [];
  const p = b.start({ cli, execPath: process.execPath, log: (l) => lines.push(l) });
  assert.equal(b.status.kind, 'installing');
  assert.throws(() => b.assertReady(), /準備しています/);
  await p;
  assert.equal(b.status.kind, 'ready');
  assert.deepEqual(JSON.parse(fs.readFileSync(argsFile, 'utf8')), ['install', 'chromium']);
  b.assertReady();
  assert.ok(lines.some((l) => l.includes('揃っています')));
});

test('0 以外で終われば failed になり、手で入れる案内を出す', async () => {
  const { cli } = fakeCli();
  const b = new DevBrowsers();
  await b.start({ cli, execPath: process.execPath, env: { FAKE_EXIT: '3' } });
  assert.equal(b.status.kind, 'failed');
  assert.throws(() => b.assertReady(), /終了コード 3[\s\S]*npx playwright install chromium/);
});

test('実行ファイルが無ければ failed（reject はしない）', async () => {
  const b = new DevBrowsers();
  await b.start({ cli: '/nonexistent/cli.js', execPath: '/nonexistent/node' });
  assert.equal(b.status.kind, 'failed');
  assert.throws(() => b.assertReady(), /失敗しました/);
});

test('走っている間にもう一度 start しても二重には走らない', async () => {
  const { cli } = fakeCli();
  const b = new DevBrowsers();
  const p1 = b.start({ cli, execPath: process.execPath });
  const p2 = b.start({ cli, execPath: process.execPath });
  assert.equal(p1, p2);
  await p1;
  assert.equal(b.status.kind, 'ready');
});

test('ready は確かめている途中なら終わるまで待ち、揃えば通る・失敗なら理由で止める', async () => {
  const { cli } = fakeCli();
  const ok = new DevBrowsers();
  void ok.start({ cli, execPath: process.execPath });
  assert.equal(ok.status.kind, 'installing');
  await ok.ready();
  assert.equal(ok.status.kind, 'ready');

  const ng = new DevBrowsers();
  void ng.start({ cli, execPath: process.execPath, env: { FAKE_EXIT: '3' } });
  await assert.rejects(ng.ready(), /終了コード 3/);

  // 始めていなければ待たずに通る（配布版・cli が見つからないとき）
  await new DevBrowsers().ready();
});
