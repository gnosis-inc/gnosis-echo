// 端末ごとに走らせる。名乗り（userAgent）でスマホ版を返し、幅の狭い画面とタッチでだけメニューのボタンが出るページで、
// --device の端末で開くこと、結果がテスト × 端末ごとに分かれること、節の on で端末をまたげることを確かめる。
// 先に `npm run build` で core と runner の dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Project, writeTestGraph } from '@gnosis-echo/core';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

/** 投稿は誰が・どの端末から書いたかを覚える。メニューはスマホの画面でだけ出る */
function service() {
  const posts = [];
  const server = http.createServer((req, res) => {
    const user = /user=(\w+)/.exec(req.headers.cookie ?? '')?.[1] ?? 'guest';
    const mobile = /iPhone|Android/.test(req.headers['user-agent'] ?? '');
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        posts.push({ text: new URLSearchParams(body).get('text') ?? '', user, mobile });
        res.writeHead(303, { location: '/' });
        res.end();
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>#menu{display:none} @media (max-width: 600px) and (pointer: coarse) {#menu{display:block}}</style></head><body>
<h1>${mobile ? 'スマホ版' : 'PC 版'}</h1>
<button id="menu" onclick="document.body.insertAdjacentHTML('beforeend', '<p>' + innerWidth + ' ' + ('ontouchstart' in window ? 'touch' : 'mouse') + '</p>')">メニュー</button>
<form method="post"><input aria-label="本文" name="text"><button>投稿</button></form>
<ul>${posts.map((p) => `<li>${p.text}（${p.user}・${p.mobile ? 'スマホ' : 'PC'}から）</li>`).join('')}</ul>
</body></html>`);
  });
  return { server, posts };
}

function storage(dir, user) {
  const file = path.join(dir, `${user}.json`);
  fs.writeFileSync(file, JSON.stringify({ cookies: [{ name: 'user', value: user, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
  return file;
}

async function setup() {
  const { server, posts } = service();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-device-run-'));
  const p = new Project(dir);
  p.writeConfig({
    name: 'mobile',
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    stepTimeoutMs: 3000,
    headed: false,
    devices: ['pc', 'iPhone 15'],
    accounts: [
      { id: 'admin', label: 'A' },
      { id: 'member', label: 'B' },
    ],
  });
  writeTestGraph(p, {
    id: 'menu',
    title: 'スマホではメニューから開ける',
    purpose: 'スマホ版のメニューが押せる',
    features: ['スマホのメニュー'],
    nodes: [
      {
        id: 'o1',
        steps: [
          { action: 'goto', path: '/', describe: 'トップを開く' },
          { action: 'click', role: 'button', name: 'メニュー', describe: 'メニューを押す' },
        ],
      },
      { id: 'c1', after: ['o1'], check: { confirms: 'スマホのメニュー', causedBy: 'o1', steps: [{ action: 'expectVisible', text: '393 touch', describe: 'iPhone の幅でタッチとして開いている' }] } },
    ],
  });
  writeTestGraph(p, {
    id: 'cross',
    title: 'スマホで投稿して PC で見る',
    purpose: 'B がスマホから投稿すると、A の PC の一覧に出る',
    features: ['投稿'],
    nodes: [
      {
        id: 'b1',
        as: 'member',
        on: 'iPhone 15',
        steps: [
          { action: 'goto', path: '/', describe: 'トップを開く' },
          { action: 'fill', role: 'textbox', name: '本文', value: 'こんにちは', describe: '本文を入れる' },
          { action: 'click', role: 'button', name: '投稿', describe: '投稿する' },
        ],
      },
      { id: 'a1', after: ['b1'], as: 'admin', on: 'pc', steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] },
      { id: 'c1', after: ['a1'], check: { confirms: '投稿', causedBy: 'b1', steps: [{ action: 'expectVisible', text: 'こんにちは（member・スマホから）', describe: 'B のスマホからの投稿が出る' }] } },
    ],
  });
  const storages = path.join(dir, 'storages.json');
  fs.writeFileSync(storages, JSON.stringify({ admin: storage(dir, 'alice'), member: storage(dir, 'member') }));
  return { server, posts, dir, storages };
}

function run(t, testId, runId, device) {
  return new Promise((resolve, reject) => {
    const args = [entry, '--workspace', t.dir, '--test', testId, '--run', runId, '--storages', t.storages, ...(device ? ['--device', device] : [])];
    const child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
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
      const end = events.find((e) => e.type === 'run:end');
      if (!end) return reject(new Error(`結果がありません（終了 ${code}）: ${events.filter((e) => e.type === 'log').map((e) => e.message).join(' / ')}`));
      resolve({ code, item: end.caseId, result: JSON.parse(fs.readFileSync(path.join(end.dir, 'result.json'), 'utf8')) });
    });
  });
}

test('--device の端末で開き、結果はテスト × 端末ごとに分かれる。スマホでだけ出るボタンは PC では押せない', { timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    const phone = await run(t, 'menu', 'r1', 'iPhone 15');
    assert.equal(phone.code, 0, JSON.stringify(phone.result.units));
    assert.equal(phone.item, 'menu@iPhone 15');
    assert.equal(phone.result.device, 'iPhone 15');
    const pc = await run(t, 'menu', 'r1', 'pc');
    assert.equal(pc.code, 1);
    assert.equal(pc.item, 'menu');
    // 同じ実行の中で、端末ごとの結果が両方残る
    assert.ok(fs.existsSync(path.join(t.dir, 'runs', 'r1', 'menu@iPhone 15', 'result.json')));
    assert.ok(fs.existsSync(path.join(t.dir, 'runs', 'r1', 'menu', 'result.json')));
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('節の on で端末をまたぐ: B がスマホで投稿し、A が PC で見る。ブラウザと録画は端末ごとに分かれる', { timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    const { code, item, result } = await run(t, 'cross', 'r2', 'pc');
    assert.equal(code, 0, JSON.stringify(result.units));
    // 全部の節が端末を決めているので、端末に依らない 1 件
    assert.equal(item, 'cross');
    assert.equal(result.device, undefined);
    assert.deepEqual(t.posts, [{ text: 'こんにちは', user: 'member', mobile: true }]);
    assert.deepEqual(Object.fromEntries(result.units.map((u) => [u.key, u.device])), { b1: 'iPhone 15', a1: 'pc', c1: 'pc' });
    assert.deepEqual(Object.keys(result.videos).sort(), ['admin', 'member@iPhone 15']);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});
