// 画面での確かめ（#824 の移行 段 3）。コードを読んだ結果の「この PR で変わること」を 1 つずつタスクの節のテストにし、
// echo のテスト（echo-test/…）で AI が実際に画面を使って確かめる。AI は echo のアプリの AI（タスクの節は動いているアプリに次の手を聞く）。
// 結果は共有の場所（refs/echo/reviews の <変更の鍵>/<版>.screen.json）に置き、PR の版に <statusName>/screen の status で指紋を付ける。
// マージは、リスク 1 以上で画面に関わる変更なら、その版の確かめが全部「できた」でないと止める（github-status.mjs の mergeIfAllowed）。
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { FRAME_TEXT, MAX_IMPRESSION, MAX_STUCK, MAX_URL, MAX_FRAMES, MAX_SHOTS_TOTAL, MAX_SHOT_BYTES, MAX_TESTS, MAX_TEXT, RESULTS, SCREEN_VERSION, shotName, shotPath } from './screen-record.mjs';

export { MAX_FRAMES, MAX_SHOTS_TOTAL, MAX_SHOT_BYTES, SCREEN_VERSION, screenFile, shotName, shotPath, validScreen } from './screen-record.mjs';

/** 変わったファイルが当たる echo のテストのプロジェクト（config の screenChecks: [{ paths, project }]） */
export function screenProjectsFor(files, rules = []) {
  return [...new Set(rules.filter((r) => files.some((f) => r.paths.some((p) => f.startsWith(p)))).map((r) => r.project))];
}

/** 確かめが要るか。リスク 0・変わることが無い・画面に関わらない変更は要らない */
export function screenNeeded({ level, changes, projects }) {
  return level >= 1 && changes.length > 0 && projects.length > 0;
}

/** 変わること 1 つを、タスクの節 1 つのテストにする（id は prefix-<番号>） */
export function taskTests(changes, prefix) {
  return changes.map((change, i) => ({
    id: `${prefix}-${i + 1}`,
    title: `変更の確かめ ${i + 1}`,
    purpose: change.slice(0, 500),
    features: ['変更の確かめ'],
    nodes: [{
      id: 't1',
      task: {
        goal: `このアプリで、次の変更のとおりに動くかを実際に使って確かめる: ${change}`,
        persona: 'このアプリを毎日使っている開発者。変更の中身は、この一文でしか知らない',
        // 人が「検証できた」と言えるように、変更の一文のとおりになっているのを画面で見たことを できた の条件にする（#1271）。
        // 画面に写らない性質（音・繰り返し・時刻の補正など）は問わない（#1208）。終えたときの画面を審判が見るので、それが見える画面で終える
        done: `「${change}」の一文のとおりになっているのを画面で見た（その動きを起こし、結果が見える画面で終えた）。起こせない・見えない・違っていたら できなかった。確かめるのに要る前提（前の版・別の端末・日をまたぐ等）をこの画面の操作で作れないなら、cannot_set_up でその前提を書いて終える（判断できなかった）。画面に写らない性質は問わない`,
        confirms: '変更の確かめ',
      },
    }],
  }));
}

/**
 * CLI の run --json の結果から、テストごとの結果を取り出す。タスクの節が回らなかったテストは「判断できなかった」。
 * readShot(case, 相対パス) を渡すと、AI が起こした手を紙芝居のコマ（frames。画は shot に Buffer で）として付ける（#1271）
 */
export function itemsOf(changes, ids, summary, readShot = null) {
  return ids.map((id, i) => {
    const c = (summary?.cases ?? []).find((x) => x.testId === id || x.caseId === id);
    const task = (c?.units ?? []).find((u) => u.task)?.task;
    const result = RESULTS.includes(task?.result) ? task.result : 'not-judged';
    const note = String(task?.note ?? c?.error ?? (c ? '' : 'テストが回りませんでした')).slice(0, MAX_TEXT);
    const frames = readShot && c ? framesOf(c, (rel) => readShot(c, rel)) : [];
    // AI が「前提（前の版・別の端末など）を画面で作れない」と答えた判断できなかったは、マージを止めない（#1271）
    const cannotSetUp = result === 'not-judged' && task?.reason === 'cannot-set-up';
    return { change: changes[i].slice(0, MAX_TEXT), result, note, ...(cannotSetUp ? { cannotSetUp: true } : {}), ...(frames.length ? { story: { frames, ...reviewOf(task) } } : {}) };
  });
}

