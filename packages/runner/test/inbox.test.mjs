// 受信口（expectMessage）: 対象の画面の操作で届いたメール・Slack を待ち、本文から値を取り出して後ろの手で使う。
// Mailpit と Slack は API を真似た小さなサーバー、IMAP はメールの読み取り（日本語）だけを確かめる。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { Step, bindStep } from '@gnosis-echo/core';
import { execWebStep } from '../dist/drivers/web.js';
import { mailHtmlText, parseMail } from '@gnosis-echo/core';

/** Mailpit の API を真似たもの＋対象の画面（招待を送ると、少し遅れてメールが溜まる） */
async function fakeService() {
  const messages = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (v) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(v));
    };
    if (u.pathname === '/api/v1/messages') return json({ messages: messages.map(({ HTML, Text, ...m }) => m) });
    if (u.pathname.startsWith('/api/v1/message/')) return json(messages.find((m) => m.ID === decodeURIComponent(u.pathname.split('/').pop())));
    if (u.pathname === '/invite' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const to = new URLSearchParams(body).get('to');
        const code = String(Math.floor(100000 + Math.random() * 900000));
        setTimeout(() => {
          messages.unshift({
            ID: String(messages.length + 1),
            From: { Address: 'noreply@app.test', Name: '予約管理' },
            To: [{ Address: to }],
            Subject: '予約管理への招待',
            Created: new Date().toISOString(),
            Text: '',
            HTML: `<p>山田さんから招待が届きました。</p><p><a href="http://${req.headers.host}/join/${code}">参加する</a></p>`,
          });
        }, 800);
        res.writeHead(302, { location: '/sent' });
        res.end();
      });
      return;
    }
    if (u.pathname.startsWith('/join/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<h1>参加しました</h1><p id="code">${u.pathname.split('/').pop()}</p>`);
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<form method="post" action="/invite"><label>宛先 <input name="to"></label><button>招待を送る</button></form>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, messages, close: () => server.close() };
}

test('expectMessage: 画面の操作で届いたメールを待ち、本文のリンクを取り出して開ける。前のメールは拾わない', async () => {
  const svc = await fakeService();
  // テストが始まる前に届いていた同じ件名のメール（拾ってはいけない）
  svc.messages.push({ ID: 'old', From: { Address: 'noreply@app.test' }, To: [{ Address: 'qa+echo-old@example.com' }], Subject: '予約管理への招待', Created: new Date(Date.now() - 3600_000).toISOString(), Text: 'http://old/join/000000' });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const values = { token: 'ab12' };
    const took = [];
    const extra = {
      inboxes: [{ id: 'dev-mail', kind: 'mailpit', url: svc.base }],
      since: new Date(Date.now() - 1000),
      onTook: (n, v) => {
        values[n] = v;
        took.push([n, v]);
      },
      onMessage: (m) => took.push(['message', m.subject]),
    };
    const run = (s) => execWebStep(page, bindStep(Step.parse(s), values), 5000, 0, () => undefined, async () => undefined, undefined, undefined, undefined, extra);
    await run({ action: 'goto', path: svc.base, describe: '開く' });
    await run({ action: 'fill', role: 'textbox', name: '宛先', value: 'qa+echo-{{token}}@example.com', describe: '宛先を入れる' });
    await run({ action: 'click', role: 'button', name: '招待を送る', describe: '招待を送る' });
    await run({
      action: 'expectMessage',
      inbox: 'dev-mail',
      to: 'qa+echo-{{token}}',
      subject: '招待',
      contains: '山田さん',
      take: { name: 'joinUrl', pattern: 'https?://\\S+/join/\\d+' },
      timeoutMs: 10000,
      describe: '招待メールが届いている',
    });
    assert.match(values.joinUrl, /\/join\/\d{6}$/);
    assert.deepEqual(took.map((t) => t[0]), ['message', 'joinUrl']);
    await run({ action: 'goto', path: '{{joinUrl}}', describe: '招待のリンクを開く' });
    await run({ action: 'expectText', selector: '#code', contains: '', take: { name: 'code', pattern: '\\d{6}' }, describe: 'コードが出ている' });
    assert.equal(values.code, values.joinUrl.split('/').pop());
    // 届かない条件は、テストが始まってから届いたものを添えて失敗する
    await assert.rejects(
      run({ action: 'expectMessage', inbox: 'dev-mail', subject: '請求書', timeoutMs: 1500, describe: '請求書が届いている' }),
      /請求書.*届きませんでした/,
    );
    await assert.rejects(run({ action: 'expectMessage', inbox: 'nothing', timeoutMs: 1000, describe: 'x' }), /受信口「nothing」が project.yaml の inboxes にありません（あるのは dev-mail）/);
  } finally {
    await browser.close();
    svc.close();
  }
});

