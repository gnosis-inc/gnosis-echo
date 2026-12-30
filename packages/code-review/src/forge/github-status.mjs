// GitHub に status だけを書く forge（config の forgeOutput: status）。PR にコメントとラベルを書かない。
// 判断の記録（state・本文）と作り手の返事は共有の ref（refs/echo/reviews、shared.mjs）に置き、echo の画面と次の回が読む。
//
// 共有の ref は push できる人なら誰でも書けるので、記録だけを信じない。status の説明に記録の指紋（digestOf）を入れ、
// 前回の判断は「信頼する人が付けた status の指紋と一致する記録」だけを使う（今のコメントを「信頼する人が書いた」で確かめるのと同じ水準）。
// 一番新しい status の指紋に合う記録が無い（消された・書き換えられた）ときは止める（前回の必ず直すものを無かったことにしない）。
// まだ status の指紋が無い PR（コメントで回していた PR）は、コメントから前回を読む（移行の途中の PR を引き継ぐ）。
import * as github from '../../github.mjs';
import { sh } from '../../runtime.mjs';
import { byAgentApp, handoverNote, refreshComment, MAX_RISK3_ROUNDS, OWNER_MERGES, REVIEW_STATUS } from '../../core.mjs';
import { hidePaths, inputLeaks, leaks } from '../../safety.mjs';
import { reviewContext } from '../context.mjs';
import { changeUrlOf, digestOf, validRecord } from '../results.mjs';
import { fetchShared, readFile, readReplies, readShared, replyDigest, shareFiles, shareReply, shareResult } from '../shared.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { checkChanges, checkProject, packStories, screenEngine, screenCovers, screenSettled, screenDigest, screenFile, screenHasTested, screenLine, screenNeeded, screenPassed, screenProjectsFor, screenRecord, validScreen } from '../screen.mjs';

const ctx = () => reviewContext();
const statusName = () => ctx()?.policy.config.statusName ?? REVIEW_STATUS;
const urlOf = (number) => changeUrlOf({ ...ctx().repository, number });
const share = (record) => shareResult(ctx().root, record, { remote: ctx().repository.remote });
const DIGEST = /記録 #([0-9a-f]{16})/;
const RESET = '0'.repeat(16);

/** status の説明（140 字まで）。指紋で共有の記録と結ぶ */
export function statusDescription(level, mustFix, digest) {
  return `リスク ${level}・必ず直す ${mustFix} 件・記録 #${digest}`;
}

/** その版に信頼する人が付けた、指紋つきの status。label は説明の「記録 #…」「返事 #…」の言葉 */
export function anchorsOf(lines, trusted, name, label = '記録') {
  const pattern = new RegExp(`${label} #([0-9a-f]{16})`);
  return lines.split('\n').filter(Boolean).map((l) => l.split('\t')).flatMap(([context, login, description, at]) => {
    const m = pattern.exec(description ?? '');
    return context === name && trusted.includes(login) && m && Number.isFinite(Date.parse(at)) ? [{ digest: m[1], at }] : [];
  });
}

/** その版の status を全部。取れなければ止める（取れないのを「まだ見ていない」と取り違えて、前回の必ず直すものを落とさない） */
function statusLines(sha) {
  try {
    return sh('gh', ['api', '--paginate', `repos/{owner}/{repo}/commits/${sha}/statuses`, '--jq', '.[] | [.context, .creator.login, .description, .created_at] | @tsv']);
  } catch {
    throw new Error(`版 ${sha.slice(0, 7)} の status を GitHub から読めませんでした。前回の判断を確かめられないので止めます（少し置いて回し直すか、承認する人が npm run review -- reset で最初から見直させてください）`);
  }
}

/**
 * PR が今までに指した版を全部。今のコミットに加えて、force-push の前後の版も GitHub の履歴から取る
 * （作り手が履歴を書き換えて古い版を PR から外しても、そこに付いた指紋を見失わない）
 */
