import test from 'node:test';
import assert from 'node:assert/strict';
import { reportSteps, reportMarkdown, defaultReportTitle, issueUrl, issueContextMarkdown } from '../dist/index.js';

const base = { account: 'admin', device: 'pc' };
const entries = [
  { ...base, id: 'n1', t: '2026-10-25T05:00:00.000Z', kind: 'nav', url: 'https://app.example.test/', how: 'open' },
  { ...base, id: 'm1', t: '2026-10-25T05:00:05.000Z', kind: 'mark', title: '招待' },
  { ...base, id: 's1', t: '2026-10-25T05:00:10.000Z', kind: 'step', url: 'https://app.example.test/', step: { action: 'click', describe: '「設定」をクリックする' }, moved: { url: 'https://app.example.test/settings' }, shot: '/x/s1.jpg' },
  { ...base, id: 's2', t: '2026-10-25T05:00:20.000Z', kind: 'step', url: 'https://app.example.test/settings', step: { action: 'click', describe: '「招待を送る」をクリックする' }, fails: 1 },
  { ...base, id: 's3', t: '2026-10-25T05:01:00.000Z', kind: 'step', url: 'https://app.example.test/settings', step: { action: 'click', describe: '範囲の外' } },
];

test('範囲の手だけ、区切りは外す。題は最後の手から', () => {
  const steps = reportSteps(entries, '2026-10-25T05:00:05.000Z', '2026-10-25T05:00:30.000Z');
  assert.deepEqual(steps.map((s) => s.id), ['s1', 's2']);
  assert.equal(steps[0].moved, 'https://app.example.test/settings');
  assert.equal(defaultReportTitle(steps), '/settings で 「招待を送る」をクリック');
});

test('Markdown: 札・手順・console・通信。外したものは入らない', () => {
  const steps = reportSteps(entries, '2026-10-25T05:00:05.000Z', '2026-10-25T05:00:30.000Z');
  const r = {
    title: 't', from: '2026-10-25T05:00:05.000Z', to: '2026-10-25T05:00:30.000Z', baseUrl: 'https://app.example.test', account: 'admin', accountLabel: '管理者', device: 'pc', branch: 'feature/x', head: 'abc1234', steps,
    console: [{ ...base, t: '2026-10-25T05:00:21.000Z', kind: 'console', level: 'error', text: 'TypeError: boom' }],
    requests: [{ ...base, t: '2026-10-25T05:00:21.000Z', kind: 'request', text: '500', method: 'POST', url: 'https://app.example.test/api/invites', status: 500 }],
  };
  const md = reportMarkdown(r, { include: { console: true, requests: true }, note: 'たまに' });
  assert.match(md, /feature\/x @ abc1234 ｜ 管理者 · pc/);
  assert.match(md, /1\. 「設定」をクリックする（→ \/settings）/);
  assert.match(md, /2\. 「招待を送る」をクリックする（通信の失敗 1）/);
  assert.match(md, /## console（1）/);
  assert.match(md, /POST https:\/\/app.example.test\/api\/invites → 500/);
  assert.match(md, /## 補足\n\nたまに/);
  const md2 = reportMarkdown(r, { include: { console: false, requests: false }, steps: ['設定を開く', '招待を送る'], expected: '届く', actual: '500' });
  assert.doesNotMatch(md2, /console/);
  assert.match(md2, /1\. 設定を開く\n2\. 招待を送る/);
  assert.match(md2, /## 期待\n\n届く\n\n## 実際\n\n500/);
});

test('Markdown: 当てていた通信の細工は添えるものの選択に関わらず載る', () => {
  const r = { title: 't', from: '2026-10-25T05:00:05.000Z', to: '2026-10-25T05:00:30.000Z', baseUrl: 'https://app.example.test', account: 'admin', accountLabel: '管理者', device: 'pc', branch: null, head: null, steps: [], console: [], requests: [], netRules: ['*/api/chat/*/active → 503 で失敗'] };
  const md = reportMarkdown(r, { include: { console: false, requests: false } });
  assert.match(md, /## 通信の細工\n\n- `\*\/api\/chat\/\*\/active → 503 で失敗`/);
  assert.doesNotMatch(reportMarkdown({ ...r, netRules: [] }, { include: { console: false, requests: false } }), /通信の細工/);
});

test('issue の URL: GitHub と GitLab', () => {
  assert.equal(issueUrl('git@github.com:o/r.git', 'a b', '本文'), 'https://github.com/o/r/issues/new?title=a%20b&body=%E6%9C%AC%E6%96%87');
  assert.match(issueUrl('https://gitlab.example.test/g/r.git', 't', 'b'), /\/-\/issues\/new\?issue%5Btitle%5D=t&issue%5Bdescription%5D=b$/);
  assert.equal(issueUrl('https://example.test/x.git', 't', 'b'), null);
});

test('Issue の本文に足すもの: 画面の URL（重複なし）と、ログは添えるときだけ（#1434）', () => {
  const c = {
    urls: ['https://a.test/x', 'https://a.test/x', ''],
    console: [{ t: '2026-12-21T01:02:03.000Z', account: 'admin', device: 'pc', kind: 'console', level: 'error', text: 'boom' }],
    requests: [{ t: '2026-12-21T01:02:04.000Z', account: 'admin', device: 'pc', kind: 'request', text: '500', method: 'GET', url: 'https://a.test/api', status: 500 }],
  };
  const withLogs = issueContextMarkdown(c, { logs: true });
  assert.equal(withLogs.match(/https:\/\/a\.test\/x/g).length, 1);
  assert.match(withLogs, /## console（1）\n\n```\n\d\d:\d\d:\d\d error boom\n```/);
  assert.match(withLogs, /## 失敗した通信（1）\n\n```\n\d\d:\d\d:\d\d GET https:\/\/a\.test\/api → 500\n```/);
  const noLogs = issueContextMarkdown(c, { logs: false });
  assert.doesNotMatch(noLogs, /console|失敗した通信/);
  assert.equal(issueContextMarkdown({ urls: [], console: [], requests: [] }, { logs: true }), '');
});

test('Issue の本文に足すもの: 直前の操作（開いた URL・押したところ）と、外すとき', () => {
  const c = {
    urls: ['https://a.test/settings'],
    steps: [
      { id: '1', t: '2026-12-21T01:00:00.000Z', text: '開く https://a.test/', url: 'https://a.test/' },
      { id: '2', t: '2026-12-21T01:00:05.000Z', text: '「設定」をクリック', url: 'https://a.test/', moved: 'https://a.test/settings' },
      { id: '3', t: '2026-12-21T01:00:09.000Z', text: '「保存」をクリック', url: 'https://a.test/settings', fails: 2 },
    ],
    console: [],
    requests: [],
  };
  const md = issueContextMarkdown(c, { logs: true });
  assert.match(md, /## 直前の操作\n\n1\. \d\d:\d\d:\d\d 開く https:\/\/a\.test\/\n2\. \d\d:\d\d:\d\d 「設定」をクリック — https:\/\/a\.test\/（→ \/settings）\n3\. \d\d:\d\d:\d\d 「保存」をクリック — https:\/\/a\.test\/settings（通信の失敗 2）/);
  assert.doesNotMatch(issueContextMarkdown(c, { logs: true, steps: false }), /直前の操作/);
});
