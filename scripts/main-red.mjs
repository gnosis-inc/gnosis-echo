// main が壊れたら知らせる（#916）。止める仕組みではなく、人が見る場所に出すだけ（止めるのは #914）。
//
//   node scripts/main-red.mjs report --results <dir> --conclusion <success|failure|...> --sha <sha> --run-url <url>
//       main の CI（push）の最後に動く。落ちたら Issue 1 本（ラベル main-red）に、落ちたテストの名前と入った PR を書く。
//       落ちている間の次の赤は同じ Issue を書き換え、直ったら（同じ範囲・同じ OS で緑になったら）閉じる。
//
// テストの名前は scripts/ci.mjs が書く ci-result.json（OS ごと）から取る。Issue の本文の最後に機械向けの印
// <!-- echo:main-red {...} --> を置き、PR の CI（scripts/ci.mjs）はそれを読んで「今の main でも落ちている」を添える。
// gh を使う（GH_TOKEN と GITHUB_REPOSITORY が要る）。
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUPS, areaOf, groupOf } from './ci.mjs';

export const LABEL = 'main-red';
const MARK = 'echo:main-red';
const ALL_OS = ['ubuntu-latest', 'windows-latest'];

/** Issue の本文から、印に書いた状態を読む（無い・壊れているなら null） */
export function parseState(body) {
  const m = String(body ?? '').match(new RegExp(`<!-- ${MARK} (.*?) -->`, 's'));
  if (!m) return null;
  try {
    const s = JSON.parse(m[1]);
    return { tests: s.tests ?? [], steps: s.steps ?? [], needs: s.needs ?? { areas: ['all'], os: ALL_OS }, first: s.first ?? null, last: s.last ?? null };
  } catch {
    return null;
  }
}

/**
 * 落ちたテストを、今の main でも落ちているものとそうでないものに分ける（名前・ファイル・OS で比べる）。
 * main で Windows だけ落ちるテストが PR の ubuntu でも落ちたなら、ubuntu の失敗は main 由来と言えない。
 * OS が分からない（今の OS も main 側の記録も）ときは断定せず own に入れる
 */
export function splitByMain(failed, state, os) {
  const red = new Set((state?.tests ?? []).filter((t) => t.os).map((t) => `${key(t)}\n${t.os}`));
  const same = (t) => Boolean(os) && red.has(`${key(t)}\n${os}`);
  return { onMain: failed.filter(same), own: failed.filter((t) => !same(t)) };
}

const key = (t) => `${t.file}\n${t.name}`;

/**
 * 予定されたテストのジョブ（plan の matrix の { os, group }）のうち、結果が届かなかったもの。
 * 依存の準備などで落ちて ci-result.json を残せなかったジョブ
 */
export function missingJobs(results, expected) {
  return (expected?.include ?? []).filter((j) => !results.some((r) => r.os === j.os && (!r.group || r.group === j.group)));
}

/** 結果の無いジョブが回すはずだった範囲（plan の範囲のうちそのグループの分。全部なら all、repo はスクリプトも） */
function missingAreas(job, planned) {
  if (planned.includes('all')) return ['all'];
  return [...planned.filter((a) => groupOf(a) === job.group), ...(job.group === 'repo' ? ['scripts'] : [])];
}

/**
 * OS ごとの結果（ci-result.json）から、落ちた中身と、直ったと言うのに要る範囲を出す。
 * expected = plan の matrix、planned = plan の範囲（渡されたら、結果の届かなかったジョブも再確認の範囲に入れる）
 */
export function failureState(results, { expected, planned = ['all'] } = {}) {
  const failed = results.filter((r) => !r.ok);
  const missing = missingJobs(results, expected);
  const tests = uniq(failed.flatMap((r) => (r.tests ?? []).map((t) => ({ ...t, os: r.os }))), (t) => `${key(t)}\n${t.os}`);
  const steps = [
    ...failed.filter((r) => r.failedStep && !(r.tests ?? []).length).map((r) => ({ step: r.failedStep, os: r.os })),
    ...missing.map((j) => ({ step: `テストのジョブ（${j.group}）の結果がありません`, os: j.os })),
  ];
  // 結果が無い（ジョブが動かなかった・plan や actionlint で落ちた）なら、全部で緑になるまで閉じない
  if (!failed.length && !missing.length) return { tests, steps, needs: { areas: ['all'], os: ALL_OS } };
  const areas = new Set(missing.flatMap((j) => missingAreas(j, planned)));
  for (const r of failed) {
    const ts = r.tests ?? [];
    if (!ts.length) for (const a of r.areas ?? ['all']) areas.add(a);
    for (const t of ts) {
      const a = areaOf(t.file);
      if (a !== 'scripts') areas.add(a ?? 'all'); // scripts のテストはどの範囲でも回る
    }
  }
  return { tests, steps, needs: { areas: [...areas], os: uniq([...failed, ...missing].map((r) => r.os), (x) => x) } };
}