function prShas(number) {
  const [owner, name] = ctx().repository.project.split('/');
  // GraphQL は 1 回 100 件まで。続きは gh の --paginate がページ送りで最後まで取る（つながり 1 つずつ）
  const page = (connection, jq) => sh('gh', ['api', 'graphql', '--paginate', '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `number=${number}`,
    '-f', `query=query($owner:String!,$name:String!,$number:Int!,$endCursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){${connection}}}}`, '--jq', jq]);
  const commits = page('commits(first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{commit{oid}}}', '.data.repository.pullRequest.commits.nodes[].commit.oid');
  const forced = page('timelineItems(itemTypes:[HEAD_REF_FORCE_PUSHED_EVENT],first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{... on HeadRefForcePushedEvent{beforeCommit{oid} afterCommit{oid}}}}',
    '.data.repository.pullRequest.timelineItems.nodes[] | (.beforeCommit.oid?, .afterCommit.oid?) | select(. != null)');
  return [...new Set(`${commits}\n${forced}`.split('\n').filter((x) => /^[0-9a-f]{40}$/.test(x)))];
}

/**
 * PR の版に信頼する人が付けた指紋（記録と返事）。GitHub の履歴にある版は読めなければ止める。
 * 共有の記録にある版（ふつうの push の後に rebase すると、最初に見た版は GitHub の履歴から外れる）も読むが、
 * そちらは誰でも書けるので、読めない版は飛ばす（存在しない版を置かれてもレビューを止めさせない）
 */
function prAnchors(number, trusted, recordHeads = []) {
  const name = statusName();
  const known = prShas(number);
  const extra = [...new Set(recordHeads)].filter((sha) => !known.includes(sha));
  return [...known.map((sha) => [sha, true]), ...extra.map((sha) => [sha, false])].reduce((acc, [sha, required]) => {
    let lines;
    try { lines = statusLines(sha); } catch (e) { if (required) throw e; return acc; }
    // 「最初から見直す」の印は、この PR の番号が入っていて、GitHub の履歴にある版のものだけ（別の PR の印を共有の記録経由で読ませない）
    const ownReset = required && new RegExp(`最初から見直す #${number}・`).test(lines);
    acc.records.push(...anchorsOf(lines, trusted, name).filter((a) => a.digest !== RESET || ownReset).map((a) => ({ ...a, sha })));
    acc.replies.push(...anchorsOf(lines, trusted, `${name}/reply`, '返事'));
    return acc;
  }, { records: [], replies: [] });
}

/**
 * 前回の判断。信頼する人が付けた一番新しい指紋の記録を共有の ref から読む。
 * 記録が見つからなければ止める。指紋が 1 つも無ければ、コメントで回していた PR としてコメントから読む
 */
export function pickPrevious({ anchors: list, records }) {
  if (!list.length) return null;
  const latest = [...list].sort((a, b) => b.at.localeCompare(a.at))[0];
  if (latest.digest === RESET) return { reset: true }; // 承認する人が最初から見直させた（回数も必ず直すものも消える）
  const record = records.find((r) => r.state && digestOf(r) === latest.digest);
  if (!record) throw new Error(`前回のレビューの記録（#${latest.digest}）が共有の場所（refs/echo/reviews）に見つからないか、書き換えられています。前回の必ず直すものを引き継げないので止めます（承認する人に知らせてください）`);
  return record;
}

export function previousReview(number, trusted) {
  const root = ctx().root;
  fetchShared(root, { remote: ctx().repository.remote });
  const url = urlOf(number);
  const records = readShared(root, url);
  const found = prAnchors(number, trusted, records.map((r) => r.head));
  const record = pickPrevious({ anchors: found.records, records });
  if (record?.reset) return null;
  // 前回が返事を読み終えた時刻より後の返事のうち、信頼する人が status で指紋を付けたものだけ（共有の場所の author は名乗るだけなので）
  const signed = new Set(found.replies.map((a) => a.digest));
  const signedAfter = (after) => readReplies(root, url).filter((r) => signed.has(replyDigest(r)) && new Date(r.at) >= new Date(after)).map((r) => r.body);
  if (!record) {
    // コメントで回していた PR: 前回はコメントから。移行した後に reply で置いた返事も足して読む
    const previous = github.previousReview(number, trusted);
    if (previous) previous.replies = [...previous.replies, ...signedAfter(previous.state?.repliesUntil ?? previous.updatedAt)];
    return previous;
  }
  const replies = signedAfter(record.state.repliesUntil ?? record.at);
  return { id: null, head: record.head, since: record.since, updatedAt: record.at, body: record.report ?? '', decided: record.state, state: record.state, replies, record };
}

