import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { appEnv, appKeychainArgs, checkAppBuild, launchRoot, resolveAppCwd, resolveElectronBin, type ProjectTarget } from '@gnosis-echo/core';
import type { KeyCrypt } from '@gnosis-echo/ai';
import { t } from '../i18n.ts';
import { APP_HOOK_SOURCE, AppHookLink } from './app-hook.ts';
import { AppMirror, appPages, hitLayer, windowLayers, type AppPage, type AppWindowLayers, type MirrorFrame, type MirrorInput, type Rect } from './app-mirror.ts';

type ElectronTarget = Extract<ProjectTarget, { kind: 'electron' }>;

/** echo の中で開いたアプリの状態（テスト先ごと） */
export type AppWindowState = {
  status: 'closed' | 'starting' | 'open';
  /** どのアカウントのデータで開いたか（閉じていれば最後に開いたもの） */
  account: string;
  /** アプリの窓を人に見せているか（窓で触る）。false なら echo の中に映している */
  shown?: boolean;
  /** アプリの窓（2 枚目の窓も並ぶ） */
  pages?: { id: string; title: string }[];
  /** 映している窓 */
  page?: string;
  /** 映している窓の上に、いま重なっている埋め込みのページ */
  layers?: string[];
  /** 前のビルドを試しているなど、開いたまま知らせること */
  note?: string;
  /** 開けなかった・途中で落ちた理由 */
  error?: string;
  /** 準備（target.prepare）を流しているところ。log は出力の終わりの数行 */
  preparing?: boolean;
  log?: string[];
  /** project.yaml の target に prepare があり、「準備する」を出せる（main が足す） */
  canPrepare?: boolean;
  /** 「窓で触る」を出せるか。false なら出さない（スマホの端末は窓を出さない） */
  canShow?: boolean;
};

type AppWindowsDeps = {
  /** テスト先・アカウントごとのデータの置き場 */
  dataDir: (root: string, account: string) => string;
  /** 残すデータの鍵を OS の鍵で封じる（使えなければ平文で置く） */
  crypt: KeyCrypt | null;
  onChange: (root: string, state: AppWindowState) => void;
  /** layer は本体なら null、埋め込みのページならその場所（本体の中の CSS px） */
  onFrame: (root: string, frame: AppFrame) => void;
  /** アプリが外のブラウザで開こうとしたページ（ログイン画面など）を echo で開く。watching = その画面を本文に映している。開けなければ false */
  openUrl?: (root: string, url: string, watching: boolean) => Promise<boolean>;
};

/** 映した画面 1 コマ。窓の本体と、その上に重ねる埋め込みのページで別々に届く */
export type AppFrame = MirrorFrame & { window: string; layer: string; bounds: Rect | null; /** 無ければ image/jpeg */ mime?: 'image/jpeg' | 'image/png' };

type Running = {
  child: ChildProcess;
  account: string;
  note?: string;
  stopping: boolean;
  /** echo が閉じた理由（つなげなかった等）。落ちたとは出さずにこれを出す */
  failure?: string;
  link: AppHookLink;
  /** CDP のポート（つながるまで null） */
  port: number | null;
  windows: AppWindowLayers[];
  /** 映すと頼まれている窓（null は最初の窓） */
  want: string | null;
  watching: boolean;
  /** 映している窓と、そのページごとの中継（本体と埋め込み） */
  shownWindow: string | null;
  mirrors: Map<string, AppMirror>;
  /** キー・文字を送るページ（最後にクリックしたところ） */
  focus: string | null;
  poll: NodeJS.Timeout | null;
};

/** 画面に出す準備の出力の行数 */
const PREPARE_LOG_LINES = 8;
/** 準備の出力の 1 行の長さの上限（文字） */
const PREPARE_LINE_CHARS = 500;

/** 準備で起こした処理を、その先で起こされたものまでまとめて止める（mac・Linux はプロセスのまとまり、Windows は taskkill /T） */
function killTree(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-pid, signal);
  } catch {
    // もう終わっている
  }
}

/**
 * mac・Linux: プロセスのまとまりが空になるまで待つ。残っていれば止め、5 秒で終わらなければ落とす。
 * 空になったかは kill(-pid, 0) が失敗するかで確かめる（出力が閉じただけでは、裏に残った処理を見逃す）
 */
