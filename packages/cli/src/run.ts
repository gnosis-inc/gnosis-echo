import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appsSharingUserData,
  DEFAULT_ACCOUNT,
  Project,
  RecordStore,
  queueResults,
  resultsStatus,
  sendResults,
  actorOf,
  appUserDataDir,
  currentEdition,
  editionUserData,
  createLineSplitter,
  definitionSnapshotSync,
  evidenceLocation,
  evidenceOfCaseDir,
  classifyFailure,
  needsCounts,
  formatMB,
  hostOf,
  loadOrCreateIdentity,
  mbToBytes,
  migrateLegacyRuns,
  newRunId,
  projectKeyOf,
  pruneRuns,
  requireRunnable,
  sessionKeys,
  type ImportSummary,
  warmupTarget,
  type CaseResult,
  type RunnerEvent,
  type ControlJudgeQuestion,
  type ControlJudgeVerdict,
  type StepRecord,
  type TaskReply,
  type TaskTurn,
  runItemKey,
  type Device,
  netProxyEnv,
  openNetRelay,
  proxiedFetch,
  resolveNetBin,
  type NetRelay,
  callApp,
  cliRunsQuotaMB,
  listRunningApps,
  noteCliTarget,
  type ControlLink,
} from '@gnosis-echo/core';
import { t } from './i18n';

/** 走らせる 1 件。テスト（tests/ の操作と確認の DAG）か、遷移図の操作 1 件（節 1 つのテストとして走る）。 */
export interface RunTarget {
  id: string;
  /**
   * 中で使うアカウント id → ログイン状態（storageState JSON）の場所。
   * 無いアカウントはログイン無しで開く。account は表示・記録用（最初のアカウント）。
   */
  graph: { storages: Record<string, string>; account: string };
  /** 遷移図の操作 1 件（id は手の id。ランナーには --hand で渡す） */
  hand?: boolean;
  /** 走らせる端末。無ければ端末に依らないテスト（全部の節が端末を決めている） */
  device?: Device;
}

/** 1テストの実行結果（CLI が集約した形）。 */
export interface CaseOutcome {
  /** 実行の 1 件の名前（runItemKey。PC ならテストの id のまま） */
  caseId: string;
  /** テスト（か操作）の id */
  testId: string;
  /** 走らせた端末（無ければ端末に依らないテスト） */
  device?: Device;
  title: string;
  /** テスト（tests/）として走らせたか。false なら遷移図の操作 1 件 */
  test: boolean;
  /** 誰として（テストなら最初のアカウント） */
  account: string;
  status: 'passed' | 'failed' | 'error';
  /** やり直し（--retries）を含めて走らせた回数。やり直していなければ無い */
  attempts?: number;
  /** やり直して通った（成功だが不安定） */
  flaky?: true;
  steps: StepRecord[];
  /** テストの実行: 節ごとの結果（result.json から） */
  units?: CaseResult['units'];
  /** 後始末（必ず実行）で落ちた手があった（result.json から） */
  finallyFailed?: boolean;
  /** テストの実行: 機能ごとの結果（confirmed / failed / unverified） */
  features?: CaseResult['features'];
  /** テストの実行: この実行で使った値（作ったものの名前） */
  values?: CaseResult['values'];
  /** 結果ディレクトリ（録画・trace・スクショの置き場）。 */
  dir?: string;
  /** ランナーからの人向けログ（異常終了時のスタック等）。 */
  logs: string[];
}