/**
 * その結果が範囲 a を回したか。CI はグループ（repo / runner / desktop）ごとに別のマシンで回すので、
 * 範囲に入っていても、そのグループの結果でなければ回していない（scripts と code-review は repo）
 */
function ranArea(r, a) {
  if (r.group && (a === 'scripts' ? 'repo' : groupOf(a)) !== r.group) return false;
  return a === 'scripts' || r.areas.includes('all') || r.areas.includes(a);
}

/** 緑の回が、落ちていた範囲・OS をすべて回したか（回していない範囲が緑でも、直ったとは言わない） */
export function covers(needs, results) {
  return needs.os.every((os) => {
    const oks = results.filter((x) => x.os === os && x.ok);
    if (!oks.length) return false;
    // 全部が要るときは、全部の範囲を回したことをグループごとに確かめる（グループの無い結果は 1 つで全部）
    if (needs.areas.includes('all')) return oks.some((r) => !r.group && r.areas.includes('all')) || GROUPS.every((g) => oks.some((r) => r.group === g && r.areas.includes('all')));
    return needs.areas.every((a) => oks.some((r) => ranArea(r, a)));
  });
}

/** 前の赤の状態に今回の赤を重ねる。今回回していない範囲で落ちていたテストは残す */
export function mergeState(prev, now, results) {
  if (!prev) return now;
  // 実際にテストまで進んだ結果だけが回したと言える。ワークスペースのテストは tested（ci.mjs が書く。ビルド・型・
  // 冒頭のスクリプトのテストで止まった回は false）、スクリプトのテストは冒頭で回るので、落ちたテストを書いた回も回した。
  // 古い形の結果（tested が無い）は緑のときだけ。知らない場所のテスト（範囲が null）は、全部を回したグループの無い結果だけ
  // （packages/code-review も範囲は scripts だが、ワークスペースのテストとして後で回るので tested で見る）
  const early = (file) => /^scripts\//.test(file);
  const tested = (r, file) => r.ok || r.tested === true || (early(file) && (r.tests ?? []).length > 0);
  const ran = (t) => {
    const area = areaOf(t.file);
    return results.some((r) => r.os === t.os && tested(r, t.file) && (area ? ranArea(r, area) : !r.group && r.areas.includes('all')));
  };
  const tests = uniq([...now.tests, ...prev.tests.filter((t) => !ran(t))], (t) => `${key(t)}\n${t.os}`);
  const needs = {
    areas: uniq([...prev.needs.areas, ...now.needs.areas], (x) => x),
    os: uniq([...prev.needs.os, ...now.needs.os], (x) => x),
  };
  return { ...now, tests, needs };
}

function uniq(xs, by) {
  const seen = new Set();
  return xs.filter((x) => (seen.has(by(x)) ? false : (seen.add(by(x)), true)));
}

/** 印。JSON の中の > は文字列の中にしか出ないので、エスケープすれば --> で切れない */
function mark(state) {
  return `<!-- ${MARK} ${JSON.stringify(state).replace(/>/g, '\\u003e')} -->`;
}

function commitLine(c) {
  const prs = c.prs.length ? `（${c.prs.map((n) => `#${n}`).join(' ')}）` : '（PR なし）';
  return `${c.sha.slice(0, 7)}${prs} — [CI の実行](${c.runUrl})`;
}

