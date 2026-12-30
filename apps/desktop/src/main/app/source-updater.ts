import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { app, shell } from 'electron';
import {
  APP_SOURCE_PATHS,
  CHANGE_LOG_FORMAT,
  PATH_MARK,
  bundleFromExecPath,
  changeTitles,
  decideSource,
  defaultWorkDir,
  fallbackPath,
  gitErrorMessage,
  isInside,
  parseBuildLine,
  parseMarkedPath,
  sameWindowsDrive,
  shortCommit,
  type SourceDiff,
  type SourceOrigin,
} from './source-policy';
import {
  FIRST_CHECK_DELAY_MS,
  SOURCE_CHECK_INTERVAL_MS,
  isCheckDue,
  type AppUpdater,
  type UpdateStatus,
} from './update-policy';
import { SWAP_MARKER, SWAP_SCRIPT_SH, SWAP_SCRIPT_WINDOWS } from './swap-scripts';
import type { UpdaterDeps } from './updater';
import { isDevEdition } from './app-name';
import { t } from '../i18n.ts';

/**
 * ソースから更新。手元でビルドしたアプリ（配信先なし・未署名）が、ビルド元リポジトリの main の進みを見つけ、
 * この PC（macOS / Windows）でビルドし直して自分を入れ替える。流れは配信版（updater.ts）と同じ
 * 「確認 → 更新する（ユーザー操作）→ ビルドが済んだらそのまま再起動して適用」。
 *
 * - 確認: 作業フォルダの clone を `git fetch` し、焼き込まれたビルド元コミットと origin の既定ブランチを比べる。
 *   通信は git だけで、認証は利用者の git の設定（credential helper）に任せる。
 * - ビルド: clone を新しいコミットに合わせ、**そのコミットに入っている** scripts/build-local.mjs を呼ぶ。
 *   手順をアプリ側に持たないので、ビルド手順が変わっても古いアプリから新しい版を作れる。
 *   同梱ブラウザとサンプルは動いているアプリから引き継ぐ（毎回ダウンロードしない）。
 * - 入れ替え: アプリの終了を待つ小さなスクリプト（macOS は sh、Windows は PowerShell）に任せる。
 *   前の版は作業フォルダの previous/ に 1 世代残す。
 * - 実行・組み立て・会話・ブラウザの途中でも再起動してよい（起動し直したあと続きから。updater.ts と同じ）。
 */
export class SourceUpdater implements AppUpdater {
  private status: UpdateStatus;
  /** 作業フォルダ。clone・node_modules・ビルド結果はどれも作り直せるので Caches に置く */
  private readonly root: string;
  private readonly repo: string;
  private readonly logPath: string;
  private readonly readyPath: string;
  private toolPath: Promise<string> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private checking = false;
  /** 見つけた main のコミット（更新先） */
  private target: string | undefined;
  /** ビルド済みで入れ替えを待っている .app */
  private readyApp: string | undefined;
  private building: ChildProcess | undefined;
  private cancelled = false;

  constructor(
    private readonly deps: UpdaterDeps,
    private readonly origin: SourceOrigin,
  ) {
    this.root =
      process.env.ECHO_SOURCE_UPDATE_DIR?.trim() ||
      defaultWorkDir(process.platform, app.getPath('home'), process.env.LOCALAPPDATA, isDevEdition(app));
    this.repo = path.join(this.root, 'repo');
    this.logPath = path.join(this.root, 'update.log');
    this.readyPath = path.join(this.root, 'ready.json');
    this.status = {
      state: 'idle',
      currentVersion: app.getVersion(),
      currentCommit: shortCommit(origin.commit),
      mode: 'source',
      autoCheck: deps.getAutoCheck(),
    };
    // ビルドの途中でアプリを終了したら、子プロセス（npm・electron-builder）を残さない
    app.on('before-quit', () => this.killBuild());
  }

  get snapshot(): UpdateStatus {
    return this.status;
  }

