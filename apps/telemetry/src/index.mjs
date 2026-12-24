// Cloud Run の入口。付けたサービスアカウントで BigQuery に追記する（鍵は持たない）。
// 表は環境変数 TELEMETRY_TABLE（<プロジェクト>.<データセット>.<表>）。作り方は README.md
// /crash はクラッシュの要約を Issue にする。先は CRASH_REPO（owner/name）、トークンは GITHUB_TOKEN（Secret Manager）
import { createServer } from 'node:http';
import { MAX_BODY, createIntake } from './intake.mjs';
import { CRASH_LABEL, CRASH_MAX_BODY, createCrashIntake } from './crash.mjs';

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

async function gh(path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'gnosis-echo-telemetry',
    },
  });
  if (!res.ok) throw new Error(`github ${path.split('?')[0]}: ${res.status}`);
  return res.json();
}

const repo = process.env.CRASH_REPO;
const crashIntake =
  repo && process.env.GITHUB_TOKEN
    ? createCrashIntake({
        github: {
          // 開いたものを先に、無ければ閉じたものの新しい方
          find: async (marker) => {
            const q = `repo:${repo} is:issue label:${CRASH_LABEL} in:body "${marker.split(' ')[2]}"`;
            const r = await gh(`/search/issues?q=${encodeURIComponent(q)}&sort=created&order=desc&per_page=20`);
            const items = (r.items ?? []).filter((i) => i.body?.includes(marker));
            const hit = items.find((i) => i.state === 'open') ?? items[0];
            return hit ? { number: hit.number, open: hit.state === 'open' } : null;
          },
          create: async (issue) => (await gh(`/repos/${repo}/issues`, { method: 'POST', body: JSON.stringify(issue) })).number,
          comment: async (n, body) => void (await gh(`/repos/${repo}/issues/${n}/comments`, { method: 'POST', body: JSON.stringify({ body }) })),
        },
      })
    : // 先が無ければ受け取って捨てる（アプリが送り直し続けない）
      async ({ method }) => (method === 'POST' ? 204 : 405);

/** 本文を読みながら数える。上限を超えた分は持たずに読み捨てて null（途中で切ると状態を返せない） */
async function readLimited(req, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= max) chunks.push(chunk);
  }
  return size > max ? null : Buffer.concat(chunks).toString('utf8');
}

createServer(async (req, res) => {
  // Cloud Run は本当の送り元を最後に足す（前の方は送る側が書ける）
  const ip = String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim();
  const crash = (req.url ?? '').split('?')[0] === '/crash';
  const body = await readLimited(req, crash ? CRASH_MAX_BODY : MAX_BODY).catch(() => null);
  const status = await (crash ? crashIntake : intake)({ method: req.method, ip, body });
  res.writeHead(status).end();
}).listen(Number(process.env.PORT ?? 8080));
