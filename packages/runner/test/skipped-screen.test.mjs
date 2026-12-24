// 対象が画面を飛ばす（直近に選んだ会社を覚えていると / は選ぶ画面を出さずホームに直行する）とき、
// 遷移図でその手の相手が載っている画面を開き直して選ぶ。クリックの後ろでは開き直さない（画面が移らない不具合を隠さない）。
// 先に `npm run build` で core と runner の dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Project, writeScreen, writeTestGraph } from '@gnosis-echo/core';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');
const html = (body) => `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;

/** / は会社が決まっていればホーム、無ければ /select へ。/select はいつも一覧を出す */
function tenantService() {
  const server = http.createServer((req, res) => {
    const tenant = /tenant=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/choose') {
      res.writeHead(303, { location: '/', 'set-cookie': `tenant=${url.searchParams.get('t')}; Path=/` });
      res.end();
      return;
    }
    if (url.pathname === '/select') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html(`<h1>会社を選ぶ</h1><form action="/choose"><button name="t" value="A">会社A</button><button name="t" value="B">会社B</button></form>`));
      return;
    }
    if (!tenant) {
      res.writeHead(302, { location: '/select' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html(`<h1>会社${tenant} のホーム</h1><button>何もしない</button>`));
  });
  return server;
}

async function setup() {
  const server = tenantService();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-skipped-screen-'));
  const p = new Project(dir);
  p.writeConfig({ name: 'tenant', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 2000, headed: false, accounts: [] });
  const pickA = { action: 'click', role: 'button', name: '会社A', exact: true, describe: '会社A を選ぶ' };
  writeScreen(p, { id: 's-select', title: '会社を選ぶ', path: '/select', start: true, controls: [{ role: 'button', name: '会社A' }, { role: 'button', name: '会社B' }],
    // 開始画面からホームへの行き方（ここで会社B が決まり、以後 / は選ぶ画面を出さない）
    hands: [{ id: 'h-b', kind: 'move', title: '会社B で入る', to: 's-home', steps: [{ action: 'click', role: 'button', name: '会社B', exact: true, describe: '会社B を選ぶ' }] }] });
  writeScreen(p, {
    id: 's-home',
    title: 'ホーム',
    path: '/',
    controls: [{ role: 'button', name: '何もしない' }],
    hands: [
      // AI が書きがちな形: トップを開いて選ぶ（選ぶ画面が出る前提）
      { id: 'h-goto', kind: 'move', title: 'トップを開き、会社A を選ぶ', to: 's-home', steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }, pickA] },
      // クリックの後ろ: 画面が移るはずの手が移らなかったら、開き直さずに落とす
      { id: 'h-click', kind: 'move', title: '押してから会社A を選ぶ', to: 's-home', steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }, { action: 'click', role: 'button', name: '何もしない', describe: '押す' }, pickA] },
    ],
  });
  const check = { confirms: '会社の選択', steps: [{ action: 'expectVisible', text: '会社A のホーム', describe: '会社A のホームが出る' }] };
  for (const [id, hand] of [['t-goto', 'h-goto'], ['t-click', 'h-click']]) {
    writeTestGraph(p, { id, title: id, purpose: '会社A で入る', features: ['会社の選択'], nodes: [{ id: 'n1', use: hand }, { id: 'c1', after: ['n1'], check: { ...check, causedBy: 'n1' } }] });
  }
  // 直近に会社B を選んだログイン
  const storage = path.join(dir, 'default.json');
  fs.writeFileSync(storage, JSON.stringify({ cookies: [{ name: 'tenant', value: 'B', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
  const storages = path.join(dir, 'storages.json');
  fs.writeFileSync(storages, JSON.stringify({ default: storage }));
  return { server, dir, storages };
}

function run(t, runId, testId) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, '--workspace', t.dir, '--test', testId, '--run', runId, '--storages', t.storages], { stdio: ['pipe', 'pipe', 'pipe'] });
    const events = [];
    let buf = '';
    child.stdout.on('data', (c) => {
      buf += c.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) events.push(JSON.parse(line));
      }
    });
    child.on('close', (code) => {
      const file = path.join(t.dir, 'runs', runId, testId, 'result.json');
      if (!fs.existsSync(file)) {
        reject(new Error(`結果がありません（終了 ${code}）: ${events.filter((e) => e.type === 'log').map((e) => e.message).join(' / ')}`));
        return;
      }
      resolve({ code, events, result: JSON.parse(fs.readFileSync(file, 'utf8')) });
    });
  });
}

test('goto の先で選ぶ画面が飛ばされたら、その画面を開き直して選び、前回と違う会社でも選んだ会社で入る', { timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    const { code, events, result } = await run(t, 'r1', 't-goto');
    assert.equal(code, 0, JSON.stringify(result.units));
    const pick = result.steps.find((s) => s.describe === '会社A を選ぶ');
    assert.equal(pick.status, 'passed');
    assert.deepEqual(pick.reopened, { path: '/select', title: '会社を選ぶ', from: '/' });
    assert.ok(events.some((e) => e.type === 'log' && /会社を選ぶ.*\/select を開いて試し直します/.test(e.message)));
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('クリックの後ろで相手が無いときは、開き直さずに落とす', { timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    const { result } = await run(t, 'r2', 't-click');
    assert.equal(result.status, 'failed');
    const pick = result.steps.find((s) => s.describe === '会社A を選ぶ');
    assert.equal(pick.status, 'failed');
    assert.equal(pick.reopened, undefined);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});
