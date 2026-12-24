/**
 * gnosis-echo ci — 手元の PC で CI のジョブを回すときの面倒を見る（packages/ci-host）。
 *
 * 設定は <アプリのデータ>/ci-host.yaml（--config で替えられる）。使い手の固有の値（届くかを確かめる URL・
 * runner の場所）はここに書く。echo は持たない:
 *
 *   reach: [https://gitlab.example.com/api/v4/version]
 *   policy: { maxJobs: 3, busyJobs: 1, idleSeconds: 600, minBattery: 10 }
 *   gitlab: { config: ~/.gitlab-runner/config.toml, label: com.example.ci-runner, dockerSocket: ~/.colima/ci/docker.sock }
 *
 * 状態（手放した時刻・止めている期限）は同じ場所の ci-host-state.json。
 *
 * launchd への配線（runner 本体・30 秒ごとの tick・スリープ前の handoff）は `ci install` が入れる（macOS だけ）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {
  applyJobs,
  agentEnv,
  agentLabels,
  decide,
  findExecutable,
  handOff,
  installAgents,
  jobsRunning,
  keepAwake,
  policyFrom,
  readMacState,
  runnerRunning,
  planAgents,
  stillHandingOff,
  uninstallAgents,
  validLabel,
  type AgentPlan,
  type ApplyAction,
  type Decision,
  type GitLabRunner,
  type HandOffResult,
  type InstallResult,
  type Policy,
  type PolicyProblem,
} from '@gnosis-echo/ci-host';
import { t } from './i18n';

export interface CiConfig {
  reach: string[];
  policy: Policy;
  gitlab: GitLabRunner | null;
}

export interface CiState {
  /** スリープの前に手放した時刻（ミリ秒） */
  handoffAt?: number;
  /** この時刻（ミリ秒）まで拾わない */
  pausedUntil?: number;
}

/**
 * 設定に書いたパスを絶対パスにする。`~` はホーム、相対パスは設定ファイルの置き場を基準にする
 * （launchd から動かすと作業フォルダが / になり、相対パスのままでは別の場所を指すため）
 */
function resolvePath(p: string, baseDir: string): string {
  if (p === '~' || p.startsWith('~/')) return path.join(os.homedir(), p.slice(1));
  return path.resolve(baseDir, p);
}

/** 設定ファイルの中身を読む。書き方の誤りは problems に集め、読めた分で動く。baseDir は設定ファイルの置き場（相対パスの基準） */
export function parseCiConfig(text: string, baseDir: string = process.cwd()): { config: CiConfig; problems: string[] } {
  const raw = (YAML.parse(text) ?? {}) as Record<string, unknown>;
  const problems: string[] = [];
  const reach = Array.isArray(raw.reach) ? raw.reach.filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u)) : [];
  if (!reach.length) problems.push(t('reach に、CI に届くかを確かめる URL（http / https）を 1 つ以上書いてください'));
  const { policy, problems: p } = policyFrom(raw.policy);
  problems.push(...p.map(describeProblem));
  let gitlab: GitLabRunner | null = null;
  const g = raw.gitlab as Record<string, unknown> | undefined;
  if (g) {
    if (typeof g.config === 'string' && typeof g.label === 'string' && typeof g.dockerSocket === 'string') {
      gitlab = { config: resolvePath(g.config, baseDir), label: g.label, dockerSocket: resolvePath(g.dockerSocket, baseDir) };
    } else {
      problems.push(t('gitlab には config・label・dockerSocket を書いてください'));
    }
  }
  return { config: { reach, policy, gitlab }, problems };
}

export function readState(file: string): CiState {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as CiState;
  } catch {
    return {};
  }
}

function writeState(file: string, state: CiState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state));
}

/** 止めている間は 0 本。それ以外は ci-host の決め方 */
export function decideWithPause(d: Decision, state: CiState, now: number): Decision & { paused: boolean } {
  if (state.pausedUntil && state.pausedUntil > now) return { ...d, jobs: 0, paused: true };
  return { ...d, paused: false };
}

function describeProblem(p: PolicyProblem): string {
  if (p.kind === 'not-object') return t('policy は項目の組で書いてください（例: policy: { maxJobs: 3 }）');
  if (p.kind === 'unknown') return t('policy.{key} は知らない項目です', { key: p.key ?? '' });
  return t('policy.{key} は 0 以上の整数で書いてください', { key: p.key ?? '' });
}

