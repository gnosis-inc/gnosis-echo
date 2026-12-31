// PR が叶えたいユースケースを壊しうるか（リスク）を LLM が決め、ユースケースごとの担当（docs/review/reviewers/）が見る（docs/review/README.md）。
//
//   npm run review -- <PR 番号> [--risk] [--dry-run] [--merge] [--only a,b] [--with claude|codex]
//   npm run review -- --local [--risk] [--only a,b] [--with claude|codex]   まだ PR にしていない手元の変更（origin/main との差分）
//
// 流れ:
//   1. リスクを付ける役（LLM）が、ユースケースの一覧から「どれを・なぜ壊しうるか」を見て 0・1・2・3 を付ける
//   2. 0 ならそのままマージ。1・2・3 なら担当が見て、指摘と「リスクを上げる・下げる・そのまま」の提案を出す
//   3. 決める役（LLM）が、最初の判断と担当の提案を突き合わせて最終のリスクと「マージ前に必ず直すもの」を決める
//   4. 最終が 0・1・2 で必ず直すものが無ければマージ。3 はマージせず、承認する人が GitHub でマージする
//   5. リスク 3 で必須修正が無い回は 2 回まで。必須修正を残した完了回は 3 回で以降は確かめだけ。その後は AI を呼ばず、増えた差分と返事をコメントに足すだけ
// 外の人の PR は、承認する人が今の版に GitHub で Approve を付けてから見る。その後は同じ流れ。CI・レビューの仕組みに触る PR などは機械的に 3（externalHold）。
//
// 作った AI と逆の AI に先に頼む（Claude が作ったものは Codex、Codex が作ったものは Claude、人や不明なものは両方）。
// 逆の AI は努力義務。未導入・認証切れ・利用上限・時間切れで答えなければ、使ってよい残りの AI（作った AI を含む）に同じ段を頼む（#1396）。
// どの AI も答えなかった段は「レビュー未完了」でマージしない（答えないことだけでリスクを上げない）。
// 手元の `claude` / `codex` の CLI を、読むだけの権限で動かす（書き込み・コマンドの実行はさせない）。
// PR は一時的な worktree に取り出し、担当はそこでリポジトリ全体を読める。
// 結果は PR のコメント（<!-- echo:review --> の 1 件を書き換える）と、ラベル risk/0・risk/1・risk/2・risk/3 に書く。
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as github from './github.mjs';
import { CALLS, ENGINES, usageSummary } from './ai.mjs';
import { ROOT, loadLocal, trustedLogins } from './runtime.mjs';
import { loadReviewers } from './knowledge.mjs';
import { MAX_DIFF, DIFF_FILE } from './constants.mjs';
import { reviewContext } from './src/context.mjs';
import { changeUrlOf, recordOf, saveResult } from './src/results.mjs';
import { shareResult } from './src/shared.mjs';
import * as githubStatus from './src/forge/github-status.mjs';
import { runSizeCommand } from './src/size-command.mjs';
import { carriedFrom, carriedSection } from './src/previous-round.mjs';
import { assessPrompt, promptFor, decidePrompt } from './prompts.mjs';
import { hidePaths, hideDeep, inputLeaks, leaks } from './safety.mjs';
import { aiOrder, candidates, planAI, failureKind, noOpinion, FAILURE_KINDS, STAGES, authorOf, sensitivePatterns, factsOf, handedOver, gatedLevel, externalHold, finalLevel, pickReviewers, unchangedSince, floorLevel, countRisk3, seenFor, report, mergeable, assessSchema, strict, REVIEW_SCHEMA, DECIDE_SCHEMA } from './core.mjs';
import { matchesSchema, visibleLevel, changesOf, offScreenOf, testedOf, countFixRounds } from './policy-parity.mjs';

export function reviewSchema(reviewers) {
  return strict(Object.fromEntries(reviewers.map((r) => [r.id, REVIEW_SCHEMA])));
}

/** 1 つの AI に担当全員を 1 回で頼む。全員分がそろわなければ見られなかった行（kind は答えなかった理由の分類） */
async function reviewOne(reviewers, engine, pr, assessment, providers, carried) {
  const schema = reviewSchema(reviewers);
  try {
    const output = await providers[engine](promptFor(reviewers, pr, assessment, carried), pr.tree, schema);
    // 省略した担当を「指摘なし」と扱わない。全員分が揃って初めて判断に使う。
    if (!matchesSchema(output, schema)) throw Object.assign(new Error('担当の答えが揃っていません'), { invalid: true });
    console.error(`  ✔ ${reviewers.length} 人（${engine}、1 回）`);
    return reviewers.map((r) => ({ reviewer: r.id, engine, output: noOpinion(output[r.id]) }));
  } catch (e) {
    const error = hidePaths(e.message, pr.tree);
    const kind = failureKind(e);
    console.error(`  ✖ 全担当（${engine}）: 答えなかった（${FAILURE_KINDS[kind]}）`);
    return reviewers.map((r) => ({ reviewer: r.id, engine, error, kind }));
  }
}

