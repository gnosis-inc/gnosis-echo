// 性能の約束（設計書「PR・CI の規律」E2）。起動時間・main プロセスの詰まり・メモリ・CLI の起動を測り、予算と比べる。
//
//   node scripts/perf.mjs [--runs 3]   先に npm run build と npm run build -w @gnosis-echo/desktop
//
// 本物のアプリ（apps/desktop の out/。開発起動で、配布版の asar・署名の分は入らない）を、使い捨ての userData と HOME で起動して測る。
// HOME も分けるのは、アプリが ~/.gnosis-echo/apps に「ここで動いている」を書き、手元の CLI・AI の操作が測定用のアプリへ流れるのを防ぐため。
// main の詰まりは、アプリの一番最初から見張る（apps/desktop/src/main/app/perf-probe.ts、GNOSIS_ECHO_PERF=1 のときだけ動く）。
// 予算は scripts/perf-budget.json。今は止めずに知らせるだけ（mode: advisory）。測れない環境では測らずに知らせる。
// ばらつくので、何回か測った真ん中の値と比べ、一番悪い値も並べる。初回起動（空の userData）の値で、データが溜まった人の起動ではない。
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BUDGET = path.join(ROOT, 'scripts/perf-budget.json');

export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN;
}

/** 測った値（回ごと）を予算と比べる */
export function compare(runs, budget) {
  return Object.entries(budget.metrics).map(([key, m]) => {
    const values = runs.map((r) => r[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
    const value = median(values);
    // 測れなかった（値が無い）ものは、超えていないことにしない
    return { key, label: m.label, budget: m.budget, value, worst: values.length ? Math.max(...values) : NaN, missing: !values.length, over: values.length > 0 && value > m.budget };
  });
}

const show = (v) => (Number.isNaN(v) ? '—' : String(Math.round(v)));

export function table(rows) {
  return [
    '| 測るもの | 真ん中の値 | 一番悪い値 | 予算 | |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.label} | ${r.missing ? '測れなかった' : show(r.value)} | ${show(r.worst)} | ${r.budget} | ${r.over ? '⚠ 超えた' : r.missing ? '⚠ 測れなかった' : ''} |`),
  ].join('\n');
}

/** --runs は 1 以上の整数（0 や数字でないものを、測らないまま「問題なし」にしない） */
export function runsFrom(argv) {
  const i = argv.indexOf('--runs');
  if (i < 0) return 3;
  const n = Number(argv[i + 1]);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--runs は 1 以上の整数です（${argv[i + 1]}）`);
  return n;
}

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what}が ${ms / 1000} 秒で終わらなかった`)), ms).unref())]);

/** 起動して、ウィンドウが出るまで・その後 3 秒の詰まり・メモリを測る（使い捨ての userData） */
async function measureApp() {
  const { _electron } = createRequire(path.join(ROOT, 'packages/runner/package.json'))('playwright');
  const home = mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-perf-'));
  const userData = path.join(home, 'userData');
  const env = {
    ...process.env,
    GNOSIS_ECHO_PERF: '1',
    // HOME ごと分ける（~/.gnosis-echo/apps への登録で、手元の CLI・AI の操作が測定用のアプリへ流れないように）
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    // ブラウザは今の置き場のまま（HOME を変えると、足りないブラウザを裏で揃え始めて測定が乱れる）
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || browsersPath(),
  };
  const started = Date.now();
  const app = await _electron.launch({ cwd: path.join(ROOT, 'apps/desktop'), args: ['.', `--user-data-dir=${userData}`, '--background-window'], env, timeout: 60_000 });
  try {
    // 使い捨ての userData が本当に効いているか（効かなければ、手元のデータに触れているので止める）
    const used = await app.evaluate(({ app }) => app.getPath('userData'));
    if (realpathSync(used) !== realpathSync(userData)) throw new Error(`使い捨ての userData が効いていません（${used}）`);
    const win = await app.firstWindow({ timeout: 60_000 });
    // 最初の画面が描かれるまで（HTML の読み込み完了ではなく、中身が見えた時点）
    await win.waitForSelector('#root > *', { state: 'visible', timeout: 60_000 });
    const startupMs = Date.now() - started;
    await new Promise((r) => setTimeout(r, 3000));
    const m = await app.evaluate(({ app }) => ({
      mainLagMs: globalThis.__gnosisEchoPerf?.maxLagMs ?? NaN,
      memoryMB: app.getAppMetrics().reduce((sum, p) => sum + p.memory.workingSetSize, 0) / 1024,
    }));
    return { startupMs, ...m };
  } finally {
    await withTimeout(app.close(), 15_000, 'アプリの終了').catch(() => app.process()?.kill('SIGKILL'));
    rmSync(home, { recursive: true, force: true });
  }
}

