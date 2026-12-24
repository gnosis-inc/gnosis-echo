// 受信口を待つ手: 最後の読み出しが時間切れになっても、届かなかったことを「読めませんでした」と取り違えない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { waitMessage } from '../dist/index.js';

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close(); } };
}

test('waitMessage: 1 回読めたあとの読み出しの失敗は「届かなかった」として報告する', async () => {
  let n = 0;
  const svc = await serve((req, res) => { if (n++ === 0) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"messages":[]}'); } /* 以降は応答しない */ });
    // 待ちの終わり際（残り時間で縮んだ上限）の時間切れは、届かなかったと読む
  try {
    await assert.rejects(waitMessage({ id: 'm', kind: 'mailpit', url: svc.url }, { subject: '請求書' }, new Date(), 3500), /請求書.*届きませんでした/);
  } finally { svc.close(); }
});

test('waitMessage: 読めたあとに 503 が続けば、届かなかったとは言わず「読めませんでした」', async () => {
  let n = 0;
  const svc = await serve((req, res) => { if (n++ === 0) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"messages":[]}'); } else { res.writeHead(503); res.end(); } });
  try {
    // 時間の余裕に頼らない: 待ちは長く取り、2 回目（503）を受けたところで打ち切る。間隔も縮める
    await assert.rejects(waitMessage({ id: 'm', kind: 'mailpit', url: svc.url }, { subject: '請求書' }, new Date(), 60_000, () => n >= 2, {}, 10), /読めませんでした/);
    assert.ok(n >= 2);
  } finally { svc.close(); }
});

test('waitMessage: 一度も読めなければ「読めませんでした」', async () => {
  const svc = await serve(() => {});
  try {
    await assert.rejects(waitMessage({ id: 'm', kind: 'mailpit', url: svc.url }, {}, new Date(), 400), /読めませんでした/);
  } finally { svc.close(); }
});

test('waitMessage: 応答のヘッダーのあと本文が止まっても、終わり際の時間切れは「届かなかった」', async () => {
  let n = 0;
  const svc = await serve((req, res) => {
    if (n++ === 0) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"messages":[]}'); }
    else { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"messages":['); /* 本文の途中で止まる */ }
  });
  try {
    await assert.rejects(waitMessage({ id: 'm', kind: 'mailpit', url: svc.url }, { subject: '請求書' }, new Date(), 3500), /請求書.*届きませんでした/);
    assert.ok(n >= 2);
  } finally { svc.close(); }
});
