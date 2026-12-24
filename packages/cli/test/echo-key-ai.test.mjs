// アプリ無しで回す: echo の鍵（GNOSIS_ECHO_KEY）でテスト先の箱を開き、AI の判断とテストの秘密を使う
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { encodeEchoKey, newCiBox, sealCiBox, ciBoxName } from '@gnosis-echo/core';
import { echoKeyRun, secretsEnv } from '../dist/echo-key-ai.js';

const USER = 'user_ci';
const PROJECT = { root: '/tmp/echo-demo', name: 'デモ' };

/** アプリが置くのと同じ形の箱と、その箱だけを読めるトークンのサーバーを作る */
function box(content, { key: wrongKey } = {}) {
  const { box: name, key } = newCiBox();
  const token = `echo_vault_${crypto.randomBytes(12).toString('base64url')}`;
  const blobs = new Map([[ciBoxName(name), sealCiBox(key, USER, name, 3, { v: 1, target: 'デモ', at: '2026-11-25T00:00:00Z', ...content })]]);
  const fetchFn = async (url, init) => {
    const u = new URL(url);
    const reply = (status, body = Buffer.from('{}')) => ({ status, ok: status < 300, arrayBuffer: async () => body });
    if (init.headers.authorization !== `Bearer ${token}`) return reply(401);
    const got = blobs.get(decodeURIComponent(u.pathname.slice('/v1/blobs/'.length)));
    return got ? reply(200, got) : reply(404);
  };
  const echoKey = encodeEchoKey({ v: 2, server: 'https://echo.test', user: USER, token, box: name, key: (wrongKey ?? key).toString('base64url') });
  return { key: echoKey, fetchFn };
}

test('鍵が無ければ null（今までどおりアプリに頼む）・形が違えば止める理由', async () => {
  assert.equal(await echoKeyRun(PROJECT, {}), null);
  assert.match((await echoKeyRun(PROJECT, { GNOSIS_ECHO_KEY: 'gek2.not-a-key' })).error, /GNOSIS_ECHO_KEY/);
});

test('箱の AI の接続で expectAi を判断し、取り出したキーで AI に問い合わせる（アプリ無し）', async (t) => {
  let seenAuth = '';
  const ai = http.createServer((req, res) => {
    seenAuth = req.headers.authorization ?? '';
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ points: [{ ok: true, reason: '出ている' }], unusual: '' }) } }] }));
    });
  });
  await new Promise((r) => ai.listen(0, '127.0.0.1', r));
  t.after(() => ai.close());
  const b = box({ ai: [{ id: 'c1', label: '互換', kind: 'compatible', apiKey: 'sk-shared-7f3a', model: 'm', endpoint: `http://127.0.0.1:${ai.address().port}/v1` }] });
  const got = await echoKeyRun(PROJECT, { GNOSIS_ECHO_KEY: b.key }, b.fetchFn);
  assert.equal(got.ai, '互換');
  const verdict = await got.judgeCheck({ describe: '結果が出ている', points: ['結果が出ている'], text: '結果: 42', past: [] });
  assert.deepEqual(verdict.points.map((p) => p.ok), [true], JSON.stringify(verdict));
  assert.equal(seenAuth, 'Bearer sk-shared-7f3a');
});

test('テストの秘密はランナーへの環境変数になり、使えるページの縛りも一緒に渡る。人が入れた同じ名前の環境変数が勝つ', async () => {
  const b = box({ secrets: { PW: { value: 'pw-1', origins: ['https://app.test', 'https://admin.app.test'] }, KEEP: { value: 'from-box', origins: ['https://app.test'] }, GNOSIS_ECHO_TOKEN: { value: 'x', origins: [] } } });
  const got = await echoKeyRun(PROJECT, { GNOSIS_ECHO_KEY: b.key, GNOSIS_ECHO_SECRET_KEEP: 'from-env' }, b.fetchFn);
  assert.equal(got.secrets, 3);
  assert.deepEqual(got.env, { GNOSIS_ECHO_SECRET_PW: 'pw-1', GNOSIS_ECHO_ORIGINS_PW: 'https://app.test,https://admin.app.test' });
  // AI の接続が入っていない鍵では、expectAi は理由つきで判断しない（アプリへも頼まない）
  assert.match((await got.judgeCheck({ describe: 'x', points: ['x'], text: '', past: [] })).error, /AI の接続が入っていません/);
  assert.deepEqual(secretsEnv(undefined, {}), {});
});

test('別のテスト先の鍵・選んだ名前の接続が無い・箱の鍵が違う（改ざん・別の鍵）ときは止める', async () => {
  const b = box({ ai: [{ id: 'c1', label: 'A', kind: 'anthropic', apiKey: 'k', model: 'm' }] });
  assert.match((await echoKeyRun({ ...PROJECT, name: '別のサービス' }, { GNOSIS_ECHO_KEY: b.key }, b.fetchFn)).error, /テスト先「デモ」/);
  assert.match((await echoKeyRun(PROJECT, { GNOSIS_ECHO_KEY: b.key, GNOSIS_ECHO_AI_CONNECTION: 'Z' }, b.fetchFn)).error, /GNOSIS_ECHO_AI_CONNECTION/);
  const w = box({}, { key: crypto.randomBytes(32) });
  assert.match((await echoKeyRun(PROJECT, { GNOSIS_ECHO_KEY: w.key }, w.fetchFn)).error, /開けませんでした/);
});