/** Playwright のブラウザの既定の置き場（HOME を差し替える前の場所） */
function browsersPath() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'ms-playwright');
}

function measureCli() {
  const bin = path.join(ROOT, 'packages/cli/dist/bin.js');
  const times = [];
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    execFileSync(process.execPath, [bin, '--help'], { stdio: 'ignore', timeout: 30_000, env: { ...process.env, GNOSIS_ECHO_PLAIN_NODE: '1' } });
    times.push(performance.now() - t);
  }
  return median(times);
}

/** 画面の無い Linux では xvfb-run の中で自分を回し直す。無ければ測れない */
function needsDisplay() {
  return process.platform === 'linux' && !process.env.DISPLAY;
}

async function main() {
  const runsWanted = runsFrom(process.argv);
  // Windows の開発起動は gnosis-echo:// の登録を書き換えるので、手元の開発版を壊さないよう測らない
  if (process.platform === 'win32') {
    console.log('Windows ではアプリの性能は測りません（開発起動が gnosis-echo:// の登録を書き換えるため）');
    return;
  }
  const electron = createRequire(path.join(ROOT, 'apps/desktop/package.json'))('electron');
  if (typeof electron !== 'string' || !existsSync(electron)) throw new Error('Electron の本体がありません（node node_modules/electron/install.js で入れる）');
  if (needsDisplay()) {
    if (spawnSync('which', ['xvfb-run']).status !== 0) {
      console.log('画面が無く xvfb-run も無いので、アプリの性能は測りません');
      return;
    }
    const r = spawnSync('xvfb-run', ['-a', process.execPath, ...process.argv.slice(1)], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
  }
  const budget = JSON.parse(readFileSync(BUDGET, 'utf8'));
  const runs = [];
  for (let n = 0; n < runsWanted; n++) {
    const r = await withTimeout(measureApp(), 3 * 60_000, 'アプリの測定');
    runs.push({ ...r, cliStartMs: measureCli() });
    console.log(`  ${n + 1}/${runsWanted}: 起動 ${Math.round(r.startupMs)}ms・詰まり ${Math.round(r.mainLagMs)}ms・メモリ ${Math.round(r.memoryMB)}MB`);
  }
  const rows = compare(runs, budget);
  const text = table(rows);
  console.log(`\n${text}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 性能の約束（${budget.mode}）\n\n${text}\n`);
  const bad = rows.filter((r) => r.over || r.missing);
  if (bad.length) {
    const what = bad.map((r) => `${r.label}${r.missing ? '（測れなかった）' : ''}`).join('、');
    console.log(`\n⚠ 予算を超えた・測れなかったもの: ${what}（${budget.mode === 'advisory' ? '今は止めません' : '止めます'}）`);
    // GitHub では注釈にも出す（長いログに埋もれないように）
    if (process.env.GITHUB_ACTIONS) console.log(`::warning title=性能の約束::${what}`);
    if (budget.mode !== 'advisory') process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    // 測る仕組みが壊れたら、それは知らせる（advisory でも黙らない）
    console.error(`性能を測れませんでした: ${e.message}`);
    process.exit(1);
  });
}
