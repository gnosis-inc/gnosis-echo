// 手元の受け口。Cloud Run と同じ検査（createIntake）を通し、保存の代わりに行を JSONL に書く。BigQuery には触らない。
// 配布版が本当に送るか・同意しないと送らないかを、本番の表に試しを混ぜずに見るためのもの。使い方は README.md の「確かめ方」
//   node apps/telemetry/scripts/local-intake.mjs <行を書く JSONL> [ポート=18555]
// 届いた本文はそのまま <JSONL>.requests.log に残す（検査で落ちたものも見えるように）
import { createServer } from 'node:http';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { MAX_BODY, createIntake } from '../src/intake.mjs';

const out = process.argv[2];
if (!out) {
  console.error('usage: node apps/telemetry/scripts/local-intake.mjs <rows.jsonl> [port]');
  process.exit(2);
}
const port = Number(process.argv[3] ?? 18555);
mkdirSync(path.dirname(out), { recursive: true });

const intake = createIntake({
  save: async (rows) => {
    for (const r of rows) appendFileSync(out, `${JSON.stringify(r)}\n`);
    console.log(`${new Date().toISOString()} saved ${rows.length}: ${rows.map((r) => r.name).join(', ')}`);
  },
});

/** 本文を読みながら数える。上限超えは null。途中で切られても投げず null（本番の入口 index.mjs と同じ） */
async function readLimited(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  return size > MAX_BODY ? null : Buffer.concat(chunks).toString('utf8');
}

createServer((req, res) => {
  // 送る側が途中で切っても受け口は止めない（止まると以後の到着・同意なしの確認が続かない）
  void (async () => {
    const body = await readLimited(req).catch(() => null);
    appendFileSync(`${out}.requests.log`, `${JSON.stringify({ at: new Date().toISOString(), method: req.method, body })}\n`);
    const status = await intake({ method: req.method, ip: req.socket.remoteAddress ?? '', body });
    res.writeHead(status).end();
  })().catch((e) => {
    console.error(`${new Date().toISOString()} request failed: ${e instanceof Error ? e.message : String(e)}`);
    if (!res.headersSent) res.writeHead(500).end();
  });
}).listen(port, '127.0.0.1', () => {
  console.log(`listening on http://127.0.0.1:${port}/  (ECHO_TELEMETRY_URL にこれを入れる)`);
});
