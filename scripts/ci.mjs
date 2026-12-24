// CI の中身（.github/workflows/ci.yml）と手元の `npm run ci` を同じものにする。
//
//   node scripts/ci.mjs plan --base <sha>   変わったファイルから、走らせる範囲を決めて出す（CI の最初のジョブ）
//   node scripts/ci.mjs run [--areas core,desktop | --all] [--base <ref>]
//                                           決めた範囲のビルド・型・テストを走らせる
//
// 範囲は net / core / protocol / runner / cli / desktop / site / dogfood。依存する側も走らせる（core が変われば runner・cli・desktop も）。
// dogfood は echo のテスト（echo-test/site）を、ビルドした LP に echo の CLI で当てる（echo で echo を確かめる）。
// desktop の範囲では、echo-test/desktop を echo の CLI でアプリ本体（Electron）に当てる（Electron のアプリを試す仕組みが動き続けるか）。
// 判定できないとき（知らない場所のファイル・差分が空・比べる先が無い）は all にして全部走らせる。
// all のテストは全ワークスペースを列挙するので、新しいワークスペースも漏れない。
// CI は --group repo / runner / desktop に分けて別のマシンで回す。手元は指定せず、同じ内容を全部回す。
// 手元では origin/main との分かれ目から、まだコミットしていない変更・新しいファイルまで含めて比べる。
// どの範囲でも、最初にスクリプトのテストと、リポジトリの一番上の見張り（scripts/root-guard.mjs）を回す。
// 落ちたら、落ちたテストの名前を最後にまとめ、今の main でも落ちているもの（Issue main-red、scripts/main-red.mjs）に印を付ける（#916）。
// ECHO_CI_RESULT を渡すと、範囲・落ちたテスト・落ちた段をその JSON に書く（main の CI が Issue を書くのに使う）。
// ECHO_CI_EVIDENCE を渡すと、echo-test が落ちたときの証拠（使い捨ての HOME の evidence）をそこへ写す（CI が Artifacts に上げる）。
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as flaky from './flaky.mjs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseState, splitByMain } from './main-red.mjs';
import { makeFixture } from '../echo-test/desktop/fixture.mjs';
import { FIXTURE_SITE_PORT } from '../echo-test/desktop/fixture-site.mjs';
import { serveOwn } from './serve-own.mjs';

export const AREAS = ['net', 'core', 'protocol', 'ci-host', 'runner', 'cli', 'desktop', 'site', 'telemetry', 'dogfood'];
export const GROUPS = ['repo', 'runner', 'desktop'];

export function groupOf(area) {
  return ['runner', 'desktop'].includes(area) ? area : 'repo';
}

/** 同じ OS 内でも重い範囲を別のマシンで回す。repo は常にスクリプトとレビューのテストを受け持つ。 */
export function testMatrix({ areas, windows }) {
  if (!areas.length) return { include: [] };
  const groups = GROUPS.filter((g) => g === 'repo' || areas.includes('all') || areas.some((a) => groupOf(a) === g));
  return { include: (windows ? ['ubuntu-latest', 'windows-latest'] : ['ubuntu-latest'])
    .flatMap((os) => groups.map((group) => ({ os, group }))) };
}

/** all でも既知の範囲に絞らず、npm が見つけた全ワークスペースを一度ずつ割り当てる。 */
export function testWorkspaces(areas, group, workspaces) {
  return workspaces.filter(({ name }) => {
    const area = name.replace(/^@gnosis-echo\//, '');
    return (!group || groupOf(area) === group) &&
      (areas.includes('all') || areas.includes(area) || area === 'code-review');
  }).map(({ name }) => {
    // sh() に渡しても展開されない npm パッケージ名だけを使う。
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name)) throw new Error(`扱えないワークスペース名: ${name}`);
    return name;
  });
}

// 変わると依存する側まで走らせる
const DEPENDENTS = {
  // core・CLI のテストが echo-net と試しの相手（packages/net/bin）を立てて当てる（#1141）
  net: ['core', 'ai', 'runner', 'cli', 'desktop', 'telemetry', 'dogfood'],
  core: ['ai', 'runner', 'cli', 'desktop', 'telemetry', 'dogfood'],
  ai: ['cli', 'desktop', 'dogfood'],
  'ci-host': ['cli', 'dogfood'],
  runner: ['cli', 'desktop', 'dogfood'],
  cli: ['dogfood'],
  site: ['dogfood'],
};

// 何も走らせなくてよいもの（文書・素材・CI 以外の GitHub 設定）
const NOTHING = [
  /^docs\//,
  /^design\//,
  /^[^/]+\.md$/,
  /^(LICENSE|NOTICE)$/,
  /^\.gitignore$/,
  /^\.gitleaks\.toml$/, // secrets.yml が見る
  /^\.githooks\//,
  /^\.github\/(dependabot\.yml|ISSUE_TEMPLATE\/|pull_request_template\.md$|CODEOWNERS$)/,
  /^\.github\/self-hosted-runner\//, // 社内の PC をランナーにする準備の手順とスクリプト（人が PC で流す。CI では動かない）
];

// 全体に効くもの（依存・ビルド設定・CI そのもの）
const EVERYTHING = [
  /^package(-lock)?\.json$/,
  /^tsconfig\.base\.json$/,
  /^\.npmrc$/,
  /^\.gitattributes$/,
  /^Makefile$/,
  /^scripts\//,
  /^\.github\/workflows\//,
];

