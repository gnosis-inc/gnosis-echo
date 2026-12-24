// Cloud Run の入口。付けたサービスアカウントで BigQuery に追記する（鍵は持たない）。
// 表は環境変数 TELEMETRY_TABLE（<プロジェクト>.<データセット>.<表>）。作り方は README.md
import { createServer } from 'node:http';
import { MAX_BODY, createIntake } from './intake.mjs';

let cached = null;

async function accessToken() {
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  const res = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' },
  });
  if (!res.ok) throw new Error(`token: ${res.status}`);
  const { access_token: token, expires_in: expiresIn } = await res.json();
  cached = { token, expires: Date.now() + expiresIn * 1000 };
  return token;
}

/** insertId で、短い間の送り直しは BigQuery が 1 件にまとめる（確実ではないので集計でも event_id で重複を除く） */
async function save(rows) {
  const [project, dataset, table] = process.env.TELEMETRY_TABLE.split('.');
  const res = await fetch(`https://bigquery.googleapis.com/bigquery/v2/projects/${project}/datasets/${dataset}/tables/${table}/insertAll`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ rows: rows.map((json) => ({ insertId: json.event_id, json })) }),
  });
  if (!res.ok) throw new Error(`insertAll: ${res.status}`);
  const { insertErrors } = await res.json();
  if (insertErrors?.length) throw new Error(`insertAll: ${JSON.stringify(insertErrors[0])}`);
}

const intake = createIntake({ save });

/** 本文を読みながら数える。上限を超えた分は持たずに読み捨てて null（途中で切ると状態を返せない） */
async function readLimited(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  return size > MAX_BODY ? null : Buffer.concat(chunks).toString('utf8');
}

createServer(async (req, res) => {
  // Cloud Run は本当の送り元を最後に足す（前の方は送る側が書ける）
  const ip = String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim();
  const body = await readLimited(req).catch(() => null);
  const status = await intake({ method: req.method, ip, body });
  res.writeHead(status).end();
}).listen(Number(process.env.PORT ?? 8080));