  start(): void {
    setTimeout(() => this.poke(), FIRST_CHECK_DELAY_MS);
    this.timer = setInterval(() => this.poke(), SOURCE_CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  poke(): void {
    if (!this.deps.getAutoCheck()) return;
    if (!isCheckDue(this.deps.getLastCheckAt(), Date.now(), SOURCE_CHECK_INTERVAL_MS)) return;
    void this.check(false);
  }

  setAutoCheck(on: boolean): void {
    this.deps.setAutoCheck(on);
    this.update({ autoCheck: on });
  }

  async check(userInitiated: boolean): Promise<void> {
    // ビルド中・ビルド済みの状態を確認結果で上書きしない
    if (this.status.state === 'downloading' || this.status.state === 'downloaded') {
      this.update({ userInitiated });
      return;
    }
    if (this.checking) {
      if (userInitiated) this.update({ state: 'checking', userInitiated, message: undefined });
      return;
    }
    this.checking = true;
    // 自動確認は裏で行う。出ている「更新があります」を数分おきに「確認中」で消さないため
    if (userInitiated) this.update({ state: 'checking', userInitiated, message: undefined });
    try {
      const head = await this.syncRepo();
      const diff = await this.diff(head);
      this.deps.setLastCheckAt(Date.now());
      // 確認の途中で「更新する」が押されていたら、結果で状態を上書きしない。
      // 上書きすると組み立て中に「更新があります」へ戻ってボタンがまた押せ、2 本の組み立てが同じフォルダでぶつかる
      // （片方が出来上がりを確かめている間に、もう片方が消して作り直し、理由の文なしで「起動できませんでした」になった）
      if (this.building_()) return;
      const { available, localOnly } = decideSource(this.origin, diff);
      if (!available) {
        this.target = undefined;
        this.update({ state: 'not-available', version: undefined, changes: undefined, behind: undefined, localOnly });
        return;
      }
      this.target = head;
      const found: Partial<UpdateStatus> = {
        version: shortCommit(head),
        // 今の版のコミットがリモートに無いときは、何が入るのかを数えられない
        ...(diff.behind === null ? { behind: undefined, changes: [] } : await this.changes(head)),
        localOnly,
        message: undefined,
        step: undefined,
      };
      // 前にビルドしたまま入れ替えていない版が、ちょうどこのコミットならそれを使う
      const ready = this.readReady();
      if (ready && ready.commit === head) {
        this.readyApp = ready.app;
        this.update({ ...found, state: 'downloaded' });
      } else {
        this.update({ ...found, state: 'available' });
      }
    } catch (e) {
      // 自動確認の失敗は画面に出さない。出ている「更新があります」も消さない
      if (!userInitiated && this.status.state === 'available') return;
      this.update({ state: 'error', message: errorMessage(e), hasLog: false });
    } finally {
      this.checking = false;
    }
  }

  /** 更新先のコミットをこの PC でビルドする（配信版の「ダウンロード」にあたる）。 */
  async download(): Promise<void> {
    if (this.status.state !== 'available' || !this.target || this.downloading) return;
    this.downloading = true;
    try {
      await this.downloadOnce();
    } finally {
      this.downloading = false;
    }
  }

  /** 組み立て中か、組み立て済みか（await をまたいで読むので、型の絞り込みに頼らず関数で読む）。 */
  private building_(): boolean {
    return this.status.state === 'downloading' || this.status.state === 'downloaded';
  }

  /** 同時に 1 本だけ（download が守る）。 */
  private downloading = false;

  private async downloadOnce(): Promise<void> {
    if (!this.target) return;
    const target = this.target;
    const bundle = this.bundle();
    this.cancelled = false;
    this.readyApp = undefined;
    fs.rmSync(this.readyPath, { force: true });
    fs.writeFileSync(this.logPath, `[update] ${new Date().toISOString()} ${this.status.currentCommit} → ${shortCommit(target)}\n`);
    this.update({ state: 'downloading', percent: undefined, step: t('ソースを取得しています'), hasLog: true, message: undefined });
    try {
      // 前に隣へ写したまま入れ替えなかった版（Windows。印のあるものだけ）は、この版のものではないので片付ける
      if (process.platform === 'win32') await this.removeStaged(`${bundle}.new`).catch(() => undefined);
      await this.git(['checkout', '--force', '--detach', target], this.repo);
      const script = path.join(this.repo, 'apps/desktop/scripts/build-local.mjs');
      if (!fs.existsSync(script)) {
        throw new Error(t('更新先のソースにビルド手順（apps/desktop/scripts/build-local.mjs）がありません'));
      }
      let built: string | undefined;
      await this.run('node', [script, '--seed-from', bundle], {
        cwd: this.repo,
        track: true,
        onLine: (line) => {
          const parsed = parseBuildLine(line);
          if (!parsed) return;
          if ('step' in parsed) this.update({ step: parsed.step });
          else built = parsed.app;
        },
      });
      if (!built || !fs.existsSync(built)) throw new Error(t('ビルドは終わりましたが、出来上がったアプリが見つかりません'));
      built = await this.stage(built, bundle);
      fs.writeFileSync(this.readyPath, JSON.stringify({ commit: target, app: built }), 'utf8');
      this.readyApp = built;
      this.update({ state: 'downloaded', step: undefined, percent: 100 });
      // 隣へ写している間に「中止」を押されていたら、出来上がり（ビルドは済んでいる）は残して勝手に再起動しない
      // （「再起動して更新」で入れ替えられる。写しかけの隣のフォルダは stage が消している）
      if (this.cancelled) return;
      // 押したのは「更新する」なので、ビルドが済んだらそのまま入れ替える（「再起動して更新」をもう一度押させない）
      this.install();
    } catch (e) {
      if (this.cancelled) {
        this.update({ state: 'available', step: undefined });
        return;
      }
      this.update({ state: 'error', message: errorMessage(e), step: undefined, userInitiated: true, hasLog: true });
    }
  }

  cancel(): void {
    if (this.status.state !== 'downloading') return;
    this.cancelled = true;
    this.killBuild();
  }

  /**
   * Windows で、出来上がった版が動いているアプリと別のドライブにあるとき（作業フォルダは C:、アプリは D: など）、
   * アプリの隣（<フォルダ>.new）へ先に写しておく。同じドライブの中なら入れ替えは rename で一瞬だが、別のドライブだと
   * 1GB 近いコピーになり、アプリが閉じたまま何分も何も起きないように見えた（#751）。写すのはアプリが動いている間に済ませ、
   * 写せなければ元の場所のまま入れ替えスクリプトに任せる（コピーになるが動く）。
   * コピーは robocopy に任せる。Electron の main の fs は app.asar をフォルダに見せるので、fs.cp では壊れた版ができる。
   * 別プロセスなので「中止」（killBuild）で止められる。
   */
  private async stage(built: string, bundle: string): Promise<string> {
    if (process.platform !== 'win32' || sameWindowsDrive(built, bundle)) return built;
    const staged = `${bundle}.new`;
    // 隣は利用者の場所。前回の写しかけ（印あり）は消すが、同じ名前の別物があれば触らず、従来のコピーの経路に任せる
    if (!(await this.removeStaged(staged))) {
      this.log(`[stage] ${staged} exists and is not ours; the swap script will copy instead\n`);
      return built;
    }
    this.update({ step: t('新しい版をアプリの隣に写しています'), percent: undefined });
    try {
      fs.mkdirSync(staged, { recursive: true });
      fs.writeFileSync(path.join(staged, SWAP_MARKER), '');
      // 0〜7 = 成功（1 = 写した、2 = 余分があった …）、8 以上が失敗
      await this.run(robocopy(), [built, staged, '/E', '/R:3', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], {
        track: true,
        ok: (code) => code !== null && code < 8,
      });
      return staged;
    } catch (e) {
      if (!this.cancelled) this.log(`[stage] could not copy; the swap script will copy instead: ${errorMessage(e)}\n`);
      await this.removeStaged(staged);
      return built;
    }
  }

  /**
   * Windows で隣の写し（<フォルダ>.new）を消す。自分が作った印（SWAP_MARKER）の無いフォルダやリンクは利用者のものなので消さず false。
   * main の fs は app.asar の中を辿ろうとして失敗するので、中身は robocopy の /MIR（空のフォルダに合わせる）で空にしてから消す。
   * シェルを通さないので、パスの記号がコマンドとして解釈されることはない。
   */
  private async removeStaged(dir: string): Promise<boolean> {
    if (!fs.existsSync(dir)) return true;
    // リンク（junction / symlink）の先に印があっても、消すとリンク先を消してしまうので自分のものとみなさない
    if (fs.lstatSync(dir).isSymbolicLink() || !fs.existsSync(path.join(dir, SWAP_MARKER))) return false;
    const empty = path.join(this.root, 'empty');
    fs.mkdirSync(empty, { recursive: true });
    await this.run(robocopy(), [empty, dir, '/MIR', '/R:3', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], {
      ok: (code) => code !== null && code < 8,
    });
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }

  /** 入れ替えスクリプトを起動済みか。「再起動して更新」を続けて押しても、同じフォルダを 2 本で取り合わない */
  private swapping = false;

  install(): void {
    if (this.status.state !== 'downloaded' || !this.readyApp) return;
    if (this.swapping) {
      app.quit();
      return;
    }
    const bundle = this.bundle();
    if (!fs.existsSync(this.readyApp)) {
      this.readyApp = undefined;
      this.update({ state: 'error', message: t('ビルド済みのアプリが見つかりません。もう一度確認してください'), userInitiated: true });
      return;
    }
    const previous = path.join(this.root, 'previous', path.basename(bundle));
    // アプリ自身は動いている間は入れ替えられないので、終了を待って入れ替え、起動し直すスクリプトに任せる
    let child: ChildProcess;
    if (process.platform === 'win32') {
      // PowerShell は -File でしかスクリプトを渡せないので、作業フォルダに書いてから呼ぶ
      const script = path.join(this.root, 'swap.ps1');
      fs.writeFileSync(script, SWAP_SCRIPT_WINDOWS, 'utf8');
      const powershell = path.join(systemRoot(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      child = spawn(
        powershell,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
          String(process.pid), bundle, this.readyApp, previous, this.logPath, path.basename(process.execPath)],
        // cwd をアプリのフォルダにしない（エクスプローラーから起動したアプリの cwd はアプリのフォルダで、そのまま継がせると
        // スクリプト自身がフォルダを掴んで rename を妨げる）
        { cwd: this.root, detached: true, stdio: 'ignore', windowsHide: true },
      );
    } else {
      child = spawn('/bin/sh', ['-c', SWAP_SCRIPT_SH, 'echo-swap', String(process.pid), bundle, this.readyApp, previous, this.logPath], {
        cwd: this.root,
        detached: true,
        stdio: 'ignore',
      });
    }
    child.unref();
    this.swapping = true;
    this.note(`[install] ${this.readyApp} -> ${bundle} (pid ${process.pid})\n`);
    // スクリプトが起動できたのを見てから終了する。起動できなければ（PowerShell が無い・実行を止められている等）、
    // 黙って終了して戻ってこないのでなく、画面に知らせて動き続ける（理由はログに。画面に手元のパスを出さない）
    child.once('spawn', () => app.quit());
    child.once('error', (e) => {
      // 起動に失敗したときは exit が来ないので、ここで戻す（次に押したとき、終了だけして戻ってこないのを防ぐ）
      this.swapping = false;
      this.note(`[install] could not start the swap script: ${errorMessage(e)}\n`);
      this.update({ state: 'error', message: t('入れ替えの処理を開始できませんでした。ログを開いて確かめてください'), userInitiated: true, hasLog: true });
    });
    // 終了が取り消されるなどしてスクリプトが諦めて終わったら、次に押したときにまた起動できるようにする
    child.once('exit', () => {
      this.swapping = false;
    });
  }

  openLog(): void {
    if (fs.existsSync(this.logPath)) void shell.openPath(this.logPath);
  }

  /** 動いているアプリ（macOS は .app、Windows は exe のフォルダ）。入れ替えられる場所に無ければ、時間のかかるビルドの前に断る。 */
  private bundle(): string {
    const bundle = bundleFromExecPath(process.execPath, process.platform);
    if (!bundle) {
      throw new Error(
        process.platform === 'win32'
          ? t('このアプリは入れ替えられる場所にありません。win-unpacked フォルダごと置き場所を決めて、そこから開き直してください')
          : t('このアプリは入れ替えられる場所にありません。アプリケーションフォルダに置いてから開き直してください'),
      );
    }
    // 作業フォルダの clone の release/ から起動していると、ビルドが動いているアプリ自身を消してしまう
    if (isInside(this.root, bundle, process.platform)) {
      throw new Error(t('このアプリは更新の作業フォルダ（{root}）の中にあります。別の場所に移してから開き直してください', { root: this.root }));
    }
    try {
      fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    } catch {
      throw new Error(t('アプリの置き場所（{dir}）に書き込めないため、更新できません', { dir: path.dirname(bundle) }));
    }
    return bundle;
  }

  /** 作業フォルダの clone を最新にして、origin の既定ブランチのコミットを返す。 */
  private async syncRepo(): Promise<string> {
    fs.mkdirSync(this.root, { recursive: true });
    const usable =
      fs.existsSync(path.join(this.repo, '.git')) &&
      (await this.git(['rev-parse', '--git-dir'], this.repo).then(
        () => true,
        () => false,
      ));
    if (!usable) {
      // 無い、または途中で止まった clone。作り直せるものしか入っていないので消してやり直す
      fs.rmSync(this.repo, { recursive: true, force: true });
      await this.git(['clone', '--no-checkout', '--', this.origin.repoUrl, this.repo]);
    } else {
      await this.git(['remote', 'set-url', 'origin', this.origin.repoUrl], this.repo);
      await this.git(['fetch', '--prune', 'origin'], this.repo);
      // 既定ブランチの付け替えに追従する。失敗しても clone 時点の既定ブランチで続ける
      await this.git(['remote', 'set-head', 'origin', '--auto'], this.repo).catch(() => undefined);
    }
    return (await this.git(['rev-parse', '--verify', 'refs/remotes/origin/HEAD^{commit}'], this.repo)).trim();
  }

  private async diff(head: string): Promise<SourceDiff> {
    const built = this.origin.commit;
    const known = await this.git(['cat-file', '-e', `${built}^{commit}`], this.repo).then(
      () => true,
      () => false,
    );
    if (!known) return { head, behind: null, ahead: null };
    // 左 = 今の版にだけあるコミット（ahead）、右 = main にだけあるコミット（behind）。
    // アプリの中身に触れたコミットだけを数える（サイトだけの更新で「更新があります」にしない）
    const out = await this.git(
      ['rev-list', '--left-right', '--count', `${built}...${head}`, '--', ...APP_SOURCE_PATHS],
      this.repo,
    );
    const [ahead, behind] = out.trim().split(/\s+/).map(Number);
    return { head, ahead, behind };
  }

  /** main に入った変更の件数と見出し。PR の中のコミットは数えず、main に直接並んだもの（first-parent）のうちアプリに触れたものだけ。 */
  private async changes(head: string): Promise<{ behind: number; changes: string[] }> {
    const range = `${this.origin.commit}..${head}`;
    const count = await this.git(['rev-list', '--first-parent', '--count', range, '--', ...APP_SOURCE_PATHS], this.repo);
    const log = await this.git(
      ['log', '--first-parent', '-n', '20', `--format=${CHANGE_LOG_FORMAT}`, range, '--', ...APP_SOURCE_PATHS],
      this.repo,
    );
    return { behind: Number(count.trim()), changes: changeTitles(log) };
  }

  private readReady(): { commit: string; app: string } | null {
    try {
      const ready = JSON.parse(fs.readFileSync(this.readyPath, 'utf8')) as { commit?: unknown; app?: unknown };
      if (typeof ready.commit !== 'string' || typeof ready.app !== 'string') return null;
      // 入れ替えが済むと .app は移動して無くなる
      if (!fs.existsSync(ready.app)) return null;
      return { commit: ready.commit, app: ready.app };
    } catch {
      return null;
    }
  }

  private async git(args: string[], cwd?: string): Promise<string> {
    try {
      return await this.run('git', args, { cwd, timeoutMs: 120_000 });
    } catch (e) {
      throw new Error(gitErrorMessage(e instanceof CommandError ? e.stderr : String(e)));
    }
  }

  /** コマンドを利用者のシェルと同じ PATH で実行し、標準出力を返す。ビルド中の出力は update.log にも残す。 */
  private async run(
    cmd: string,
    args: string[],
    opts: { cwd?: string; timeoutMs?: number; track?: boolean; onLine?: (line: string) => void; ok?: (code: number | null) => boolean },
  ): Promise<string> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      // Windows の GUI アプリは利用者の PATH をそのまま持っているので、シェルに聞かない
      PATH: await (this.toolPath ??= process.platform === 'win32' ? Promise.resolve(process.env.PATH ?? '') : loginShellPath()),
      // 認証情報が無いときに入力待ちで止まらず、失敗として返させる（GCM_INTERACTIVE は Windows の Git Credential Manager 向け）
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
    };
    // 配信先や CI の指定が紛れ込むと、出来上がる版が「ソースから更新できない版」になる
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ECHO_UPDATE_URL', 'ECHO_RELEASE', 'CI', 'ECHO_WIN_SIGN_ENDPOINT', 'ECHO_WIN_SIGN_ACCOUNT', 'ECHO_WIN_SIGN_PROFILE', 'ECHO_WIN_PUBLISHER']) delete env[key];
    this.log(`$ ${cmd} ${args.join(' ')}\n`);
    return new Promise((resolve, reject) => {
      // detached: 子が孫（npm → node → electron-builder）を作るので、プロセスグループごと止められるようにする。
      // windowsHide: Windows で detached にすると子が自分のコンソール窓を持つので、それを出さない
      const child = spawn(cmd, args, { cwd: opts.cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      if (opts.track) this.building = child;
      const timer = opts.timeoutMs ? setTimeout(() => killGroup(child), opts.timeoutMs) : undefined;
      let stdout = '';
      let stderr = '';
      let pending = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        this.log(chunk);
        if (!opts.onLine) {
          stdout += chunk;
          return;
        }
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) opts.onLine(line);
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        this.log(chunk);
        // 失敗の説明に使うのは末尾だけ
        stderr = (stderr + chunk).slice(-4000);
      });
      const done = (error?: Error) => {
        if (timer) clearTimeout(timer);
        if (this.building === child) this.building = undefined;
        if (error) reject(error);
        else resolve(stdout);
      };
      child.on('error', (e: NodeJS.ErrnoException) =>
        done(
          e.code === 'ENOENT'
            ? new Error(t('{cmd} が見つかりません。ソースから更新するには git と Node.js（npm）が要ります', { cmd }))
            : e,
        ),
      );
      child.on('close', (code) => {
        if (pending && opts.onLine) opts.onLine(pending);
        done((opts.ok ?? ((c) => c === 0))(code) ? undefined : new CommandError(cmd, code, stderr));
      });
    });
  }

