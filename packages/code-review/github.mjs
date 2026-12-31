import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, sh, trustedLogins } from './runtime.mjs';
import { extractTree } from './src/temp-tree.mjs';
import { MARK, REPLY_MARK } from './constants.mjs';
import { reviewContext } from './src/context.mjs';
const config = () => reviewContext()?.policy.config;
const targetBranch = () => config()?.targetBranch ?? 'main';
const remote = () => reviewContext()?.repository.remote ?? 'origin';
import { approvedAt, blockingChecks, byAgentApp, isExternal, REQUIRED_CHECK, decodeState, factsOf, handoverNote, refreshComment, MAX_RISK3_ROUNDS, OWNER_MERGES, REVIEW_STATUS, reviewStatus } from './core.mjs';
import { hidePaths, inputLeaks, leaks } from './safety.mjs';
function association(number) {
  try {
    return sh('gh', ['api', `repos/{owner}/{repo}/pulls/${number}`, '--jq', '.author_association']);
  } catch {
    return 'NONE';
  }
}

export function loadPr(number) {
  const pr = JSON.parse(sh('gh', ['pr', 'view', String(number), '--json', 'title,body,author,headRefOid,baseRefName,isCrossRepository,files,commits,labels']));
  // 承認もマージも、見た版と設定した取り込み先の組に対して行う。
  if (pr.baseRefName !== targetBranch()) throw new Error(`#${number} の取り込み先が ${pr.baseRefName} です。${targetBranch()} への PR だけを見ます`);
  sh('git', ['-c', 'core.hooksPath=/dev/null', 'fetch', '-q', remote(), `pull/${number}/head`]);
  // 中身は一時フォルダーに書き出す（worktree にすると Orca などに作業場所として並び、中断で残る）。
  // checkout しないので PR の中の git のフック（.githooks/post-checkout など）も動かない
  const { tree, cleanup } = extractTree({ root: reviewContext()?.root ?? ROOT, rev: pr.headRefOid, prefix: `gnosis-echo-review-${number}-` });
  try {
    const base = sh('git', ['merge-base', reviewContext()?.policy.policyHead ?? 'origin/main', pr.headRefOid]);
    const trailers = pr.commits.flatMap((c) => (c.authors ?? []).map((a) => a.name)).concat(
      sh('git', ['log', '--format=%(trailers:key=Co-Authored-By,valueonly)', `${base}..${pr.headRefOid}`]).split('\n'),
    );
    // 移動したファイルは元の場所も数える（守っている場所から外へ動かしても、特に見る場所に当たる）
    const moved = sh('git', ['-c', 'core.quotepath=false', 'diff', '--no-renames', '--name-only', `${base}...${pr.headRefOid}`]).split('\n').filter(Boolean);
    const files = pr.files.map((f) => ({ filename: f.path, additions: f.additions, deletions: f.deletions }));
    for (const f of moved) if (!files.some((x) => x.filename === f)) files.push({ filename: f, additions: 0, deletions: 0 });
    const diff = sh('gh', ['pr', 'diff', String(number)]);
    // 差分を取る間に PR が更新されたら、差分と作業フォルダが別の版になるのでやり直す
    const now = sh('gh', ['pr', 'view', String(number), '--json', 'headRefOid', '--jq', '.headRefOid']);
    if (now !== pr.headRefOid) throw new Error(`#${number} が読み込みの途中で更新されました（${pr.headRefOid.slice(0, 7)} → ${now.slice(0, 7)}）。もう一度回してください`);
    return {
      number,
      head: pr.headRefOid,
      author: pr.author.login,
      cross: pr.isCrossRepository,
      base,
      title: pr.title,
      body: pr.body,
      tree,
      cleanup,
      diff,
      files,
      // 組織のメンバーかは gh pr view に無いので REST の author_association を読む（読めなければ外として扱う）
      external: isExternal({ cross: pr.isCrossRepository, login: pr.author.login, association: association(number), trusted: trustedLogins(), agentApps: config()?.agentApps }),
      trailers,
      labels: pr.labels.map((l) => l.name),
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/** 承認する人が、今の版（head）に Approve を付けているか（外の人の PR を AI に見せる・マージする許可）。読めなければ投げて止める */
export function approved(number, head, trusted) {
  return approvedAt({ reviews: JSON.parse(sh('gh', ['api', `repos/{owner}/{repo}/pulls/${number}/reviews`, '--paginate'])), trusted, head });
}

/**
 * 前回のレビューのコメント（見た版と、書いた時刻）。承認する人が書いたコメントだけを使う
 * （同じ印で始まる他人のコメントを、引き継ぎの元や書き換え先にしない）
 */
export function previousReview(number, trusted) {
  const comments = JSON.parse(sh('gh', ['api', `repos/{owner}/{repo}/issues/${number}/comments`, '--paginate']));
  const mine = comments.find((c) => c.body?.startsWith(MARK) && trusted.includes(c.user?.login));
  if (!mine) return null;
  const m = /<!-- head: ([0-9a-f]{40}) since: (\S+) -->/.exec(mine.body);
  const d = /<!-- state: ([A-Za-z0-9_-]+) -->/.exec(mine.body);
  // 前の形式（<!-- decided: base64 -->）も読む（読めないまま「必ず直すもの無し」として進めない）
  const legacy = /<!-- decided: ([A-Za-z0-9+/=]+) -->/.exec(mine.body);
  let state = null;
  if (!d && !legacy) {
    // 引き継ぎの印が無い、もっと前の形式: 本文の「マージの前に必ず直すもの」の箇条書きから読む
    const section = /\*\*マージの前に必ず直すもの\*\*\n\n((?:- .*\n?)+)/.exec(mine.body);
    if (section) state = { mustFix: section[1].trim().split('\n').map((l) => l.replace(/^- /, '')), pendingOwner: [] };
  }
  if (d || legacy) {
    try {
      state = d ? decodeState(d[1]) : JSON.parse(Buffer.from(legacy[1], 'base64').toString('utf8'));
    } catch {
      // 記録が壊れていたら、未修正の件が無いものとして進めない
      throw new Error(`#${number} の前回のレビューの記録が読めません。コメントを消してから回し直してください`);
    }
  }
  // 前回のレビューが返事を読み終えた時刻より後の、作り手の返事（レビューの最中に届いたものも次で読む）
  const after = state?.repliesUntil ?? mine.updated_at;
  const replies = comments
    .filter((c) => c.body?.startsWith(REPLY_MARK) && trusted.includes(c.user?.login) && new Date(c.created_at) >= new Date(after))
    .map((c) => c.body.slice(REPLY_MARK.length).trim());
  return { id: mine.id, head: m?.[1], since: m?.[2], updatedAt: mine.updated_at, body: mine.body, decided: state, state, replies };
}

const LEVEL_LABELS = [
  ['risk/0', '0e8a16'],
  ['risk/1', 'fbca04'],
  ['risk/2', 'f9a602'],
  ['risk/3', 'd93f0b'],
];

/** 見た版に echo/review を付ける。上限後に変化が無い回でも付け直す（前回の送信が落ちた・前の仕組みで上限に入った PR） */
export function markReviewed(head, level) {
  const status = reviewStatus(level);
  status.context = config()?.statusName ?? status.context;
  sh('gh', ['api', '-X', 'POST', `repos/{owner}/{repo}/statuses/${head}`, '-f', `state=${status.state}`, '-f', `context=${status.context}`, '-f', `description=${status.description}`]);
}

export function writeBack(number, text, level, mine, head, verifyCurrent = false) {
  if (verifyCurrent) {
    // レビューの間に PR が更新されていたら、古い版の判定を書かない
    const now = sh('gh', ['pr', 'view', String(number), '--json', 'headRefOid,baseRefName', '--jq', '.headRefOid + " " + .baseRefName']).split(' ');
    if (now[1] !== targetBranch()) throw new Error(`#${number} の取り込み先がレビューの間に ${now[1]} に変わりました`);
    if (now[0] !== head) throw new Error(`#${number} がレビューの間に更新されました（${head.slice(0, 7)} → ${now[0].slice(0, 7)}）。もう一度回してください`);
  }
  const tmp = path.join(mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-review-')), 'body.json');
  writeFileSync(tmp, JSON.stringify({ body: text }));
  if (mine) sh('gh', ['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${mine.id}`, '--input', tmp]);
  else sh('gh', ['api', '-X', 'POST', `repos/{owner}/{repo}/issues/${number}/comments`, '--input', tmp]);
  const labels = LEVEL_LABELS.map(([name, color]) => [name.replace('risk/', config()?.labelPrefix ?? 'risk/'), color]);
  const chosen = `${config()?.labelPrefix ?? 'risk/'}${level}`;
  for (const [name, color] of labels) sh('gh', ['label', 'create', name, '--color', color, '--force']);
  const others = labels.map(([n]) => n).filter((n) => n !== chosen);
  sh('gh', ['pr', 'edit', String(number), '--add-label', chosen, '--remove-label', others.join(',')]);
  markReviewed(head, level);
}

/** AI が見た版から今の版までの差分（ファイル名と行数だけ）。古い版が取れなければ null */
export function unseenDiff(aiHead, head, patterns) {
  try {
    const stat = sh('git', ['-c', 'core.quotepath=false', 'diff', '--stat', aiHead, head]);
    const names = sh('git', ['-c', 'core.quotepath=false', 'diff', '--no-renames', '--name-only', aiHead, head]).split('\n').filter(Boolean);
    return { stat, sensitive: factsOf({ files: names.map((filename) => ({ filename, additions: 0, deletions: 0 })), patterns }).sensitive };
  } catch {
    return null;
  }
}

/**
 * 承認の付かない PR を Ruleset の bypass で入れてよいか。承認する人が自分で作った PR（GitHub では自分の PR を承認できない）をその本人のアカウントで
 * 回したときと、設定に書いた App（agentApps）の PR を承認する人のアカウントで回したときで、必須のチェックを設定で決めているときだけ。
 * ほかの人の PR は承認が要るまま
 */
function ownPr({ pr, trusted, required }) {
  const app = byAgentApp(pr.author, config()?.agentApps);
  if (!required.length || pr.cross !== false || (!app && !trusted.includes(pr.author))) return false;
  const me = sh('gh', ['api', 'user', '--jq', '.login']);
  return app ? trusted.includes(me) : me === pr.author;
}

/** 見た版のままマージする。レビューの最中に返事が届いていたら読んでいないのでしない */
export function mergeIfAllowed({ number, pr, trusted, repliesUntil, can }) {
  const late = JSON.parse(sh('gh', ['api', `repos/{owner}/{repo}/issues/${number}/comments`, '--paginate'])).filter(
    (c) => c.body?.startsWith(REPLY_MARK) && trusted.includes(c.user?.login) && new Date(c.created_at) >= new Date(repliesUntil),
  );
  if (late.length) {
    console.error(`#${number} はマージしません: レビューの最中に返事が ${late.length} 件届いたので、もう一度回してください`);
    process.exitCode = 1;
    return;
  }
  if (can.ok) {
    // 見た版のままのときだけマージする（レビュー中に足されたコミットは見ていない）。取り込み先も直前にもう一度確かめる
    if (sh('gh', ['pr', 'view', String(number), '--json', 'baseRefName', '--jq', '.baseRefName']) !== targetBranch()) throw new Error(`#${number} の取り込み先が ${targetBranch()} でなくなりました`);
    // Ruleset の bypass があっても、必須のチェック（echo は CI の result）が成功するまで入れない（docs/oss-publish.md）
    const required = config()?.requiredChecks ?? [REQUIRED_CHECK];
    const red = required.length ? blockingChecks(JSON.parse(sh('gh', ['pr', 'view', String(number), '--json', 'statusCheckRollup', '--jq', '.statusCheckRollup'])), required) : [];
    if (red.length) {
      console.error(`#${number} はマージしません: CI の ${red[0].name ?? red[0].context} が ${red[0].conclusion || red[0].state || red[0].status} です（直してから回し直してください）`);
      process.exitCode = 1;
      return;
    }
    // 外の人の PR は、レビューの間に Approve が取り消されていないかを直前にもう一度確かめる（足されたコミットは下の版の照合で止まる）
    if (pr.external && !approved(number, pr.head, trusted)) {
      console.error(`#${number} はマージしません: 外の人の PR で、今の版（${pr.head.slice(0, 7)}）への承認する人の Approve がありません`);
      process.exitCode = 1;
      return false;
    }
    // gh pr merge は承認が足りないと bypass を使わずに止まる。マージの API は bypass が効き、sha が今の版と違えば GitHub が拒む
    if (ownPr({ pr, trusted, required })) sh('gh', ['api', '-X', 'PUT', `repos/{owner}/{repo}/pulls/${number}/merge`, '-f', `sha=${pr.head}`, '-f', 'merge_method=merge']);
    else sh('gh', ['pr', 'merge', String(number), '--merge', '--match-head-commit', pr.head]);
    console.error(`#${number} をマージしました（${can.why}）`);
    return true;
  }
  console.error(`#${number} はマージしません: ${can.why}`);
  process.exitCode = 1;
  return false;
}

/** 承認に回した後の回。AI を呼ばず、増えたものをコメントに足す。マージは承認する人が GitHub で（秘密が混ざっていれば止める） */
export function handover({ number, pr, previous, patterns, repliesUntil, dryRun, merge }) {
  // AI を呼ばなくても、秘密の検査は省かない（渡した後に足された差分に混ざっていれば、コメントで知らせず止める）
  if (inputLeaks(pr)) throw new Error(`#${number} に秘密らしいものがあるので、マージしません（gitleaks。秘密を消してから回してください）`);
  const aiHead = previous.state.aiHead ?? previous.head;
  const moved = previous.head !== pr.head && aiHead !== pr.head;
  const note = handoverNote({ head: pr.head, previousHead: previous.head, aiHead, unseen: moved ? unseenDiff(aiHead, pr.head, patterns) : null, replies: previous.replies });
  console.error(`#${number}: AI のレビューは ${MAX_RISK3_ROUNDS} 回で終わりました。承認する人が見ます（AI は呼びません）`);
  if (note) {
    const state = { ...previous.state, repliesUntil };
    const text = hidePaths(refreshComment(previous.body, { head: pr.head, since: new Date().toISOString(), state, note }), pr.tree);
    if (leaks(text)) throw new Error('結果に秘密らしいものが混ざっていたので、出しません（gitleaks）');
    console.log(hidePaths(note, pr.tree));
    if (dryRun) return;
    writeBack(number, text, 3, previous, pr.head);
    // 編集は通知が届かないので、新しいコメントで知らせる
    sh('gh', ['pr', 'comment', String(number), '--body', `承認に回した後に変化がありました。レビューのコメントの「承認に回した後の変化」を見て、最新のコミットに \`${REVIEW_STATUS}\` のチェックが付いているのを確かめてからマージしてください。`]);
  }
  if (dryRun) return;
  // 変化が無ければ書き換えないが、gitleaks は今の版で通ったので印は付け直す
  if (!note) markReviewed(pr.head, 3);
  console.error(`#${number}: ${OWNER_MERGES}`);
  if (merge) process.exitCode = 1;
}
