// 受動の確認: 通信の一覧から拾った気になる点が、遷移図の画面に「セキュリティ」の気づきとして付く（値は残らず、同じものは書き直さない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, ProjectConfig, cookieAttrsOf, deleteInsight, loadModel, readScreen, readSecurityChecked, writeScreen, type NetEntry, type NetSeen } from '@gnosis-echo/core';
import { NetInsightWriter, type NetObservation } from './net-insights.ts';

const BASE = 'https://app.example.test';
let seq = 0;
const row = (over: Partial<NetEntry>): NetEntry => ({ id: `n${++seq}`, tabId: 't1', t: '2026-11-04T00:00:00.000Z', method: 'GET', url: `${BASE}/`, type: 'XHR', status: 200, ...over });
const nav = (url: string): NetSeen => ({ entry: row({ method: '', type: 'Document', url, nav: true, status: undefined }) });

function setup(t: { after: (fn: () => void) => void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-net-insights-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '対象', baseUrl: BASE, accounts: [] }));
  writeScreen(p, { id: 's-start', title: '開始', path: '/', start: true, hands: [] });
  writeScreen(p, { id: 's-home', title: 'ホーム', path: '/home', hands: [] });
  const logs: string[] = [];
  let changed = 0;
  const writer = new NetInsightWriter({
    project: () => p,
    baseUrl: () => p.readConfig().baseUrl,
    load: () => loadModel(p),
    changed: () => void changed++,
    log: (m) => void logs.push(m),
  });
  return { p, writer, logs, changes: () => changed };
}

test('通信から拾った点が画面に security の気づきとして付き、値は残らない。同じものは続けて書かない', (t) => {
  const { p, writer, logs, changes } = setup(t);
  const seen: NetSeen[] = [
    { entry: row({ url: `${BASE}/home`, type: 'Document' }), cookies: cookieAttrsOf('sid=TOPSECRET; Path=/') },
    nav(`${BASE}/home`),
    { entry: row({ url: `${BASE}/api/me?token=TOPSECRET` }) },
    { entry: row({ url: `${BASE}/api/list`, status: 500 }) },
  ];
  writer.run([{ seen, disturbed: false }]);
  const home = readScreen(p, 's-home');
  assert.deepEqual(
    home.insights?.map((i) => [i.kind, i.effect, i.source.by, i.title]),
    [
      ['security', 'info', 'echo', 'Cookie「sid」に Secure・HttpOnly が無い'],
      ['security', 'info', 'echo', 'URL の問い合わせに秘密らしき値がある（token）'],
      ['security', 'info', 'echo', '表示中に失敗した通信がある'],
    ],
  );
  assert.ok(!fs.readFileSync(path.join(p.root, 'model', 'screens', 's-home.yaml'), 'utf8').includes('TOPSECRET'));
  assert.ok(!fs.readFileSync(path.join(p.root, 'model', 'screens', 's-home.yaml'), 'utf8').includes('security'));
  const local = fs.readFileSync(path.join(p.root, '_local', 'security', 's-home.json'), 'utf8');
  assert.ok(local.includes('security'));
  assert.ok(!local.includes('TOPSECRET'));
  assert.equal(changes(), 1);
  assert.equal(logs.length, 1);

  writer.run([{ seen, disturbed: false }]);
  assert.equal(changes(), 1, '同じ通信からは書き直さない');
  assert.equal(readScreen(p, 's-home').insights?.length, 3);

  // 失敗が増えたら本文が変わるので、同じ見出しの気づきを書き直す（増えない）
  writer.run([{ seen: [...seen, { entry: row({ url: `${BASE}/api/other`, status: 503 }) }], disturbed: false }]);
  const after = readScreen(p, 's-home').insights ?? [];
  assert.equal(after.length, 3);
  assert.match(after[2].body ?? '', /\/api\/other → 503/);
});

