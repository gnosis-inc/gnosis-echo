// gnosis-echo code-review <ref> --wait: 中継所に札を出し、誰かの受け手が回し終えるまで待つ（手元では AI を呼ばない）。
// 札に載せるのは forge・host・project・番号・head・要る AI だけ。コメントとマージは、回した受け手が forge に書く。
import { execFileSync } from 'node:child_process';
import { repositoryFor, connectGitlab } from '../forge/gitlab-connection.mjs';
import { loadSettings, runnerDir } from './settings.mjs';
import { serverClient } from './runner.mjs';
import { tokenSource } from './cli.mjs';

const POLL_MS = 15_000;
const DONE = ['done', 'failed', 'canceled'];

/** forge の今の head（札は最新の版に出す。古い版の札を作らない） */
export async function currentHead(root, repo, { run = execFileSync, connect = connectGitlab } = {}) {
  if (repo.provider === 'github') {
    return run('gh', ['pr', 'view', String(repo.number), '--repo', `${repo.host}/${repo.project}`, '--json', 'headRefOid', '--jq', '.headRefOid'], { cwd: root, encoding: 'utf8' }).trim();
  }
  const c = await connect(repo.host);
  try {
    const mr = await c.request('GET', `projects/${encodeURIComponent(repo.project)}/merge_requests/${repo.number}`);
    return mr.sha;
  } finally {
    await c.close?.();
  }
}

/** 札の結果を人に見せる 1 行（中継所が持つのは要約だけ。本文は forge のコメント） */
export function describe(job) {
  if (job.state !== 'done') return `札は ${job.state} で終わりました${job.failures ? `（失敗 ${job.failures} 回）` : ''}`;
  const r = job.result;
  const tokens = r.calls.reduce((n, c) => (c.inputTokens === null || n === null ? null : n + c.inputTokens + (c.outputTokens ?? 0)), 0);
  return `リスク ${r.risk}・必ず直すもの ${r.mustFix} 件・${r.merged ? 'マージ済み' : 'マージしていない'}（呼んだ担当 ${r.called.length} 人、AI ${r.calls.length} 回${tokens === null ? '' : `・${tokens.toLocaleString('en-US')} トークン`}）`;
}

export async function waitForReview(argv, { root, env = process.env, dir = runnerDir(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), call: injected, head: injectedHead, timeoutMs = 2 * 60 * 60_000 } = {}) {
  const ref = argv.find((a) => /^[1-9]\d*$/.test(a) || /^https:\/\//.test(a));
  if (!ref) throw new Error('番号または PR / MR の URL を指定してください');
  const repo = repositoryFor(root, ref);
  const settings = loadSettings(dir);
  const call = injected ?? serverClient({ base: settings.server, workspace: settings.workspace, token: tokenSource(env) });
  const withIdx = argv.indexOf('--with');
  const requiredAI = withIdx >= 0 ? argv[withIdx + 1].split(',') : ['claude'];
  const head = injectedHead ?? (await currentHead(root, repo));
  if (!/^[0-9a-f]{40}$/.test(head ?? '')) throw new Error('今の版（head）を forge から取れませんでした');
  let job = await call('POST', '/jobs', { forge: repo.provider, host: repo.host, project: repo.project, number: repo.number, head, requiredAI });
  console.error(`札 ${job.id} を出しました（${repo.project} #${repo.number}、${head.slice(0, 7)}、${requiredAI.join('・')}）。受け手が回すのを待ちます`);
  const until = Date.now() + timeoutMs;
  let last = job.state;
  while (!DONE.includes(job.state)) {
    if (Date.now() > until) throw new Error(`札 ${job.id} が ${Math.round(timeoutMs / 60_000)} 分で終わりませんでした（受け手がいないかもしれません。手元で回すなら --wait を外す）`);
    await sleep(POLL_MS);
    job = await call('GET', `/jobs/${encodeURIComponent(job.id)}`);
    if (job.state !== last) console.error(`  札 ${job.id}: ${last} → ${job.state}`);
    last = job.state;
  }
  console.log(describe(job));
  if (job.state !== 'done' || job.result.mustFix > 0 || (argv.includes('--merge') && !job.result.merged)) process.exitCode = 1;
  return job;
}