/** 見た版に status を付ける。指紋が無い回（前の仕組みの記録しか無い）は今までの説明のまま */
export function markReviewed(head, level, record) {
  if (!record) return github.markReviewed(head, level);
  sh('gh', ['api', '-X', 'POST', `repos/{owner}/{repo}/statuses/${head}`, '-f', 'state=success', '-f', `context=${statusName()}`, '-f', `description=${statusDescription(level, record.mustFix.length, digestOf(record))}`]);
}

/** 記録を共有してから status を付ける（共有できなければ status を付けない＝見ていない版のまま） */
export function writeBack(number, _text, level, _previous, head, verifyCurrent = false, { record } = {}) {
  if (!record || !validRecord(record)) throw new Error('共有する記録がありません（status だけの設定では、記録を共有してから status を付けます）');
  if (verifyCurrent) {
    const target = ctx().policy.config.targetBranch;
    const now = sh('gh', ['pr', 'view', String(number), '--json', 'headRefOid,baseRefName', '--jq', '.headRefOid + " " + .baseRefName']).split(' ');
    if (now[1] !== target) throw new Error(`#${number} の取り込み先がレビューの間に ${now[1]} に変わりました`);
    if (now[0] !== head) throw new Error(`#${number} がレビューの間に更新されました（${head.slice(0, 7)} → ${now[0].slice(0, 7)}）。もう一度回してください`);
  }
  share(record);
  markReviewed(head, level, record);
}

/** マージの直前に、レビューの最中に届いた返事が無いか共有の場所でも確かめる */
export function mergeIfAllowed(args) {
  const root = ctx().root;
  fetchShared(root, { remote: ctx().repository.remote });
  const late = readReplies(root, urlOf(args.number)).filter((r) => args.trusted.includes(r.author) && new Date(r.at) >= new Date(args.repliesUntil));
  if (late.length) {
    console.error(`#${args.number} はマージしません: レビューの最中に返事が ${late.length} 件届いたので、もう一度回してください`);
    process.exitCode = 1;
    return false;
  }
  // 画面での確かめ: リスク 1 以上で画面に関わる変更は、この版の確かめが信頼する人の status と合い、全部「できた」こと
  let blocked = args.can.ok ? screenBlock(args) : null;
  // まだ確かめていない・この回の「変わること」が確かめに入っていない: 手元が PR の版そのものなら、ここで確かめてから決め直す
  // 外の人の PR は、その人が書いたビルドの処理を手元の HOME で動かすことになるので、ここでは回さない（人が目を通してから）
  if (blocked && args.screen && !args.pr.external && atHead(args.pr.head)) {
    try {
      screenCheck(args.number, args.trusted, args.screen.userFacingChanges, args.screen.offScreenChanges, args.screen.testedChanges);
    } catch (e) {
      console.error(`#${args.number}: 画面での確かめを回せませんでした: ${hidePaths(e.message, ctx().root)}`);
    }
    blocked = screenBlock(args);
  }
  if (blocked) {
    console.error(`#${args.number} はマージしません: ${blocked}`);
    process.exitCode = 1;
    return false;
  }
  return github.mergeIfAllowed(args);
}