/**
 * タスクの節の結果から、AI の振り返り（審判の判断・感想・詰まった所・通った画面）を取り出す（純粋）。
 * 審判は AI が終えたときの最後の画面を見て判断するので、画面では最後のコマを「決め手」として出す
 */
export function reviewOf(task) {
  const text = (s, max = FRAME_TEXT) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, max) : undefined);
  const v = task?.verdict;
  const stuck = (Array.isArray(task?.stuck) ? task.stuck : []).filter((x) => x && Number.isSafeInteger(x.hand) && x.hand >= 0 && text(x.note)).slice(0, MAX_STUCK)
    .map((x) => ({ hand: x.hand, kind: String(x.kind ?? 'other').slice(0, 30), note: text(x.note), ...(text(x.screen, MAX_URL) ? { screen: text(x.screen, MAX_URL) } : {}) }));
  const path = (Array.isArray(task?.path) ? task.path : []).map((x) => text(x, MAX_URL)).filter(Boolean).slice(0, MAX_FRAMES);
  return {
    ...(v && typeof v.ok === 'boolean' && typeof v.reason === 'string' ? { verdict: { ok: v.ok, reason: v.reason.slice(0, FRAME_TEXT) } } : {}),
    ...(text(task?.impression, MAX_IMPRESSION) ? { impression: text(task.impression, MAX_IMPRESSION) } : {}),
    ...(stuck.length ? { stuck } : {}),
    ...(path.length ? { path } : {}),
  };
}

