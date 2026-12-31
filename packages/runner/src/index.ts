import fs from 'node:fs';
import path from 'node:path';
import {
  Project,
  Step,
  createLineSplitter,
  encodeLine,
  DEVICE_IDS,
  isDevice,
  NO_MOBILE_YET,
  runItemKey,
  type OpenConfig,
  type RunnerCommand,
  type RunnerEvent,
} from '@gnosis-echo/core';
import type { Page } from 'playwright';
import { CANCELLED_MESSAGE, type TargetDriver } from './driver';
import { WebDriver, blockUploads } from './drivers/web';
import { record } from './record';
import { snapshot } from './snapshot';
import { explore } from './explore';
import { mapSite } from './map';
import { importCasesMode } from './import-cases';
import { applyInput, login } from './login';
import { runTestGraph } from './drivers/graph';
import { reloginAll } from './relogin';
import crypto from 'node:crypto';
import { planHand, planTest, pullFiles, resolveEnvValues, testHandlesLogin } from '@gnosis-echo/core';
import { t } from './i18n';
import { JUDGE_WAIT_MS, type ProgressQuestion, type ProgressVerdict } from './drivers/extend';
import { JUDGE_CHECK_MS, pastObserved, type CheckQuestion, type CheckVerdict } from './drivers/ai-check';
import { pastTasks } from './drivers/task';
import type { TaskReply, TaskTurn } from '@gnosis-echo/core';

const drivers: Record<string, TargetDriver | undefined> = {
  web: new WebDriver(),
  // api / cli / mobile は制約により最初期スコープ外。実装したらここに足す。
};

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    // 値を取らないフラグ（--record 等）は空文字。次の -- を値として食わない
    if (next !== undefined && !next.startsWith('--')) {
      out[a.slice(2)] = next;
      i++;
    } else {
      out[a.slice(2)] = '';
    }
  }
  return out;
}

/** stdout は JSONL 専用。人向けの文字列は一切混ぜない。 */
function emit(event: RunnerEvent): void {
  process.stdout.write(encodeLine(event));
}

/** タスクの節の 1 手の答えを待つ上限（AI の 1 回の呼び出し＋審判。手の上限とは別） */
const TASK_TURN_MS = 240_000;

/**
 * 親からのコマンド（stdin の JSONL）。
 * ここを HTTP にしないのは、受信ポートを開けない環境（ペルソナ2）を前提にしているため。
 */
