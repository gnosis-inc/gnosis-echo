// CI が赤いまま main に入ったこと・main が赤いことを見えるようにする（止めはしない。#914）。
// .github/workflows/main-guard.yml が、main への push で動いた CI が終わるたびに動かす。
//
// private の Free プランでは Ruleset が使えず、`gh pr merge` やマージボタンは CI が赤くても通る。
// 公開して Ruleset（node scripts/publish.mjs ruleset）が効くまでの間、入った後で気づけるようにする:
//   - main の CI が赤い・動かなかった → 「main の CI が赤い」Issue を 1 つだけ開いて追記する。緑に戻れば閉じる
//   - 入った PR の最後の版で CI（result）が成功していなかった → その PR に知らせ、merged-red のラベルを付ける
// 「動かなかった」（課金の停止などでジョブが 1 つも始まらない）は「落ちた」と分けて書く（直す先が違う）。
//
//   node scripts/main-guard.mjs <CI の run id>            GITHUB_TOKEN（か GH_TOKEN）・GITHUB_REPOSITORY で動かす
//   node scripts/main-guard.mjs <CI の run id> --dry-run  書き込まずに判断だけ出す
import { fileURLToPath } from 'node:url';

export const ISSUE_MARK = '<!-- echo:main-red -->';
export const PR_MARK = '<!-- echo:merged-red -->';
export const ISSUE_TITLE = 'main の CI が赤い / CI on main is red';
export const ISSUE_LABEL = 'main-red';
export const PR_LABEL = 'merged-red';
/** ci.yml の全部の結果をまとめるジョブ（Ruleset で必須にするもの） */
export const RESULT_CHECK = 'result';

/**
 * CI の run の結果を 3 つに分ける。green: 成功 / not-run: ジョブが 1 つも始まらなかった（課金の停止・上限など）/ red: 落ちた。
 * 取り消し（後の push で止まった）は判断しない（null）
 */
export function runState(run, jobs = []) {
  if (run.conclusion === 'success') return 'green';
  if (run.conclusion === 'cancelled' || run.conclusion === 'skipped' || run.conclusion == null) return null;
  if (!jobs.length || jobs.every((j) => !j.steps?.length)) return 'not-run';
  return 'red';
}

/** その commit を作ったマージの PR（main に入ったもの）。直接の push なら null */
export function mergedPrOf(sha, pulls = []) {
  return pulls.find((p) => p.merged_at && p.merge_commit_sha === sha && p.base?.ref === 'main') ?? null;
}

/** PR の最後の版の result。やり直しがあれば一番新しいもの。無ければ missing（CI が動いていない） */
export function resultOf(checkRuns = []) {
  const runs = checkRuns.filter((c) => c.name === RESULT_CHECK && c.app?.slug === 'github-actions');
  if (!runs.length) return 'missing';
  const last = runs.reduce((a, b) => (new Date(b.started_at ?? 0) > new Date(a.started_at ?? 0) ? b : a));
  if (last.status !== 'completed') return 'pending';
  return last.conclusion ?? 'missing';
}

const WHY = {
  red: 'テストが落ちています / tests failed',
  'not-run': 'CI が動いていません（ジョブが 1 つも始まらない。Actions の支払い・上限を確かめてください） / no job started (check Actions billing and spending limits)',
};

export function issueBody() {
  return [
    ISSUE_MARK,
    'main の CI が赤いあいだ、後の PR も全部赤くなり、本物の失敗と見分けがつきません。**main を先に直してください**。緑に戻ればこの Issue は自動で閉じます。',
    'While main is red every later PR is red too. Fix main first; this issue closes itself when main is green again.',
  ].join('\n\n');
}

export function redComment({ state, sha, runUrl, pr }) {
  return [
    ISSUE_MARK,
    `**${WHY[state]}** — \`${sha.slice(0, 7)}\`${pr ? `（#${pr.number} のマージ）` : ''}: ${runUrl}`,
  ].join('\n');
}

export function greenComment({ sha, runUrl }) {
  return `${ISSUE_MARK}\nmain の CI が緑に戻りました / main is green again — \`${sha.slice(0, 7)}\`: ${runUrl}`;
}