export function renderBody(state) {
  const tests = state.tests.length
    ? state.tests.map((t) => `- \`${t.name.replace(/`/g, "'")}\` — \`${t.file}\`（${t.os}）`).join('\n')
    : '- （テストの名前は取れませんでした。CI の実行のログを見てください）';
  const steps = state.steps.length ? `\n\n### テスト以外で落ちた段\n\n${state.steps.map((s) => `- \`${s.step}\`（${s.os}）`).join('\n')}` : '';
  return [
    'main の CI（push）が落ちています。PR の CI は、ここに書いたテストに「今の main でも落ちている」と添えます。',
    '同じ範囲・同じ OS で main の CI が緑になったら自動で閉じます（scripts/main-red.mjs、#916）。',
    '',
    `- 最初に落ちた: ${commitLine(state.first)}`,
    `- 最後に落ちた: ${commitLine(state.last)}`,
    '',
    '### 落ちているテスト',
    '',
    tests + steps,
    '',
    mark(state),
    '',
  ].join('\n');
}

/** ci-result.json をすべて読む（download-artifact は成果物ごとにフォルダを作る） */
export function readResults(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && e.name === 'ci-result.json') out.push(JSON.parse(readFileSync(path.join(e.parentPath ?? e.path, e.name), 'utf8')));
  }
  return out;
}

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8' }).trim();
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function report() {
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = arg('--sha');
  const conclusion = arg('--conclusion');
  const runUrl = arg('--run-url');
  const results = readResults(arg('--results'));
  // 後から入った push の回が先に終わっていても、赤は捨てない（捨てると、文書だけの次の push が緑になって失敗が消える）。
  // 後の回が回していない範囲の失敗は mergeState / covers が引き継ぐ。ただし古い回の緑では閉じない（新しい回が決める）
  const head = gh('api', `repos/${repo}/commits/main`, '--jq', '.sha');
  const stale = head !== sha;
  const open = JSON.parse(gh('issue', 'list', '-R', repo, '--label', LABEL, '--state', 'open', '--json', 'number,body', '--limit', '1'))[0];
  const prev = open ? parseState(open.body) : null;
  // どの PR のマージかは添えるだけ。引けなくても（権限・API の不調）Issue の開け閉めは止めない
  let prs = [];
  try {
    prs = JSON.parse(gh('api', `repos/${repo}/commits/${sha}/pulls`, '--jq', '[.[].number]'));
  } catch (e) {
    console.log(`::warning::${sha.slice(0, 7)} の PR を引けませんでした: ${String(e?.stderr ?? e?.message ?? e).trim()}`);
  }
  const commit = { sha, prs, runUrl };

  if (conclusion === 'success') {
    if (stale) return console.log(`main の先頭が ${head.slice(0, 7)} に進んでいるので、${sha.slice(0, 7)} の緑では閉じません`);
    if (!open) return console.log('main は緑です');
    if (prev && !covers(prev.needs, results)) return console.log(`緑ですが、落ちていた範囲（${prev.needs.areas.join(',')} / ${prev.needs.os.join(',')}）を回していないので #${open.number} は閉じません`);
    gh('issue', 'close', String(open.number), '-R', repo, '--comment', `直りました: ${commitLine(commit)}`);
    return console.log(`#${open.number} を閉じました`);
  }
  if (conclusion === 'cancelled' || conclusion === 'skipped') return console.log(`${conclusion} なので何もしません`);

  // plan が落ちた回は空で渡る（そのときは結果の無い失敗として全部を要る）
  const expected = arg('--expected') ? JSON.parse(arg('--expected')) : undefined;
  const planned = (arg('--areas') || 'all').split(',').filter(Boolean);
  const now = failureState(results, { expected, planned });
  // 古い回の赤が、より新しい回の「最後に落ちた」を戻さない
  const state = { ...mergeState(prev, now, results), first: prev?.first ?? commit, last: stale && prev?.last ? prev.last : commit };
  const body = renderBody(state);
  if (!open) {
    gh('label', 'create', LABEL, '-R', repo, '--color', 'B60205', '--description', 'main の CI が落ちている（scripts/main-red.mjs が開け閉めする）', '--force');
    const title = `main の CI が落ちています（${state.tests[0]?.name ?? state.steps[0]?.step ?? '理由はログ'}${state.tests.length > 1 ? ` ほか ${state.tests.length - 1} 件` : ''}）`;
    const url = gh('issue', 'create', '-R', repo, '--label', LABEL, '--title', title, '--body', body);
    return console.log(`Issue を開きました: ${url}`);
  }
  gh('issue', 'edit', String(open.number), '-R', repo, '--body', body);
  const before = new Set((prev?.tests ?? []).map(key));
  const added = state.tests.filter((t) => !before.has(key(t)));
  if (added.length) gh('issue', 'comment', String(open.number), '-R', repo, '--body', `新しく落ちた: ${added.map((t) => `\`${t.name}\``).join('、')} — ${commitLine(commit)}`);
  console.log(`#${open.number} を書き換えました`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'report') report();
  else {
    console.error('使い方: node scripts/main-red.mjs report --results <dir> --conclusion <c> --sha <sha> --run-url <url>');
    process.exit(2);
  }
}
