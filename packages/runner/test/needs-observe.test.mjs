// 節が始まる前に居るはずの画面の目印を見て、結果に残す（#986 段 2）。合否と手の流れは変えない。
// 対象は「中身を見ると一覧の欄が閉じ、トップを開き直しても閉じたまま」（覚えた見た目が残る）。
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
import { missingMarks } from '../dist/drivers/needs.js';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');
const html = (body) => `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;

/** / はトップ。欄（タブ「一覧」と項目へのリンク）は、項目を見た後（cookie panel=closed）は出ない */
function panelService() {
  return http.createServer((req, res) => {
    const closed = /panel=closed/.test(req.headers.cookie ?? '');
    const url = new URL(req.url, 'http://x');
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      ...(url.pathname === '/item' ? { 'set-cookie': 'panel=closed; Path=/' } : {}),
    });
    if (url.pathname === '/item') {
      res.end(html('<h1>項目</h1>'));
      return;
    }
    const panel = closed ? '' : '<div role="tablist"><button role="tab" aria-selected="true">一覧</button></div><a href="/item">項目</a>';
    res.end(html(`<h1>トップ</h1>${panel}`));
  });
}

async function setup() {
  const server = panelService();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-needs-'));
  const p = new Project(dir);
  p.writeConfig({ name: 'panel', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 2000, headed: false, accounts: [] });
  writeScreen(p, {
    id: 's-top',
    title: 'トップ（一覧の欄）',
    path: '/',
    start: true,
    signature: '/\n- heading "トップ"\n- tab "一覧"\n- link "項目"',
    hands: [{ id: 'h-item', kind: 'move', title: '項目を見る', to: 's-item', steps: [{ action: 'click', role: 'link', name: '項目', describe: '項目を開く' }] }],
  });
  writeScreen(p, {
    id: 's-item',
    title: '項目',
    path: '/item',
    signature: '/item\n- heading "項目"',
    hands: [{ id: 'h-back', kind: 'move', title: 'トップに戻る', to: 's-top', steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] }],
  });
  writeTestGraph(p, {
    id: 't-panel',
    title: '項目を見てからトップ',
    purpose: '項目を見た後もトップが出る',
    features: ['トップ'],
    nodes: [
      { id: 'n1', use: 'h-item' },
      { id: 'n2', after: ['n1'], use: 'h-back' },
      // 欄が閉じていても通る確認（見出しは欄の外）。前提の目印は欠ける
      { id: 'c1', after: ['n2'], check: { confirms: 'トップ', causedBy: 'n2', steps: [{ action: 'expectVisible', role: 'heading', name: 'トップ', describe: 'トップが出る' }] } },
    ],
  });
  return { server, dir };
}

function run(t, runId, testId) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, '--workspace', t.dir, '--test', testId, '--run', runId], { stdio: ['pipe', 'pipe', 'pipe'] });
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

test('節の前に目印を見て残す。揃っていれば欠けなし、欄が閉じていれば欠けを残すが、合否と手の流れは変えない', { timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    const { code, events, result } = await run(t, 'r1', 't-panel');
    assert.equal(code, 0, JSON.stringify(result.units));
    const u = Object.fromEntries(result.units.map((x) => [x.key, x]));
    // 最初の節: トップの欄は開いている
    assert.deepEqual(u.n1.needs, { screen: 's-top', title: 'トップ（一覧の欄）', missing: [] });
    // 戻った後の確認: 欄が閉じたまま。見出し（確認が確かめる要素）は目印に入れない
    assert.equal(u.c1.status, 'passed');
    assert.equal(u.c1.needs.screen, 's-top');
    assert.deepEqual(u.c1.needs.missing.map((m) => `${m.role}:${m.name}`).sort(), ['link:項目', 'tab:一覧']);
    assert.equal(u.c1.needs.login, undefined);
    assert.ok(events.some((e) => e.type === 'log' && /トップ（一覧の欄）」の目印が見つかりませんでした/.test(e.message)));
    // 手の流れは今までどおり（作り直しの手は入らない）
    assert.deepEqual(result.steps.map((s) => s.describe), ['「トップ（一覧の欄）」を開く', '項目を開く', 'トップを開く', 'トップが出る']);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

/** 役割＋名前ごとに、見えているか・出てくるか・読めないかを決めた偽のページ */
function fakePage(states) {
  return {
    getByRole: (role, { name }) => ({
      first: () => {
        const st = states[`${role}:${name}`];
        return {
          isVisible: async () => {
            if (st === 'closed') throw new Error('Target page, context or browser has been closed');
            return st === 'visible' || (st === 'late' && states.__waited) || (st === 'fading' && !states.__waited);
          },
          waitFor: async () => {
            if (st === 'closed') throw new Error('Target page, context or browser has been closed');
            if (st === 'late') {
              states.__waited = true;
              return;
            }
            const e = new Error('Timeout 10ms exceeded.');
            e.name = 'TimeoutError';
            throw e;
          },
        };
      },
    }),
  };
}

test('目印を見る: 揃えば待たない・遅れて出たものは欠けにしない・出てこないものは欠け・読めないときは投げる（欠けと数えない）', async () => {
  const tab = { role: 'tab', name: '一覧' };
  const link = { role: 'link', name: '項目' };
  assert.deepEqual(await missingMarks(fakePage({ 'tab:一覧': 'visible', 'link:項目': 'visible' }), [tab, link], 10), []);
  assert.deepEqual(await missingMarks(fakePage({ 'tab:一覧': 'visible', 'link:項目': 'late' }), [tab, link], 10), []);
  assert.deepEqual(await missingMarks(fakePage({ 'tab:一覧': 'visible', 'link:項目': 'gone' }), [tab, link], 10), [link]);
  // 待つ間に、最初は見えていたものが消えたら欠けにする
  assert.deepEqual(await missingMarks(fakePage({ 'tab:一覧': 'fading', 'link:項目': 'late' }), [tab, link], 10), [tab]);
  await assert.rejects(missingMarks(fakePage({ 'tab:一覧': 'closed', 'link:項目': 'visible' }), [tab, link], 10), /closed/);
  await assert.rejects(missingMarks(fakePage({ 'tab:一覧': 'visible', 'link:項目': 'closed' }), [tab, link], 10), /closed/);
});
