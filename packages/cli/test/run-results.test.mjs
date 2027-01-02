// #574: 結果の保存先につないであれば、run が終わったときに結果と写真を送る。送れなくても実行の結果は変えない。
// 先に `npm run build` で core と runner の dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.GNOSIS_ECHO_LANG = 'ja';
const USER = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-results-'));
process.env.GNOSIS_ECHO_USER_DATA = USER;
process.env.GNOSIS_ECHO_SESSIONS_DIR = path.join(USER, '_sessions');
const core = await import('@gnosis-echo/core');
const { runCases } = await import('../dist/index.js');
// OS のキーチェーンを触らない
core.useMemoryKeyring();

const listen = async (handler) => {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

test('run の終わりに送り、置き場が断っても成功のまま残し、次の実行の後に送り直す', { timeout: 120_000 }, async (t) => {
  const site = await listen((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<h1>トップ</h1>'));
  const held = new Map();
  let refuse = false;
  // S3 互換の置き場のまね
  const store = await listen(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const name = u.pathname.replace(/^\/team-results\/?/, '');
    const body = [];
    for await (const c of req) body.push(c);
    if (refuse) return res.writeHead(403).end();
    if (req.method === 'PUT') return held.set(name, Buffer.concat(body)), res.end();
    if (!u.searchParams.has('list-type')) return res.end(held.get(name));
    const found = [...held].filter(([n]) => n.startsWith(u.searchParams.get('prefix')));
    res.end(`<ListBucketResult>${found.map(([n, d]) => `<Contents><Key>${n}</Key><Size>${d.length}</Size></Contents>`).join('')}</ListBucketResult>`);
  });
  t.after(() => [site, store].forEach((s) => (s.server.closeAllConnections(), s.server.close())));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-results-target-'));
  const { project } = core.openProjectWithEvidence(dir, USER);
  project.writeConfig({ name: 'results', baseUrl: site.url, accounts: [] });
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests', 'top.yaml'), 'id: top\ntitle: トップを見る\npurpose: トップが開ける\nfeatures: [トップ]\nnodes:\n  - id: a1\n    steps:\n      - { action: goto, path: /, describe: トップを開く }\n  - id: c1\n    after: [a1]\n    check:\n      confirms: トップ\n      causedBy: a1\n      steps:\n        - { action: expectVisible, text: トップ, describe: 見出しが出る }\n');
  await core.connectResults(project, { kind: 's3', bucket: 'team-results', region: 'auto', endpoint: store.url }, { kind: 's3', accessKeyId: 'id', secretAccessKey: 'key' });
  held.clear();

  const logs = [];
  const go = () => runCases({ project, targets: [{ id: 'top', device: 'pc', graph: { storages: {}, account: 'default' } }], onEvent: (_c, e) => e.type === 'log' && logs.push(e.message) });
  assert.equal((await go()).passed, 1, logs.join('\n'));
  const names = [...held.keys()];
  assert.match(names[0], /^runs\/[0-9a-f]+-[0-9a-f-]{36}\/evidence\/[0-9a-f-]{36}\/\d+\.png$/);
  assert.match(names.at(-1), /\/run\.json$/);
  const record = core.SharedRecord.parse(JSON.parse(held.get(names.find((n) => n.includes('/records/')))));
  assert.equal(record.status, 'passed');
  assert.equal(record.result.steps[0].describe, 'トップを開く');
  assert.ok(logs.some((l) => l.includes('結果を保存先へ送りました')));

  refuse = true;
  assert.equal((await go()).passed, 1);
  assert.ok(logs.some((l) => l.includes('結果を保存先へ送れませんでした')));
  const db = core.RecordStore.open(USER);
  assert.equal(core.unsentResults(project, db).count, 1);
  // 次の実行が終わると、残っていた分も送る
  refuse = false;
  const before = held.size;
  assert.equal((await go()).passed, 1);
  assert.equal(core.unsentResults(project, db).count, 0);
  assert.equal(held.size, before * 3);
  db.close();
});