test('複数セッションの結果をまとめる。以前と同じ本文に戻っても最新の結果に更新する', (t) => {
  const { p, writer } = setup(t);
  const a = { seen: [nav(`${BASE}/home`), { entry: row({ url: `${BASE}/api/a`, status: 500 }) }], disturbed: false };
  const b = { seen: [nav(`${BASE}/home`), { entry: row({ url: `${BASE}/api/b`, status: 503 }) }], disturbed: false };
  writer.run([a]);
  writer.run([a, b]);
  assert.match(readScreen(p, 's-home').insights?.[0].body ?? '', /api\/a.*\n.*api\/b/);
  writer.run([a]);
  assert.equal(readScreen(p, 's-home').insights?.[0].body, 'GET /api/a → 500');
});

test('遷移図に無い画面には付けない。回線の条件をかけている間は失敗を数えない', (t) => {
  const { p, writer, changes } = setup(t);
  writer.run([{ seen: [nav(`${BASE}/unknown`), { entry: row({ url: `${BASE}/api/x`, status: 500 }) }], disturbed: false }]);
  assert.equal(changes(), 0);
  writer.run([{ seen: [nav(`${BASE}/home`), { entry: row({ url: `${BASE}/api/x`, status: 500 }) }], disturbed: true }]);
  assert.equal(readScreen(p, 's-home').insights, undefined);
});

test('気づきが無くても通信を見た画面はこの PC で確かめた印が残り、見ていない画面には残らない', (t) => {
  const { p, writer, changes } = setup(t);
  writer.run([{ seen: [nav(`${BASE}/home`), { entry: row({ url: `${BASE}/api/ok` }) }], disturbed: false }]);
  assert.deepEqual(Object.keys(readSecurityChecked(p)), ['s-home']);
  assert.equal(changes(), 1);
  writer.run([{ seen: [nav(`${BASE}/home`)], disturbed: false }]);
  assert.equal(changes(), 1, '同じ画面の印で読み直させない');
  assert.ok(fs.existsSync(path.join(p.root, '_local', 'security-checked.json')));
  assert.ok(!fs.existsSync(path.join(p.root, 'model', 'security-checked.json')));
});

test('サイトの名前がエラー文に似ていても、後続の気づきを保存できる', (t) => {
  const { p, writer } = setup(t);
  writer.run([{ seen: [nav(`${BASE}/home?sessionTimeout=secret`), { entry: row({ url: `${BASE}/api`, status: 500 }), cookies: cookieAttrsOf('Timeout=secret') }], disturbed: false }]);
  assert.equal(readScreen(p, 's-home').insights?.length, 3);
});

test('現在の回線条件で、通常回線だったときの失敗を隠さない', (t) => {
  const { p, writer } = setup(t);
  writer.run([{ seen: [nav(`${BASE}/home`), { entry: row({ url: `${BASE}/api`, status: 500 }), disturbed: false }], disturbed: true }]);
  assert.equal(readScreen(p, 's-home').insights?.[0].title, '表示中に失敗した通信がある');
});

test('見出しの言語が変わっても同じ指摘は増やさず今の言語で書き直す。人が消した指摘はすぐ付け直さない', (t) => {
  const { p, writer, logs } = setup(t);
  const seen = (n: number): NetObservation => ({ seen: [nav(`${BASE}/home`), ...Array.from({ length: n }, (_, i) => ({ entry: row({ url: `${BASE}/api/${i}`, status: 500 }) }))], disturbed: false });
  writer.run([seen(1)]);
  // 前に別の言語で付いた（同じ識別子・違う見出し）
  const before = readScreen(p, 's-home');
  before.insights = before.insights?.map((i) => ({ ...i, title: 'Requests failed while this screen was shown' }));
  writeScreen(p, before);
  const restarted = new NetInsightWriter({ project: () => p, baseUrl: () => BASE, load: () => loadModel(p), changed: () => undefined, log: (m) => void logs.push(m) });
  restarted.run([seen(1)]);
  assert.deepEqual(readScreen(p, 's-home').insights?.map((i) => i.title), ['表示中に失敗した通信がある']);

  deleteInsight(p, readScreen(p, 's-home').insights![0].id);
  restarted.run([seen(2)]);
  assert.equal(readScreen(p, 's-home').insights, undefined);
});