/** マージを止める理由（画面での確かめ）。止めなければ null */
export function screenBlock({ number, pr, trusted, screen }) {
  const projects = screenProjectsFor((pr.files ?? []).map((f) => f.filename), ctx().policy.config.screenChecks);
  if (!screen || !screenNeeded({ level: screen.level, changes: screen.userFacingChanges ?? [], projects })) return null;
  // 外の人の PR のビルドは手元で動かさない（screenCheck も断る）ので、確かめごと承認する人に渡す
  if (pr.external) return `外の人の PR で、画面での確かめ（${projects.join('・')}）が要ります。自動では動かさないので、承認する人が確かめて GitHub でマージしてください`;
  const record = trustedScreen(number, pr.head, trusted);
  if (!record) return `画面での確かめがこの版（${pr.head.slice(0, 7)}）でまだです。echo のアプリで ${projects.join('・')} を開いたまま npm run review -- screen ${number} を回してください`;
  if (!projects.every((p) => record.projects.includes(p))) return `画面での確かめに ${projects.filter((p) => !record.projects.includes(p)).join('・')} が入っていません`;
  if (!screenPassed(record)) return `画面での確かめで、できなかったものがあります（${screenLine(record)}）: ${record.items.filter((x) => !screenSettled(x)).map((x) => x.change).join(' / ')}`;
  // 同じ版をレビューし直して「変わること」が変わった・増えたら、前の確かめでは足りない
  if (!screenCovers(record, screen.userFacingChanges, screen.offScreenChanges ?? [], screen.testedChanges ?? [])) return `この回の「変わること」がまだ画面で確かめられていません（npm run review -- ${number} --merge を PR のブランチの手元で回すと、その回の変わることで確かめます）`;
  // テストで確かめたもの（#1134）は CI の通過が根拠の半分。必須のチェックが無い設定では、CI を見ずに入れてしまうので止める
  if (screenHasTested(record) && !(ctx().policy.config.requiredChecks ?? []).length) return 'テストで確かめる変わることがあるのに、マージの前に見る CI のチェック（requiredChecks）が設定にありません';
  return null;
}

/** 手元の作業フォルダが PR の版そのもの（HEAD が同じで、コミットしていない変更が無い）か */
function atHead(head) {
  try {
    return sh('git', ['rev-parse', 'HEAD']) === head && !sh('git', ['status', '--porcelain', '--untracked-files=no']);
  } catch {
    return false;
  }
}

/** その版の画面での確かめの記録。信頼する人が付けた <statusName>/screen の一番新しい指紋と合うものだけ */
function trustedScreen(number, head, trusted) {
  const name = `${statusName()}/screen`;
  const latest = anchorsOf(statusLines(head), trusted, name).sort((a, b) => b.at.localeCompare(a.at))[0];
  if (!latest) return null;
  let record = null;
  try { record = JSON.parse(readFile(ctx().root, urlOf(number), screenFile(head)) ?? 'null'); } catch { /* 壊れた記録 */ }
  return record && validScreen(record) && record.head === head && record.url === urlOf(number) && screenDigest(record) === latest.digest ? record : null;
}

/**
 * 画面での確かめを回す（npm run review -- screen <PR>）。作業フォルダは PR の版のままで変更なし、レビューの記録の「変わること」を使う。
 * 結果を共有の場所に置き、PR の版に <statusName>/screen の status を付ける（全部できたら success、ほかは failure）
 */
