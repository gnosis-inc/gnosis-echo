// agent-context / schema --json と、アプリ同梱ランチャーのテスト。
// `npm test`（tsc -b のあと node:test。追加の依存なし）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 子の CLI は日本語で出す（端末のロケールに左右されない）
process.env.GNOSIS_ECHO_LANG = 'ja';

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, '../dist/bin.js');
const repo = path.resolve(here, '../../..');
// Windows の絶対パス（d:\…）はそのままでは import できない。file:// の URL にして渡す
const core = await import(pathToFileURL(path.join(repo, 'packages/core/dist/index.js')).href);

const cli = (...args) => execFileSync(process.execPath, [bin, ...args], { encoding: 'utf8' });

test('ステップの JSON Schema が zod 定義の全 action を持つ', () => {
  const schema = core.stepJsonSchema();
  const actions = schema.oneOf.map((o) => o.properties.action.const);
  const zodActions = core.Step.options.map((o) => o.shape.action.value);
  assert.deepEqual(actions, zodActions);
  for (const o of schema.oneOf) {
    assert.ok(o.required.includes('describe'), `${o.properties.action.const} は describe 必須`);
    assert.equal(o.additionalProperties, false);
  }
  const fill = schema.oneOf.find((o) => o.properties.action.const === 'fill');
  // value / valueFrom はどちらか必須（superRefine）なので、どちらも required には入らない
  assert.ok(!fill.required.includes('value') && !fill.required.includes('valueFrom'));
  const input = schema.oneOf.find((o) => o.properties.action.const === 'awaitUserInput');
  assert.equal(input.properties.timeoutMs.default, 300000);
  assert.ok(!input.required.includes('timeoutMs'), 'default があるものは省略可');
  // zod 標準の変換に足している分（どのキーで形が決まるか・.int() 由来の巨大な上限を載せない）
  assert.deepEqual(schema.discriminator, { propertyName: 'action' });
  assert.equal(input.properties.timeoutMs.type, 'integer');
  assert.equal(input.properties.timeoutMs.maximum, undefined);
});

test('ノードの JSON Schema: id のパターンと steps の既定値', () => {
  const node = core.nodeJsonSchema();
  assert.deepEqual(node.required, ['id', 'title']);
  assert.equal(node.properties.id.pattern, '^[A-Za-z0-9._-]+$');
  assert.deepEqual(node.properties.steps.default, []);
});

test('agent-context は JSON を出し、全コマンドと環境情報を含む', () => {
  const ctx = JSON.parse(cli('agent-context'));
  const names = ctx.commands.map((c) => c.name);
  for (const n of ['init', 'list', 'test', 'model', 'run', 'runs', 'show', 'ref', 'connect', 'secret', 'results', 'schema', 'agent-context', 'agent']) {
    assert.ok(names.includes(n), `${n} がない`);
  }
  assert.equal(ctx.stepSchema.oneOf.length, core.stepJsonSchema().oneOf.length);
  assert.equal(ctx.environment.bundled, false);
  assert.ok(ctx.environment.runner, 'ランナーが見つかる（build 済みの前提）');
});

test('schema --json はステップの JSON Schema だけを出す', () => {
  assert.deepEqual(JSON.parse(cli('schema', '--json')), core.stepJsonSchema());
});

test('ランチャー（sh）: シンボリックリンクを辿り、アプリ本体を Node として起動する', { skip: process.platform === 'win32' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-launcher-'));
  try {
    const contents = path.join(tmp, 'gnosis echo.app', 'Contents'); // 空白入りのパスでも動くこと
    fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(contents, 'Resources', 'bin'), { recursive: true });
    // アプリ本体の代わり: 受け取った環境変数と引数を出し、終了コード 3 で終わる
    const fake = path.join(contents, 'MacOS', 'gnosis-echo');
    fs.writeFileSync(
      fake,
      '#!/bin/sh\necho "RUN_AS_NODE=$ELECTRON_RUN_AS_NODE"\necho "NODE_OPTIONS=${NODE_OPTIONS-unset}"\n' +
        'echo "BROWSERS=$PLAYWRIGHT_BROWSERS_PATH"\necho "BUNDLED=$GNOSIS_ECHO_BUNDLED"\n' +
        'for a in "$@"; do echo "ARG=$a"; done\nexit 3\n',
    );
    fs.chmodSync(fake, 0o755);
    const launcher = path.join(contents, 'Resources', 'bin', 'gnosis-echo');
    fs.copyFileSync(path.join(repo, 'apps/desktop/resources/bin/gnosis-echo'), launcher);
    fs.chmodSync(launcher, 0o755);
    // /usr/local/bin に張るリンクの代わり（相対リンク）
    fs.mkdirSync(path.join(tmp, 'bin'));
    const link = path.join(tmp, 'bin', 'gnosis-echo');
    fs.symlinkSync(path.relative(path.dirname(link), launcher), link);

    const r = spawnSync(link, ['run', '--op', 'a b'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '--require /evil.js', PLAYWRIGHT_BROWSERS_PATH: '' },
    });
    assert.equal(r.status, 3, r.stderr);
    const lines = r.stdout.trim().split('\n');
    const resources = fs.realpathSync(path.join(contents, 'Resources'));
    assert.deepEqual(lines, [
      'RUN_AS_NODE=1',
      'NODE_OPTIONS=unset',
      `BROWSERS=${resources}/ms-playwright`,
      'BUNDLED=1',
      `ARG=${resources}/runner/cli.cjs`,
      'ARG=run',
      'ARG=--op',
      'ARG=a b',
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ランチャー（cmd）は ASCII のみ・CRLF', () => {
  const buf = fs.readFileSync(path.join(repo, 'apps/desktop/resources/bin/gnosis-echo.cmd'));
  assert.ok(buf.every((b) => b < 0x80), 'cmd は OEM コードページで読まれるので ASCII に限る');
  const text = buf.toString('latin1');
  assert.equal(text.split('\r\n').length, text.split('\n').length, '改行は CRLF');
});

test('review: 確認項目の入口が agent-context にあり、引数の誤りはアプリに頼む前に断る', () => {
  const ctx = JSON.parse(cli('agent-context'));
  const review = ctx.commands.find((c) => c.name === 'review');
  assert.ok(review, 'review が無い');
  assert.match(review.summary, /unverified/);
  const url = 'https://github.com/example/app/pull/1';
  const env = { ...process.env, HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'echo-review-')) };
  for (const [args, message] of [
    [['review', 'merge', url], /review merge はありません/],
    [['review', 'checks'], /PR \/ MR の URL/],
    [['review', 'rm', url], /review checks の項目の id/],
    [['review', 'add', url, '--kind', 'change', '--title', 'T'], /--kind --title --steps --expected が要る/],
    [['review', 'add', url, '--kind', 'other', '--title', 'T', '--steps', 'S', '--expected', 'E'], /change（変わる動作）/],
    [['review', 'edit', url, 'id'], /変える欄/],
    [['review', 'checks', url, '--lang', 'fr'], /--lang は ja \/ en/],
  ]) {
    const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, message);
  }
});
