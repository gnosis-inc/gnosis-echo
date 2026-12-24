// 2 人の受け手を本物の中継所（code-review を申告するサーバー）に当てる。片方の長い窓が下限を割ったら、次の札がもう片方へ行くか
import { startRunner, serverClient } from '../src/runner/runner.mjs';
// 使い方: node packages/code-review/e2e/two-runners.mjs <中継所の URL> <ワークスペース> <A のトークン> <B のトークン>
// 検査専用のワークスペースで（ほかの受け手がいると、そちらに渡ることがある）。AI と forge は呼ばない
const [base, workspace, tokA, tokB] = process.argv.slice(2);
const target = { forge: 'github', host: 'github.example', project: 'echo-e2e/two-runners' };
const settings = { targets: [target], ai: ['claude'], minRemainingPercent: 30, concurrency: 1, schedule: null };
const used = { A: 20, B: 50 };
const measure = (who) => async (ais) => ais.map((ai) => ({ ai, measuredAt: new Date().toISOString(), short: { state: 'unmeasurable' }, long: { state: 'measured', usedPercent: used[who], windowDurationMins: 10080, resetsAt: new Date(Date.now() + 86400_000).toISOString() } }));
const reviewedBy = [];
const mk = (who, tok) => { const c = serverClient({ base, workspace, token: async () => tok }); return startRunner({ call: c, hostId: `e2e-${who}`, settings, measure: measure(who), intervalMs: 300,
  review: async (job, { renew }) => { reviewedBy.push([job.number, who]); await renew(); return { level: 1, mustFix: [], merged: false, called: ['security'], skipped: [], calls: [{ ai: 'claude', turns: 1, inputTokens: 10, outputTokens: 2, durationMs: 5, costUsd: null }] }; } }); };
const a = mk('A', tokA), b = mk('B', tokB);
const submit = serverClient({ base, workspace, token: async () => tokA });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const head = (n) => n.toString(16).padStart(40, '0');
await sleep(1200);
const j1 = await submit('POST', '/jobs', { ...target, number: 1, head: head(1), requiredAI: ['claude'] });
for (let i = 0; i < 40 && !reviewedBy.some(([n]) => n === 1); i++) await sleep(250);
used.A = 80; // A の長い窓の残り 20% < 下限 30%
await sleep(1200);
const j2 = await submit('POST', '/jobs', { ...target, number: 2, head: head(2), requiredAI: ['claude'] });
for (let i = 0; i < 40 && !reviewedBy.some(([n]) => n === 2); i++) await sleep(250);
await sleep(800);
const jobs = (await submit('GET', '/jobs')).items.filter((j) => [j1.id, j2.id].includes(j.id));
console.log(JSON.stringify({ reviewedBy, states: jobs.map((j) => [j.number, j.state, j.result?.risk, j.result?.calls?.[0]?.inputTokens]) }));
await a.stop(); await b.stop();
const ok = JSON.stringify(reviewedBy) === JSON.stringify([[1, 'A'], [2, 'B']]) && jobs.every((j) => j.state === 'done');
console.log(ok ? 'E2E OK' : 'E2E NG');
process.exit(ok ? 0 : 1);