export function describeAction(a: ApplyAction): string {
  if (a.kind === 'concurrent') return t('同時に {jobs} 本まで', { jobs: a.jobs });
  if (a.kind === 'stop') return t('runner: 走っているジョブを終えたら止める');
  return t('runner を起動');
}

const HANDOFF: Record<HandOffResult, () => string> = {
  'not-running': () => t('runner は止まっていました'),
  returned: () => t('走っているジョブを CI に返して runner を止めました'),
  killed: () => t('runner が止まらないので強制終了しました（返せなかったジョブは CI が時間切れで落とします）'),
};

/**
 * tick と handoff を、プロセスをまたいで 1 つずつにする（設定と同じ場所の ci-host.lock、フォルダを作れた方が持つ）。
 * 先に始まった tick が、handoff の後に古い状態のまま runner を起こし直さないように。
 * 持ち主が落ちて残った鍵は 60 秒で古いとみなす。waitMs 待っても取れなければ null。
 */
export async function acquireLock(lockDir: string, waitMs: number): Promise<(() => void) | null> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      return () => fs.rmSync(lockDir, { recursive: true, force: true });
    } catch (e) {
      // 置き場が無い・書けないなどは待っても直らない
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(lockDir).mtimeMs > 60_000) {
          fs.rmSync(lockDir, { recursive: true, force: true });
          continue; // 古い鍵を消したので、待たずに取り直す
        }
      } catch {
        continue; // 消えたところ。すぐ取り直す
      }
    }
    if (Date.now() >= until) return null;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const REASON: Record<Decision['code'], () => string> = {
  handoff: () => t('スリープの前にジョブを手放している'),
  unreachable: () => t('CI に届かない'),
  'low-battery': () => t('電池の残りが少ない'),
  busy: () => t('人が使っている'),
  idle: () => t('離席中'),
};

export interface CiIo {
  out: (s: string) => void;
  json: (v: unknown) => void;
  fail: (message: string) => never;
  userData: string;
}