export function screenCheck(number, trusted, given, givenOffScreen, givenTested) {
  const root = ctx().root;
  const head = sh('gh', ['pr', 'view', String(number), '--json', 'headRefOid', '--jq', '.headRefOid']);
  if (sh('git', ['rev-parse', 'HEAD']) !== head) throw new Error(`作業フォルダの版が #${number} の今の版（${head.slice(0, 7)}）ではありません。PR のブランチで回してください`);
  if (sh('git', ['status', '--porcelain', '--untracked-files=no'])) throw new Error('作業フォルダにコミットしていない変更があります（確かめるのは PR の版そのもの）');
  // 外の人・信頼する人（と設定に書いた App）以外が作った PR は回さない（PR のビルドの処理が、手元の HOME と環境のまま動くので）
  const who = JSON.parse(sh('gh', ['pr', 'view', String(number), '--json', 'isCrossRepository,author']));
  if (who.isCrossRepository || (!trusted.includes(who.author?.login) && !byAgentApp(who.author?.login, ctx().policy.config.agentApps))) throw new Error(`#${number} は外の人の PR なので、画面での確かめは回しません（ビルドの処理が手元で動くため。承認する人が確かめて GitHub でマージしてください）`);
  // 変わることは、--merge の回ならその回の判断のもの。単独で回すときは、この版の最後のレビューの記録のもの
  // 画面に出ない変わること（決める役が分けたもの）は、画面で使わせず、既存の画面のテストで影響が無いかを見る
  // 画面では起こせずテストで確かめるもの（#1134）は、画面に回さず、根拠のテストが PR の差分にあるかを見る
  let level = 1, changes = given, offScreen = givenOffScreen ?? [], tested = givenTested ?? [];
  if (!changes) {
    const previous = previousReview(number, trusted);
    if (!previous?.record || previous.head !== head) throw new Error(`#${number} のこの版のレビューの記録がありません。先に npm run review -- ${number} を回してください`);
    changes = previous.record.userFacingChanges ?? [];
    offScreen = Array.isArray(previous.record.state?.offScreenChanges) ? previous.record.state.offScreenChanges.filter((c) => changes.includes(c)) : [];
    tested = Array.isArray(previous.record.state?.testedChanges) ? previous.record.state.testedChanges.filter((t) => changes.includes(t?.change) && Array.isArray(t.tests)) : [];
    level = previous.record.risk;
  }
  const files = sh('gh', ['pr', 'view', String(number), '--json', 'files', '--jq', '.files[].path']).split('\n').filter(Boolean);
  const projects = screenProjectsFor(files, ctx().policy.config.screenChecks);
  if (!screenNeeded({ level, changes, projects })) {
    console.error(`#${number}: 画面での確かめは要りません（リスク ${level}・変わること ${changes.length} 件・関わる echo のテスト ${projects.length} 件）`);
    return null;
  }
  // 画面で使う確かめの AI は手元の claude / codex の CLI（echo のアプリは要らない）。画面の文を読ませるので、道具を 1 つも渡さずに動かせる Claude を先にする
  const ai = screenEngine(ctx().policy.config.allowedAI);
  if (tested.length) console.error(`#${number}: 画面では起こせない ${tested.length} 件は、根拠のテストが PR の差分にあるかで確かめます（CI の通過はマージの直前に見ます）`);
  const items = checkChanges({
    changes, offScreen, tested, files, projects,
    exists: (f) => fs.existsSync(path.join(root, f)),
    testFiles: ctx().policy.config.testFiles,
    check: (project, rest, restOff) => {
      console.error(`#${number}: ${project} で ${rest.length} 件を確かめます（画面に出るもの ${rest.length - restOff.length} 件は AI（${ai}）が画面で使い、出ないもの ${restOff.length} 件は既存の画面のテストで影響を見ます。ビルドに数分かかります）`);
      return checkProject({ root, project, changes: rest, offScreen: restOff, ai }).map((x) => ({ ...x, note: hidePaths(x.note, root) }));
    },
  });
  // 紙芝居（AI が起こした手と、手ごとのスクショ）も同じ場所に残し、echo の「変更を開く」画面で見られるようにする（#1271）
  const packed = packStories(items, { text: (s) => hidePaths(s, root) });
  const record = screenRecord({ url: urlOf(number), head, projects, items: packed.items });
  const body = `${JSON.stringify(record)}\n`;
  if (leaks(body)) throw new Error('確かめの結果に秘密らしいものが混ざっていたので、共有しません（gitleaks）');
  shareFiles(root, record.url, [...packed.files, { name: screenFile(head), body }], { remote: ctx().repository.remote });
  const ok = screenPassed(record);
  sh('gh', ['api', '-X', 'POST', `repos/{owner}/{repo}/statuses/${head}`, '-f', `state=${ok ? 'success' : 'failure'}`, '-f', `context=${statusName()}/screen`, '-f', `description=${screenLine(record)}・記録 #${screenDigest(record)}`]);
  for (const x of items) console.log(`  ${x.result === 'done' ? '✔' : x.result === 'not-done' ? '✖' : '？'} ${x.change}${x.cannotSetUp ? '（前提を作れず判断できなかった。マージは止めない）' : ''}${x.note ? `\n      ${x.note}` : ''}`);
  console.log(`#${number}: ${screenLine(record)}${ok ? '' : '（できなかったもの・確かめが回らなかったものがあるので、マージしません）'}`);
  if (!ok) process.exitCode = 1;
  return record;
}