test('expectMessage: Slack のチャンネルの、始まった後の投稿（ブロックの文字も）を読む。トークンはシークレットから', async () => {
  const posts = [
    { ts: String(Date.now() / 1000 - 3600), text: '古い通知 #1025' },
    { ts: String(Date.now() / 1000), text: '', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '新しい予約 #1025 が入りました' } }] },
  ];
  let auth = '';
  const server = http.createServer((req, res) => {
    auth = req.headers.authorization ?? '';
    const oldest = Number(new URL(req.url, 'http://x').searchParams.get('oldest'));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, messages: posts.filter((p) => Number(p.ts) > oldest) }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    // Slack の API の場所は読み込みのときに決まるので、偽物に向けた子のプロセスで読む
    const { execFile } = await import('node:child_process');
    const out = await new Promise((resolve, reject) =>
      execFile(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { waitMessage } from ${JSON.stringify('@gnosis-echo/core')};
           const m = await waitMessage({ id: 'notify', kind: 'slack', channel: 'C1', tokenFrom: 'slack_test_token' }, { contains: '#1025' }, new Date(Date.now() - 60_000), 3000);
           console.log(JSON.stringify(m));`,
        ],
        {
          env: {
            ...process.env,
            GNOSIS_ECHO_SLACK_API: `http://127.0.0.1:${server.address().port}`,
            GNOSIS_ECHO_SECRET_slack_test_token: 'xoxb-test',
            GNOSIS_ECHO_ORIGINS_slack_test_token: `http://127.0.0.1:${server.address().port}`,
          },
        },
        (e, stdout, stderr) => (e ? reject(new Error(stderr || e.message)) : resolve(stdout)),
      ),
    );
    const m = JSON.parse(out);
    assert.match(m.text, /新しい予約 #1025/, '始まる前の投稿ではなく、後の投稿のブロックの文字');
    assert.equal(m.to, 'C1');
    assert.equal(auth, 'Bearer xoxb-test');
  } finally {
    server.close();
  }
});

test('メールの読み取り: ISO-2022-JP の件名・本文と、HTML だけのメールのリンク', async () => {
  const raw = [
    'From: =?ISO-2022-JP?B?GyRCTT1MczRJTX0bKEI=?= <noreply@app.test>',
    'To: qa+echo-ab12@example.com',
    'Subject: =?ISO-2022-JP?B?GyRCPjdCVBsoQg==?=',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=ISO-2022-JP',
    'Content-Transfer-Encoding: 7bit',
    '',
    Buffer.from('1b24423e3742542533213c25491b2842203132333435360a', 'hex').toString('latin1'),
  ].join('\r\n');
  const m = await parseMail(Buffer.from(raw, 'latin1'));
  assert.equal(m.subject, '招待');
  assert.equal(m.from, '予約管理 <noreply@app.test>');
  assert.equal(m.text, '招待コード 123456');
  assert.equal(mailHtmlText('<p>押してください</p><a href="https://x.test/a?b=1&amp;c=2">参加する</a>'), '押してください\n参加する https://x.test/a?b=1&c=2');
});