export async function cmdCi(positional: string[], flags: Record<string, string | true>, io: CiIo): Promise<void> {
  const sub = positional[0] ?? 'status';
  const configFile = typeof flags.config === 'string' ? flags.config : path.join(io.userData, 'ci-host.yaml');
  const stateFile = path.join(path.dirname(configFile), 'ci-host-state.json');
  const asJson = flags.json === true;
  const dryRun = flags['dry-run'] === true;
  const lockDir = path.join(path.dirname(configFile), 'ci-host.lock');
  const now = Date.now();
  const state = readState(stateFile);

  if (sub === 'pause') {
    const minutes = Number(positional[1] ?? '60');
    if (!Number.isInteger(minutes) || minutes <= 0) io.fail(t('止める時間は分で渡してください（例: gnosis-echo ci pause 60）'));
    writeState(stateFile, { ...state, pausedUntil: now + minutes * 60_000 });
    return io.out(t('{minutes} 分は新しいジョブを拾いません（走っているジョブは最後まで。次の ci tick で反映）', { minutes }));
  }
  if (sub === 'resume') {
    writeState(stateFile, { ...state, pausedUntil: undefined });
    return io.out(t('止めるのをやめました（次の ci tick で反映）'));
  }

  if (!fs.existsSync(configFile)) io.fail(t('設定がありません: {file}（書き方は gnosis-echo help の ci）', { file: configFile }));
  const { config, problems } = parseCiConfig(fs.readFileSync(configFile, 'utf8'), path.dirname(path.resolve(configFile)));
  if (problems.length) io.fail(problems.join('\n'));

  if (sub === 'install' || sub === 'uninstall') return installCmd(sub, config, path.resolve(configFile), { dryRun, asJson }, io);

  if (sub === 'handoff') {
    // 印を先に置く（この後の tick は何もしない）。そのうえで、走っている最中の tick が反映し終えるのを待ってから止める。
    // macOS がスリープを待つのは 30 秒ほどなので、鍵は 8 秒だけ待ち、取れなくても止める
    writeState(stateFile, { ...state, handoffAt: now });
    const release = await acquireLock(lockDir, 8_000);
    try {
      if (!config.gitlab) return asJson ? io.json({ handoff: 'no-runner' }) : io.out(t('GitLab の runner は設定されていない'));
      const result = await handOff(config.gitlab);
      return asJson ? io.json({ handoff: result }) : io.out(HANDOFF[result]());
    } finally {
      release?.();
    }
  }
  if (sub !== 'status' && sub !== 'tick') io.fail(t('ci の後ろに書けるのは status・tick・handoff・install・uninstall・pause・resume です: {sub}', { sub }));

  // 時間のかかる読み取り（CI に届くか・ジョブのコンテナ）は鍵の外で。鍵の中は状態ファイルを読んで
  // launchctl を呼ぶだけにして、handoff が鍵を待つ 8 秒より十分短くする
  const host = await readMacState(config.reach);
  const g = config.gitlab;
  const jobs = g ? await jobsRunning(g) : false;
  const release = sub === 'tick' ? await acquireLock(lockDir, 15_000) : null;
  if (sub === 'tick' && !release) io.fail(t('ほかの ci tick / handoff が終わらないので、今回は何もしません'));
  let d: ReturnType<typeof decideWithPause>;
  let running = false;
  const done: ApplyAction[] = [];
  try {
    // 鍵を取ってから状態を読み直す（待っている間に handoff の印が置かれたかもしれない）
    const fresh = readState(stateFile);
    const at = Date.now();
    d = decideWithPause(decide({ ...host, handingOff: stillHandingOff(fresh.handoffAt ?? null, at) }, config.policy), fresh, at);
    running = g ? await runnerRunning(g) : false;
    // 手放している最中は何もしない（runner がジョブの失敗を CI に伝え終える前に止めない）
    // 起こす直前にも印を読み直す（launchctl が固まって handoff が鍵を待ちきれなかったとき、手放した runner を起こさない）
    const mayStart = () => !stillHandingOff(readState(stateFile).handoffAt ?? null, Date.now());
    if (sub === 'tick' && g && d.code !== 'handoff') done.push(...(await applyJobs(g, d.jobs, { dryRun, mayStart })));
  } finally {
    release?.();
  }
  // 0 本でも、走っているジョブは最後まで走らせるので放置のスリープを止める
  if (sub === 'tick' && jobs && !dryRun) keepAwake(90);
  const why = d.paused ? t('止めている（{until} まで）', { until: new Date(readState(stateFile).pausedUntil ?? 0).toLocaleTimeString() }) : REASON[d.code]();
  if (asJson) return io.json({ jobs: d.jobs, code: d.paused ? 'paused' : d.code, host, runnerRunning: running, jobsRunning: jobs, done: done.map(describeAction), actions: done });
  const power = host.onAc ? t('電源') : t('電池 {n}%', { n: host.battery ?? '?' });
  io.out(t('{jobs} 本まで拾う: {why}（{power}・無操作 {idle} 秒）', { jobs: d.jobs, why, power, idle: Math.round(host.idleSeconds) }));
  if (host.sleepDisabled) io.out(t('この PC はスリープしない設定なので、蓋を閉じてもジョブは続きます（スリープ前の手放しは起きません）'));
  if (g) io.out(t('GitLab の runner: {state}', { state: running ? (jobs ? t('ジョブを実行中') : t('待機中')) : t('止まっている') }));
  for (const a of done) io.out(`  ${describeAction(a)}`);
}

const ROLE: Record<AgentPlan['role'], () => string> = {
  runner: () => t('runner 本体（tick が起こす・止める）'),
  tick: () => t('30 秒ごとの ci tick'),
  sleep: () => t('スリープの前の ci handoff（sleepwatcher）'),
};

const RESULT: Record<InstallResult['result'], () => string> = {
  same: () => t('同じ中身で入っている'),
  installed: () => t('入れた'),
  failed: () => t('launchd が受け付けない'),
};

/**
 * Homebrew の node は process.execPath が版ごとの Cellar の中を指し、node を上げると消える。同じ実体を指す
 * bin の置き場（/opt/homebrew/bin/node など）があればそちらを launchd に書く
 */