export interface RunOptions {
  project: Project;
  targets: RunTarget[];
  runId?: string;
  /** awaitUser ステップに対して自動で「続行」を送る（無人実行用）。 */
  autoContinue?: boolean;
  /**
   * awaitUserInput（2段階認証コード等）の値をここから受け取る。
   *   inputValue … 最初から分かっている場合に直接渡す
   *   inputFile  … 待っている間に人がこのファイルへ書き込む（Discord 越しの受け渡しに使う）
   * どちらも無く TTY なら端末で聞く。無人かつ受け取り口が無ければ中断する。
   */
  inputValue?: string;
  inputFile?: string;
  /** 落ちたテストをやり直す最大回数（0 か無ければやり直さない）。通ったら成功かつ flaky */
  retries?: number;
  /** 実行記録の名前（runs.label）。どのタグで回したか等、選び方を残す */
  label?: string;
  /** expectAi の判断を頼む口（動いているアプリの AI）。無ければランナーは expectAi を理由つきで失敗にする */
  judgeCheck?: (q: ControlJudgeQuestion) => Promise<ControlJudgeVerdict>;
  /** タスクの節の次の手を聞く口（動いているアプリの AI）。無ければランナーはタスクの節を「AI につながらない」で失敗にする */
  taskTurn?: (turn: TaskTurn) => Promise<TaskReply>;
  /** タスクの節を走らせない（アプリの無い CI 用。その節と、それに頼る節は回していないになる） */
  skipTasks?: boolean;
  /**
   * 動いている echo のアプリのタブで走らせる口（runner --attach）。テスト 1 件ごとに呼び（accounts = このテスト先のアカウント。
   * 保存の無いアカウントもアプリのセッションで開ける）、つなげたらそのタブを中継してもらう。
   * null（アプリが無い・断られた）ならいままでどおり自前のブラウザで走らせる
   */
  linkTabs?: (title: string, accounts: string[]) => Promise<ControlLink | null>;
  /** ランナーに足す環境変数（echo の鍵の箱のテストの秘密。GNOSIS_ECHO_SECRET_<名前> など） */
  runnerEnv?: Record<string, string>;
  /** 進捗をその都度呼ぶ（人向け表示用）。--json のときは呼ばない。 */
  onEvent?: (caseId: string, event: RunnerEvent) => void;
  /** project.yaml の net の中継口（{@link openRunNet}）。ランナーのブラウザと起動の確認がここを通る */
  net?: NetRelay;
}

/** CLI の echo-net の候補: 束ねた CLI（アプリの Resources/runner/cli.cjs・Linux の tar.gz の lib/cli.cjs）の 1 つ上の net/ */
function cliNetBins(): string[] {
  const entry = process.argv[1];
  return entry ? [path.join(path.dirname(entry), '..', 'net')] : [];
}

/**
 * テスト先が接続（project.yaml の net）を使うなら、その中継口を開く。無い・つながらないなら NetError
 * （テストを始めずに理由を言って止まる。テストの失敗にしない）。使わないなら undefined（今までどおり OS の道）
 */
export async function openRunNet(project: Project): Promise<NetRelay | undefined> {
  const name = project.readConfig().net;
  if (!name) return undefined;
  return openNetRelay(appUserDataDir(), name, { bin: resolveNetBin(cliNetBins()) });
}

/**
 * デスクトップアプリが保存したログイン状態の置き場。アプリ（Electron）の userData と
 * 同じ規則で、使っている版（配布版・開発版）のものに解決する: sessions/<プロジェクト絶対パスの sha1 先頭16桁>/<accountId>.json。
 * GNOSIS_ECHO_SESSIONS_DIR で明示もできる（別マシンからコピーして使う等）。
 */
export function appSessionsDir(): string {
  if (process.env.GNOSIS_ECHO_SESSIONS_DIR) return process.env.GNOSIS_ECHO_SESSIONS_DIR;
  return path.join(editionUserData(currentEdition()), 'sessions');
}

export function sessionPathFor(project: Project, accountId: string): string {
  // git 管理下ならブランチ（worktree）をまたいで同じキーになる。旧キー（絶対パス）の
  // フォルダしか無ければそれを読む（アプリが開けば新キーへ移してくれる）
  const { key, legacy } = sessionKeys(project.root);
  const dir = path.join(appSessionsDir(), key);
  const legacyDir = path.join(appSessionsDir(), legacy);
  const use = key !== legacy && !fs.existsSync(dir) && fs.existsSync(legacyDir) ? legacyDir : dir;
  return path.join(use, `${accountId}.json`);
}

/**
 * ランナーの実体を探す。
 * 開発時はワークスペースの dist、配布時は同梱された runner.cjs。
 * GNOSIS_ECHO_RUNNER で明示指定もできる（配置を変えた環境の逃げ道）。
 */
