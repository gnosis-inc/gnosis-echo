import { execFileSync } from 'node:child_process';
import { GitLab, loadMr } from './forge/gitlab.mjs';
import { handoverNote, refreshComment, MAX_RISK3_ROUNDS, factsOf } from '../core.mjs';
import { hidePaths, inputLeaks, leaks } from '../safety.mjs';

export function gitlabForge(request, { root, repository, policy }) {
  const forge = new GitLab(request, { project: repository.project, config: policy.config, trusted: policy.trusted });
  forge.loadPr = (number) => loadMr(forge, number, { root, remote: repository.remote });
  forge.handover = async ({ number, pr, previous, patterns, repliesUntil, dryRun, merge }) => {
    if (inputLeaks(pr)) throw new Error('MR に秘密らしいものがあるので、出しません（gitleaks）');
    const aiHead = previous.state.aiHead ?? previous.head;
    let unseen = null;
    if (previous.head !== pr.head && aiHead !== pr.head) {
      try {
        const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        const stat = git('diff', '--no-ext-diff', '--no-textconv', '--stat', aiHead, pr.head);
        const files = git('-c', 'core.quotepath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', aiHead, pr.head).split('\n').filter(Boolean).map((filename) => ({ filename, additions: 0, deletions: 0 }));
        unseen = { stat, sensitive: factsOf({ files, patterns }).sensitive };
      } catch { /* Unavailable history is reported as unseen, never as reviewed. */ }
    }
    const note = handoverNote({ head: pr.head, previousHead: previous.head, aiHead, unseen, replies: previous.replies });
    console.error(`!${number}: AI のレビューは ${MAX_RISK3_ROUNDS} 回で終わりました。承認する人が見ます`);
    if (note) {
      const body = hidePaths(refreshComment(previous.body, { head: pr.head, since: new Date().toISOString(), state: { ...previous.state, repliesUntil }, note, platform: 'GitLab', statusName: policy.config.statusName }), pr.tree);
      if (leaks(body)) throw new Error('結果に秘密らしいものがあるので、出しません（gitleaks）');
      console.log(body);
      if (!dryRun) {
        await forge.writeBack(number, body, 3, previous, pr.head);
        await forge.writeNote(number, `承認に回した後に変化がありました。レビューのコメントと最新の版の ${policy.config.statusName} を確認してください。`, null);
      }
    } else if (!dryRun) {
      await forge.assertCurrent(number, pr.head);
      await forge.markReviewed(pr.head, 3, number);
    }
    if (!dryRun && merge) process.exitCode = 1;
  };
  return forge;
}