async function groupGone(pid: number): Promise<void> {
  if (process.platform === 'win32') return;
  const alive = () => {
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  if (!alive()) return;
  killTree(pid, 'SIGTERM');
  const until = Date.now() + 5000;
  while (alive() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  if (!alive()) return;
  killTree(pid, 'SIGKILL');
  while (alive()) await new Promise((r) => setTimeout(r, 100));
}

/** 起動を待つ長さ（CDP のポートが書かれるまで） */
const START_MS = 30_000;
/** 窓の増減を見る間隔（映している間だけ） */
const POLL_MS = 1500;

/** Chromium が --remote-debugging-port=0 で選んだポート（userData の DevToolsActivePort の 1 行目） */
export function readDevToolsPort(userData: string): number | null {
  try {
    const port = Number(fs.readFileSync(path.join(userData, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

/**
 * Electron のアプリを本物のプロセスで起動し、echo の中に映して人が触れるようにする。
 * アプリの窓は消さずに見えなくしておく（app-hook）。日本語入力・メニュー・ファイルのドラッグが要るときは「窓で触る」で本物の窓に戻す。
 * テストの実行（ランナー）と違い、データはアカウントごとに残す（次に開いたときもログインしたまま）。
 * 起動の決まり（渡す環境変数・起動してよい場所・Electron の本体）はテストの実行と同じ core の electron-app に従う
 */
export class AppWindows {
  private running = new Map<string, Running>();
  private last = new Map<string, { account: string; error?: string }>();
  private preparing = new Map<string, { child: ChildProcess | null; log: string[]; stopped: boolean }>();
  private deps: AppWindowsDeps;

  constructor(deps: AppWindowsDeps) {
    this.deps = deps;
  }

  state(root: string, account: string): AppWindowState {
    const r = this.running.get(root);
    if (r) {
      return {
        status: r.port === null ? 'starting' : 'open',
        account: r.account,
        shown: r.link.isShown,
        pages: r.windows.map((w) => ({ id: w.id, title: w.title })),
        ...(r.shownWindow ? { page: r.shownWindow, layers: r.windows.find((w) => w.id === r.shownWindow)?.views.map((v) => v.page.id) ?? [] } : {}),
        ...(r.note ? { note: r.note } : {}),
      };
    }
    const last = this.last.get(root);
    const prep = this.preparing.get(root);
    return { status: 'closed', account: last?.account ?? account, ...(last?.error ? { error: last.error } : {}), ...(prep ? { preparing: true, log: prep.log.slice(-PREPARE_LOG_LINES) } : {}) };
  }

  isOpen(root: string): boolean {
    return this.running.has(root);
  }

  private changed(root: string): void {
    const r = this.running.get(root);
    this.deps.onChange(root, this.state(root, r?.account ?? ''));
  }

  /**
   * 取り込んだリポジトリを動く状態にする（target.prepare をリポジトリの一番上で順に流す）。
   * npm のキャッシュや Electron の本体の取得に要るので HOME は手元のまま。秘密の環境変数は起動と同じく渡さない
   */
  async prepare(root: string, target: ElectronTarget, account: string): Promise<AppWindowState> {
    const commands = target.prepare ?? [];
    if (commands.length === 0) throw new Error(t('project.yaml の target に prepare がありません'));
    if (this.running.has(root)) throw new Error(t('アプリを閉じてから準備してください'));
    if (this.preparing.has(root)) return this.state(root, account);
    const top = launchRoot(root);
    const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
    const env: Record<string, string> = { ...appEnv(home), HOME: home, USERPROFILE: home };
    for (const k of ['APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME']) {
      if (process.env[k]) env[k] = process.env[k]!;
      else delete env[k];
    }
    delete env.GNOSIS_ECHO_SESSION_KEY;
    const prep = { child: null as ChildProcess | null, log: [] as string[], stopped: false };
    this.preparing.set(root, prep);
    this.last.set(root, { account });
    const push = (raw: string) => {
      // 相手のリポジトリの出力なので長さを信じない。手元の場所（ユーザー名を含む）は ~ に伏せる
      const line = (raw.length > PREPARE_LINE_CHARS ? `${raw.slice(0, PREPARE_LINE_CHARS)}…` : raw).split(home).join('~');
      prep.log.push(line);
      if (prep.log.length > PREPARE_LOG_LINES * 4) prep.log.splice(0, prep.log.length - PREPARE_LOG_LINES);
    };
    let changedAt = 0;
    const tell = () => {
      // 出力のたびに画面へ送ると多すぎるので間引く
      if (Date.now() - changedAt < 300) return;
      changedAt = Date.now();
      this.deps.onChange(root, this.state(root, account));
    };
    let error: string | undefined;
    try {
      for (const command of commands) {
        let child0: ChildProcess = undefined as unknown as ChildProcess;
        push(`$ ${command}`);
        tell();
        const code = await new Promise<number | null>((resolve, reject) => {
          // 自分のプロセスのまとまりで起こす（止めるとき、npm やビルドが起こした先の処理までまとめて止める）
          const child = spawn(command, { cwd: top, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
          prep.child = child;
          child0 = child;
          let rest = '';
          const take = (chunk: Buffer) => {
            const lines = (rest + chunk.toString('utf8')).split(/\r?\n|\r/);
            rest = lines.pop() ?? '';
            // 改行の無い出力を溜め続けない
            if (rest.length > PREPARE_LINE_CHARS * 4) {
              lines.push(rest);
              rest = '';
            }
            for (const line of lines) if (line.trim()) push(line);
            tell();
          };
          child.stdout?.on('data', take);
          child.stderr?.on('data', take);
          child.once('error', reject);
          // exit ではなく close（出力を握った先の処理が全部終わるまで、準備中のままにする）
          child.once('close', (c) => {
            if (rest.trim()) push(rest);
            resolve(c);
          });
        });
        // 出力を閉じても、まとまりの中に残った処理（裏で起こしたもの・止めても終わらないもの）がいれば止め、空になるまで待つ
        if (child0.pid) await groupGone(child0.pid);
        prep.child = null;
        if (prep.stopped) {
          error = t('準備をやめました');
          break;
        }
        if (code !== 0) {
          error = t('準備のコマンドが失敗しました（{command}、終了コード {code}）', { command: command.split(home).join('~'), code: String(code) });
          break;
        }
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      this.preparing.delete(root);
    }
    this.last.set(root, { account, ...(error ? { error: `${error}\n${prep.log.slice(-PREPARE_LOG_LINES).join('\n')}` } : {}) });
    const state = this.state(root, account);
    this.deps.onChange(root, state);
    return state;
  }

  /** 準備を止める */
  stopPrepare(root: string): void {
    const prep = this.preparing.get(root);
    if (!prep) return;
    prep.stopped = true;
    const child = prep.child;
    if (!child?.pid) return;
    // まとまりが空になるまでは prepare の中で待つ（groupGone が止まらないものを落とす）。Windows は taskkill /T /F で落とす
    killTree(child.pid, 'SIGTERM');
  }

  /** 開く。すでに開いていれば何もしない（同じデータを 2 つのアプリが同時に触らないように） */
  async open(root: string, target: ElectronTarget, account: string): Promise<AppWindowState> {
    if (this.running.has(root)) return this.state(root, account);
    if (this.preparing.has(root)) throw new Error(t('準備が終わってから開いてください'));
    this.last.set(root, { account });
    let link: AppHookLink | null = null;
    try {
      const cwd = resolveAppCwd(root, target.cwd);
      const note = checkAppBuild(cwd, target.args) ?? undefined;
      const bin = resolveElectronBin(root, cwd);
      const dir = this.deps.dataDir(root, account);
      const home = path.join(dir, 'home');
      const userData = path.join(dir, 'userData');
      fs.mkdirSync(userData, { recursive: true });
      // 前に開いたときのポートを読まない
      fs.rmSync(path.join(userData, 'DevToolsActivePort'), { force: true });
      const hook = path.join(dir, 'echo-app-hook.cjs');
      fs.writeFileSync(hook, APP_HOOK_SOURCE);
      link = new AppHookLink(async (url) => (await this.deps.openUrl?.(root, url, this.running.get(root)?.watching ?? false)) ?? false);
      const hookPort = await link.listen();
      const env = { ...appEnv(home, process.env, this.sessionKey(dir)), GNOSIS_ECHO_APP_HOOK: `${hookPort}:${link.token}` };
      // 残すデータの置き場・つなぐ口は最後に置く（同じ引数が args にあっても、後ろが効く）。
      // 見えない窓でも描き続けるよう、隠れた窓の間引きを切る
      const args = ['-r', hook, ...target.args, `--user-data-dir=${userData}`, '--remote-debugging-port=0', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', ...appKeychainArgs()];
      const child = spawn(bin, args, { cwd, env, stdio: 'ignore' });
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', () => resolve());
        child.once('error', reject);
      });
      const run: Running = { child, account, note, stopping: false, link, port: null, windows: [], want: null, watching: false, shownWindow: null, mirrors: new Map(), focus: null, poll: null };
      this.running.set(root, run);
      child.once('exit', (code, signal) => {
        if (this.running.get(root) !== run) return;
        this.stop(run);
        this.running.delete(root);
        // 人が閉じた（0）・echo が閉じた以外は、落ちたと知らせる
        const crashed = !run.stopping && code !== 0 && code !== null;
        const error = run.failure ?? (crashed ? t('アプリが終了しました（終了コード {code}）', { code: String(code ?? signal) }) : undefined);
        this.last.set(root, { account, ...(error ? { error } : {}) });
        this.deps.onChange(root, this.state(root, account));
      });
      this.changed(root);
      void this.connect(root, run, userData);
    } catch (e) {
      link?.close();
      this.last.set(root, { account, error: e instanceof Error ? e.message : String(e) });
      const state = this.state(root, account);
      this.deps.onChange(root, state);
      return state;
    }
    return this.state(root, account);
  }

  /** CDP のポートが書かれるのを待ってつなぐ。来なければ閉じて理由を出す */
  private async connect(root: string, run: Running, userData: string): Promise<void> {
    const deadline = Date.now() + START_MS;
    while (this.running.get(root) === run && run.port === null) {
      run.port = readDevToolsPort(userData);
      if (run.port !== null) break;
      if (Date.now() > deadline) {
        run.failure = t('アプリにつなげませんでした');
        this.close(root);
        return;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (this.running.get(root) !== run) return;
    await this.refresh(root, run);
    this.changed(root);
    if (run.watching) this.startPoll(root, run);
  }

  /** 窓の一覧と埋め込みのページの場所を読み直し、映すページをそろえる（増えた・減った・動いた） */
  private async refresh(root: string, run: Running): Promise<void> {
    if (run.port === null) return;
    let pages;
    try {
      const res = await fetch(`http://127.0.0.1:${run.port}/json/list`);
      pages = appPages(await res.json());
    } catch {
      return;
    }
    const layout = await run.link.layout();
    if (this.running.get(root) !== run) return;
    const sign = () => JSON.stringify([run.shownWindow, run.windows.map((w) => [w.id, w.title, w.views.map((v) => v.page.id)])]);
    const before = sign();
    run.windows = windowLayers(pages, layout);
    const pick = run.windows.find((w) => w.id === run.want) ?? run.windows[0] ?? null;
    run.shownWindow = run.watching && pick ? pick.id : null;
    this.sync(root, run, run.watching ? pick : null);
    if (before !== sign()) this.changed(root);
  }

  /** 映す窓のページ（本体と埋め込み）だけに中継をそろえる */
  private sync(root: string, run: Running, w: AppWindowLayers | null): void {
    const want = new Map<string, { page: AppWindowLayers['main']; bounds: Rect | null }>();
    if (w) {
      want.set(w.main.id, { page: w.main, bounds: null });
      for (const v of w.views) want.set(v.page.id, { page: v.page, bounds: v.bounds });
    }
    for (const [id, m] of run.mirrors) {
      if (!want.has(id)) {
        m.close();
        run.mirrors.delete(id);
      }
    }
    if (run.focus && !want.has(run.focus)) run.focus = null;
    for (const [id, { page, bounds }] of want) {
      // 場所は毎回替わりうるので、コマを送るときに今の場所を読む
      const where = () => (w?.views.find((v) => v.page.id === id)?.bounds ?? bounds);
      if (run.mirrors.has(id)) continue;
      const mirror = new AppMirror(
        page,
        (f) => this.deps.onFrame(root, { ...f, window: w!.id, layer: id, bounds: id === w!.main.id ? null : where() }),
        () => {
          if (run.mirrors.get(id) === mirror) run.mirrors.delete(id);
          void this.refresh(root, run);
        },
      );
      run.mirrors.set(id, mirror);
    }
  }

  private startPoll(root: string, run: Running): void {
    if (run.poll) return;
    run.poll = setInterval(() => void this.refresh(root, run), POLL_MS);
  }

  /** 本文に映している間だけ画面を受ける。page で映す窓を選ぶ */
  watch(root: string, on: boolean, page?: string): void {
    const run = this.running.get(root);
    if (!run) return;
    run.watching = on;
    if (page !== undefined) run.want = page;
    if (!on) {
      if (run.poll) clearInterval(run.poll);
      run.poll = null;
      run.shownWindow = null;
      this.sync(root, run, null);
      return;
    }
    if (run.port === null) return;
    this.startPoll(root, run);
    void this.refresh(root, run);
  }

  /** 窓が出るまで待つ。開けなければ理由を投げる */
  async ready(root: string, stopped: () => boolean): Promise<void> {
    const deadline = Date.now() + START_MS;
    while (!(await this.aiPage(root))) {
      if (!this.running.has(root)) throw new Error(this.last.get(root)?.error ?? t('アプリが開いていません'));
      if (stopped()) throw new Error(t('止めました'));
      if (Date.now() > deadline) throw new Error(t('アプリの窓が出てきませんでした'));
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** 会話の AI が触る窓の本体のページ: 映している窓（映していなければ人が選んだ窓か最初の窓）。開いていなければ null */
  async aiPage(root: string): Promise<AppPage | null> {
    const run = this.running.get(root);
    if (!run) return null;
    await this.refresh(root, run);
    if (this.running.get(root) !== run) return null;
    return (run.windows.find((w) => w.id === (run.shownWindow ?? run.want)) ?? run.windows[0])?.main ?? null;
  }

  input(root: string, input: MirrorInput): void {
    const run = this.running.get(root);
    if (!run || run.link.isShown) return;
    const w = run.windows.find((x) => x.id === run.shownWindow);
    if (!w) return;
    const main = run.mirrors.get(w.main.id);
    if (input.kind === 'mouse' || input.kind === 'wheel') {
      // 本体の上の点を、そこに重なっている埋め込みのページの中の点に直す
      const size = main?.size ?? { width: 1, height: 1 };
      const hit = hitLayer(w, input.x * size.width, input.y * size.height, size);
      if (input.kind === 'mouse' && input.event === 'down') run.focus = hit.id;
      run.mirrors.get(hit.id)?.input({ ...input, x: hit.x, y: hit.y });
      return;
    }
    (run.mirrors.get(run.focus ?? w.main.id) ?? main)?.input(input);
  }

  /** 窓で触る（true）か、echo の中に映す（false）か */
  setShown(root: string, shown: boolean): void {
    const run = this.running.get(root);
    if (!run) return;
    run.link.setShown(shown);
    this.changed(root);
  }

  private stop(run: Running): void {
    if (run.poll) clearInterval(run.poll);
    run.poll = null;
    this.sync('', run, null);
    run.link.close();
  }

  /** 閉じる。アプリには終了を頼み（データを書き終えられるように）、終わらなければ落とす */
  close(root: string): void {
    const r = this.running.get(root);
    if (!r) return;
    r.stopping = true;
    this.stop(r);
    r.child.kill('SIGTERM');
    const force = setTimeout(() => {
      if (r.child.exitCode === null && r.child.signalCode === null) r.child.kill('SIGKILL');
    }, 5000);
    force.unref();
  }

  /** echo を閉じるとき。開いたアプリを残さない */
  closeAll(): void {
    for (const root of [...this.running.keys()]) this.close(root);
    // echo が終わるので待てない。準備はまとまりごとすぐ落とす（途中で止まっても、もう一度準備すればよい）
    for (const prep of this.preparing.values()) {
      prep.stopped = true;
      if (prep.child?.pid) killTree(prep.child.pid, 'SIGKILL');
    }
  }

  /** echo を試すとき、echo の保存を暗号化する鍵（GNOSIS_ECHO_SESSION_KEY）。データと一緒に残さないと、次に開いたときログインが消える */
  private sessionKey(dir: string): string {
    const file = path.join(dir, 'session-key');
    try {
      const raw = fs.readFileSync(file);
      const sealed = raw.subarray(0, 6).toString() === 'sealed';
      const key = sealed ? this.deps.crypt?.decrypt(raw.subarray(6)) : raw.toString('utf8');
      if (key) return key;
    } catch {
      // 初めて開く
    }
    const key = crypto.randomBytes(32).toString('base64');
    const sealed = this.deps.crypt?.encrypt(key);
    fs.writeFileSync(file, sealed ? Buffer.concat([Buffer.from('sealed'), sealed]) : key, { mode: 0o600 });
    return key;
  }
}