export function resolveRunnerEntry(): string {
  const fromEnv = process.env.GNOSIS_ECHO_RUNNER;
  if (fromEnv) {
    if (!fs.existsSync(fromEnv)) {
      throw new Error(t('GNOSIS_ECHO_RUNNER が指す先が見つかりません: {path}', { path: fromEnv }));
    }
    return fromEnv;
  }
  const here = __dirname; // dist/（同梱時は Resources/runner/）
  // dist を bundle より先に見る。bundle は配布用に固めた成果物で、開発中は古くなりがち
  // （実際に、古い bundle が新しいスキーマの YAML を弾いて ZodError になった）。
  // 配布物には dist が入らないので、その環境では bundle が使われる。
  const candidates = [
    // アプリ同梱: Resources/runner/cli.cjs の隣に runner.cjs がある
    path.resolve(here, 'runner.cjs'),
    path.resolve(here, '../../runner/dist/index.js'),
    path.resolve(here, '../../runner/bundle/runner.cjs'),
    // モノレポ（npm workspaces のシンボリックリンク経由）
    path.resolve(here, '../node_modules/@gnosis-echo/runner/dist/index.js'),
    path.resolve(here, '../../../node_modules/@gnosis-echo/runner/dist/index.js'),
    path.resolve(here, '../../../packages/runner/dist/index.js'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(
      t('ランナーが見つかりません。`npm run build` を実行してください。\n探した場所:') + '\n' +
        candidates.map((c) => `  ${c}`).join('\n'),
    );
  }
  return found;
}

/**
 * 今ある操作（cases/ の木）を遷移図の手に移す（runner の --import-cases）。道ごとに根から再生するので数分かかる。
 * storages はアカウント id → 保存済みログイン状態。終わると要約、開始画面がログイン画面なら例外。
 */
export function importCasesViaRunner(
  project: Project,
  storages: Record<string, string>,
  opts: { keepCases?: boolean; onEvent?: (event: RunnerEvent) => void } = {},
): Promise<ImportSummary> {
  const entry = resolveRunnerEntry();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-import-'));
  const file = path.join(dir, 'storages.json');
  fs.writeFileSync(file, JSON.stringify(storages), 'utf8');
  const args = [entry, '--workspace', project.root, '--import-cases', '--storages', file];
  if (opts.keepCases) args.push('--keep-cases');
  const child = spawn(process.execPath, args, { env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const logs: string[] = [];
  let done: Extract<RunnerEvent, { type: 'import:done' }> | null = null;
  return new Promise<ImportSummary>((resolve, reject) => {
    child.stdout.on(
      'data',
      createLineSplitter((line) => {
        try {
          const event = JSON.parse(line) as RunnerEvent;
          if (event.type === 'import:done') done = event;
          else if (event.type === 'log') logs.push(event.message);
          opts.onEvent?.(event);
        } catch {
          logs.push(line);
        }
      }),
    );
    child.stderr.on('data', (c: Buffer) => logs.push(c.toString()));
    child.on('error', (e) => reject(new Error(t('ランナーを起動できません: {error}', { error: e.message }))));
    child.on('close', () => {
      fs.rmSync(dir, { recursive: true, force: true });
      if (!done) return reject(new Error(t('移し替えが途中で終わりました: {logs}', { logs: logs.slice(-3).join(' / ').slice(0, 300) })));
      if (done.loginWall || !done.summary) return reject(new Error(t('開始画面がログイン画面だったので、何も移していません。先にアプリの「アカウント」でログインを保存してください')));
      resolve(done.summary);
    });
  });
}

/** 1テストを子プロセスで実行し、イベントを集約する。 */
/** 手での操作（awaitUser）を echo のタブで待つ上限 */
const HUMAN_WAIT_MS = 10 * 60_000;
/** アプリへ流す runner の知らせ（タブの中継と、AI の欄の行に出すもの。画面の写し・AI への問いは流さない） */
const LINKED_EVENTS = new Set(['tab:open', 'tab:close', 'tab:use', 'cdp:out', 'step:start', 'step:end', 'step:human', 'await:user', 'await:input', 'await:login', 'await:login:end', 'run:end']);

async function runOne(
  entry: string,
  opts: RunOptions,
  target: RunTarget,
  runId: string,
): Promise<CaseOutcome> {
  const { project } = opts;
  const caseId = runItemKey(target.id, target.device);
  const outcome: CaseOutcome = {
    caseId,
    testId: target.id,
    ...(target.device ? { device: target.device } : {}),
    title: target.id,
    test: !target.hand,
    account: target.graph.account,
    status: 'error',
    steps: [],
    logs: [],
  };

  const link = opts.linkTabs ? await opts.linkTabs(runItemKey(target.id, target.device), [...new Set([DEFAULT_ACCOUNT, ...project.readConfig().accounts.map((a) => a.id)])]).catch(() => null) : null;
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.runnerEnv, ...(opts.net ? netProxyEnv(opts.net) : {}) };
    const args = [entry, '--workspace', project.root, '--run', runId, '--runs-dir', project.runsDir];
    // アカウント id → ログイン状態の場所（中身は場所だけ）。アプリと同じく、そのテストの結果フォルダに置く
    const dir = project.caseResultDir(runId, caseId);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'accounts.json');
    fs.writeFileSync(file, JSON.stringify(target.graph.storages), 'utf8');
    // --relogin: 切れたログイン状態は、保存したログイン（自動が入）でログインし直してから走らせる（人には聞かない）
    // --no-live: CLI は実況の画面の写しを映さない。写しを撮り続けると、遅い機械（CI の Windows）で本編の操作が待たされ時間切れになる（#1046）
    args.push(target.hand ? '--hand' : '--test', target.id, '--storages', file, '--relogin', '--no-live');
    if (target.device) args.push('--device', target.device);
    if (opts.judgeCheck) args.push('--judge-check');
    if (opts.skipTasks) args.push('--skip-tasks');
    else if (opts.taskTurn) args.push('--task-agent');
    // echo のアプリのタブで走らせる（ブラウザを自分で立てない。人は echo の窓でそのまま見られる）
    if (link) args.push('--attach');
    // 手での操作は echo のタブで受ける（待たずに進める --auto-continue なら、今までどおり人のセッションに触れない）
    if (link && !opts.autoContinue) args.push('--human-on-tab');
    const child = spawn(process.execPath, args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    // ランナーが死んだ直後に書くと EPIPE になる
    child.stdin?.on('error', () => undefined);
    if (link) {
      link.onMessage((m) => {
        if (child.exitCode === null && !child.stdin?.destroyed) child.stdin?.write(JSON.stringify(m) + '\n');
      });
      link.onClose(() => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        outcome.logs.push(t('echo のアプリとのつながりが切れたので、テストを止めました'));
        child.kill();
      });
    }

    let humanTimer: NodeJS.Timeout | undefined;
    /** このテストが echo のタブで走っているか（自分でログインするテストなどは、つないでいても自前のブラウザ） */
    let onTab = false;
    const feed = createLineSplitter((line) => {
      let event: RunnerEvent;
      try {
        event = JSON.parse(line) as RunnerEvent;
      } catch {
        outcome.logs.push(line);
        return;
      }
      if (event.type === 'tab:open') onTab = true;
      // --auto-continue なら人を待たないので、アプリにも待っていると出さない
      if (link && LINKED_EVENTS.has(event.type) && !(event.type === 'await:user' && (opts.autoContinue || !onTab))) link.send(event);
      // 手での操作が終わって次の手に進んだ・終わった
      if (event.type === 'step:start' || event.type === 'step:end' || event.type === 'run:end') clearTimeout(humanTimer);
      if (event.type === 'cdp:out') return;
      opts.onEvent?.(caseId, event);
      switch (event.type) {
        case 'run:start':
          outcome.title = event.title;
          break;
        case 'step:end':
          outcome.steps.push(event.record);
          break;
        case 'await:input': {
          // 値は outcome にも logs にも残さない（証跡に混ぜない）。
          const send = (value: string) => {
            child.stdin?.write(JSON.stringify({ type: 'user:input', value }) + '\n');
          };
          if (opts.inputValue) {
            send(opts.inputValue);
            break;
          }
          if (opts.inputFile) {
            outcome.logs.push(
              t('値の入力を待っています: {prompt}', { prompt: event.prompt }) +
                '\n' +
                t('  → {file} に書き込んでください（{sec}秒以内）', { file: opts.inputFile, sec: Math.round(event.timeoutMs / 1000) }),
            );
            void waitForFileValue(opts.inputFile, event.timeoutMs).then((value) => {
              if (value) send(value);
              // 空（時間切れ）のときは何も送らない。ランナー側も時間切れで失敗する。
            });
            break;
          }
          if (process.stdin.isTTY) {
            void askOnTty(event.prompt).then((value) => {
              if (value) send(value);
            });
            break;
          }
          outcome.logs.push(
            t('awaitUserInput で値が必要です（{prompt}）。--input-file <パス> か --input <値> を指定してください。', { prompt: event.prompt }),
          );
          child.kill();
          break;
        }
        case 'await:user':
          if (opts.autoContinue) {
            child.stdin?.write(JSON.stringify({ type: 'user:continue' }) + '\n');
          } else if (link && onTab) {
            // 人は echo のタブで操作して、お知らせの「続ける」を押す（アプリが user:continue を返す）
            clearTimeout(humanTimer);
            humanTimer = setTimeout(() => {
              outcome.logs.push(t('{n} 分のうちに手での操作が終わりませんでした: {message}', { n: Math.round(HUMAN_WAIT_MS / 60_000), message: event.message }));
              child.kill();
            }, HUMAN_WAIT_MS);
          } else {
            // 普段の出力はログの 1 行目だけを出すので、どうすればよいかは別の行にする
            outcome.logs.push(
              t('awaitUser でブロックしています（index={index}）: {message}', { index: event.index, message: event.message }),
              link ? t('自分でログインするテスト・ダウンロードを受け取るテスト・タスクの節のあるテストは echo のタブで走らないので、CLI では人が操作できません。アプリの中で実行してください。無人で流すには --auto-continue を付けてください（手動操作は行われません）。') : t('人が操作するなら、echo のアプリでこのテスト先を開いてから流し直してください（echo のタブで操作できます）。無人で流すには --auto-continue を付けてください（手動操作は行われません）。'),
            );
            child.kill();
          }
          break;
        case 'judge:check': {
          // 画面の写しと文字はアプリの AI に渡すだけで、出力にも記録にも出さない
          const { type: _type, id, ...question } = event;
          void (opts.judgeCheck?.(question) ?? Promise.resolve<ControlJudgeVerdict>({ points: [], error: t('AI に頼む口がありません') }))
            .catch((e: unknown): ControlJudgeVerdict => ({ points: [], error: e instanceof Error ? e.message : String(e) }))
            .then((v) => {
              if (child.exitCode === null) child.stdin?.write(JSON.stringify({ type: 'judge:checked', id, ...v }) + '\n');
            });
          break;
        }
        case 'task:turn': {
          // 画面の写しと読み取りはアプリの AI に渡すだけで、出力にも記録にも出さない
          void (opts.taskTurn?.(event.turn) ?? Promise.resolve<TaskReply>({ error: t('AI に頼む口がありません'), reason: 'app-not-running' }))
            .catch((e: unknown): TaskReply => ({ error: e instanceof Error ? e.message : String(e), reason: 'app-not-running' }))
            .then((reply) => {
              if (child.exitCode === null) child.stdin?.write(JSON.stringify({ type: 'task:reply', id: event.id, reply }) + '\n');
            });
          break;
        }
        case 'run:end':
          outcome.status = event.status;
          outcome.dir = event.dir;
          break;
        case 'log':
          outcome.logs.push(event.message);
          break;
        default:
          break;
      }
    });

    child.stdout?.on('data', feed);
    child.stderr?.on('data', (d: Buffer) => outcome.logs.push(d.toString().trimEnd()));
    child.on('error', (e) => {
      outcome.logs.push(t('ランナーを起動できませんでした: {error}', { error: e.message }));
      link?.close();
      resolve(outcome);
    });
    child.on('close', (code) => {
      clearTimeout(humanTimer);
      link?.close();
      // run:end が来ていれば status はそれを使う。来ていなければ異常終了。
      if (outcome.status === 'error' && code === 0) outcome.status = 'passed';
      resolve(outcome);
    });
  });
}

