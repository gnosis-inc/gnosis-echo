import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { main } from '../workflow.mjs';
import { FAILURE_KINDS, STAGES } from '../core.mjs';
import { checkLocalDocs, loadRepositoryConfig } from './config.mjs';
import { connectGitlab, repositoryFor } from './forge/gitlab-connection.mjs';
import { gitlabForge } from './gitlab-adapter.mjs';
import { withReviewContext } from './context.mjs';
import { hidePaths, leaks } from '../safety.mjs';
import { ROOT } from '../runtime.mjs';
import { sweepStaleReviewTrees } from './temp-tree.mjs';

export async function codeReview(argv = process.argv.slice(2), { root = process.cwd(), beforeWrite, expectHead, useAI } = {}) {
  if (argv[0] === 'runner') return (await import('./runner/cli.mjs')).runnerCli(argv.slice(1));
  if (argv.includes('--wait')) return (await import('./runner/wait.mjs')).waitForReview(argv.filter((a) => a !== '--wait'), { root: execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' }).trim() });
  root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' }).trim();
  // 前の実行が中断で残したレビューの worktree（$TMPDIR/gnosis-echo-review-* など）を消す
  sweepStaleReviewTrees({ root });
  if (argv[0] === 'results') {
    // 変更ごとに残したコードレビューの結果（echo の「変更を開く」画面が読むものと同じ）
    const { changeUrlOf, digestOf, readResult } = await import('./results.mjs');
    const { fetchShared, sharesResults } = await import('./shared.mjs');
    const ref = argv[1];
    if (!ref) throw new Error('使い方: gnosis-echo code-review results <番号|PR の URL|MR の URL> [--head <sha>] [--json] [--report]');
    const repository = repositoryFor(root, ref);
    const url = changeUrlOf(repository);
    const head = argv.includes('--head') ? argv[argv.indexOf('--head') + 1] : undefined;
    // 共有する設定のリポジトリなら、別の PC・チームが残した結果（refs/echo/reviews）も取ってくる。取れなければ手元の分だけ（そう知らせる）
    let fetched = null;
    if (sharesResults(root)) {
      try { fetchShared(root, { remote: repository.remote }); fetched = true; } catch { fetched = false; }
    }
    const r = readResult(root, url, head);
    if (fetched === false) console.error('共有の結果（refs/echo/reviews）を取ってこられませんでした。手元の結果だけを出します');
    if (argv.includes('--json')) return void console.log(JSON.stringify(r));
    if (!r) return void console.log('この変更のコードレビューの結果はまだありません');
    console.log(`リスク ${r.risk}（${r.head.slice(0, 7)}、${r.at}）${r.complete ? '' : '・レビュー未完了（答えられる AI が無かった段あり）'}${r.merged ? '・マージ済み' : ''}${r.source === 'shared' ? '・別の PC の結果' : ''}`);
    if (r.ai) {
      console.log(`  作った AI: ${r.ai.author} → 見た AI: ${r.ai.answered.join('・') || 'なし'}${r.ai.sameAsAuthor ? '（作った AI と同じ AI が見た）' : ''}`);
      for (const a of r.ai.attempts.filter((x) => !x.ok)) console.log(`  AI の切り替え: ${STAGES[a.stage]}で ${a.ai} が答えなかった（${FAILURE_KINDS[a.kind]}）`);
    }
    for (const c of r.userFacingChanges) console.log(`  変わること: ${c}`);
    for (const m of r.mustFix) console.log(`  必ず直すもの: ${m}`);
    // 指紋は PR の echo/review の説明（記録 #…）と同じなら、信頼する人が付けた記録（共有の場所は誰でも書けるので見比べる）
    console.log(`  記録 #${digestOf(r)}`);
    if (argv.includes('--report') && r.report) console.log(`\n${r.report}`);
    for (const f of r.findings.filter((x) => x.severity !== 'low')) console.log(`  指摘（${f.reviewer}・${f.severity}）: ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''} ` : ''}${f.summary}`);
    for (const u of r.unstated) console.log(`  説明に無い変化（${u.reviewer}）: ${u.text}`);
    return;
  }
  if (argv.join(' ') === 'docs check') {
    const result = checkLocalDocs(root);
    console.log(`設定・信頼する人・担当 ${result.reviewers.length} 人の文書を確認しました`);
    return;
  }
  // Development consultation/local review keep the established entry point.
  if (['ask', 'log'].includes(argv[0]) || argv.includes('--local')) {
    // git は Windows でも C:/… と / で返し、ROOT は C:\… なので、そろえてから比べる
    if (path.resolve(root) !== ROOT) throw new Error('この入口の ask / log / --local は echo 自身の開発用です。別のリポジトリは PR / MR を指定してください');
    return main({ argv });
  }
  const ref = ['reply', 'reset', 'screen'].includes(argv[0]) ? argv[1] : argv.find((value, i) => !['--with', '--only'].includes(argv[i - 1]) && (/^[1-9]\d*$/.test(value) || /^https:\/\//.test(value)));
  const repository = repositoryFor(root, ref ?? '');
  const policy = loadRepositoryConfig(root, repository.remote);
  if (repository.provider === 'gitlab' && policy.config.forgeOutput === 'status') throw new Error('forgeOutput: status は GitHub だけで使えます（GitLab は comment のまま）');
  const connection = repository.provider === 'gitlab' ? await connectGitlab(repository.host) : null;
  try {
    const forge = connection ? gitlabForge(connection.request, { root, repository, policy }) : undefined;
    return await withReviewContext({ root, repository, policy }, async () => {
      if (argv[0] === 'screen') {
        if (repository.provider !== 'github' || policy.config.forgeOutput !== 'status') throw new Error('screen は status だけの設定（forgeOutput: status）の GitHub で使います');
        return (await import('./forge/github-status.mjs')).screenCheck(repository.number, policy.trusted);
      }
      if (argv[0] === 'reset') {
        if (repository.provider !== 'github' || policy.config.forgeOutput !== 'status') throw new Error('reset は status だけの設定（forgeOutput: status）の GitHub で使います。コメントで回しているときは、レビューのコメントを消して回し直してください');
        return (await import('./forge/github-status.mjs')).reset(repository.number, policy.trusted);
      }
      if (argv[0] === 'reply' && forge) {
        const file = argv[argv.indexOf('--file') + 1];
        if (!argv.includes('--file') || !file) throw new Error('reply <ref> --file <返事.md> を指定してください');
        const me = await connection.request('GET', 'user');
        if (!policy.trusted.includes(me.username)) throw new Error('信頼する人として登録したアカウントで返事を書いてください');
        const body = hidePaths(readFileSync(file, 'utf8').trim(), '\0');
        if (leaks(body)) throw new Error('返事に秘密らしいものがあるので、書きません（gitleaks）');
        await forge.writeNote(repository.number, `<!-- echo:reply -->\n${body}`, null);
        return;
      }
      return main({ forge, beforeWrite, expectHead, useAI, argv: argv.map((arg) => arg === ref ? String(repository.number) : arg) });
    });
  } finally { await connection?.close(); }
}