/** 承認に回した後の回。AI を呼ばず、増えたものを記録に足して共有し、今の版に status を付ける。コメントで回していた PR は今までどおり */
export function handover({ number, pr, previous, patterns, repliesUntil, dryRun, merge }) {
  if (!previous.record) return github.handover({ number, pr, previous, patterns, repliesUntil, dryRun, merge });
  if (inputLeaks(pr)) throw new Error(`#${number} に秘密らしいものがあるので、マージしません（gitleaks。秘密を消してから回してください）`);
  const aiHead = previous.state.aiHead ?? previous.head;
  const moved = previous.head !== pr.head && aiHead !== pr.head;
  const note = handoverNote({ head: pr.head, previousHead: previous.head, aiHead, unseen: moved ? github.unseenDiff(aiHead, pr.head, patterns) : null, replies: previous.replies });
  console.error(`#${number}: AI のレビューは ${MAX_RISK3_ROUNDS} 回で終わりました。承認する人が見ます（AI は呼びません）`);
  let record = previous.record;
  if (note) {
    const since = new Date().toISOString();
    const state = { ...previous.state, repliesUntil };
    const text = hidePaths(refreshComment(previous.body, { head: pr.head, since, state, note, statusName: statusName() }), pr.tree);
    if (leaks(text)) throw new Error('結果に秘密らしいものが混ざっていたので、出しません（gitleaks）');
    console.log(hidePaths(note, pr.tree));
    if (dryRun) return;
    const { source: _source, ...plain } = previous.record;
    record = { ...plain, head: pr.head, at: since, since, state, report: text };
    share(record);
  }
  if (dryRun) return;
  markReviewed(pr.head, 3, record);
  console.error(`#${number}: ${OWNER_MERGES}`);
  if (merge) process.exitCode = 1;
}

/**
 * 承認する人が、AI にもう一度最初から見せる（コメントで回していたときの「コメントを消して回し直す」にあたる）。
 * 今の版に指紋 0 の status を付けるだけで、共有の記録は消さない。信頼する人のアカウントでだけ
 */
export function reset(number, trusted) {
  const me = sh('gh', ['api', 'user', '--jq', '.login']);
  if (!trusted.includes(me)) throw new Error(`最初から見直させられるのは ${trusted.join('・')} のアカウントだけです（今は ${me}）`);
  const head = sh('gh', ['pr', 'view', String(number), '--json', 'headRefOid', '--jq', '.headRefOid']);
  sh('gh', ['api', '-X', 'POST', `repos/{owner}/{repo}/statuses/${head}`, '-f', 'state=pending', '-f', `context=${statusName()}`, '-f', `description=最初から見直す #${number}・記録 #${RESET}`]);
  console.error(`#${number}: 次の npm run review は前回の判断を引き継がず、最初から見ます`);
}

/**
 * 作り手の返事を共有の場所に置き、PR の今の版に返事の指紋の status（<statusName>/reply）を付ける。
 * 次の回は、信頼する人がこの status を付けた返事だけを読む（GitHub が status を付けた人を保証する）
 */
export function reply(number, { author, body }) {
  const head = sh('gh', ['pr', 'view', String(number), '--json', 'headRefOid', '--jq', '.headRefOid']);
  const entry = { url: urlOf(number), author, body, at: new Date().toISOString() };
  shareReply(ctx().root, entry, { remote: ctx().repository.remote });
  sh('gh', ['api', '-X', 'POST', `repos/{owner}/{repo}/statuses/${head}`, '-f', 'state=success', '-f', `context=${statusName()}/reply`, '-f', `description=作り手の返事・返事 #${replyDigest({ version: 1, ...entry })}`]);
}

export const loadPr = github.loadPr;
export const approved = github.approved;