/**
 * やり直す前に、落ちた回の結果（result.json・steps/ の画像・録画・trace など）を attempt-<n>/ へ丸ごと移す。
 * 次の回は同じ名前で書き直すので、移さないと落ちた回の証拠が上書きで消える。accounts.json（次の回も使う）は残す
 */
function keepAttempt(dir: string, n: number): boolean {
  try {
    const dest = path.join(dir, `attempt-${n}`);
    fs.mkdirSync(dest, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      if (name === 'accounts.json' || /^attempt-\d+$/.test(name)) continue;
      fs.renameSync(path.join(dir, name), path.join(dest, name));
    }
    return true;
  } catch {
    // 移せなかった（容量・使用中）。やり直すと落ちた回の証拠を上書きするので、呼び出し側はやり直しを止める
    return false;
  }
}

/** result.json に走らせた回数と flaky を書き足す。実行の結果は変えない */
function markAttempts(dir: string, attempts: number, flaky: boolean): void {
  const p = path.join(dir, 'result.json');
  try {
    const result = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
    result.attempts = attempts;
    if (flaky) result.flaky = true;
    fs.writeFileSync(p, JSON.stringify(result, null, 2), 'utf8');
  } catch {
    // result.json が無い・読めない: 要約（CaseOutcome）には載るので、そのまま進める
  }
}

