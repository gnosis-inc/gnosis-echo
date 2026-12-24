// 開いている PR を「次にやること」で仕分けて出す（何も書き込まない）。
// PR が溜まったときに、どれを閉じ・どれを main に追いつかせ・どれを回し直せばよいかを 1 回で見るため（#741）。
//
//   node scripts/pr-triage.mjs          次にやることごとに PR を並べる
//   node scripts/pr-triage.mjs --json   同じ中身を JSON で
//
// 仕分けは上から順に最初に当たったもの:
//   重複       ほかの開いている PR と同じ Issue を閉じる → どれかに寄せて残りを閉じる
//   下書き     draft → 作り手が出すまで触らない（本文に待っているものが書いてある）
//   衝突       main とぶつかる → git merge origin/main
//   CI         落ちたチェックがある → 直す（落ちたり通ったりなら flaky.mjs hunt）
//   レビュー   レビューが無い・最後まで見られなかった（AI の上限など）・見た版より後にコミットがある → npm run review -- <PR>
//   承認       リスク 3 を見終えた版のまま・承認に回した後の版のまま → 承認する人が GitHub でマージ
//   直す       必ず直すものが残っている（承認に回す前）→ 直すか、npm run review -- reply で理由を返す
//   マージ     リスク 0・1・2 を見終えた版のまま → npm run review -- <PR> --merge
//
// レビューの記録は npm run review が書いたコメント（承認する人が書いたものだけ）から読む。status だけの設定では共有の場所（refs/echo/reviews）の記録から。
// 最後の回が最後まで見られなかったときは、前に見終えた版があっても・ラベルが risk/3 でも、レビューのやり直しとして出す。
import { fileURLToPath } from 'node:url';
import { decodeState, handedOver, changesOf, sh, trustedLogins } from './review.mjs';
import { fetchShared, readShared, reviewRemote, sharesResults } from '../packages/code-review/src/shared.mjs';

const MARK = '<!-- echo:review -->'; // review.mjs が書くコメントの印
const DECIDE_FAILED = '決める役が答えられなかった'; // review.mjs が決める役の失敗を why に書くときの文

export const ACTIONS = [
  ['duplicate', '重複', 'どれかに寄せて残りを閉じる'],
  ['draft', '下書き', '作り手が出すまで触らない'],
  ['conflict', '衝突', 'git merge origin/main で追いつかせる'],
  ['ci', 'CI', '落ちたチェックを直す'],
  ['review', 'レビュー', 'npm run review -- <PR>'],
  ['owner', '承認', '承認する人が GitHub でマージ'],
  ['fix', '直す', '直すか npm run review -- reply で理由を返す'],
  ['merge', 'マージ', 'npm run review -- <PR> --merge'],
];

const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);

/** 落ちたチェックの名前（echo/review は見た版の印なので数えない） */
export function failedChecks(checks = []) {
  return checks
    .filter((c) => (c.name ?? c.context) !== 'echo/review')
    .filter((c) => FAILED.has(c.conclusion ?? c.state))
    .map((c) => c.name ?? c.context);
}

/**
 * 承認する人が書いた最後のレビューの記録（commentHead はコメントの「見た版」の行）。
 * state の印が無い前の形式（<!-- decided: --> や箇条書きだけ）は { legacy: true }（review.mjs は読んで引き継ぐので、回し直せばよい）。
 * 印があるのに開けないときだけ { broken: true }（review.mjs も止まるので、コメントを消して回し直す）
 */
export function reviewOf(comments = [], trusted = []) {
  const mine = comments.filter((c) => c.body?.startsWith(MARK) && trusted.includes(c.author?.login)).at(-1);
  if (!mine) return null;
  const d = /<!-- state: ([A-Za-z0-9_-]+) -->/.exec(mine.body);
  if (!d) return { legacy: true };
  const commentHead = /<!-- head: ([0-9a-f]{40}) /.exec(mine.body)?.[1] ?? null;
  try {
    const state = decodeState(d[1]);
    // その回に見られなかった担当（表の行）・答えられなかった決める役がいたか（review.mjs の report と、決める役が落ちたときの why）
    const failed = /^\| [^|\n]+ \| [^|\n]+ \| — \| — \| 見られなかった: /m.test(mine.body) || String(state.why ?? '').includes(DECIDE_FAILED);
    return { ...state, commentHead, failed };
  } catch {
    return { broken: true };
  }
}

/**
 * 共有の場所（refs/echo/reviews）の記録から、コメントの記録と同じ形を作る。
 * ここは仕分けの目安だけなので指紋は確かめない（マージする npm run review が status の指紋で確かめる）
 */
export function recordState(record) {
  if (!record?.state) return null;
  return { ...record.state, commentHead: record.head, failed: !record.complete || String(record.state.why ?? '').includes(DECIDE_FAILED) };
}

/**
 * 最後の回が最後まで見終えたか。見られなかった担当・決める役がいた回はコメントにそう出る（failed）。
 * あわせて、見終えた回は seen にその回の版とリスクがそのまま入る（review.mjs の seenFor）ので、食い違えば見終えていない
 */
export function lastRunFinished(state) {
  if (state.failed || !state.seen?.head) return false;
  if (!state.aiHead) return true; // aiHead を持たない前の形式
  return state.seen.head === state.aiHead && state.seen.level === state.level;
}