export function prComment({ result, sha }) {
  const what =
    result === 'missing'
      ? 'CI（result）が動かないまま'
      : result === 'pending'
        ? 'CI（result）が終わる前に'
        : `CI（result）が ${result} のまま`;
  return [
    PR_MARK,
    `この PR は最後の版 \`${sha.slice(0, 7)}\` で **${what}** main に入りました。main が壊れていないか確かめ、壊れていれば先に直してください。`,
    `This PR was merged while its CI \`result\` was ${result}. Check main and fix it first if it broke.`,
    '',
    'マージは `npm run review -- <PR 番号> --merge` で（CI が緑でないと入れません）。マージボタンを押すときは、最新のコミットで `result` が緑なのを確かめてから。',
  ].join('\n');
}

/** すること: main の Issue を開く・追記・閉じる、PR に知らせる */
export function plan({ state, openIssue, pr, prResult, prAlreadyTold }) {
  const actions = [];
  if (state === 'red' || state === 'not-run') actions.push(openIssue ? { do: 'comment-issue', number: openIssue.number } : { do: 'open-issue' });
  if (state === 'green' && openIssue) actions.push({ do: 'close-issue', number: openIssue.number });
  if (pr && prResult !== 'success' && !prAlreadyTold) actions.push({ do: 'tell-pr', number: pr.number });
  return actions;
}

async function main() {
  const runId = Number(process.argv[2]);
  const dry = process.argv.includes('--dry-run');
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!runId || !repo || !token) {
    console.error('使い方: GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo node scripts/main-guard.mjs <CI の run id> [--dry-run]');
    process.exit(2);
  }
  const api = async (path, init = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...init.headers },
    });
    if (!res.ok && res.status !== 422) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
  const post = (path, body, method = 'POST') => (dry ? null : api(path, { method, body: JSON.stringify(body) }));

  const run = await api(`/actions/runs/${runId}`);
  if (run.event !== 'push' || run.head_branch !== 'main') return console.log(`main への push の CI ではないので見ません（${run.event} / ${run.head_branch}）`);
  const { jobs } = await api(`/actions/runs/${runId}/jobs?per_page=100`);
  const state = runState(run, jobs);
  const sha = run.head_sha;
  const pr = mergedPrOf(sha, await api(`/commits/${sha}/pulls`));
  let prResult = null;
  let prAlreadyTold = false;
  if (pr) {
    const { check_runs } = await api(`/commits/${pr.head.sha}/check-runs?check_name=${RESULT_CHECK}&filter=all&per_page=100`);
    prResult = resultOf(check_runs);
    if (prResult !== 'success') prAlreadyTold = (await api(`/issues/${pr.number}/comments?per_page=100`)).some((c) => c.body?.startsWith(PR_MARK));
  }
  const issues = await api(`/issues?state=open&labels=${ISSUE_LABEL}&per_page=100`);
  const openIssue = issues.find((i) => !i.pull_request && i.body?.startsWith(ISSUE_MARK)) ?? null;
  const actions = plan({ state, openIssue, pr, prResult, prAlreadyTold });
  console.log(JSON.stringify({ sha, state, pr: pr?.number ?? null, prResult, actions }));

  for (const a of actions) {
    if (a.do === 'open-issue') {
      await post('/labels', { name: ISSUE_LABEL, color: 'b60205', description: 'main の CI が赤い / CI on main is red' });
      const made = await post('/issues', { title: ISSUE_TITLE, body: issueBody(), labels: [ISSUE_LABEL] });
      if (made) await post(`/issues/${made.number}/comments`, { body: redComment({ state, sha, runUrl: run.html_url, pr }) });
    }
    if (a.do === 'comment-issue') await post(`/issues/${a.number}/comments`, { body: redComment({ state, sha, runUrl: run.html_url, pr }) });
    if (a.do === 'close-issue') {
      await post(`/issues/${a.number}/comments`, { body: greenComment({ sha, runUrl: run.html_url }) });
      await post(`/issues/${a.number}`, { state: 'closed', state_reason: 'completed' }, 'PATCH');
    }
    if (a.do === 'tell-pr') {
      await post(`/issues/${a.number}/comments`, { body: prComment({ result: prResult, sha: pr.head.sha }) });
      await post('/labels', { name: PR_LABEL, color: 'd93f0b', description: 'CI が赤いまま main に入った / merged with red CI' });
      await post(`/issues/${a.number}/labels`, { labels: [PR_LABEL] });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