/** 人が同じ画面を開けるように残す URL。http(s) の origin と path だけ（クエリ・# は秘密が入りうるので落とす） */
export function frameUrl(raw) {
  try {
    const u = new URL(String(raw));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    const out = `${u.origin}${u.pathname}`;
    return out.length <= MAX_URL ? out : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 1 本のテストの手の記録から、紙芝居のコマを作る（純粋。画は read(相対パス) で読む）。本編の手だけ（後始末は入れない）、
 * 人が挟んだ手も入れる（by: human）。画は steps/ の下のものだけ・大きすぎるものは読まない
 */
export function framesOf(c, read = () => null) {
  const text = (s) => (typeof s === 'string' && s ? s.slice(0, FRAME_TEXT) : undefined);
  const num = (n) => typeof n === 'number' && Number.isFinite(n);
  return (Array.isArray(c?.steps) ? c.steps : []).filter((x) => x && !x.phase).sort((a, b) => a.index - b.index).slice(0, MAX_FRAMES).map((x) => {
    const rel = typeof x.screenshot === 'string' && /^steps\/[\w.-]+\.png$/.test(x.screenshot) ? x.screenshot : null;
    let shot = null;
    try { shot = rel ? read(rel) : null; } catch { /* 読めない画は無しで */ }
    const t = x.target;
    return {
      action: String(x.action ?? '').slice(0, 50),
      describe: text(x.describe) ?? '',
      status: ['passed', 'failed', 'skipped'].includes(x.status) ? x.status : 'failed',
      ...(x.by === 'ai' || x.by === 'human' ? { by: x.by } : {}),
      ...(text(x.why) ? { why: text(x.why) } : {}),
      ...(typeof x.screen === 'string' && x.screen ? { screen: x.screen.slice(0, MAX_URL) } : {}),
      ...(text(x.error) ? { error: text(x.error) } : {}),
      ...(t && [t.x, t.y, t.w, t.h].every(num) ? { target: { x: t.x, y: t.y, w: t.w, h: t.h } } : {}),
      ...(frameUrl(x.url) ? { url: frameUrl(x.url) } : {}),
      ...(Buffer.isBuffer(shot) && shot.length > 0 && shot.length <= MAX_SHOT_BYTES ? { shot } : {}),
    };
  });
}

/**
 * 記録に入れる形へ（純粋）。コマの画（Buffer）を中身の名前に置き換え、置くファイルを別に返す。
 * 同じ画は 1 つだけ。合計が上限を超えたら、その先の画は置かない（コマは残る）。text はコマの文に当てる（手元のパスを伏せる等）
 */
export function packStories(items, { text = (s) => s, limit = MAX_SHOTS_TOTAL } = {}) {
  const files = new Map();
  let total = 0;
  const packed = items.map((x) => {
    if (!x.story) return x;
    const frames = x.story.frames.map(({ shot, ...f }) => {
      const out = { ...f, describe: text(f.describe), ...(f.why ? { why: text(f.why) } : {}), ...(f.screen ? { screen: text(f.screen) } : {}), ...(f.error ? { error: text(f.error) } : {}) };
      if (!shot) return out;
      const name = shotName(shot);
      if (!files.has(name)) {
        if (total + shot.length > limit) return out;
        total += shot.length;
        files.set(name, shot);
      }
      return { ...out, shot: name };
    });
    const { verdict, impression, stuck, path: seen } = x.story;
    return { ...x, story: {
      frames,
      ...(verdict ? { verdict: { ...verdict, reason: text(verdict.reason) } } : {}),
      ...(impression ? { impression: text(impression) } : {}),
      ...(stuck ? { stuck: stuck.map((s) => ({ ...s, note: text(s.note) })) } : {}),
      ...(seen ? { path: seen } : {}),
    } };
  });
  return { items: packed, files: [...files].map(([name, body]) => ({ name: shotPath(name), body })) };
}

export function screenRecord({ url, head, projects, items, at = new Date().toISOString() }) {
  return { version: SCREEN_VERSION, url, head, at, projects, items };
}

export const screenDigest = (r) => crypto.createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 16);
/**
 * マージを止めない項目: できた、または AI が画面で前提を作れないと答えた判断できなかった（#1271）。
 * ほかの判断できなかった（AI につながらない・テストが回らない・アプリが動いていない）は、確かめ自体が回っていないので止める
 */
export const screenSettled = (x) => x.result === 'done' || (x.result === 'not-judged' && x.cannotSetUp === true);
export const screenPassed = (r) => r.items.every(screenSettled);
export const screenLine = (r) => {
  const unset = r.items.filter((x) => x.result === 'not-judged' && x.cannotSetUp).length;
  return `画面 ${r.items.filter((x) => x.result === 'done').length}/${r.items.length}${unset ? `（前提を作れず判断できなかった ${unset}）` : ''}`;
};

// Claude を優先し、両方を許可したときだけ同じ手を Codex に引き継ぐ。
export function screenEngine(allowed) {
  if (allowed.includes('claude')) return allowed.includes('codex') ? 'claude,codex' : 'claude';
  if (allowed.includes('codex')) return 'codex';
  throw new Error('画面確認に使える AI がありません');
}

/** echo 自身のテストのプロジェクトは、echo-test の準備（その版のビルド・LP の配信）を通して回す（古いビルドや別の LP を確かめない） */
const ECHO_TEST = { 'echo-test/desktop': 'desktop', 'echo-test/site': 'site' };
const SITE_PORT = 4321; // echo-test/site/project.yaml の baseUrl

/** そのポートで既に何かが待っているか（別のブランチの LP を確かめてしまわないように） */
function portBusy(port, run) {
  try {
    run(process.execPath, ['-e', `require('net').connect(${port},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))`], { stdio: 'ignore', timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * プロジェクトにタスクのテストを一時的に置いて回し、終わったら消す（作業フォルダに残さない）。
 * echo 自身のプロジェクトは npm run echo-test と同じ準備で回す。タスクの節は手元の claude / codex の CLI に聞く（--ai。echo のアプリは要らない）
 */
export function runTaskTests({ root, project, changes, ai = 'claude', build = true, run = execFileSync, timeoutMs = 90 * 60_000 }) {
  const dir = path.join(root, project, 'tests');
  if (!fs.existsSync(path.join(root, project, 'project.yaml'))) throw new Error(`${project} に project.yaml がありません`);
  if (project === 'echo-test/site' && portBusy(SITE_PORT, run)) throw new Error(`${SITE_PORT} 番を別のサーバーが使っています。止めてから回してください（その版の LP を配って確かめるため）`);
  const prefix = `review-screen-${crypto.randomBytes(3).toString('hex')}`;
  const tests = taskTests(changes, prefix);
  const files = tests.map((g) => path.join(dir, `${g.id}.yaml`));
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-screen-')), 'result.json');
  // 使い捨ての HOME は回し終えると消えるので、証拠（手ごとのスクショ）をここへ写してもらい、紙芝居のコマを読む（#1271）
  const evidence = path.join(path.dirname(out), 'evidence');
  try {
    tests.forEach((g, i) => fs.writeFileSync(files[i], YAML.stringify(g), { flag: 'wx' }));
    const pick = tests.flatMap((g) => ['--test', g.id]);
    const args = ECHO_TEST[project]
      ? ['scripts/ci.mjs', 'echo-test', ECHO_TEST[project], ...pick, ...(build ? [] : ['--no-build']), '--ai', ai, '--json-out', out, '--evidence-out', evidence]
      : ['packages/cli/dist/bin.js', 'run', '--project', project, ...pick, '--ai', ai, '--json'];
    let stdout = '';
    try {
      // 審判の理由・振り返りは、この PR の確認の画面（日本語）に出す。手元のロケールが英語でも日本語で答えさせる（#1271）
      const env = { ...process.env, GNOSIS_ECHO_LANG: process.env.GNOSIS_ECHO_LANG || 'ja' };
      stdout = run(process.execPath, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, stdio: ['ignore', ECHO_TEST[project] ? 'inherit' : 'pipe', 'inherit'] }) ?? '';
    } catch (e) {
      stdout = e.stdout ?? ''; // 落ちたテストがあると終了コードは 0 でない。結果は JSON にある
    }
    let summary = null;
    try { summary = JSON.parse(ECHO_TEST[project] ? fs.readFileSync(out, 'utf8') : String(stdout)); } catch { /* 結果が読めない → 全部「判断できなかった」 */ }
    const readShot = (c, rel) => {
      const dir = caseDir(c, ECHO_TEST[project] ? evidence : null);
      if (!dir) return null;
      const file = path.join(dir, rel);
      const st = fs.lstatSync(file);
      return st.isFile() && st.size <= MAX_SHOT_BYTES ? fs.readFileSync(file) : null;
    };
    return itemsOf(changes, tests.map((g) => g.id), summary, readShot).map((x) => ({ ...x, project }));
  } finally {
    for (const f of files) fs.rmSync(f, { force: true });
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
}

/**
 * そのテストの証拠のフォルダ。echo-test は使い捨ての HOME の中を指しているので、写した先（evidence/home.txt に元の HOME）へ読み替える。
 * 写した先の外を指すもの・読み替えられないものは null
 */
export function caseDir(c, evidence) {
  if (typeof c?.dir !== 'string' || !path.isAbsolute(c.dir)) return null;
  if (!evidence) return c.dir;
  let home;
  try { home = fs.readFileSync(path.join(evidence, 'home.txt'), 'utf8').trim(); } catch { return null; }
  const rel = path.relative(home, c.dir);
  if (!home || !rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return path.join(evidence, rel);
}

/**
 * 画面に出ない変更の確かめ: そのプロジェクトの既存のテストを全部回し（タスクの節のあるものは除く。--all の既定）、
 * 全部通れば「画面に影響が無い」。1 本も無い・結果が読めないなら判断できなかった（通ったことにしない）
 */
export function runRegression({ root, project, build = true, run = execFileSync, timeoutMs = 90 * 60_000 }) {
  if (!fs.existsSync(path.join(root, project, 'project.yaml'))) throw new Error(`${project} に project.yaml がありません`);
  if (project === 'echo-test/site' && build && portBusy(SITE_PORT, run)) throw new Error(`${SITE_PORT} 番を別のサーバーが使っています。止めてから回してください（その版の LP を配って確かめるため）`);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-screen-')), 'result.json');
  try {
    const args = ECHO_TEST[project]
      // 既存のテストにも AI に判断させる確認（expectAi）があるので、タスクのテストと同じく手元のアプリの AI に頼む
      ? ['scripts/ci.mjs', 'echo-test', ECHO_TEST[project], ...(build ? [] : ['--no-build']), '--app', 'any', '--json-out', out]
      : ['packages/cli/dist/bin.js', 'run', '--project', project, '--app', 'any', '--json'];
    let stdout = '';
    let failure = null;
    try {
      // 審判の理由・振り返りは、この PR の確認の画面（日本語）に出す。手元のロケールが英語でも日本語で答えさせる（#1271）
      const env = { ...process.env, GNOSIS_ECHO_LANG: process.env.GNOSIS_ECHO_LANG || 'ja' };
      stdout = run(process.execPath, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, stdio: ['ignore', ECHO_TEST[project] ? 'inherit' : 'pipe', 'inherit'] }) ?? '';
    } catch (e) {
      stdout = e.stdout ?? '';
      failure = e;
    }
    let summary = null;
    try { summary = JSON.parse(ECHO_TEST[project] ? fs.readFileSync(out, 'utf8') : String(stdout)); } catch { /* 読めない → 判断できなかった */ }
    return regressionItem(summary, failure);
  } finally {
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
}

/**
 * 既存のテストの結果から、画面に出ない変更 1 つぶんの確かめ（純粋）。
 * failure = 実行が 0 以外で終わった。テストが落ちたなら落ちた方を出す。全部通ったのに終わり方が異常なら
 * （結果を書いた後の検査で止まった等。例: Windows で gnosis-echo:// の登録が書き換わった）通ったことにしない
 */
export function regressionItem(summary, failure = null) {
  const item = regressionResult(summary);
  if (!failure || item.result !== 'done') return item;
  const why = String(failure?.message ?? failure).split('\n')[0].slice(0, 300);
  return { result: 'not-judged', note: `既存の画面のテストは通りましたが、実行が異常終了しました（画面に影響が無いと言い切れない）: ${why}`.slice(0, MAX_TEXT) };
}

function regressionResult(summary) {
  const cases = Array.isArray(summary?.cases) ? summary.cases : null;
  if (!cases) return { result: 'not-judged', note: '既存の画面のテストの結果が読めませんでした' };
  // 飛ばしたもののうち、タスクの節があるから流さなかった（全部実行の決まり）もの以外は、確かめられなかったテスト（読めない・直すところがある・ログインが無い）
  const unchecked = (Array.isArray(summary.skipped) ? summary.skipped : []).filter((x) => x?.kind !== 'task').map((x) => String(x?.id ?? '?'));
  if (unchecked.length) return { result: 'not-judged', note: `既存の画面のテストのうち ${unchecked.length} 本を回せませんでした（画面に影響が無いかを確かめきれない）: ${unchecked.slice(0, 10).join(', ')}`.slice(0, MAX_TEXT) };
  if (cases.length === 0) return { result: 'not-judged', note: '既存の画面のテストがありません（画面に影響が無いかを確かめられない）' };
  const bad = cases.filter((c) => c.status !== 'passed').map((c) => c.testId ?? c.caseId ?? '?');
  if (bad.length) return { result: 'not-done', note: `画面に出ない変更。既存の画面のテスト ${cases.length} 本のうち ${bad.length} 本が通りませんでした: ${bad.slice(0, 10).join(', ')}`.slice(0, MAX_TEXT) };
  return { result: 'done', note: `画面に出ない変更。既存の画面のテスト ${cases.length} 本が全部通った（画面に影響が無い）` };
}

/**
 * 1 つのプロジェクトで、変わることを全部確かめる。画面に出るものはタスクのテストで画面で使わせ、
 * 画面に出ないもの（offScreen）は既存のテストで画面に影響が無いかを見る。ビルドは最初の 1 回だけ。並びは changes と同じ
 */
export function checkProject({ root, project, changes, offScreen = [], ai = 'claude', tasks = runTaskTests, regression = runRegression }) {
  const off = new Set(offScreen);
  const onScreen = changes.filter((c) => !off.has(c));
  const offList = changes.filter((c) => off.has(c));
  const byChange = new Map();
  let built = false;
  if (onScreen.length) {
    tasks({ root, project, changes: onScreen, ai }).forEach((x, i) => byChange.set(onScreen[i], x));
    built = true;
  }
  if (offList.length) {
    const r = regression({ root, project, build: !built });
    for (const c of offList) byChange.set(c, { change: c.slice(0, MAX_TEXT), ...r, project, offScreen: true });
  }
  return changes.map((c) => byChange.get(c));
}

/** 変わること 1 つを複数のプロジェクトで確かめたら、どれか 1 つでできていれば「できた」（LP の変更をアプリで探して止まらない） */
export function mergeItems(changes, perProject) {
  return changes.map((change, i) => {
    const tried = perProject.map((items) => items[i]).filter(Boolean);
    // 画面に出ない変更は、関わるプロジェクトの全部で画面に影響が無いこと（どれか 1 つで通っても足りない）
    if (tried.some((x) => x.offScreen)) {
      const bad = tried.find((x) => x.result !== 'done');
      const pick = bad ?? tried[0];
      return { change: change.slice(0, MAX_TEXT), result: pick.result, note: pick.note ?? '', ...(pick.project ? { project: pick.project } : {}), offScreen: true };
    }
    const done = tried.find((x) => x.result === 'done');
    const pick = done ?? tried.find((x) => x.result === 'not-done') ?? tried.find((x) => x.cannotSetUp) ?? tried[0] ?? { result: 'not-judged', note: 'テストが回りませんでした' };
    return { change: change.slice(0, MAX_TEXT), result: pick.result, note: pick.note ?? '', ...(pick.project ? { project: pick.project } : {}), ...(pick.cannotSetUp ? { cannotSetUp: true } : {}), ...(pick.story ? { story: pick.story } : {}) };
  });
}

const globRe = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\0').replace(/\*\*/g, '\u0001').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\0/g, '(?:.*/)?').replace(/\u0001/g, '.*')}$`);

/** ファイル（リポジトリからの相対）が、型（config の testFiles。* は 1 段、** は何段でも）のどれかに合うか */
export const matchesAny = (file, globs = []) => globs.some((g) => globRe(g).test(file));

/**
 * 画面では起こせずテストで確かめる変わること 1 つ（#1134。純粋）。根拠のテストが全部、PR で変わったファイル（files）にあり、
 * その版にあって（exists）、CI が回すテストの型（config の testFiles）に合うなら「できた」。推し量らず設定で決める（型が無ければ認めない）。CI の通過は、マージの直前に必須のチェック（requiredChecks）で見る。
 * 1 つでも外れたら判断できなかった（画面には戻さない。画面で起こせないと分かっているので、テストを足してもらう）
 */
export function testedItem({ change, tests }, { files = [], exists = () => true, testFiles = [] } = {}) {
  const base = { change: change.slice(0, MAX_TEXT), tested: true, tests: tests.slice(0, MAX_TESTS) };
  const changed = new Set(files);
  const why = (f) => (!changed.has(f) ? 'この PR の差分にありません' : !exists(f) ? 'この版にありません（消したファイル）'
    : !testFiles.length ? '設定に CI が回すテストの型（testFiles）がありません' : !matchesAny(f, testFiles) ? 'CI が回すテスト（設定の testFiles）に入っていません' : null);
  const bad = base.tests.map((f) => [f, why(f)]).filter(([, w]) => w);
  if (!base.tests.length) return { ...base, result: 'not-judged', note: '画面では起こせない変更ですが、根拠のテストが挙がっていません' };
  if (bad.length) return { ...base, result: 'not-judged', note: `画面では起こせない変更ですが、根拠のテストを認められません（${bad.map(([f, w]) => `${f}: ${w}`).join('・')}）。この動きを起こすテストを PR に足して、レビューを回し直してください`.slice(0, MAX_TEXT) };
  return { ...base, result: 'done', note: `画面では起こせない変更。根拠のテスト（${base.tests.join('・')}）が PR の差分に入っている（CI の通過はマージの直前に確かめる）`.slice(0, MAX_TEXT) };
}

/**
 * 変わることを全部確かめる（純粋な組み立て）。テストで確かめるもの（tested: [{ change, tests }]）は画面に回さず testedItem で、
 * 残りは projects ごとに check(project, changes, offScreen) で確かめて mergeItems でまとめる。残りが無ければ画面では何も回さない。並びは changes と同じ
 */
export function checkChanges({ changes, offScreen = [], tested = [], files = [], exists, testFiles, projects = [], check }) {
  const byTested = new Map(tested.filter((t) => changes.includes(t.change)).map((t) => [t.change, testedItem(t, { files, exists, testFiles })]));
  const rest = changes.filter((c) => !byTested.has(c));
  const restOff = offScreen.filter((c) => rest.includes(c));
  const screen = rest.length ? mergeItems(rest, projects.map((project) => check(project, rest, restOff))) : [];
  return changes.map((c) => byTested.get(c) ?? screen[rest.indexOf(c)]);
}

/**
 * 記録がいまの「変わること」を全部確かめていて、全部できたか。確かめ方も今の分け方と合うこと
 * （画面に出ない＝既存のテストで確かめた印 offScreen、テストで確かめる＝印 tested と根拠のテスト。分け方や根拠が変わったら、前の確かめは使わない）
 */
export function screenCovers(record, changes, offScreen = [], tested = []) {
  const off = new Set(offScreen.map((c) => c.slice(0, MAX_TEXT)));
  const byTest = new Map(tested.map((t) => [t.change.slice(0, MAX_TEXT), JSON.stringify([...t.tests].slice(0, MAX_TESTS))]));
  return changes.every((c) => {
    const key = c.slice(0, MAX_TEXT);
    return record.items.some((x) => x.change === key && screenSettled(x) && Boolean(x.offScreen) === off.has(key)
      && Boolean(x.tested) === byTest.has(key) && (!x.tested || JSON.stringify(x.tests) === byTest.get(key)));
  });
}

/** 記録の中に、テストで確かめたものがあるか（マージの前に CI の通過を必ず見るため） */
export const screenHasTested = (r) => r.items.some((x) => x.tested);
