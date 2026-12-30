// ログインが無くて作成画面を開くとき、本文が長くても題だけにならないことのテスト（#1668）。通信はしない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitCreateIssue, issueBodies, useMemoryKeyring } from '../dist/index.js';

const noFetch = async () => assert.fail('通信しないはず');

// echo の「接続」のトークンも使われるので、キーチェーンはメモリにする
useMemoryKeyring();

/** gh・glab・git の資格情報が何も無い PC で動かす（開発者の PC のログインには触らない） */
async function withoutLogin(remote, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-long-body-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=a@example.com', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'init');
  git('remote', 'add', 'origin', remote);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  for (const cli of ['gh', 'glab']) fs.writeFileSync(path.join(bin, cli), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_CONFIG_DIR: bin, GLAB_CONFIG_DIR: bin,
    GIT_CONFIG_GLOBAL: path.join(bin, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_ASKPASS: '', SSH_ASKPASS: '',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
    GH_TOKEN: undefined, GITHUB_TOKEN: undefined, GITLAB_TOKEN: undefined,
    GNOSIS_ECHO_GITHUB_TOKEN: undefined, GNOSIS_ECHO_GITLAB_TOKEN: undefined, GNOSIS_ECHO_GITLAB_HOST: undefined,
  };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const apply = (e) => { for (const [k, v] of Object.entries(e)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
  apply(env);
  try {
    return await run(dir);
  } finally {
    apply(before);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const base = { account: 'admin', device: 'pc' };
const context = (steps, logs) => ({
  urls: ['https://app.example.test/settings/members'],
  steps: Array.from({ length: steps }, (_, i) => ({ id: String(i), t: '2026-12-25T01:00:00.000Z', text: `「メンバーの設定 ${i + 1}」をクリックする`, url: 'https://app.example.test/settings/members' })),
  console: Array.from({ length: logs }, () => ({ ...base, t: '2026-12-25T01:00:00.000Z', kind: 'console', level: 'error', text: 'TypeError: boom '.repeat(8) })),
  requests: [],
});
const submit = (dir, memo, c) => {
  const [body, ...shorter] = issueBodies(memo, c, { logs: true, steps: true });
  return gitCreateIssue(dir, { title: '保存できない', body, shorter }, noFetch, noFetch);
};
const bodyOf = (r) => new URL(r.url).searchParams.get('body');

test('短い本文は、そのまま全部入る', async () => {
  await withoutLogin('https://github.com/o/r.git', async (dir) => {
    const r = await submit(dir, 'メモ', context(3, 1));
    assert.equal(r.state, 'manual');
    assert.equal(r.fullBody, undefined);
    assert.match(bodyOf(r), /^メモ\n\n## 画面\n[\s\S]*## 直前の操作\n[\s\S]*## console（1）/);
  });
});

test('ログが長いときは、ログだけを省いてメモ・画面・直前の操作を残す', async () => {
  await withoutLogin('https://github.com/o/r.git', async (dir) => {
    const r = await submit(dir, 'メモ', context(5, 50));
    const body = bodyOf(r);
    assert.ok(r.url.length <= 7000);
    assert.match(body, /^メモ\n\n## 画面\n\n- https:\/\/app\.example\.test\/settings\/members/);
    assert.equal(body.match(/をクリックする/g).length, 5);
    assert.doesNotMatch(body, /boom/);
    assert.match(body, /console と失敗した通信を省きました/);
    // 省く前の全文は呼んだ側に返す
    assert.match(r.fullBody, /boom/);
  });
});

test('操作が長いときは、古い操作から省いて直前の方を残す', async () => {
  await withoutLogin('https://github.com/o/r.git', async (dir) => {
    const r = await submit(dir, 'メモ', context(30, 0));
    const body = bodyOf(r);
    assert.ok(r.url.length <= 7000);
    assert.match(body, /^メモ\n\n## 画面\n/);
    assert.match(body, /「メンバーの設定 30」/);
    assert.doesNotMatch(body, /「メンバーの設定 1」/);
    const kept = body.match(/をクリックする/g).length;
    assert.ok(kept >= 10, `残った操作 ${kept}`);
    assert.match(body, new RegExp(`古い操作 ${30 - kept} 件を省きました`));
  });
});

test('メモだけで入り切らないときは、入る所まで残す（絵文字の途中で切らない・GitLab も同じ）', async () => {
  for (const [remote, key] of [['https://github.com/o/r.git', 'body'], ['https://gitlab.com/o/r.git', 'issue[description]']]) {
    await withoutLogin(remote, async (dir) => {
      const memo = '😀'.repeat(2000);
      const r = await gitCreateIssue(dir, { title: '題', body: memo }, noFetch, noFetch);
      const body = new URL(r.url).searchParams.get(key);
      assert.ok(r.url.length <= 7000 && r.url.length > 6500, String(r.url.length));
      assert.match(body, /^(😀)+\n\n（入り切らないため、ここから先を省きました）$/u);
      assert.equal(r.fullBody, memo);
    });
  }
});

test('短くした本文でも、秘密らしい値は伏せる', async () => {
  await withoutLogin('https://github.com/o/r.git', async (dir) => {
    const secret = 'ghp_' + 'q'.repeat(36);
    const r = await submit(dir, `token=${secret}`, context(30, 50));
    assert.ok(!decodeURIComponent(r.url).includes(secret));
    assert.ok(!r.fullBody.includes(secret));
    assert.equal(r.masked, 1);
  });
});

test('写しがあるときは、本文を省いても貼る場所が残る', async () => {
  await withoutLogin('https://github.com/o/r.git', async (dir) => {
    const [body, ...shorter] = issueBodies('メモ', context(5, 50), { logs: true, steps: true });
    const r = await gitCreateIssue(dir, { title: '保存できない', body, shorter, image: { png: new Uint8Array([1]) } }, noFetch, noFetch);
    assert.ok(r.url.length <= 7000);
    assert.equal(bodyOf(r).match(/をクリックする/g).length, 5);
    assert.match(bodyOf(r), /\n\n（ここに画面の写しを貼り付けてください）$/);
    assert.match(r.fullBody, /boom[\s\S]*\n\n（ここに画面の写しを貼り付けてください）$/);
  });
});