function stableExecPath(exec: string): string {
  if (!exec.includes('/Cellar/')) return exec;
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin']) {
    const p = path.join(dir, path.basename(exec));
    try {
      if (fs.realpathSync(p) === fs.realpathSync(exec)) return p;
    } catch {
      /* 次へ */
    }
  }
  return exec;
}

const AGENTS_DIR = () => path.join(os.homedir(), 'Library', 'LaunchAgents');

/** `ci install` / `ci uninstall`: launchd に runner 本体・tick・handoff を入れる・外す（macOS だけ）。うまくいかなければ非ゼロで終える */
async function installCmd(sub: 'install' | 'uninstall', config: CiConfig, configFile: string, o: { dryRun: boolean; asJson: boolean }, io: CiIo): Promise<void> {
  if (process.platform !== 'darwin') io.fail(t('ci install / uninstall は macOS（launchd）だけに対応しています'));
  const g = config.gitlab;
  if (!g) io.fail(t('設定に gitlab がないので、入れるものがありません'));
  if (!validLabel(g.label)) io.fail(t('gitlab.label は英数字と . - _ だけで書いてください（launchd のラベルと plist の名前になる）: {label}', { label: g.label }));
  if (sub === 'uninstall') {
    const labels = Object.values(agentLabels(g.label));
    if (o.dryRun) return o.asJson ? io.json({ remove: labels }) : io.out(t('外すもの: {labels}', { labels: labels.join(', ') }));
    const r = await uninstallAgents(g.label, AGENTS_DIR());
    if (o.asJson) io.json(r);
    else io.out(r.removed.length ? t('launchd から外しました: {labels}（runner の登録はそのまま）', { labels: r.removed.join(', ') }) : t('入っていませんでした'));
    if (r.left.length) io.fail(t('launchd に残っています: {labels}（launchctl bootout gui/<uid>/<ラベル> で外す）', { labels: r.left.join(', ') }));
    return;
  }
  const dirs = (process.env.PATH ?? '').split(':').filter(Boolean).concat('/opt/homebrew/bin', '/usr/local/bin');
  const runner = findExecutable('gitlab-runner', dirs);
  if (!runner) io.fail(t('gitlab-runner が見つかりません（brew install gitlab-runner）'));
  const sleepwatcher = findExecutable('sleepwatcher', ['/opt/homebrew/sbin', '/usr/local/sbin']);
  const plans = planAgents({
    label: g.label,
    runnerConfig: g.config,
    gitlabRunner: runner,
    cli: [stableExecPath(process.execPath), path.resolve(process.argv[1] ?? '')],
    configFile,
    env: agentEnv(process.env),
    logDir: path.join(os.homedir(), 'Library', 'Logs', 'gnosis-echo-ci'),
    sleepwatcher,
  });
  const noSleep = () => {
    if (!sleepwatcher && !o.asJson) io.out(t('sleepwatcher がないので、スリープ前の手放しは入れていません（brew install sleepwatcher の後に入れ直す）'));
  };
  if (o.dryRun) {
    if (o.asJson) {
      return io.json({ agents: plans.map((p) => ({ label: p.label, role: p.role, file: path.join(AGENTS_DIR(), `${p.label}.plist`), args: p.args, env: Object.keys(p.env) })), sleepwatcher: !!sleepwatcher });
    }
    for (const p of plans) {
      io.out(`${path.join(AGENTS_DIR(), `${p.label}.plist`)}: ${ROLE[p.role]()}`);
      io.out(`  ${p.args.join(' ')}`);
      io.out(`  ${t('環境変数: {keys}', { keys: Object.keys(p.env).join(', ') })}`);
    }
    return noSleep();
  }
  const results = await installAgents(plans, AGENTS_DIR());
  if (o.asJson) io.json({ agents: results, sleepwatcher: !!sleepwatcher });
  else for (const r of results) io.out(`${r.label}: ${ROLE[r.role]()} — ${RESULT[r.result]()}`);
  noSleep();
  const failed = results.filter((r) => r.result === 'failed').map((r) => r.label);
  if (failed.length) io.fail(t('launchd が受け付けませんでした: {labels}（~/Library/Logs/gnosis-echo-ci/ と launchctl print gui/<uid>/<ラベル> を見る）', { labels: failed.join(', ') }));
}