/** 同じ Issue を閉じる、開いている PR の組（Issue 番号 → PR 番号の並び） */
export function sharedIssues(prs) {
  const by = new Map();
  for (const pr of prs) for (const n of pr.closingIssues ?? []) by.set(n, [...(by.get(n) ?? []), pr.number]);
  return new Map([...by].filter(([, list]) => list.length > 1));
}

/** 1 本の PR の次にやること。{ action, detail } */
export function triage(pr, { trusted = [], shared = new Map() } = {}) {
  const others = [...shared].filter(([, list]) => list.includes(pr.number));
  if (others.length) {
    const detail = others.map(([issue, list]) => `#${issue} を ${list.filter((n) => n !== pr.number).map((n) => `#${n}`).join('・')} も閉じる`).join('、');
    return { action: 'duplicate', detail };
  }
  if (pr.isDraft) return { action: 'draft', detail: '' };
  if (pr.mergeable === 'CONFLICTING') return { action: 'conflict', detail: '' };
  const failed = failedChecks(pr.checks);
  if (failed.length) return { action: 'ci', detail: failed.join('・') };
  // 衝突の有無を GitHub がまだ計算していない（一覧を取った直後に多い）。分かるまで先へは進めない
  const unknown = pr.mergeable === 'UNKNOWN' ? '（衝突の有無はまだ分からない。少し置いて回し直す）' : '';
  // status だけの設定（forgeOutput: status）では、共有の場所の記録から読む（pr.record）。コメントで回していた PR はコメントから
  const state = (pr.record && recordState(pr.record)) || reviewOf(pr.comments, trusted);
  if (!state) return { action: 'review', detail: `まだ見ていない${unknown}` };
  if (state.legacy) return { action: 'review', detail: `前の形式の記録（回し直すと引き継いで今の形式になる）${unknown}` };
  if (state.broken) return { action: 'review', detail: `記録が読めない（コメントを消して回し直す）${unknown}` };
  const seen = state.seen;
  const mustFix = state.mustFix?.length ?? 0;
  // 承認に回した後（AI の回数を使い切った）は、AI を呼ばずにコメントの「見た版」だけが今の版へ進む
  if (handedOver(state)) {
    if (state.commentHead !== pr.headRefOid) return { action: 'review', detail: `承認に回した後にコミットがある（回し直すと AI を呼ばずに引き継ぐ）${unknown}` };
    return { action: 'owner', detail: mustFix ? `必ず直すもの ${mustFix} 件（AI は見終えた）` : '' };
  }
  if (!lastRunFinished(state)) return { action: 'review', detail: `最後まで見られなかった（AI の上限など）${unknown}` };
  if (seen.head !== pr.headRefOid) return { action: 'review', detail: `見た版 ${seen.head.slice(0, 7)} より後にコミットがある${unknown}` };
  if (mustFix) return { action: 'fix', detail: `必ず直すもの ${mustFix} 件` };
  if (seen.level === 3) return { action: 'owner', detail: '' };
  if (seen.level === 2 && !changesOf(state).length) return { action: 'review', detail: 'リスク 2 の変わることが未記載' };
  return { action: unknown ? 'review' : 'merge', detail: `リスク ${seen.level}${unknown}` };
}

/** 次にやることごとにまとめた文 */
export function render(rows) {
  const out = [];
  for (const [key, label, how] of ACTIONS) {
    const list = rows.filter((r) => r.action === key);
    if (!list.length) continue;
    out.push(`${label}（${list.length}）— ${how}`);
    for (const r of list) out.push(`  #${r.number} ${r.title}${r.detail ? `\n      ${r.detail}` : ''}`);
    out.push('');
  }
  out.push(`開いている PR ${rows.length} 本`);
  return out.join('\n');
}

function load() {
  const fields = 'number,title,isDraft,mergeable,headRefOid,closingIssuesReferences,statusCheckRollup,comments';
  const raw = JSON.parse(sh('gh', ['pr', 'list', '--state', 'open', '--base', 'main', '--limit', '500', '--json', fields]));
  return raw.map((p) => ({
    number: p.number,
    title: p.title,
    isDraft: p.isDraft,
    mergeable: p.mergeable,
    headRefOid: p.headRefOid,
    closingIssues: (p.closingIssuesReferences ?? []).map((i) => i.number),
    checks: p.statusCheckRollup ?? [],
    comments: p.comments ?? [],
  }));
}

/** status だけの設定なら、共有の記録を取ってきて PR ごとに一番新しい記録を付ける */
function withRecords(prs) {
  const root = sh('git', ['rev-parse', '--show-toplevel']);
  if (!sharesResults(root)) return prs;
  try { fetchShared(root); } catch { console.error('共有の記録（refs/echo/reviews）を取ってこられませんでした。手元にある分で仕分けます'); }
  const project = /github\.com[:/](.+?)(?:\.git)?$/.exec(sh('git', ['remote', 'get-url', reviewRemote(root)]))?.[1];
  return prs.map((pr) => ({ ...pr, record: project ? readShared(root, `https://github.com/${project}/pull/${pr.number}`).find((r) => r.state) ?? null : null }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const prs = withRecords(load()).sort((a, b) => a.number - b.number);
  const options = { trusted: trustedLogins(), shared: sharedIssues(prs) };
  const rows = prs.map((pr) => ({ number: pr.number, title: pr.title, ...triage(pr, options) }));
  console.log(process.argv.includes('--json') ? JSON.stringify(rows, null, 2) : render(rows));
}