export interface RunSummary {
  runId: string;
  projectName: string;
  baseUrl: string;
  cases: CaseOutcome[];
  /** やり直して通ったテストの数（passed にも含む） */
  flaky: number;
  passed: number;
  failed: number;
  errored: number;
}

/** テストを順番に実行する。並列にしないのは、録画とブラウザ資源の競合を避けるため。 */
export async function runCases(opts: RunOptions): Promise<RunSummary> {
  const entry = resolveRunnerEntry();
  const runId = opts.runId ?? newRunId();
  const config = opts.project.readConfig();
  requireRunnable(config);
  const cases: CaseOutcome[] = [];
  const startedAt = new Date().toISOString();
  const log = (message: string) => opts.onEvent?.('', { type: 'log', message });
  // アプリの左の一覧にこのテスト先を出し、開いているアプリには流し始めたことを知らせる（#1339）
  await announceToApps(opts.project.root, 'start', runId);

  // 対象を起こしてからテストを始める（検証環境のコールドスタート対策）。
  // 起動待ちをテストの計測・成否に混ぜないための前処理で、失敗しても実行は続ける。
  if (config.baseUrl) {
    await warmupTarget(config.baseUrl, {
      onLog: (message) => opts.onEvent?.('', { type: 'log', message }),
      // 接続を使うテスト先は、ブラウザと同じ中継口を通して確かめる（OS の道からは届かない）
      ...(opts.net ? { fetch: proxiedFetch(opts.net) } : {}),
    });
  }

  const caseTimes = new Map<string, { startedAt: string; finishedAt: string }>();
  for (const target of opts.targets) {
    const t0 = new Date().toISOString();
    const maxRetries = Math.max(0, Math.floor(opts.retries ?? 0));
    let outcome = await runOne(entry, opts, target, runId);
    let attempts = 1;
    while (outcome.status !== 'passed' && attempts <= maxRetries) {
      // 落ちた回の結果は上書きされるので、やり直す前に attempt-<n>/ に移す
      if (!keepAttempt(opts.project.caseResultDir(runId, outcome.caseId), attempts)) {
        log(t('{id}: 落ちた回の証拠を残せなかったので、やり直さず失敗のままにします', { id: outcome.caseId }));
        break;
      }
      log(t('{id}: {n} 回目が落ちたのでやり直します（{n2}/{max}）', { id: outcome.caseId, n: attempts, n2: attempts, max: maxRetries }));
      attempts++;
      outcome = await runOne(entry, opts, target, runId);
    }
    if (attempts > 1) {
      outcome.attempts = attempts;
      if (outcome.status === 'passed') outcome.flaky = true;
      markAttempts(opts.project.caseResultDir(runId, outcome.caseId), attempts, outcome.flaky === true);
    }
    if (target.graph) {
      // 節ごと・機能ごとの結果はランナーが result.json に書く。要約に載せて --json で読めるようにする
      const result = opts.project.readCaseResult(runId, outcome.caseId);
      if (result) {
        outcome.units = result.units;
        if (result.finallyFailed) outcome.finallyFailed = true;
        outcome.features = result.features;
        outcome.values = result.values;
        if (!outcome.title || outcome.title === target.id) outcome.title = result.title;
      }
    }
    cases.push(outcome);
    caseTimes.set(outcome.caseId, { startedAt: t0, finishedAt: new Date().toISOString() });
  }

  const summary: RunSummary = {
    runId,
    projectName: config.name,
    baseUrl: config.baseUrl,
    cases,
    flaky: cases.filter((c) => c.flaky).length,
    passed: cases.filter((c) => c.status === 'passed').length,
    failed: cases.filter((c) => c.status === 'failed').length,
    errored: cases.filter((c) => c.status === 'error').length,
  };

  // マニフェストを書いて、あとから `runs` / `show` で辿れるようにする。
  // アプリ側の実行と同じ形式なので、CLI で流した結果もデスクトップアプリで開ける。
  const finishedAt = new Date().toISOString();
  opts.project.writeManifest({
    runId,
    startedAt,
    finishedAt,
    baseUrl: config.baseUrl,
    trigger: 'cli',
    cases: cases.map((c) => ({
      caseId: c.caseId,
      status: c.status === 'passed' ? 'passed' : 'failed',
    })),
  });

  const queued = writeRunRecords(opts, runId, config.baseUrl, startedAt, finishedAt, cases, caseTimes, log);
  // 記録を書き終えたので、開いているアプリに履歴を読み直させる
  await announceToApps(opts.project.root, 'end', runId);
  if (queued) await sendRunResults(opts.project, log);

  return summary;
}