test('気づきを手元に保存できない画面には確かめた印を残さず（前の印も外す）、ほかの画面の気づきは付ける。同じ失敗のログは 1 回', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-net-insights-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  const p = new Project(root);
  p.writeConfig(ProjectConfig.parse({ name: '対象', baseUrl: BASE, accounts: [] }));
  writeScreen(p, { id: 's-start', title: '開始', path: '/', start: true, hands: [] });
  writeScreen(p, { id: 's-home', title: 'ホーム', path: '/home', hands: [] });
  const logs: string[] = [];
  const writer = new NetInsightWriter({ project: () => p, baseUrl: () => BASE, load: () => loadModel(p), changed: () => undefined, log: (m) => void logs.push(m) });
  writer.run([{ seen: [nav(`${BASE}/home`)], disturbed: false }]);
  assert.deepEqual(Object.keys(readSecurityChecked(p)), ['s-home']);
  // _local/security/ だけ git の除外から外れた（確かめた印のファイルは除外のまま）
  fs.appendFileSync(path.join(root, '.gitignore'), '!_local/\n_local/security-checked.json\n');
  const failing: NetObservation = { seen: [nav(`${BASE}/home`), { entry: row({ url: `${BASE}/api/x`, status: 500 }) }], disturbed: false };
  writer.run([failing]);
  writer.run([failing]);
  assert.equal(readScreen(p, 's-home').insights, undefined);
  assert.deepEqual(Object.keys(readSecurityChecked(p)), [], '「気になる点なし」と出さない');
  assert.equal(logs.filter((m) => /git/.test(m)).length, 1);
  // 除外が戻れば、次の回で付いて印も残る
  fs.writeFileSync(path.join(root, '.gitignore'), '_local/\n');
  writer.run([failing]);
  assert.equal(readScreen(p, 's-home').insights?.length, 1);
  assert.deepEqual(Object.keys(readSecurityChecked(p)), ['s-home']);
});

test('印のファイルを書けないときのログに、手元の絶対パスを出さない', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, (t) => {
  const { p, writer, logs } = setup(t);
  writer.run([{ seen: [nav(`${BASE}/home`), { entry: row({ url: `${BASE}/api/x`, status: 500 }) }], disturbed: false }]);
  const local = path.join(p.root, '_local');
  fs.chmodSync(local, 0o555);
  try {
    writer.run([{ seen: [nav(`${BASE}/`)], disturbed: false }]);
  } finally {
    fs.chmodSync(local, 0o755);
  }
  assert.ok(logs.length >= 2);
  for (const m of logs) assert.ok(!m.includes(p.root), m);
});

test('手元の記録を一時的に読めない画面は、人が消したと見なさず、読めるようになったら書き直す', (t) => {
  const { p, writer } = setup(t);
  const failing: NetObservation = { seen: [nav(`${BASE}/home`), { entry: row({ url: `${BASE}/api/x`, status: 500 }) }], disturbed: false };
  writer.run([failing]);
  const file = path.join(p.root, '_local', 'security', 's-home.json');
  const saved = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, '{broken');
  writer.run([{ ...failing, seen: [...failing.seen, { entry: row({ url: `${BASE}/api/y`, status: 503 }) }] }]);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken', '読めない記録を上書きしない');
  assert.equal(readSecurityChecked(p)['s-home'], undefined, '「気になる点なし」と出さない');
  fs.writeFileSync(file, saved);
  writer.run([{ ...failing, seen: [...failing.seen, { entry: row({ url: `${BASE}/api/y`, status: 503 }) }] }]);
  assert.match(readScreen(p, 's-home').insights?.[0].body ?? '', /\/api\/y → 503/);
});