function createCommandBus() {
  const handlers: Array<(cmd: RunnerCommand) => void> = [];
  const waiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  // awaitUserInput の待ち受け。値は resolve に渡すだけで、ここでも保持しない。
  const inputWaiters: Array<{ resolve: (value: string) => void; reject: (e: Error) => void }> = [];
  // judge:progress の答え待ち（id ごと）。中止なら延長しない
  const judgeWaiters = new Map<string, (v: ProgressVerdict) => void>();
  // judge:check（expectAi）の答え待ち。中止なら判断できなかったとして失敗にする
  const checkWaiters = new Map<string, (v: CheckVerdict) => void>();
  // task:turn（タスクの節）の答え待ち。中止なら頼めなかったとして返す
  const taskWaiters = new Map<string, (v: TaskReply) => void>();
  let cancelled = false;
  let cancellationMessage = CANCELLED_MESSAGE;
  const cancelHandlers: Array<() => void> = [];
  // awaitUser で止まっているタブ。その間に届いた画面での操作（user:screen）を順に伝える
  let screenPage: Page | null = null;
  let screenChain: Promise<void> = Promise.resolve();
  const feed = createLineSplitter((line) => {
    try {
      const cmd = JSON.parse(line) as RunnerCommand;
      if (cmd.type === 'user:continue') waiters.splice(0).forEach((w) => w.resolve());
      if (cmd.type === 'user:screen' && screenPage) {
        const page = screenPage;
        const input = cmd.input;
        screenChain = screenChain.then(() => applyInput(page, input, { width: 1280, height: 720 }).catch(() => undefined));
      }
      if (cmd.type === 'user:input') {
        const value = cmd.value;
        inputWaiters.splice(0).forEach((w) => w.resolve(value));
      }
      if (cmd.type === 'judge:reply') {
        judgeWaiters.get(cmd.id)?.({ progressing: cmd.progressing === true, reason: String(cmd.reason ?? '') });
        judgeWaiters.delete(cmd.id);
      }
      if (cmd.type === 'judge:checked') {
        const points = Array.isArray(cmd.points) ? cmd.points : [];
        checkWaiters.get(cmd.id)?.({ points, ...(cmd.unusual ? { unusual: cmd.unusual } : {}), ...(cmd.error ? { error: cmd.error } : {}), ...(cmd.by ? { by: cmd.by } : {}) });
        checkWaiters.delete(cmd.id);
      }
      if (cmd.type === 'task:reply') {
        taskWaiters.get(cmd.id)?.(cmd.reply && typeof cmd.reply === 'object' ? cmd.reply : { error: t('アプリの答えの形が正しくありません') });
        taskWaiters.delete(cmd.id);
      }
      if (cmd.type === 'run:cancel' && !cancelled) {
        // 待っているステップは「中止」として失敗させ、以降は driver が残りを飛ばす
        cancelled = true;
        if (cmd.reason === 'unattended') cancellationMessage = t('時刻のきっかけでは人の操作が必要な手順を実行できません');
        if (cmd.reason === 'background') cancellationMessage = t('裏の実行では人の操作が必要な手順を実行できません。テスト先をアプリで開いて実行してください');
        const err = new Error(cancellationMessage);
        waiters.splice(0).forEach((w) => w.reject(err));
        inputWaiters.splice(0).forEach((w) => w.reject(err));
        for (const done of judgeWaiters.values()) done({ progressing: false, reason: '' });
        judgeWaiters.clear();
        for (const done of checkWaiters.values()) done({ points: [], error: cancellationMessage });
        checkWaiters.clear();
        for (const done of taskWaiters.values()) done({ error: cancellationMessage });
        taskWaiters.clear();
        cancelHandlers.splice(0).forEach((h) => h());
      }
      handlers.forEach((h) => h(cmd));
    } catch {
      /* 壊れた行は無視 */
    }
  });
  process.stdin.on('data', feed);
  process.stdin.resume();
  return {
    waitForUser: (page?: Page) =>
      new Promise<void>((resolve, reject) => {
        if (cancelled) {
          reject(new Error(cancellationMessage));
          return;
        }
        screenPage = page ?? null;
        const done = () => {
          screenPage = null;
        };
        waiters.push({
          resolve: () => {
            done();
            resolve();
          },
          reject: (e) => {
            done();
            reject(e);
          },
        });
      }),
    /**
     * 親から user:input が来るまで待つ。時間切れは空文字で返し、
     * 呼び出し側（driver）が「入力を受け取れませんでした」として失敗させる。
     */
    waitForInput: (timeoutMs: number) =>
      new Promise<string>((resolve, reject) => {
        if (cancelled) {
          reject(new Error(cancellationMessage));
          return;
        }
        const timer = setTimeout(() => {
          const i = inputWaiters.indexOf(entry);
          if (i >= 0) inputWaiters.splice(i, 1);
          resolve('');
        }, timeoutMs);
        const entry = {
          resolve: (value: string) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (e: Error) => {
            clearTimeout(timer);
            reject(e);
          },
        };
        inputWaiters.push(entry);
      }),
    /** 時間切れの画面を親に見せて、処理が進んでいるかを聞く（#528）。答えが来なければ延長しない */
    judgeProgress: (q: ProgressQuestion) =>
      new Promise<ProgressVerdict>((resolve) => {
        if (cancelled) {
          resolve({ progressing: false, reason: '' });
          return;
        }
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
          judgeWaiters.delete(id);
          resolve({ progressing: false, reason: t('判断が {s} 秒以内に返りませんでした', { s: Math.round(JUDGE_WAIT_MS / 1000) }) });
        }, JUDGE_WAIT_MS);
        judgeWaiters.set(id, (v) => {
          clearTimeout(timer);
          resolve(v);
        });
        emit({ type: 'judge:progress', id, ...q });
      }),
    /** expectAi の判断を親に頼む（#961）。答えが来なければ判断できなかったとして失敗にする（成功に見せない） */
    judgeCheck: (q: CheckQuestion) =>
      new Promise<CheckVerdict>((resolve) => {
        if (cancelled) {
          resolve({ points: [], error: cancellationMessage });
          return;
        }
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
          checkWaiters.delete(id);
          resolve({ points: [], error: t('判断が {s} 秒以内に返りませんでした', { s: Math.round(JUDGE_CHECK_MS / 1000) }) });
        }, JUDGE_CHECK_MS);
        checkWaiters.set(id, (v) => {
          clearTimeout(timer);
          resolve(v);
        });
        emit({ type: 'judge:check', id, ...q });
      }),
    /** タスクの節の次の手を親に聞く（#1002）。答えが来なければ AI につながらないとして返す（ランナーは判断できなかったにする） */
    askTask: (turn: TaskTurn) =>
      new Promise<TaskReply>((resolve) => {
        if (cancelled) {
          resolve({ error: cancellationMessage });
          return;
        }
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
          taskWaiters.delete(id);
          resolve({ error: t('AI の答えが {s} 秒以内に返りませんでした', { s: Math.round(TASK_TURN_MS / 1000) }), reason: 'no-ai' });
        }, TASK_TURN_MS);
        taskWaiters.set(id, (v) => {
          clearTimeout(timer);
          resolve(v);
        });
        emit({ type: 'task:turn', id, turn });
      }),
    onCommand: (h: (cmd: RunnerCommand) => void) => handlers.push(h),
    isCancelled: () => cancelled,
    cancellationReason: () => cancellationMessage,
    onCancel: (h: () => void) => {
      if (cancelled) h();
      else cancelHandlers.push(h);
    },
  };
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  // --workspace はプロジェクトのディレクトリを指す（歴史的にフラグ名だけ workspace のまま）。
  const { workspace: root, case: caseId, run: runId, from: fromId } = args;
  const isRecord = 'record' in args;
  const isSnapshot = 'snapshot' in args;
  const isExplore = 'explore' in args;
  const isMap = 'map' in args;
  const isImport = 'import-cases' in args;
  const isLogin = 'login' in args;
  // --test <id>: テスト（tests/<id>.yaml、操作と確認の DAG）を走らせる。--hand <id>: 遷移図の操作 1 件だけ（節 1 つのテストとして）
  const handId = args.hand && args.hand !== '' ? args.hand : undefined;
  const graphId = args.test && args.test !== '' ? args.test : handId;
  // --ask-login: 人が見ている実行。ログイン画面で止まったら親に知らせる（通常実行のみ）。
  const askLogin = 'ask-login' in args;
  // --screen: 親（アプリ）が実況を映し、手動のステップの操作も画面越しに送ってくる。ブラウザの窓は開かない
  const screen = 'screen' in args;
  // --no-live: 実況の画面の写し（frame）を流さない。映す人のいない親（CLI）が付ける。
  // 写しは対象の画面を撮り続けるので、遅い機械では本編の操作が待たされ時間切れになる（#1046）
  const live = !('no-live' in args);
  // --storage <file>: 保存済みログイン状態（storageState JSON）。全モード共通で任意。
  const storageState = args.storage && args.storage !== '' ? args.storage : undefined;
  if (!root || (!isRecord && !isSnapshot && !isExplore && !isMap && !isImport && !isLogin && (!(caseId || graphId) || !runId)) || (isLogin && !storageState)) {
    process.stderr.write(
      'usage: runner --workspace <projectDir> --case <caseId> --run <runId> [--runs-dir <dir>] [--storage <file>] [--ask-login] [--screen] [--no-live]\n' +
        '       runner --workspace <projectDir> --test <testId> --run <runId> [--runs-dir <dir>] [--storages <accounts.json>] [--token <t>] [--device <device>] [--ask-login] [--screen] [--attach] [--judge-progress] [--judge-check] [--task-agent] [--skip-tasks] [--relogin] [--no-live]\n' +
        '       runner --workspace <projectDir> --hand <handId> --run <runId> [--runs-dir <dir>] [--storages <accounts.json>] [--token <t>] [--ask-login] [--screen] [--attach] [--no-live]\n' +
        '       runner --workspace <projectDir> --record [--from <nodeId>] [--storage <file>]\n' +
        '       runner --workspace <projectDir> --snapshot [--from <nodeId>] [--storage <file>]\n' +
        '       runner --workspace <projectDir> --explore [--from <nodeId>] [--storage <file>] [--attach] [--relogin]\n' +
        '       runner --workspace <projectDir> --map [--depth <n>] [--budget-ms <ms>] [--via <steps.json>] [--storage <file>]\n' +
        '       runner --workspace <projectDir> --import-cases [--storages <accounts.json>] [--keep-cases]\n' +
        '       runner --workspace <projectDir> --login --storage <file> [--window]\n',
    );
    return 2;
  }

  // --runs-dir <dir>: 証拠（録画・trace・スクショ）の置き場。アプリ・CLI は userData/evidence/<鍵>/ を渡す。
  // 無ければ従来どおり <projectDir>/runs
  const ws = new Project(root, args['runs-dir'] ? { runsDir: args['runs-dir'] } : {});
  // headed は project.yaml の値を既定にしつつ、環境変数で上書きできるようにする。
  // CLI（無人実行）が「表示せずに走らせる」を指定するための口で、
  // ファイルを書き換えずに1回の実行だけ変えられる。
  const headedOverride = process.env.GNOSIS_ECHO_HEADED;
  const read = ws.readConfig();
  // --device <端末>: 開く端末（テストなら、端末を決めていない節の端末）。無ければ主の端末（devices の先頭）
  const device = args.device && args.device !== '' ? args.device : read.devices[0];
  if (!isDevice(device)) {
    process.stderr.write(`${t('端末 "{device}" はありません。使えるのは {ids}', { device, ids: DEVICE_IDS.join(', ') })}\n`);
    return 2;
  }
  // スマホのアプリはまだテストを流せない（web のドライバーに落とさない）
  if (read.target.kind === 'mobile') {
    process.stderr.write(`${NO_MOBILE_YET}\n`);
    return 2;
  }
  if (read.target.kind === 'electron' && device !== 'pc') {
    process.stderr.write(`${t('Electron のアプリでは端末を指定できません（{device}）', { device })}\n`);
    return 2;
  }
  // アプリの画面が確かめた起動内容（子を起こす前に渡される）。その後 project.yaml が変わってアプリを起動することになるなら止める
  const confirmed = process.env.GNOSIS_ECHO_CONFIRMED_TARGET;
  if (confirmed && read.target.kind === 'electron' && confirmed !== JSON.stringify(read.target)) {
    emit({ type: 'log', message: t('実行の途中で project.yaml の起動内容が変わったので止めました。もう一度実行してください') });
    return 2;
  }
  // GNOSIS_ECHO_BASE_URL: この 1 回の実行だけ対象の URL を替える（CI で環境変数を変えるだけで staging・本番に当てる #1072）
  const baseUrlOverride = process.env.GNOSIS_ECHO_BASE_URL;
  if (baseUrlOverride !== undefined && baseUrlOverride !== '') {
    if (read.target.kind !== 'web' || !/^https?:\/\/.+/.test(baseUrlOverride)) {
      process.stderr.write(`${t('GNOSIS_ECHO_BASE_URL は Web のテスト先で、http か https の URL だけ使えます')}\n`);
      return 2;
    }
  }
  const config: OpenConfig = {
    ...read,
    ...(baseUrlOverride ? { baseUrl: baseUrlOverride, target: { kind: 'web' as const, baseUrl: baseUrlOverride } } : {}),
    ...(headedOverride === '1' || headedOverride === '0'
      ? { headed: headedOverride === '1' }
      : {}),
    ...(screen ? { headed: false } : {}),
    device,
  };
  const bus = createCommandBus();
  const filesDir = ws.filesDir;
  // 名札（files/*.dvc）だけのファイルは、走らせる前に置き場から取る。取れなくても止めない（使う upload の手が理由つきで落ちる）
  const files = await pullFiles(ws);
  for (const rel of files.pulled) emit({ type: 'log', message: t('置き場から取りました: files/{rel}', { rel }) });
  for (const f of files.failed) emit({ type: 'log', message: t('置き場から取れませんでした: files/{rel}（{reason}）', { rel: f.rel, reason: f.reason }) });
  blockUploads(files.failed);
  // --relogin: 切れたログイン状態を、保存したログイン（自動が入）でログインし直してから始める（CLI の run・look。人には聞かない）
  const relogin = 'relogin' in args;

  // ---- ログインモード: 利用者が手でログインし、ブラウザ状態を保存する ----
  if (isLogin) {
    // --window: 裏で動かさず、ブラウザのウィンドウを開いて操作してもらう
    await login({
      config,
      storageState: storageState!,
      window: 'window' in args,
      emit,
      onCommand: bus.onCommand,
    });
    return 0;
  }

  // ---- スナップショットモード: 対象状態の ariaSnapshot を取って終わる ----
  // --from <nodeId>            そのノードまでの経路を再生した状態
  // --case <id> --until <n>    そのテストの先頭 n ステップを再生した状態（失敗直前の再現）
  if (isSnapshot) {
    const flat = fromId ? ws.flattenTest(fromId) : caseId ? ws.flattenTest(caseId) : null;
    const upTo = args.until !== undefined && args.until !== '' ? Number(args.until) : undefined;
    await snapshot({ flat, config, emit, upTo, filesDir, storageState });
    return 0;
  }

  // ---- 探検モード: 対象を巡って「画面の状態」と「そこへ至る操作」の地図を作る ----
  if (isMap) {
    // --via <file>: この手の列の先から探検する（仕事が「この画面から先だけ」を頼んだとき）。中身は Step の配列（JSON）
    let prefix: Step[] | undefined;
    if (args.via) {
      const raw = JSON.parse(fs.readFileSync(args.via, 'utf8')) as unknown[];
      prefix = raw.map((x) => Step.parse(x));
    }
    await mapSite({
      config,
      emit,
      storageState,
      maxDepth: args.depth ? Number(args.depth) : undefined,
      budgetMs: args['budget-ms'] ? Number(args['budget-ms']) : undefined,
      prefix,
      filesDir: ws.filesDir,
      onCommand: bus.onCommand,
    });
    return 0;
  }

  // ---- 移し替えモード: 操作（cases/ の木）を再生して、遷移図の手にする ----
  // --storages <file>: { "<アカウント id>": "<storageState の場所>" }。--keep-cases: 移した操作のファイルを消さない
  if (isImport) {
    const storages = args.storages ? (readStorages(args.storages)) : (Object.create(null) as Record<string, string>);
    await importCasesMode({ project: ws, config, emit, storages, filesDir, keepCases: 'keep-cases' in args, onCommand: bus.onCommand });
    return 0;
  }

  // ---- 試し走りモード: 経路を再生して画面を返し、親が渡すステップ列を走らせては画面を返す ----
  // AI 生成が「本編を走らせた後の画面」を見て必ず実行を作るために使う（人は見ない）。
  if (isExplore) {
    const flat = fromId ? ws.flattenTest(fromId) : null;
    if (relogin && storageState && !('attach' in args)) await reloginAll(config, { [path.basename(storageState, '.json')]: storageState }, (message) => emit({ type: 'log', message }));
    await explore({ flat, config, emit, onCommand: bus.onCommand, filesDir, storageState, inboxes: ws.readConfig().inboxes ?? [], attach: 'attach' in args, projectRoot: ws.root });
    return 0;
  }

  // ---- 記録モード: 経路を再生してからユーザー操作をステップとして流す ----
  if (isRecord) {
    const flat = fromId ? ws.flattenTest(fromId) : null;
    await record({
      flat,
      config,
      emit,
      onCommand: bus.onCommand,
      waitForUser: bus.waitForUser,
      filesDir,
      storageState,
    });
    return 0;
  }

  // ---- テストの実行: 操作と確認の DAG。アカウントごとのブラウザを持ち回す ----
  // --storages <file>: { "<アカウント id>": "<storageState の場所>" } の JSON。無いアカウントはログイン無しで開く
  if (graphId) {
    const { plan, problems } = handId ? planHand(ws, handId) : planTest(ws, graphId);
    if (!plan || problems.length > 0) {
      emit({ type: 'log', message: `${handId ? t('操作「{id}」を走らせられません:', { id: graphId }) : t('テスト「{id}」を走らせられません:', { id: graphId })}\n${problems.map((p) => `- ${p}`).join('\n')}` });
      return 2;
    }
    // {{env.X}} の値を、ブラウザを開く前にそろえる（足りなければ何をどこへ入れるかを出して止める）
    const env = resolveEnvValues(plan, read.env);
    if (env.problems.length > 0) {
      emit({ type: 'log', message: `${t('テスト「{id}」を走らせられません:', { id: graphId })}\n${env.problems.map((p) => `- ${p}`).join('\n')}` });
      return 2;
    }
    const storages = args.storages ? (readStorages(args.storages)) : (Object.create(null) as Record<string, string>);
    // 自分でログインするテストには、環境変数のアカウントで先回りしてログインしない（ログイン画面から始める。#1116）
    const handlesLogin = testHandlesLogin({ steps: plan.units.flatMap((u) => u.steps), finally: plan.units.flatMap((u) => u.cleanup) });
    if (relogin && !('attach' in args)) await reloginAll(config, storages, (message) => emit({ type: 'log', message }), { handlesLogin });
    // 結果はテスト × 端末ごとに置く。名前に端末が付くのは --device で端末を指したときだけ（指さなければ主の端末で、
    // 前と同じテストの id）。全部の節が端末を決めているテストは、端末に依らないのでテストの id のまま
    const item = runItemKey(graphId, args.device && plan.units.some((u) => !u.device) ? config.device : undefined);
    const outDir = ws.caseResultDir(runId, item);
    fs.mkdirSync(outDir, { recursive: true });
    const result = await runTestGraph({
      plan,
      config,
      outDir,
      filesDir,
      projectRoot: root,
      storages,
      inboxes: ws.readConfig().inboxes ?? [],
      token: args.token || crypto.randomBytes(2).toString('hex'),
      envValues: env.values,
      askLogin,
      screen,
      live,
      // --attach: アプリの中の実行。ブラウザごとに echo のタブを頼んで、それを操作する
      attach: 'attach' in args,
      // --judge-progress: アプリの中の実行。長い上限の確認が時間切れになったら、画面を見て延長するかを聞く（CLI だけの実行は延長しない）
      ...('judge-progress' in args ? { extend: { judge: bus.judgeProgress } } : {}),
      // --judge-check: expectAi の判断を親（アプリ・アプリにつないだ CLI）に頼む。過去の文字は同じテスト・端末の前の実行から読む
      ...('judge-check' in args ? { judgeCheck: bus.judgeCheck } : {}),
      pastObserved: (key: string) => pastObserved(ws, runId, item, key),
      // --task-agent: タスクの節の次の手を親（アプリ・アプリにつないだ CLI）の AI に聞く。前の回の結果は同じテスト・端末の前の実行から読む
      ...('task-agent' in args ? { askTask: bus.askTask } : {}),
      // --skip-tasks: タスクの節を走らせない（アプリの無い CI 用）
      ...('skip-tasks' in args ? { skipTasks: true } : {}),
      pastTasks: (unitKey: string) => pastTasks(ws, runId, item, unitKey),
      onCommand: bus.onCommand,
      emit,
      waitForUser: bus.waitForUser,
      waitForInput: bus.waitForInput,
      isCancelled: bus.isCancelled,
      cancellationReason: bus.cancellationReason,
      onCancel: bus.onCancel,
    });
    emit({ type: 'run:end', caseId: item, status: result.status, dir: path.resolve(outDir) });
    return result.status === 'passed' ? 0 : 1;
  }

  // ---- 通常実行 ----
  // テストノードから根まで辿って平坦化する。木は定義の共有であって実行の共有ではない:
  // 実行は常にこの経路全体をクリーンなブラウザで独立に走らせる。
  if (config.target?.kind === 'electron') {
    emit({ type: 'log', message: t('Electron のアプリでは古い形のテスト（cases/）を走らせられません。tests/ のテストにしてください') });
    return 2;
  }
  const test = ws.flattenTest(caseId);

  const driver = drivers[test.target];
  if (!driver) {
    emit({ type: 'log', message: t('対象種別 "{target}" は未対応です（現在は web のみ）', { target: test.target }) });
    return 2;
  }

  const outDir = ws.caseResultDir(runId, caseId);
  fs.mkdirSync(outDir, { recursive: true });

  const result = await driver.run({
    test,
    config,
    outDir,
    filesDir,
    storageState,
    askLogin,
    screen,
    live,
    emit,
    waitForUser: bus.waitForUser,
    waitForInput: bus.waitForInput,
    isCancelled: bus.isCancelled,
    cancellationReason: bus.cancellationReason,
    onCancel: bus.onCancel,
  });

  emit({ type: 'run:end', caseId, status: result.status, dir: path.resolve(outDir) });
  return result.status === 'passed' ? 0 : 1;
}

/**
 * 親（echo・CLI）がいなくなったら終わる。更新・終了で親だけが終わると、ブラウザごと取り残される（Windows では
 * 入れ替えも止める）。親が続きから流し直すので、ここでは後始末せずに抜ける（ブラウザは Playwright が閉じる）。
 * Windows は親が終わっても ppid が変わらないので、親の pid に 0 を送って居るかを見る
 */
function watchParent(): void {
  const parent = process.ppid;
  setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') process.exit(3);
    }
  }, 2_000).unref();
}

watchParent();
main()
  .then((code) => process.exit(code))
  .catch((e) => {
    emit({ type: 'log', message: t('ランナーが異常終了: {error}', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) }) });
    process.exit(2);
  });

/**
 * --storages の JSON（アカウント id → ログイン状態の場所）。__proto__・constructor のようなアカウント名も自身のキーとして持ち、
 * 渡していない名前が継承した値を返さないよう、継承の無い入れ物に移す
 */
function readStorages(file: string): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)) if (typeof v === 'string') out[k] = v;
  return out;
}