/**
 * CLI で流したことをアプリに伝える（#1339）。テスト先の場所はアプリの userData に書き残し（アプリが閉じていても
 * 次の起動で左の一覧に出る）、動いているアプリには知らせを送る（一覧と履歴をその場で読み直す）。
 * 知らせは CLI と同じ userData のアプリにだけ送る（使い捨ての userData で流すテストが、手元のアプリの一覧を埋めない）。
 * 書けない・届かなくても実行は止めない。使い捨ての HOME で手元のアプリを借りているとき（GNOSIS_ECHO_PARENT_APPS_DIR）は
 * 試しのテスト先を手元のアプリに出さないので知らせない
 */
async function announceToApps(projectRoot: string, phase: 'start' | 'end', runId: string): Promise<void> {
  if (phase === 'start') {
    try {
      noteCliTarget(appUserDataDir(), projectRoot);
    } catch {
      /* 書けなくても実行は続ける */
    }
  }
  if (process.env.GNOSIS_ECHO_PARENT_APPS_DIR) return;
  await Promise.all(
    appsSharingUserData(listRunningApps(), appUserDataDir(), !!process.env.GNOSIS_ECHO_USER_DATA).map((app) => callApp(app, { op: 'cli-run', dir: projectRoot, phase, runId }, 3_000).catch(() => null)),
  );
}