/** 頼んだ AI ごとに担当全員を見させる（並行）。試し（--with）など、切り替えない呼び方 */
export async function reviewAll(reviewers, engines, pr, assessment, providers = ENGINES, carried = null) {
  return (await Promise.all(engines.map((engine) => reviewOne(reviewers, engine, pr, assessment, providers, carried)))).flat();
}

/**
 * 担当の段（#1396）。先に頼む AI（作った AI の逆。分からなければ全部）に並行で頼み、どれか 1 つが全員分を見終えれば完了
 * （見終えなかった AI の行は残さず、切り替えの記録にだけ残す）。見終えた AI が無ければ、残りの AI に 1 つずつ頼む。
 * どれも見られなければ見られなかった行を返す（レビューは終わっていない扱い）。危険という答えを理由に別の AI にやり直させない
 */
export async function reviewInOrder(reviewers, plan, failed, attempts, pr, assessment, providers = ENGINES, carried = null) {
  const order = candidates(plan, failed, attempts);
  const first = order.filter((e) => plan.preferred.includes(e) && !failed.has(e));
  const batches = [first.length ? first : order.slice(0, 1)];
  for (const e of order) if (!batches[0].includes(e)) batches.push([e]);
  let rows = [];
  for (const batch of batches) {
    // 前の組の失敗で、作った AI に回してよいかが変わる（答えの形が違う失敗の後は作った AI に回さない）
    if (!batch.every((e) => candidates(plan, failed, attempts).includes(e))) continue;
    rows = await reviewAll(reviewers, batch, pr, assessment, providers, carried);
    for (const engine of batch) {
      const miss = rows.find((r) => r.engine === engine && r.error);
      if (miss) failed.add(engine);
      attempts.push({ stage: 'review', ai: engine, ok: !miss, ...(miss ? { kind: miss.kind } : {}) });
    }
    const done = rows.filter((r) => !r.error);
    if (done.length) return done;
  }
  return rows;
}

/** 頼む順に 1 つずつ頼み、最初に答えた AI と答え。どれも答えなければ null */
async function askInOrder(stage, plan, failed, attempts, call) {
  for (const engine of aiOrder(plan, failed)) {
    if (!candidates(plan, failed, attempts).includes(engine)) continue;
    try {
      const output = await call(engine);
      attempts.push({ stage, ai: engine, ok: true });
      return { engine, output };
    } catch (e) {
      const kind = failureKind(e);
      failed.add(engine);
      attempts.push({ stage, ai: engine, ok: false, kind });
      console.error(`  ✖ ${STAGES[stage]}（${engine}）: 答えなかった（${FAILURE_KINDS[kind]}）。次の AI に頼みます`);
    }
  }
  return null;
}

/** @param {{forge?: import('./ports.mjs').Forge, engines?: Record<string, import('./ports.mjs').Engine>, argv?: string[]}} [adapters] */
/**
 * 1 回のレビュー。結果の要約（受け手が中継所へ返すもの）を返す: { level, mustFix, merged, called, skipped, calls }。
 * beforeWrite は forge へ書く直前に呼ぶ（受け手が貸し出しを延ばし、取り消されていれば投げて書かせない）。
 * expectHead は札の版（MR が進んでいれば AI を呼ばずに止める）、useAI は札の要る AI（これだけを呼ぶ）
 */