const OWN = [
  [/^packages\/net\//, 'net'], // echo-net（Go）。テストは go test（packages/net/test.mjs）
  [/^packages\/core\//, 'core'],
  [/^packages\/protocol\//, 'protocol'],
  [/^packages\/ai\//, 'ai'],
  [/^packages\/ci-host\//, 'ci-host'], // 手元の PC で CI を回す（CLI の gnosis-echo ci が使う）
  [/^packages\/runner\//, 'runner'],
  [/^packages\/cli\//, 'cli'],
  [/^apps\/desktop\//, 'desktop'],
  [/^apps\/site\//, 'site'],
  [/^apps\/telemetry\//, 'telemetry'],
  [/^echo-test\/desktop\//, 'desktop'], // アプリ本体に当てるテスト。desktop の範囲で回す
  [/^echo-test\//, 'dogfood'],
];

// Windows でも走らせるもの。画面（renderer）だけの変更は OS で変わらないので ubuntu だけ
const WINDOWS = [/^packages\/(net|core|ai|runner|cli)\//, /^apps\/desktop\/(?!src\/renderer\/)/, /^echo-test\/desktop\//];

/** 変わったファイルの一覧から、走らせる範囲を決める。 */
export function classify(files) {
  const all = (reason) => ({ areas: ['all'], windows: true, actionlint: files.some(isWorkflow), reason });
  if (files.length === 0) return all('差分が空');
  const areas = new Set();
  let windows = false;
  for (const f of files) {
    if (NOTHING.some((re) => re.test(f))) continue;
    if (EVERYTHING.some((re) => re.test(f))) return all(`全体に効く: ${f}`);
    const own = OWN.find(([re]) => re.test(f));
    if (!own) return all(`知らない場所: ${f}`);
    areas.add(own[1]);
    for (const d of DEPENDENTS[own[1]] ?? []) areas.add(d);
    if (WINDOWS.some((re) => re.test(f))) windows = true;
  }
  return {
    areas: AREAS.filter((a) => areas.has(a)),
    windows,
    actionlint: false,
    reason: areas.size ? '変わった場所から' : '文書などだけ',
  };
}

export const WINDOWS_LABEL = 'ci:windows';

/** Windows を変わった中身で絞るきっかけ。手動実行と merge queue は絞らない（Windows も必ず回す） */
export const WINDOWS_GATED = ['pull_request', 'push'];

/**
 * PR と main への push では Windows を、ラベル ci:windows が付いているとき（PR だけ）か、Windows 用の分岐（win32）の辺りを
 * 変えたときだけ回す（windowsCodeIn）（#1057。11 月の Windows 分の 8 割が PR の push ごとの Windows だった。
 * win32 のあるファイルか ci.yml を触る変更は 11 月の main で 325 件中 8 件。main の push も #1221 で同じにした）。
 * 手動実行・merge queue は変わった場所の判定のまま。比べる先が無くて差分を見られない（compared: false）ときも絞らない。
 */
export function windowsGate(p, { event, labels = [], windowsCode = [], compared = true } = {}) {
  if (!p.windows || !compared || !WINDOWS_GATED.includes(event) || labels.includes(WINDOWS_LABEL)) return p;
  if (windowsCode.length) return { ...p, windowsReason: `Windows 用の分岐のあるファイル: ${windowsCode.slice(0, 3).join(', ')}` };
  return { ...p, windows: false, windowsSkipped: true };
}

/**
 * 社内の PC（セルフホストランナー、.github/self-hosted-runner/）で回すときの runs-on のラベル。matrix の os ごと。
 * self-hosted と OS の名前はランナーが自分で付け、gnosis は登録のときに付ける（選んだリポジトリだけが使えるランナーグループの印）
 */
export const SELF_HOSTED = {
  'ubuntu-latest': ['self-hosted', 'linux', 'gnosis'],
  'windows-latest': ['self-hosted', 'windows', 'gnosis'],
  'macos-latest': ['self-hosted', 'macos', 'gnosis'],
};

/**
 * 組織のランナー一覧（GET /orgs/{org}/actions/runners の runners）から、社内の PC で回せる OS を選ぶ（#1221）。
 * 1 台でも online なら社内へ（使用中なら順番待ちになるが、お金はかからない）。全部止まっていれば GitHub のマシン。
 * ラベルの大文字・小文字は runs-on と同じく区別しない
 */
export function pickRunners(runners) {
  const has = (r, l) => (r.labels ?? []).some((x) => String(x?.name ?? '').toLowerCase() === l);
  const out = {};
  for (const [os, labels] of Object.entries(SELF_HOSTED)) {
    const up = runners.filter((r) => r.status === 'online' && labels.every((l) => has(r, l)));
    if (up.length) out[os] = { labels, online: up.length, idle: up.filter((r) => !r.busy).length };
  }
  return out;
}

/**
 * matrix の行に、社内の PC のラベル（runner）を足す。os はそのまま（ジョブの名前と main-red の照合に使う）。
 * groups を渡すと、そのグループ（repo / runner / desktop）の行だけ社内へ。社内の PC で落ちるグループ（画面の無いサービスでの desktop など）を
 * GitHub のマシンに戻すつまみ（リポジトリの変数 ECHO_SELF_HOSTED_GROUPS）
 */
export function withRunners(matrix, picked, groups) {
  return { include: matrix.include.map((j) => (picked[j.os] && (!groups || groups.includes(j.group)) ? { ...j, runner: picked[j.os].labels } : j)) };
}

/**
 * matrix の Linux・Windows・macOS の行をどこで回すかを決める。token は組織のランナー一覧を読むためだけのもの（secret ECHO_RUNNER_READ_TOKEN）。
 * 無い（まだ用意していない・fork の PR）・読めないときは GitHub のマシンのまま（CI を止めない）。
 * visibility はリポジトリの公開範囲（github.event.repository.visibility）。private 以外なら社内の PC を使わない。
 * 社内の PC のランナーのグループは公開のリポジトリを受け付けないので、振るとジョブが誰にも拾われず待ち続ける。
 * 公開のリポジトリは GitHub のマシンが無料なので、社内の PC に振る理由も無い。分からない（空）ときは今までどおり。
 * notes は人に見せる一言（OS ごと）
 */
export async function placeRunners(matrix, { token, org, groups, visibility, fetchImpl = fetch } = {}) {
  const oses = [...new Set(matrix.include.map((j) => j.os))].filter((os) => SELF_HOSTED[os]);
  if (!oses.length) return { matrix, notes: [] };
  const name = (os) => ({ 'ubuntu-latest': 'Linux', 'windows-latest': 'Windows', 'macos-latest': 'macOS' })[os];
  const github = (why) => ({ matrix, notes: oses.map((os) => `${name(os)} は GitHub のマシンで回します（${why}）`) });
  if (visibility && visibility !== 'private') return github(`リポジトリが ${visibility} なので社内の PC は使わない`);
  if (!token) return github('社内の PC を確かめるトークン ECHO_RUNNER_READ_TOKEN が無い');
  if (!org) return github('組織が分からない');
  let runners;
  try {
    runners = [];
    for (let page = 1; page <= 10; page++) {
      const res = await fetchImpl(`https://api.github.com/orgs/${encodeURIComponent(org)}/actions/runners?per_page=100&page=${page}`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      runners.push(...(body.runners ?? []));
      if (runners.length >= (body.total_count ?? 0) || !(body.runners ?? []).length) break;
    }
  } catch (e) {
    return github(`社内の PC の一覧を読めない: ${String(e?.message ?? e)}`);
  }
  const picked = pickRunners(runners);
  const only = groups ? `。社内で回すのは ${groups.join('・') || '（なし）'} だけ（ECHO_SELF_HOSTED_GROUPS）` : '';
  return {
    matrix: withRunners(matrix, picked, groups),
    notes: oses.map((os) => (picked[os]
      ? `${name(os)} は社内の PC で回します（online ${picked[os].online} 台・空き ${picked[os].idle} 台${only}）`
      : `${name(os)} は GitHub のマシンで回します（社内の PC が全部止まっている）`)),
  };
}

/** test ジョブの名前（ci.yml の test の name と同じ形）。ジョブ一覧と plan の行を照らすのに使う */
export const testJobName = (row) => `test (${row.os}, ${row.group})`;

/**
 * 社内の PC で落ちた行を、GitHub のマシンでやり直す行にする（#1390）。PC の調子で落ちて、人が回し直すまで PR が止まるのを避ける。
 * matrix = plan の行、jobs = この実行のジョブ一覧（GET /repos/{repo}/actions/runs/{id}/jobs?filter=latest の jobs）。
 * 社内の PC で回して failure だった行だけを、runner を外し retry を付けて返す（同じ OS なので、Windows でだけ出る不具合はやり直しでも落ちる）。
 * covered は、落ちた行が全部やり直しの対象か。社内で回していない行の失敗・取り消し・結果の無い行があれば false で、
 * そのときはやり直しても CI は通らないので、何もやり直さない
 */
export function retryMatrix(matrix, jobs) {
  const byName = new Map((jobs ?? []).map((j) => [j.name, j]));
  const failed = [];
  const retry = [];
  for (const row of matrix?.include ?? []) {
    const conclusion = byName.get(testJobName(row))?.conclusion;
    if (conclusion === 'success' || conclusion === 'skipped') continue;
    failed.push(row);
    if (row.runner && conclusion === 'failure') retry.push({ os: row.os, group: row.group, retry: true });
  }
  const covered = failed.length > 0 && retry.length === failed.length;
  return {
    matrix: { include: covered ? retry : [] },
    covered,
    failed: failed.map(testJobName),
  };
}

/** 変えた行の前後に見る行数。win32 の分岐（if の中・三項演算子）の中を変えたら、たいていこの中に win32 が入る */
export const WINDOWS_CONTEXT = 20;

/**
 * 変わったファイルのうち、変えた行かその前後（WINDOWS_CONTEXT 行）に win32 を含むもの。文書など何も走らせない場所と、
 * OS で変わらない画面（renderer）は見ない。scripts/ など全体に効く場所も見る（Windows のときだけの処理を持つ scripts/ci.mjs など）。
 * CI の定義 ci.yml は中身に依らず数える。消した行も見る（Windows の分岐を消す変更も Windows で確かめる）。
 * 前はファイルのどこかに win32 があれば数えていた。apps/desktop/src/main/index.ts（6,000 行に win32 が 2 か所）のように
 * 大きく、ほぼ毎回触るファイルがあると、Windows に関係の無い変更でも PR の Windows が回り、1 日の Actions 代の半分近くになっていた
 * diffOf はそのファイルの差分（前後 WINDOWS_CONTEXT 行つきの unified diff）。取れなければ投げる・空を返す
 */
export function windowsCodeIn(files, diffOf) {
  return files.filter((f) => {
    if (f === '.github/workflows/ci.yml') return true; // Windows のジョブそのものの定義
    if (NOTHING.some((re) => re.test(f)) || /^apps\/desktop\/src\/renderer\//.test(f)) return false;
    let diff;
    try {
      diff = diffOf(f) ?? '';
    } catch {
      return false;
    }
    // 差分の見出し（diff --git・index・---・+++）は見ない。変えた行・前後の行・ハンクの見出し（@@ の後の関数名）を見る
    return diff.split('\n').some((l) => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity |rename )/.test(l) && l.includes('win32'));
  });
}

/** base からの、そのファイルの差分（前後 WINDOWS_CONTEXT 行つき）。まだ git に入っていないファイルは中身全体を変えた行として返す */
function diffFrom(base) {
  return (f) => {
    const tracked = git('diff', `-U${WINDOWS_CONTEXT}`, base, '--', f);
    if (tracked) return tracked;
    return git('ls-files', '--others', '--exclude-standard', '--', f) ? readFileSync(f, 'utf8') : '';
  };
}

/** ECHO_CI_LABELS は JSON の配列（ワークフローの toJSON）。読めなければラベル無しとして扱う */
function labelsFromEnv(raw) {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** テストのファイルがどの範囲で回るか。scripts と code-review はどの範囲でも回るので 'scripts'。知らない場所は null */
export function areaOf(file) {
  if (/^(scripts|packages\/code-review)\//.test(file)) return 'scripts';
  return OWN.find(([re]) => re.test(file))?.[1] ?? null;
}

function isWorkflow(f) {
  return /^\.github\/workflows\//.test(f);
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function lines(s) {
  return s ? s.split('\n').filter(Boolean) : [];
}

/** base と今の作業フォルダの違い（未コミット・新しいファイルも含む）。base が無ければ null。 */
function changedFiles(base) {
  if (!base || /^0+$/.test(base)) return null;
  try {
    git('cat-file', '-e', `${base}^{commit}`);
  } catch {
    return null;
  }
  const tracked = lines(git('diff', '--name-only', base));
  const untracked = lines(git('ls-files', '--others', '--exclude-standard'));
  return [...new Set([...tracked, ...untracked])];
}

function localBase() {
  try {
    return git('merge-base', 'HEAD', 'origin/main');
  } catch {
    return null;
  }
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function plan(base) {
  const files = changedFiles(base);
  if (!files) return { ...classify([]), reason: `比べる先が無い（${base ?? '未指定'}）`, actionlint: true, files: [] };
  return { ...classify(files), files };
}

let lastStep = '';

function sh(cmd, env = process.env) {
  lastStep = cmd;
  console.log(`\n▶ ${cmd}`);
  execSync(cmd, { stdio: 'inherit', env });
}

/** 隔離したテスト（scripts/flaky.json）を、止めずに別に回して結果を知らせる */
function runQuarantined(active) {
  let failed = 0;
  for (const e of active) {
    const cwd = flaky.workspaceOf(e.file);
    const rel = path.relative(cwd, e.file);
    // 固まるのもフレーキーの典型なので、止めないはずの実行で CI を止めないよう時間を区切る
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-timeout=120000', `--test-name-pattern=${flaky.namePattern([e.name])}`, rel], { cwd, encoding: 'utf8', timeout: 5 * 60_000 });
    const results = flaky.parseTap(r.stdout ?? '');
    if (r.error?.code === 'ETIMEDOUT') {
      failed++;
      console.log(`  隔離中・固まった（5 分で止めた）: ${e.name}`);
    } else if (!results.has(e.name)) {
      // 名前が変わった・消えたのに「通った」と言わない
      failed++;
      console.log(`  隔離中・見つからない（テストの名前が変わった？ scripts/flaky.json を直してください）: ${e.name}`);
    } else if (results.get(e.name)) {
      console.log(`  隔離中・今回は通った: ${e.name}（${e.until} まで）`);
    } else {
      failed++;
      console.log(`  隔離中・今回は落ちた: ${e.name}（${e.until} まで。止めない）`);
      // 直す手がかりに、落ちた理由の末尾を出す
      console.log((r.stdout ?? '').split('\n').filter((l) => /error|Error|expected|actual/.test(l)).slice(-8).map((l) => `      ${l.trim()}`).join('\n'));
    }
  }
  return failed;
}

/** 範囲ぶんのビルド・型・テスト。順番は package.yml と同じく、ランナーのテストが dist を使うのでビルドが先。 */
let quarantineNote = '';
/** ワークスペースのテストまで進んだか（ビルド・型・スクリプトのテストで止まった回は false） */
let reachedTests = false;

function run(areas, group, failures) {
  const all = areas.includes('all');
  const has = (a) => (all || areas.includes(a)) && (!group || groupOf(a) === group);
  // 落ちたテストの名前を集める報告器を、いつもの spec と並べて付ける（scripts/ci-failures-reporter.mjs）
  const report = { ECHO_CI_FAILURES: failures, NODE_OPTIONS: withFailureReporter(process.env.NODE_OPTIONS ?? '') };
  if (!group || group === 'repo') {
    sh('node --test "scripts/*.test.mjs"', { ...process.env, ...report });
    sh('node scripts/root-guard.mjs');
    // 画面の機能が CLI・会話の AI の道具でもできるかの表が、今のコードと合っているか（#1275）
    sh('node scripts/surface-parity.mjs check');
  }
  if (['core', 'protocol', 'ai', 'ci-host', 'runner', 'cli', 'desktop', 'dogfood'].some(has)) {
    sh('npm run build');
    sh('npm run typecheck');
  }
  if (has('desktop')) {
    sh('npx tsc -p apps/desktop/tsconfig.json');
    sh('npm run build -w @gnosis-echo/desktop');
    // 画面がエラーで落ちないか（撮った画像は捨てる。前後の見比べは .github/workflows/screens.yml）
    sh(`node apps/desktop/scripts/screens.mjs "${path.join(os.tmpdir(), 'gnosis-echo-screens')}"`);
  }
  // 落ちたり通ったりするテストは、期限内なら外して回し（止めない）、別に回して知らせる。期限を過ぎたらまた止める
  const today = new Date().toISOString().slice(0, 10);
  const list = flaky.load();
  const invalid = flaky.validate(list, today, existsSync);
  if (invalid.length) throw new Error(`scripts/flaky.json の書き方:\n  ${invalid.join('\n  ')}`);
  const { active, expired } = flaky.split(list, today);
  for (const e of expired) console.log(`\n⚠ 隔離の期限切れ（また止めます。直してから一覧から外してください）: ${e.name}（${e.until}）`);
  for (const e of flaky.nearing(active, today)) console.log(`\n⚠ 隔離の期限がもうすぐです（${e.until}。過ぎるとまた止めます）: ${e.name} ${e.issue}`);
  const env = { ...process.env, ...report, NODE_OPTIONS: flaky.skipOptions(active, report.NODE_OPTIONS) };
  const workspaces = JSON.parse(execSync('npm query .workspace', { encoding: 'utf8' }));
  const names = testWorkspaces(areas, group, workspaces);
  // ここまで来たら、範囲のワークスペースのテストを回した（落ちても、落ちたテストは報告器が書く）。main-red がこれで「回した」を判断する
  reachedTests = true;
  if (names.length) sh(`npm test --if-present ${names.map((name) => `-w ${name}`).join(' ')}`, env);
  // 範囲に入っているワークスペースのものだけ（範囲外はビルドも準備も無いので、回すと嘘の「落ちた」になる）
  const inScope = active.filter((e) => workspaces.some((w) => names.includes(w.name) && e.file.startsWith(`${w.location}/`)));
  if (inScope.length) {
    console.log(`\n▶ 隔離しているテスト ${inScope.length} 件（止めない）`);
    const failed = runQuarantined(inScope);
    quarantineNote = `隔離中のテスト ${inScope.length} 件（うち今回落ちた・見つからない・固まった ${failed} 件。node scripts/flaky.mjs list）`;
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${quarantineNote}\n\n${inScope.map((e) => `- ${e.name}（${e.until} まで、${e.issue}）`).join('\n')}\n`);
  }
  // expectAi は動いているアプリの AI に頼む（CI にアプリは無い）ので、それを使うテストは外す。手元では npm run echo-test -- site --app any で流せる（#996）
  // echo の鍵（GNOSIS_ECHO_KEY）があれば CLI がその鍵の箱の AI で判断するので、外さずに全部流す
  if (has('dogfood')) dogfood(process.env.GNOSIS_ECHO_KEY ? ['--all'] : testsWithoutAi('echo-test/site/tests').flatMap((id) => ['--test', id]));
  if (has('desktop')) dogfoodDesktop();
  // 性能の約束: 本物のアプリを使い捨ての userData で起動して、起動時間・main の詰まり・メモリを予算と比べる。
  // 今は知らせるだけなので、テストを全部回した後に回し、測れなかったとき（起動の失敗・時間切れ）も止めずに知らせる
  if (has('desktop')) perfNote = perf();
}

let perfNote = '';

/** NODE_OPTIONS に、画面向けの spec と、落ちたテストを書き出す報告器を足す（Windows でも読めるよう file: の URL で） */
export function withFailureReporter(base) {
  const reporter = pathToFileURL(fileURLToPath(new URL('./ci-failures-reporter.mjs', import.meta.url))).href;
  return `${base} --test-reporter=spec --test-reporter-destination=stdout --test-reporter=${JSON.stringify(reporter)} --test-reporter-destination=stdout`.trim();
}

/** 報告器が書いた落ちたテスト（同じものは 1 つに） */
export function readFailures(file) {
  if (!existsSync(file)) return [];
  const seen = new Set();
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((t) => (seen.has(`${t.file}\n${t.name}`) ? false : (seen.add(`${t.file}\n${t.name}`), true)));
}

/**
 * 今の main の赤（Issue main-red の状態）。CI ではワークフローが先に gh で取ったファイル（ECHO_MAIN_RED）を読む
 * （PR のコードに token を渡さないため）。手元では gh があれば聞く。取れなければ null（印を付けないだけ）
 */
function mainRed() {
  let issues;
  try {
    if (process.env.ECHO_MAIN_RED) issues = JSON.parse(readFileSync(process.env.ECHO_MAIN_RED, 'utf8'));
    else if (!process.env.GITHUB_ACTIONS) issues = JSON.parse(execFileSync('gh', ['issue', 'list', '--label', 'main-red', '--state', 'open', '--json', 'number,body', '--limit', '1'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return null;
  }
  const open = issues?.[0];
  return open ? { number: open.number, state: parseState(open.body) } : { number: null, state: null };
}

/** この回の OS（main の記録と同じ名前。分からなければ undefined） */
function currentOs() {
  return process.env.ECHO_CI_OS || { linux: 'ubuntu-latest', win32: 'windows-latest' }[process.platform];
}

/** 落ちたときの最後の要約。自分の変更で落ちたものと、今の main でも落ちているものを分けて出す */
export function failureSummary(tests, step, red) {
  const { onMain, own } = splitByMain(tests, red?.state, currentOs());
  const line = (t) => `- ${t.name}（${t.file}）`;
  const out = [];
  if (own.length) out.push(`落ちたテスト ${own.length} 件:`, ...own.map(line));
  if (onMain.length) out.push(`今の main でも落ちているテスト ${onMain.length} 件（#${red.number}。この PR のせいではない見込み。main を先に直す）:`, ...onMain.map(line));
  if (!tests.length) out.push(`落ちた段: ${step}（テストの名前は取れませんでした。上のログを見てください）`);
  if (red === null) out.push('（今の main の赤を確かめられませんでした）');
  else if (red.number && !onMain.length) out.push(`（main は今も赤です: #${red.number}。ただしこの回で落ちたものは main では落ちていません）`);
  return out.join('\n');
}

/** 性能の約束を回す。測れなくても止めず、知らせる（返り値は最後の要約に出す一言。測れたら空） */
export function perf(script = 'scripts/perf.mjs') {
  console.log(`\n▶ node ${script}`);
  const r = spawnSync(process.execPath, [script], { stdio: 'inherit' });
  if (r.status === 0) return '';
  const note = '性能を測れませんでした（上のログ。止めません）';
  console.log(`\n⚠ ${note}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::warning title=性能の約束::${note}`);
  return note;
}

/** テストのフォルダから、アプリの AI（expectAi）を使わないテストの id を並べる */
export function testsWithoutAi(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .filter((f) => !/^\s*-?\s*action:\s*expectAi\s*$/m.test(readFileSync(path.join(dir, f), 'utf8')))
    .map((f) => f.slice(0, -'.yaml'.length))
    .sort();
}

const DOGFOOD_PORT = 4321; // echo-test/site/project.yaml の baseUrl と同じ

/** echo-test に渡すテストの選び方（CLI の run にそのまま渡す）。無ければ全部、--test / --tag と値の組だけ受け、それ以外は null */
export function echoTestPick(args) {
  if (args.length === 0) return ['--all'];
  if (args.length % 2 !== 0) return null;
  for (let i = 0; i < args.length; i += 2) {
    if (!['--test', '--tag'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('-')) return null;
  }
  return args;
}

/**
 * echo のテストを LP に当てる。LP をビルドして配り、CLI で echo-test/site のテストを走らせる（pick を省けば全部）。
 * 規約への同意と証拠は使い捨ての HOME に置く（手元で回しても、本人の userData の同意・記録を書き換えない）。
 */
function dogfood(pick = ['--all'], keep = false, build = true, extra = {}) {
  if (build) sh('npm run build -w @gnosis-echo/site');
  // 同じ PC の別の実行が LP を配っていたら、借りずに終わるまで待つ（借りると、その実行が止めたところで落ちる #1223）
  const server = serveOwn('apps/site/serve.mjs', DOGFOOD_PORT, { label: 'LP' });
  try {
    withThrowawayHome('echo-test/site', pick, { keep, ...extra });
  } finally {
    server.stop();
  }
}

/**
 * echo のテストをアプリ本体（Electron）に当てる。echo-test/desktop の target が apps/desktop をソースから起動する（ビルドは呼ぶ側が先に済ませる）。
 * Windows でも回す（試される側には GNOSIS_ECHO_UNDER_TEST が付き、gnosis-echo:// の登録を書き換えない。前後で登録を比べ、変わっていたら止める）。
 * 画面の無い Linux では xvfb-run の中で回す
 */
function dogfoodDesktop(pick = ['--all'], keep = false, extra = {}) {
  const xvfb = process.platform === 'linux' && !process.env.DISPLAY;
  if (xvfb && spawnSync('which', ['xvfb-run']).status !== 0) throw new Error('画面が無く xvfb-run も無いので echo-test/desktop を回せません（xvfb を入れる）');
  makeFixture(); // 開かせる使い捨てのテスト先（手元に変更のある git リポジトリ）
  const before = protocolHandler();
  // テストは日本語の画面の名前で書いてあるので、echo-test/desktop/project.yaml の起動の引数 --lang=ja で画面を日本語に決める（OS の言語に依らない。英語の mac・CI の Linux でも同じ）
  const rewritten = 'echo-test/desktop の間に gnosis-echo:// の登録が書き換わりました（試される echo は GNOSIS_ECHO_UNDER_TEST で登録しないはず）';
  // 使い捨てのテスト先が試す小さなサイト（CI の中だけ。本物のサービスには当てない）。
  // 同じ PC の別の実行が立てていたら、借りずに終わるまで待つ（借りると、その実行が止めたところで移動が chrome-error になる #1223）
  const site = serveOwn('echo-test/desktop/fixture-site.mjs', FIXTURE_SITE_PORT, { label: '試験のサイト' });
  try {
    withThrowawayHome('echo-test/desktop', pick, { xvfb, keep, ...extra });
  } catch (e) {
    // テストが落ちた理由を上書きしない。登録も変わっていたら、それも出す
    if (protocolHandler() !== before) console.error(`\n${rewritten}`);
    throw e;
  } finally {
    site.stop();
  }
  if (protocolHandler() !== before) throw new Error(rewritten);
}

/** Windows の gnosis-echo:// の登録（HKCU の開くコマンド）。無ければ空。ほかの OS は見ない */
function protocolHandler() {
  if (process.platform !== 'win32') return '';
  const r = spawnSync('reg', ['query', 'HKCU\\Software\\Classes\\gnosis-echo\\shell\\open\\command', '/ve'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : '';
}

/**
 * 使い捨ての HOME で CLI の run を動かす。規約への同意と証拠をそこに置く（手元で回しても、本人の userData の同意・記録を書き換えない）。
 * xvfb が真なら xvfb-run の中で動かす。keep が真なら、落ちたときに HOME を消さずに残す（証拠のスクショ・trace を見るため）
 */
function withThrowawayHome(project, pick, { xvfb = false, keep = false, app, ai, jsonOut, evidenceOut } = {}) {
  // ai: タスクの節をアプリに聞かず claude / codex の CLI に聞く（--ai）。CLI のログインは本来の HOME にあるので、その場所を渡す
  // app: タスクの節・expectAi を頼む手元のアプリ（--app any など）。使い捨ての HOME からも手元のアプリの口を読めるようにする（読むだけ）
  const parentApps = path.join(os.homedir(), '.gnosis-echo', 'apps');
  const home = mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-dogfood-'));
  // XDG_CONFIG_HOME も向け直す（GitHub の ubuntu は ~/.config を指していて、HOME だけ替えても証拠がそちらに残る）
  const env = { ...process.env, GNOSIS_ECHO_PLAIN_NODE: '1', HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: path.join(home, '.config'), PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || browsersPath() };
  if (app) env.GNOSIS_ECHO_PARENT_APPS_DIR = parentApps;
  if (ai) env.GNOSIS_ECHO_AI_HOME = os.homedir();
  const cli = (args, viaXvfb = false, out = 'inherit') => {
    const argv = [process.execPath, 'packages/cli/dist/bin.js', ...args];
    if (viaXvfb) argv.unshift('xvfb-run', '-a');
    execFileSync(argv[0], argv.slice(1), { env, stdio: ['ignore', out, 'inherit'] });
  };
  let passed = false;
  try {
    console.log(`\n▶ gnosis-echo run ${pick.join(' ')} --project ${project}（HOME=${home}）`);
    cli(['accept-terms', '--yes']);
    // jsonOut: 結果の JSON をファイルに書く（画面での確かめが読む）。落ちたテストがあっても書き終えてから投げる
    const fd = jsonOut ? openSync(jsonOut, 'w', 0o600) : null;
    try {
      cli(['run', ...pick, '--project', project, ...(app ? ['--app', app] : []), ...(ai ? ['--ai', ai] : []), ...(jsonOut ? ['--json'] : [])], xvfb, fd ?? 'inherit');
    } finally {
      if (fd !== null) closeSync(fd);
    }
    passed = true;
  } finally {
    // evidenceOut: 通っても落ちても証拠を写し、元の HOME を home.txt に残す（画面での確かめが、結果の JSON の dir を写した先へ読み替えて紙芝居を読む #1271）
    if (evidenceOut) {
      saveEvidence(home, evidenceOut, 5, { quiet: true });
      mkdirSync(evidenceOut, { recursive: true });
      writeFileSync(path.join(evidenceOut, 'home.txt'), home);
    }
    if (!passed && process.env.ECHO_CI_EVIDENCE) saveEvidence(home, path.join(process.env.ECHO_CI_EVIDENCE, path.basename(project)));
    if (keep && !passed) console.log(`\n落ちたので証拠を残しました（上の Evidence。見終えたら消す）\nEVIDENCE_HOME=${home}`);
    else rmSync(home, { recursive: true, force: true });
  }
}

/**
 * 使い捨ての HOME の中の証拠（userData の evidence。OS ごとに置き場が違うので探す）を to へ写す。
 * CI では HOME ごと消すので、落ちたときの画面写し・録画・trace・アプリのログを Artifacts に残すため。
 * 写すのは evidence だけ（記録の DB・名前などは要らない）。写したフォルダの一覧を返す
 */
export function saveEvidence(home, to, depth = 5, { quiet = false } = {}) {
  const found = [];
  const walk = (dir, left) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.name === 'evidence') found.push(p);
      else if (left > 0) walk(p, left - 1);
    }
  };
  walk(home, depth);
  for (const dir of found) {
    const dest = path.join(to, path.relative(home, dir));
    try {
      cpSync(dir, dest, { recursive: true });
    } catch (e) {
      console.error(`証拠を写せませんでした（${dir}）: ${e.message}`);
    }
  }
  if (found.length && !quiet) console.log(`
落ちたので証拠を ${to} に写しました（CI では Artifacts の echo-test-evidence-*）`);
  return found;
}

/** Playwright のブラウザの既定の置き場（HOME を差し替える前の場所） */
function browsersPath() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'ms-playwright');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'plan') {
    const { files, ...planned } = plan(arg('--base'));
    const event = process.env.ECHO_CI_EVENT;
    const p = windowsGate(planned, {
      event,
      labels: event === 'pull_request' ? labelsFromEnv(process.env.ECHO_CI_LABELS) : [],
      windowsCode: WINDOWS_GATED.includes(event) && files.length ? windowsCodeIn(files, diffFrom(arg('--base'))) : [],
      compared: files.length > 0,
    });
    console.log(JSON.stringify(p, null, 2));
    if (p.windowsSkipped) {
      const how = event === 'pull_request'
        ? `PR に ${WINDOWS_LABEL} のラベルを付けてから次の push をするか、\`gh workflow run CI --ref <ブランチ>\` で回せます（ラベルを付けて Re-run しても、Re-run は前のラベルのままなので回りません）`
        : 'Windows に関係する変更ではないので飛ばしました。回すなら `gh workflow run CI --ref main`（手動実行は必ず Windows も回します）';
      console.log(`::notice title=Windows を飛ばしました::${how}`);
      if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Windows は回していません\n\nこの CI は Linux だけです。${how}。\n`);
      }
    }
    // Linux・Windows（macOS）は、社内の PC（セルフホストランナー）が起きていればそちら、全部止まっていれば GitHub のマシン（#1221）
    const groups = process.env.ECHO_SELF_HOSTED_GROUPS?.trim() ? process.env.ECHO_SELF_HOSTED_GROUPS.split(',').map((g) => g.trim()).filter(Boolean) : undefined;
    const { matrix, notes } = await placeRunners(testMatrix(p), { token: process.env.ECHO_RUNNER_TOKEN, org: process.env.GITHUB_REPOSITORY_OWNER, groups, visibility: process.env.ECHO_REPO_VISIBILITY });
    for (const n of notes) console.log(`::notice title=CI の回し先::${n}`);
    if (notes.length && process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 回し先\n\n${notes.map((n) => `- ${n}`).join('\n')}\n`);
    }
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `areas=${p.areas.join(',')}\n` +
          `matrix=${JSON.stringify(matrix)}\n` +
          `actionlint=${p.actionlint}\n`,
      );
    }
  } else if (cmd === 'runners') {
    // Screens など、テストの差分判定を要しないジョブにも同じ振り分けを使う
    const groups = process.env.ECHO_SELF_HOSTED_GROUPS?.trim() ? process.env.ECHO_SELF_HOSTED_GROUPS.split(',').map((g) => g.trim()).filter(Boolean) : undefined;
    const { matrix, notes } = await placeRunners({ include: [{ os: 'ubuntu-latest', group: 'screens' }] }, {
      token: process.env.ECHO_RUNNER_TOKEN, org: process.env.GITHUB_REPOSITORY_OWNER, groups, visibility: process.env.ECHO_REPO_VISIBILITY,
    });
    for (const n of notes) console.log(`::notice title=Screens の回し先::${n}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, notes.join('\n') + '\n');
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `runner=${JSON.stringify(matrix.include[0].runner ?? 'ubuntu-latest')}\n`);
  } else if (cmd === 'retry') {
    // 社内の PC で落ちた行を GitHub のマシンでやり直す（#1390）。ジョブ一覧はトークンのある前のステップが読んでファイルに置く
    const jobs = JSON.parse(readFileSync(arg('--jobs'), 'utf8'));
    const { matrix, covered, failed } = retryMatrix(JSON.parse(arg('--matrix')), Array.isArray(jobs) ? jobs : jobs.jobs);
    console.log(JSON.stringify({ matrix, covered, failed }, null, 2));
    const what = covered
      ? `社内の PC で落ちた ${failed.join('・')} を GitHub のマシンでやり直します。結果はやり直しの方で決まります`
      : `落ちた ${failed.join('・') || '（なし）'} には社内の PC 以外での失敗・取り消しがあるので、やり直しません`;
    console.log(`::notice title=社内の PC で落ちたテスト::${what}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 社内の PC で落ちたテスト\n\n${what}。\n`);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(matrix)}\ncovered=${covered}\nfailed=${failed.join(', ')}\n`);
    }
  } else if (cmd === 'run') {
    const group = arg('--group');
    if (process.argv.includes('--group') && !GROUPS.includes(group)) {
      console.error(`知らないグループ: ${group ?? '未指定'}（${GROUPS.join(' / ')}）`);
      process.exit(2);
    }
    let areas;
    if (process.argv.includes('--all')) areas = ['all'];
    else if (arg('--areas') !== undefined) areas = arg('--areas').split(',').filter(Boolean);
    else {
      const p = plan(arg('--base') ?? localBase());
      console.log(`範囲: ${p.areas.join(', ') || '（なし）'} — ${p.reason}`);
      areas = p.areas;
    }
    const unknown = areas.filter((a) => a !== 'all' && !AREAS.includes(a));
    if (unknown.length) {
      console.error(`知らない範囲: ${unknown.join(', ')}（${[...AREAS, 'all'].join(' / ')}）`);
      process.exit(2);
    }
    const failures = path.join(mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-ci-')), 'failures.jsonl');
    let failedStep = null;
    try {
      run(areas, group, failures);
    } catch (e) {
      // コマンドが落ちた（execSync の例外は status を持つ）なら、その段。それ以外（隔離の一覧の書式など）は例外の中身を出す
      const message = String(e?.message ?? e);
      if (e?.status !== undefined && lastStep) failedStep = lastStep;
      else {
        failedStep = message;
        console.error(`\n${message}`);
      }
    }
    const tests = readFailures(failures);
    if (process.env.ECHO_CI_RESULT) {
      // group: CI はグループごとに別のマシンで回すので、どのグループの結果かを残す（main-red が「その範囲を回したか」を見る）
      const result = { os: process.env.ECHO_CI_OS || process.platform, ...(group ? { group } : {}), areas, ok: !failedStep, failedStep, tested: reachedTests, tests };
      writeFileSync(process.env.ECHO_CI_RESULT, `${JSON.stringify(result, null, 2)}\n`);
    }
    if (failedStep) {
      const summary = failureSummary(tests, failedStep, mainRed());
      console.log(`\n✖ CI が落ちました\n${summary}`);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### CI が落ちました\n\n${summary}\n`);
      process.exit(1);
    }
    // 隔離中のテストがあるときは、それも最後の要約に出す（緑でも気づけるように）
    const notes = [quarantineNote, perfNote].filter(Boolean);
    console.log(`\n✔ CI の範囲はすべて通りました${notes.length ? `（${notes.join('。')}）` : ''}`);
  } else if (cmd === 'echo-test') {
    // 作っている途中で、変えた echo を echo のテストで確かめる（AGENTS.md）。要るビルドだけして、選んだテストを回す。落ちたら証拠を残す
    const target = process.argv[3];
    // --no-build は直して回し直すとき用（ビルドは自分で済ませた前提。4〜5 分の待ちを省く）
    const build = !process.argv.includes('--no-build');
    // --app <id|any>: タスクの節・expectAi を頼む手元のアプリ。--json-out <ファイル>: 結果の JSON をそこへ（画面での確かめ npm run review -- screen が使う）
    // --evidence-out <フォルダ>: 証拠（手ごとのスクショ）をそこへ写す（画面での確かめが紙芝居として残す）
    const rest = process.argv.slice(4).filter((a) => a !== '--no-build');
    const take = (name) => { const i = rest.indexOf(name); if (i < 0) return undefined; const [, v] = rest.splice(i, 2); return v; };
    const extra = { app: take('--app'), ai: take('--ai'), jsonOut: take('--json-out'), evidenceOut: take('--evidence-out') };
    const pick = echoTestPick(rest);
    if (!['desktop', 'site'].includes(target) || !pick) {
      console.error('使い方: npm run echo-test -- <desktop|site> [--test <id> ... | --tag <名> ...] [--no-build] [--app <id|any>] [--ai <claude|codex|claude,codex>] [--json-out <ファイル>] [--evidence-out <フォルダ>]');
      process.exit(2);
    }
    if (build) sh('npm run build');
    if (target === 'desktop') {
      if (build) sh('npm run build -w @gnosis-echo/desktop');
      dogfoodDesktop(pick, true, extra);
    } else dogfood(pick, true, build, extra);
  } else {
    console.error('使い方: node scripts/ci.mjs plan --base <sha> | runners | retry --matrix <json> --jobs <file> | run [--areas a,b | --all] [--base <ref>] [--group repo|runner|desktop] | echo-test <desktop|site> [--test <id> ...] [--no-build]');
    process.exit(2);
  }
}