/**
 * 実行記録（誰が・どこで・いつ・どの定義で・どの環境に・どうだった）をアプリと同じ
 * userData の SQLite に書く。「誰が」はアプリと共有する identity.json の名前、「どこで」は cli。
 * 書けなくても実行の結果には影響させない（ログに出すだけ）。
 * 戻り値は、結果の保存先へ送る分として控えたか（つないでいなければ false）
 */
function writeRunRecords(
  opts: RunOptions,
  runId: string,
  baseUrl: string,
  startedAt: string,
  finishedAt: string,
  cases: CaseOutcome[],
  caseTimes: Map<string, { startedAt: string; finishedAt: string }>,
  log: (message: string) => void,
): boolean {
  let store: RecordStore | null = null;
  let queued = false;
  const key = projectKeyOf(opts.project.root);
  try {
    const userData = appUserDataDir();
    const identity = loadOrCreateIdentity(userData);
    store = RecordStore.open(userData);
    // プロジェクトの中に旧 runs/ が残っていれば、アプリと同じく記録に取り込んで userData へ移す
    const migrated = migrateLegacyRuns(store, key, new Project(opts.project.root), opts.project.runsDir, evidenceLocation(key));
    if (migrated.moved > 0) log(t('過去の実行 {n} 件を実行記録に取り込み、録画・trace をアプリの保存領域へ移しました（プロジェクトの runs/ は消えます）', { n: migrated.moved }));
    const run = store.insertRun({
      project: key,
      runId,
      ...(opts.label ? { label: opts.label } : {}),
      trigger: 'cli',
      actor: actorOf(identity),
      host: hostOf(identity, 'cli'),
      definition: definitionSnapshotSync(opts.project.root),
      environment: { baseUrl },
      startedAt,
      finishedAt,
    });
    for (const c of cases) {
      const times = caseTimes.get(c.caseId);
      const result = opts.project.readCaseResult(runId, c.caseId);
      const status = c.status === 'passed' ? 'passed' : 'failed';
      // 落ちた理由は証拠がある今のうちに記録へ（証拠は保持の上限で消える。#985）
      const reason = classifyFailure(result, status);
      const needs = needsCounts(result);
      store.insertRecord(run, {
        test: c.testId,
        testTitle: result?.title ?? c.title ?? c.testId,
        as: c.account,
        ...(c.device ? { device: c.device } : {}),
        startedAt: result?.startedAt ?? times?.startedAt ?? startedAt,
        finishedAt: result?.finishedAt ?? times?.finishedAt ?? finishedAt,
        status,
        ...(reason ? { reason } : {}),
        ...(needs ? { needs } : {}),
        evidence: evidenceOfCaseDir(opts.project.caseResultDir(runId, c.caseId), runId, c.caseId, result, evidenceLocation(key)),
      });
    }
    queued = queueResults(opts.project, store, run.id);
  } catch (e) {
    log(t('実行記録を書けませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
  }
  // 保持ポリシー: 上限を超えたら古い証拠から消す。消したぶんの証拠の行も落とす（記録は残る）
  try {
    const deleted = pruneOldRuns(opts.project, runId, log);
    if (deleted.length > 0) store?.deleteEvidenceOfRunIds(key, deleted);
  } catch (e) {
    log(t('証拠の記録を更新できませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
  } finally {
    store?.close();
  }
  return queued;
}

/** 結果の保存先につないであれば、この実行と、前に送れずに残った分を送る。送れなくても実行の結果は変えない（控えに残り、アプリか results send が送り直す） */
async function sendRunResults(project: Project, log: (message: string) => void): Promise<void> {
  // 公式はサインインを持つアプリが送る
  if (resultsStatus(project).place?.kind === 'echo') return;
  let store: RecordStore | null = null;
  try {
    store = RecordStore.open(appUserDataDir());
    const r = await sendResults(project, store);
    if (r.sent) log(t('結果を保存先へ送りました'));
    if (r.error) log(t('結果を保存先へ送れませんでした: {error}', { error: r.error }));
  } catch (e) {
    log(t('結果を保存先へ送れませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
  } finally {
    store?.close();
  }
}

/**
 * 実行記録（runs/）が上限を超えていたら古いランから消す。上限はアプリの「保存する容量」の設定と同じ
 *（環境変数 GNOSIS_ECHO_RUNS_QUOTA_MB が先。0 で消さない。cliRunsQuotaMB）。
 * 消したことはログに出す（LLM が「結果が消えた」と戸惑わないように）。
 */
function pruneOldRuns(project: Project, currentRunId: string, log: (message: string) => void): string[] {
  const mb = cliRunsQuotaMB(appUserDataDir());
  if (!Number.isFinite(mb) || mb <= 0) return [];
  try {
    const r = pruneRuns(project.runsDir, mbToBytes(mb), [currentRunId]);
    if (r.deleted.length > 0) {
      log(
        t('録画・trace が上限（{limit}）を超えたため、古い {n} 件の証拠を消しました（{before} → {after}）。記録は残ります。上限はアプリの「設定 → 保存容量」か GNOSIS_ECHO_RUNS_QUOTA_MB で変えられます', {
          limit: formatMB(mbToBytes(mb)),
          n: r.deleted.length,
          before: formatMB(r.bytesBefore),
          after: formatMB(r.bytesAfter),
        }),
      );
    }
    return r.deleted;
  } catch (e) {
    log(t('古い証拠の整理に失敗しました: {error}', { error: e instanceof Error ? e.message : String(e) }));
    return [];
  }
}


/**
 * ファイル経由で値を受け取る。1秒ごとに見て、中身が入ったら**即座に消してから**返す。
 * 消すのは、次の実行で古いコードを使い回さないため（ワンタイムコードは1回きり）。
 */
async function waitForFileValue(file: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  // 待ち始める前に古い内容が残っていたら捨てる。
  try {
    if (fs.existsSync(file)) fs.writeFileSync(file, '', 'utf8');
  } catch {
    /* 消せなくても続行する */
  }
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file, 'utf8').trim();
        if (raw) {
          fs.writeFileSync(file, '', 'utf8');
          return raw;
        }
      }
    } catch {
      /* 読めない瞬間は次のループで拾う */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return '';
}

/** 端末から1行受け取る。人が直接 CLI を触っている場合の経路。 */
function askOnTty(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    // 標準出力は結果表示に使うので、問いかけは stderr に出す。
    process.stderr.write(`\n${prompt}\n> `);
    const onData = (chunk: Buffer) => {
      process.stdin.off('data', onData);
      resolve(chunk.toString().trim());
    };
    process.stdin.on('data', onData);
  });
}

/**
 * run の終了コード: 0 = 全成功、1 = 失敗あり、3 = 失敗がタスクの節の「判断できなかった」（AI につながらない・ログインの壁）だけ（#1002）。
 * 3 は対象が壊れたのではないと分かるときだけ。異常・後始末の失敗・ほかの節の失敗が 1 つでもあれば 1
 */
export function exitCodeOf(summary: { failed: number; errored: number; cases: Array<Pick<CaseOutcome, 'status' | 'units' | 'finallyFailed'>> }): 0 | 1 | 3 {
  if (summary.failed + summary.errored === 0) return 0;
  if (summary.errored > 0) return 1;
  const failed = summary.cases.filter((c) => c.status !== 'passed');
  const onlyNotJudged =
    failed.length > 0 &&
    failed.every((c) => {
      if (c.status !== 'failed' || c.finallyFailed) return false;
      const bad = (c.units ?? []).filter((u) => u.status === 'failed');
      return bad.length > 0 && bad.every((u) => u.kind === 'task' && u.task?.result === 'not-judged');
    });
  return onlyNotJudged ? 3 : 1;
}