export async function main({ forge = github, engines: engineAdapters = ENGINES, argv = process.argv.slice(2), beforeWrite = async () => {}, expectHead, useAI } = {}) {
  const callsStart = CALLS.length;
  const outcome = (o) => ({ merged: false, mustFix: [], called: [], skipped: [], ...o, calls: CALLS.slice(callsStart) });
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const context = reviewContext();
  const config = context?.policy.config;
  // status だけの設定（forgeOutput: status）の GitHub は、コメントとラベルを書かず、判断の記録を共有の場所に置く
  if (forge === github && config?.forgeOutput === 'status') forge = githubStatus;
  // 開発中の相談（ask）・相談の記録（log）・指摘への返事（reply）は consult.mjs
  if (['ask', 'log', 'reply'].includes(argv[0])) return (await import('./consult.mjs')).main(argv);
  const local = argv.includes('--local');
  const number = Number(argv.find((a) => /^\d+$/.test(a)));
  if (!local && !number) {
    console.error('使い方: npm run review -- <PR 番号> [--risk] [--dry-run] [--merge] [--only a,b] [--with claude|codex] | --local [--risk]');
    process.exit(2);
  }
  const KNOWN = new Set(['--local', '--risk', '--dry-run', '--merge', '--external', '--only', '--with']);
  const unknownOpt = argv.filter((a, i, all) => a.startsWith('--') && !KNOWN.has(a) && !['--only', '--with'].includes(all[i - 1]));
  if (unknownOpt.length) {
    console.error(`知らないオプション: ${unknownOpt.join(' ')}（${[...KNOWN].join(' ')}）`);
    process.exit(2);
  }
  for (const name of ['--only', '--with']) {
    if (argv.includes(name) && !arg(name)?.trim().replace(/^--.*/, '')) {
      console.error(`${name} には値が要ります（例: ${name === '--only' ? '--only security,ux' : '--with codex'}）`);
      process.exit(2);
    }
  }
  // リスクを付ける役・決める役は、絞っても全部のユースケースを見る
  const allReviewers = loadReviewers();
  const reviewers = loadReviewers(arg('--only')?.split(','));
  const owners = context ? (config.trustedSource === 'trusted.txt' ? '' : context.policy.read(config.trustedSource)) : readFileSync(path.join(ROOT, '.github/CODEOWNERS'), 'utf8');
  const patterns = sensitivePatterns(owners);
  const pr = local ? loadLocal() : await forge.loadPr(number);
  try {
    // 受け手が回す札は、札の版のときだけ見る（MR が先に進んでいれば、新しい版の札が別に出ている）
    if (expectHead && pr.head !== expectHead) throw new Error(`#${number} は札の版 ${expectHead.slice(0, 7)} から ${pr.head.slice(0, 7)} に進みました`);
    // 外の人の PR は、承認する人が今の版に Approve を付けてから見る（AI を誘導する文が入っているかもしれないので、人がまず目を通す）。
    // 承認がどの版に付いたかを確かめられない forge（GitLab）は、--external で人が見たことを示し、必ず 3 にする
    const approved = Boolean(pr.external && forge.approved && (await forge.approved(number, pr.head, trustedLogins())));
    if (pr.external && forge.approved && !approved) {
      throw new Error(`#${number} は外の人の PR です。承認する人が差分を見て、今の版（${pr.head.slice(0, 7)}）に GitHub で Approve を付けてから回してください（コミットが足されると、前の Approve は数えません）`);
    }
    if (pr.external && !forge.approved && !argv.includes('--external')) {
      throw new Error(`#${number} は外の人の PR です。人が目を通してから --external を付けて回してください`);
    }
    const hold = externalHold({ external: pr.external, approved, files: pr.files, diff: pr.diff });
    // 担当を絞った・AI を選んだ実行は試し。正式な判定（コメント・ラベル）もマージもしない
    const trial = Boolean(arg('--only') || arg('--with'));
    const riskOnly = argv.includes('--risk');
    const trusted = trustedLogins();
    // 返事をここまで読んだ、という時刻（レビューの最中に届いた返事は次の回で読む）
    const repliesUntil = new Date().toISOString();
    const previous = local || riskOnly ? null : await forge.previousReview(number, trusted);
    // リスク 3 で AI が上限まで見た PR は、承認に回す（AI を呼ばない）。試しの実行は書き込まないので止めない
    if (!trial && (!pr.external || approved) && handedOver(previous?.state)) {
      if (!argv.includes('--dry-run')) await beforeWrite();
      await forge.handover({ number, pr, previous, patterns, repliesUntil, dryRun: argv.includes('--dry-run'), merge: argv.includes('--merge') });
      return outcome({ level: 3, mustFix: previous.state.mustFix ?? [] });
    }
    const author = authorOf(pr);
    // 作った AI の逆を先に、答えなければ使ってよい残りの AI（作った AI を含む）に同じ段を頼む（#1396）。
    // 外の人の PR は Claude だけ。useAI（受け手の札の AI）と --with（試し）は、その中だけで切り替える
    const chosen = useAI ? [...useAI] : arg('--with') ? arg('--with').split(',') : null;
    const plan = { author, ...planAI({ author, chosen, external: pr.external, allowed: config?.allowedAI ?? null, available: Object.keys(engineAdapters) }) };
    const failed = new Set();
    const attempts = [];
    // PR がこの名前でシンボリックリンクを置いていても、リンク先を書き換えない（リンクそのものを消してから、新しく作る）
    rmSync(path.join(pr.tree, DIFF_FILE), { force: true });
    writeFileSync(path.join(pr.tree, DIFF_FILE), pr.diff, { flag: 'wx' });
    const where = local ? '手元の変更' : `#${number}`;
    // AI に送る前に、送る中身（差分・本文。まだ git add していないファイルも含む）に秘密が無いか調べる。あれば送らない
    if (inputLeaks(pr)) throw new Error(`${where}に秘密らしいものがあるので、AI には送りません（gitleaks。秘密を消してから回してください）`);
    if (context && config.sizeCommand.length) {
      pr.size = runSizeCommand({ root: context.root, policy: context.policy, base: pr.base, head: pr.head });
      if (leaks(pr.size)) throw new Error('変更量の表に秘密らしいものがあるので、AI には送りません');
    }
    // 前の回（最後に見終えた回）の結論・理由と、PR 自体の差分が変わったファイルを各段へ渡す
    const carried = local || riskOnly ? null : carriedFrom({ previous, head: pr.head });
    const carriedText = carriedSection(carried);

    // 1. リスクを付ける
    console.error(`${where}: リスクを付けています（${aiOrder(plan, failed).join('→')} の順に頼みます）`);
    const assessed = await askInOrder('assess', plan, failed, attempts, (e) => engineAdapters[e](assessPrompt(pr, factsOf({ files: pr.files, patterns }), allReviewers, carriedText), pr.tree, assessSchema(allReviewers.map((r) => r.id))));
    if (!assessed) {
      // どの AI も答えなかった。評価を書かずに止める（中身は秘密を調べる前なので、分類だけを出す）
      const tried = attempts.map((a) => `${a.ai}（${FAILURE_KINDS[a.kind]}）`).join('、');
      throw new Error(`リスクを付けられませんでした。答えられる AI がありません（${tried}）。評価は書いていません。AI が使えるようになってから、もう一度回してください`);
    }
    let assessment = visibleLevel(gatedLevel(assessed.output));
    console.error(`  最初の判断: リスク ${assessment.level}（${assessed.engine}）`);
    if (riskOnly) {
      const text = hidePaths(`リスク ${finalLevel({ decided: assessment, hold })}: ${assessment.why}${hold ? `（${hold} 3）` : ''}`, pr.tree);
      if (leaks(text)) throw new Error('結果に秘密らしいものが混ざっていたので、出しません（gitleaks）');
      console.log(text);
      return;
    }

    // 2. 0 でなければ担当が見る。3. 決める役が最終のリスクを決める（前回の判断と作り手の返事も読む）
    let results = [];
    let decided = { ...assessment, answers: [], mustFix: [] };
    let errors = 0;
    let skipped = [];
    let picked = [];
    // AI のレビューはリスクを決めるだけ。動作の正しさは CI・echo のテストが受け持つので、「直すまで止める」往復はしない
    const outstanding = [];
    const recheck = false;
    if (previous?.replies?.length && leaks(previous.replies.join('\n'))) throw new Error('作り手の返事に秘密らしいものがあるので、AI には送りません（gitleaks）');
    // 前回の必ず直すものが残っている間は、0 でも担当と決める役を呼ぶ（0 の道ですり抜けさせない）
    if (assessment.level > 0 || pr.external || outstanding.length) {
      // 前回の必ず直すものが残っていれば、前回見た担当も呼ぶ（前の形式の記録で担当が分からなければ全員）
      const carry = outstanding.length ? (previous?.state?.reviewers ?? null) : [];
      const sensitive = factsOf({ files: pr.files, patterns }).sensitive.length > 0;
      const pick = pickReviewers(reviewers, assessment, { external: pr.external, only: Boolean(arg('--only')), truncated: pr.diff.length > (config?.maxDiff ?? MAX_DIFF), sensitive, carry, ...(config ? { always: config.alwaysReviewers } : {}) });
      picked = pick.picked.map((r) => r.id);
      skipped = pick.skipped;
      console.error(`${where}: 作った AI ${author} → ${plan.preferred.join('・')} を先に、${pick.picked.length} 人に頼みます${skipped.length ? `（触れないので呼ばない: ${skipped.join('・')}）` : ''}`);
      results = await reviewInOrder(pick.picked, plan, failed, attempts, pr, assessment, engineAdapters, carriedText);
      errors = results.filter((r) => r.error).length;
      if (errors) {
        // 担当を頼める AI が無かった。決める役は呼ばず、未完了としてマージしない（答えないことはリスクとして数えない）
        decided = { ...assessment, why: `${assessment.why}（担当を頼める AI がありませんでした。最終の判断はまだで、リスクは最初の判断のままです。レビューが終わっていないのでマージしません）`, answers: [], previous: [], mustFix: [] };
      } else {
        console.error(`${where}: 最終のリスクを決めています`);
        const judged = await askInOrder('decide', plan, failed, attempts, (e) => engineAdapters[e](decidePrompt(pr, assessment, results, allReviewers, previous, skipped, recheck, carriedText), pr.tree, DECIDE_SCHEMA));
        if (judged) decided = judged.output;
        else {
          errors++;
          // AI が使えないことは PR の危うさではないので、3 に上げない。終わっていないのでマージもしない
          decided = { ...assessment, why: `${assessment.why}（決める役を頼める AI がありませんでした。最終の判断はまだで、リスクは最初の判断のままです。レビューが終わっていないのでマージしません）`, answers: [], previous: [], mustFix: [] };
        }
      }
      decided = visibleLevel(gatedLevel(decided, results));
      // 決める役の挙げた指摘は、マージを止めない。サービスに危険な変更（critical）は承認する人へ（3）、ほかは参考として残す
      const found = (decided.mustFix ?? []).map((m) => (typeof m === 'string' ? { item: m, critical: true } : m));
      decided = { ...decided, mustFix: [], toOwner: found.filter((m) => m.critical).map((m) => m.item), followUps: found.filter((m) => !m.critical).map((m) => m.item), declined: [] };
    } else {
      // 0 は担当を呼ばない（最初の判断がそのまま最終）
      decided = assessment;
      decided.mustFix = [];
      decided.answers = [];
      decided.declined = [];
    }
    // 作り手の「直さない」を受け入れた件は、承認する人がマージするまで持ち越して 3 にする（次の回が 0・1 でも消さない）
    const pendingOwner = [...new Set([...(previous?.state?.pendingOwner ?? []), ...(decided.declined ?? []), ...(decided.toOwner ?? [])])];
    const unchanged = unchangedSince(previous, pr.head);
    const level = pendingOwner.length ? 3 : floorLevel({ level: finalLevel({ decided, hold }), previous, unchanged });
    if (level !== finalLevel({ decided, hold }) && !pendingOwner.length) {
      decided.why = `${decided.why}（前回 AI が見た版から何も変わっていないので、前回のリスク ${level} より下げません）`;
    }
    // 承認待ち（直さないとした件・確かめだけの回の重大な指摘）で 3 に上げたときは、コメントの最終の判断と理由にも出す
    if (pendingOwner.length && decided.level !== 3) {
      const moved = (decided.toOwner ?? []).length;
      decided.why = `${decided.why}（${moved ? `確かめだけの回で見つかった重大な指摘 ${moved} 件を含む、` : ''}承認待ちの件が ${pendingOwner.length} 件あるので、承認する人が確かめる 3）`;
      decided.level = 3;
    }

    const rounds = countRisk3({ state: previous?.state, level, errors, external: pr.external && !approved, unchanged, mustFix: decided.mustFix });
    const fixRounds = countFixRounds({ state: previous?.state, mustFix: decided.mustFix, errors, unchanged });
    const since = new Date().toISOString();
    // 引き継ぐ状態も、埋める前に手元のパスを伏せる（コメントからは見えなくても、復元できるので）
    // 決める役が失敗した回は返事を読めていないので、読み終えた位置を進めない
    const state = hideDeep({ level, why: decided.why, mustFix: decided.mustFix ?? [], pendingOwner, reviewers: picked, risk3Rounds: rounds, fixRounds, userFacingChanges: changesOf(decided), offScreenChanges: offScreenOf(decided), testedChanges: testedOf(decided), aiHead: pr.head, seen: seenFor({ previous, head: pr.head, level, errors }), repliesUntil: errors ? (previous?.state?.repliesUntil ?? previous?.updatedAt ?? repliesUntil) : repliesUntil }, pr.tree);
    // 実際に答えた AI（段ごとの記録から）。作った AI と同じ AI が見たかも残す
    const answered = [...new Set(attempts.filter((a) => a.ok).map((a) => a.ai))];
    const ai = { author, answered, sameAsAuthor: answered.includes(author), attempts };
    const text = hidePaths(report({ level, hold, assessment, decided, results, author, engines: answered, attempts, carried, head: pr.head, since, state, skipped, errors, recheck, platform: context?.repository.provider === 'gitlab' ? 'GitLab' : 'GitHub', statusName: config?.statusName }), pr.tree);
    // 画面やログにも出す前に、秘密が混ざっていないか調べる
    if (leaks(text)) throw new Error('結果に秘密らしいものが混ざっていたので、出しません（gitleaks）');
    console.log(text);
    if (errors) process.exitCode = 1;
    // 変更ごとの結果を手元に残す（echo の「変更を開く」画面が読む）。試し（--only・--with）と手元の変更（--local）は残さない
    const changeUrl = local || trial ? null : changeUrlOf(context?.repository && { ...context.repository, number });
    // 残す記録。次の回へ引き継ぐ判断（state）とコメントの本文（text）も入れる（status だけの設定では、これが前回の判断になる）
    // 一度だけ作る（status に入れた指紋と、後で残す記録を同じにする。マージの後は指紋に入らない merged だけを書き換える）
    const baseRecord = changeUrl ? hideDeep(recordOf({ url: changeUrl, head: pr.head, level, external: pr.external, decided, assessment, results, ai, called: picked, skipped, errors, merged: false, calls: CALLS.slice(callsStart), pendingOwner, state, report: text, since }), pr.tree) : null;
    const recordFor = (merged) => ({ ...baseRecord, merged: Boolean(merged) });
    const remember = (merged, share = true) => {
      if (!changeUrl) return;
      try {
        const record = recordFor(merged);
        if (leaks(JSON.stringify(record))) throw new Error('秘密らしいものが混ざっていた（gitleaks）');
        saveResult(context.root, record, context.resultsDir ? { dir: context.resultsDir } : {});
        // 共有する設定（shareResults）なら、別の PC・チームの echo も読めるように refs/echo/reviews へ push する。書き込む回だけ（--dry-run は手元だけ）
        if (config?.shareResults && share) {
          try {
            shareResult(context.root, record, { remote: context.repository.remote });
          } catch (e) {
            console.error(`  結果を共有できませんでした（手元には残しました）: ${hidePaths(String(e.stderr || e.message), pr.tree)}`);
          }
        }
      } catch (e) {
        // 残せなくてもレビューそのものは止めない（コメントは forge に書いている）
        console.error(`  結果を手元に残せませんでした: ${hidePaths(e.message, pr.tree)}`);
      }
    };
    if (local || trial || argv.includes('--dry-run')) {
      if (trial && !local) console.error('--only・--with は試しなので、PR には書かずマージもしません');
      remember(false, false);
      return outcome({ level, mustFix: decided.mustFix ?? [], called: picked, skipped });
    }
    await beforeWrite();
    const record = baseRecord;
    if (record && leaks(JSON.stringify(record))) throw new Error('結果に秘密らしいものが混ざっていたので、出しません（gitleaks）');
    await forge.writeBack(number, text, level, previous, pr.head, true, { record });
    let merged = false;
    if (argv.includes('--merge')) {
      await beforeWrite();
      try {
        merged = (await forge.mergeIfAllowed({ number, pr, trusted, repliesUntil, can: mergeable({ level, mustFix: decided.mustFix, errors, userFacingChanges: changesOf(decided) }), screen: { level, userFacingChanges: changesOf(decided), offScreenChanges: offScreenOf(decided), testedChanges: testedOf(decided) } })) === true;
      } catch (e) {
        // コメントは書き終えているので、マージしなかったことだけを知らせる（受け手は「回せなかった」と数えない）
        console.error(`${where} はマージしません: ${hidePaths(e.message, pr.tree)}`);
        process.exitCode = 1;
      }
    }
    remember(merged);
    return outcome({ level, mustFix: decided.mustFix ?? [], merged, called: picked, skipped });
  } finally {
    // 呼び出しごとの使用量（ターン・トークン・費用・所要時間だけ。プロンプトや答えは出さない）
    for (const line of usageSummary(CALLS)) console.error(`  使用量 ${line}`);
    rmSync(path.join(pr.tree, DIFF_FILE), { force: true });
    await pr.cleanup();
  }
}