  private killBuild(): void {
    if (this.building) killGroup(this.building);
  }

  private log(text: string): void {
    // 残すのはビルドの記録だけ。数分おきの確認まで書くと、ログが際限なく伸びる
    if (this.status.state !== 'downloading') return;
    this.note(text);
  }

  /** 状態によらず update.log に書く（入れ替えの開始。失敗したときに「ログを開く」で何が起きたか追えるように）。 */
  private note(text: string): void {
    try {
      fs.appendFileSync(this.logPath, text);
    } catch {
      // ログが書けなくても更新は続ける
    }
  }

  private update(patch: Partial<UpdateStatus>): void {
    this.status = { ...this.status, ...patch };
    this.deps.send(this.status);
  }
}

class CommandError extends Error {
  constructor(
    cmd: string,
    code: number | null,
    readonly stderr: string,
  ) {
    const last = stderr.trim().split('\n').filter(Boolean).pop();
    super(t('{cmd} が失敗しました（終了コード {code}）', { cmd, code: code ?? t('不明') }) + (last ? `: ${last.slice(0, 200)}` : ''));
  }
}

/** Windows のシステムフォルダ（powershell・robocopy の置き場）。 */
function systemRoot(): string {
  return process.env.SystemRoot || 'C:\\Windows';
}

function robocopy(): string {
  return path.join(systemRoot(), 'System32', 'robocopy.exe');
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    // Windows にプロセスグループのシグナルは無い。/T で子孫（npm → node → electron-builder）ごと止める
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // もう終わっている
  }
}

/**
 * 利用者のログインシェルの PATH。Finder から起動したアプリの PATH には Homebrew や nvm の
 * node・npm・gh が入っていないので、シェルに一度だけ聞く。
 */
function loginShellPath(): Promise<string> {
  return new Promise((resolve) => {
    let out = '';
    const finish = () => resolve(fallbackPath(parseMarkedPath(out) ?? process.env.PATH));
    try {
      const child = spawn(process.env.SHELL || '/bin/zsh', ['-ilc', `printf '%s' "${PATH_MARK}$PATH${PATH_MARK}"`], {
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 10_000,
      });
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
      child.on('error', finish);
      child.on('close', finish);
    } catch {
      finish();
    }
  });
}

function errorMessage(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return text.split('\n')[0].slice(0, 300);
}
