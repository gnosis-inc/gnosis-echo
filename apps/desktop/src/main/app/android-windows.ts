/**
 * Android の端末（エミュレータ・つないだ端末）を echo の「アプリ」の画面に映す（#1005）。
 * AppWindows（Electron）と同じ状態・コマの形で返し、画面と IPC はそのまま使う。
 * - 起動: avd ならエミュレータを窓なしで起動して起動を待つ。serial ならつながっている端末をそのまま使う
 * - 映し: 映している間だけ `adb exec-out screencap -p` を繰り返す（段 0 で 1 枚 約 100ms）
 * - 入力: android-input.ts で adb の命令に直して順に流す
 * - 閉じる: echo が起動したエミュレータだけ止める（前から動いていた端末は触らない）
 */
import { t } from '../i18n.ts';
import { androidCommands, newInputState, textUnsupported, type InputState } from './android-input.ts';
import type { AppFrame, AppWindowState } from './app-windows.ts';
import type { MirrorInput } from './app-mirror.ts';

/** project.yaml の target（kind: mobile・platform: android）のうち、映すのに使うところ */
export type AndroidTarget = { avd?: string; serial?: string; appId?: string };

export type AndroidFrame = AppFrame & { mime: 'image/png' };

export type AndroidWindowsDeps = {
  /** adb と emulator の場所（SDK が見つからなければ null） */
  tools: () => { adb: string; emulator: string | null } | null;
  /** コマンドを流して終わりを待つ。終了コード 0 なら標準出力 */
  exec: (file: string, args: string[], timeoutMs: number) => Promise<Buffer | null>;
  /** エミュレータを起動する（終わりを待たない）。起動できなかったら onExit に理由が届く */
  spawn: (file: string, args: string[]) => { kill: () => void; onExit: (cb: (code: number | null, error?: Error) => void) => void };
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  onChange: (root: string, state: AppWindowState) => void;
  onFrame: (root: string, frame: AndroidFrame) => void;
};

type Running = {
  serial: string;
  title: string;
  account: string;
  /** echo が起動したエミュレータ（閉じるときに止める） */
  started?: { kill: () => void };
  status: 'starting' | 'open';
  size: { width: number; height: number };
  input: InputState;
  /** 入力を順に流す（前の命令が終わってから次） */
  queue: Promise<void>;
  watching: boolean;
  /** 映しのループの世代。止めてすぐ再開したとき、前のループを終わらせる */
  generation: number;
  /** 動いている映しのループの終わり（次のループは前のが終わってから始める。写しを同時に 2 枚撮らない） */
  loopDone: Promise<void>;
  stopping: boolean;
  /** 開いたまま知らせること（アプリが入っていない等） */
  note?: string;
  /** 入力について知らせること（打てない文字）。次に打てる文字を打てば消える */
  inputNote?: string;
};

/** 起動を待つ上限（エミュレータの初回の起動は 1〜2 分かかる） */
const BOOT_MS = 240_000;
/** コマとコマの間（screencap 自体に 100ms ほどかかる） */
const FRAME_GAP_MS = 120;

/**
 * project.yaml の値の形。target は取り込んだ他人のプロジェクトから来うる（信頼できない）。
 * appId は `adb shell`（端末のシェル）に渡るので、Android のパッケージ名の形だけを通す
 */
const APP_ID = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const AVD = /^[A-Za-z0-9._-]+$/;
const SERIAL = /^[A-Za-z0-9._:-]+$/;

/** 形の合わない値の名前（無ければ null） */
export function badTargetField(target: AndroidTarget): 'appId' | 'avd' | 'serial' | null {
  if (target.appId !== undefined && !APP_ID.test(target.appId)) return 'appId';
  if (target.avd !== undefined && !AVD.test(target.avd)) return 'avd';
  if (target.serial !== undefined && !SERIAL.test(target.serial)) return 'serial';
  return null;
}

/** PNG の幅と高さ（IHDR）。読めなければ null */
export function pngSize(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47 || png.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** 使っていないエミュレータの番号（5554〜5584 の偶数。serial は emulator-<番号>） */
export function freeEmulatorPort(devices: string[]): number | null {
  const used = new Set(devices.map((d) => /^emulator-(\d+)$/.exec(d)?.[1]).filter(Boolean).map(Number));
  for (let port = 5554; port <= 5584; port += 2) if (!used.has(port)) return port;
  return null;
}

export class AndroidWindows {
  private readonly running = new Map<string, Running>();
  private readonly last = new Map<string, AppWindowState>();

  private readonly deps: AndroidWindowsDeps;

  constructor(deps: AndroidWindowsDeps) {
    this.deps = deps;
  }

  state(root: string): AppWindowState {
    const r = this.running.get(root);
    if (!r) return this.last.get(root) ?? { status: 'closed', account: '' };
    return { status: r.status, account: r.account, shown: false, canShow: false, pages: [{ id: 'android', title: r.title }], page: 'android', layers: [], ...(r.note || r.inputNote ? { note: [r.note, r.inputNote].filter(Boolean).join(' ') } : {}) };
  }

  isOpen(root: string): boolean {
    return this.running.has(root);
  }

  private emit(root: string, extra: Partial<AppWindowState> = {}): void {
    const state = { ...this.state(root), ...extra };
    if (!this.running.has(root)) this.last.set(root, state);
    this.deps.onChange(root, state);
  }

  private async adb(serial: string | null, args: string[], timeoutMs = 15_000): Promise<Buffer | null> {
    const tools = this.deps.tools();
    if (!tools) return null;
    return this.deps.exec(tools.adb, serial ? ['-s', serial, ...args] : args, timeoutMs);
  }

  /** 使える端末の serial（device の行だけ） */
  private async devices(): Promise<string[]> {
    const out = await this.adb(null, ['devices']);
    return (out?.toString('utf8') ?? '').split(/\r?\n/).slice(1).map((l) => l.trim().split(/\s+/)).filter((c) => c[1] === 'device').map((c) => c[0]);
  }

  /** その avd で動いているエミュレータ（あればそれを使う。二重に起動しない） */
  private async runningAvd(avd: string, devices: string[]): Promise<string | null> {
    for (const d of devices.filter((x) => x.startsWith('emulator-'))) {
      const name = (await this.adb(d, ['emu', 'avd', 'name']))?.toString('utf8').split(/\r?\n/)[0]?.trim();
      if (name === avd) return d;
    }
    return null;
  }

  async open(root: string, target: AndroidTarget, account: string): Promise<AppWindowState> {
    if (this.running.has(root)) return this.state(root);
    const tools = this.deps.tools();
    if (!tools) return this.fail(root, account, t('Android SDK が見つかりません（gnosis-echo mobile doctor で確かめられます）'));
    if (!target.serial && !target.avd) return this.fail(root, account, t('project.yaml の target に avd か serial を書いてください'));
    const bad = badTargetField(target);
    if (bad) return this.fail(root, account, t('project.yaml の target の {field} の形が正しくありません', { field: bad }));
    const devices = await this.devices();
    let serial = target.serial ?? (target.avd ? await this.runningAvd(target.avd, devices) : null);
    let started: Running['started'];
    if (target.serial && !devices.includes(target.serial)) return this.fail(root, account, t('端末 {serial} がつながっていません', { serial: target.serial }));
    if (!serial && target.avd) {
      if (!tools.emulator) return this.fail(root, account, t('エミュレータが入っていません（Android Studio の SDK Manager で「Android Emulator」を入れる）'));
      const port = freeEmulatorPort(devices);
      if (port === null) return this.fail(root, account, t('エミュレータの空きがありません'));
      serial = `emulator-${port}`;
      const child = this.deps.spawn(tools.emulator, ['-avd', target.avd, '-port', String(port), '-no-window', '-no-audio', '-no-boot-anim']);
      started = child;
      child.onExit((_code, error) => {
        const r = this.running.get(root);
        if (!r || r.serial !== serial || r.stopping) return;
        // 起動を待っている間に終わった・起動できなかったら、待つのをやめて理由を出す
        r.stopping = true;
        this.stopped(root, error ? t('エミュレータを起動できませんでした（{message}）', { message: error.message }) : t('エミュレータが終了しました'));
      });
    }
    const r: Running = { serial: serial!, title: target.avd ?? target.serial ?? serial!, account, started, status: 'starting', size: { width: 0, height: 0 }, input: newInputState(), queue: Promise.resolve(), watching: false, generation: 0, loopDone: Promise.resolve(), stopping: false };
    this.running.set(root, r);
    this.emit(root);
    if (!(await this.waitBoot(r))) {
      // 途中で終わった（起動できなかった等）なら、その理由をもう出している
      if (this.running.get(root) !== r) return this.state(root);
      await this.close(root);
      return this.fail(root, account, t('端末の起動を待ちきれませんでした'));
    }
    if (this.running.get(root) !== r) return this.state(root);
    if (target.appId) {
      // monkey では前に出ないことがある（Android 16 で確かめた）。起動する画面を引き当ててから am start で開く
      const resolved = (await this.adb(r.serial, ['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', target.appId]))?.toString('utf8').trim().split(/\r?\n/).pop() ?? '';
      const component = /^[\w.]+\/[\w.$]+$/.test(resolved) ? resolved : null;
      // 調べている間に閉じた・開き直したら起動しない（閉じた端末の画面を切り替えない）
      if (r.stopping || this.running.get(root) !== r) return this.state(root);
      // adb shell は端末のシェルを通す。入れ子のクラス名の $ を変数として読ませないよう一重引用で包む（形は上で確かめてあり ' は入らない）
      if (component) await this.adb(r.serial, ['shell', 'am', 'start', '-W', '-n', `'${component}'`], 30_000);
      else r.note = t('アプリ {appId} が端末に入っていません', { appId: target.appId });
    }
    r.status = 'open';
    this.emit(root);
    return this.state(root);
  }

  private async waitBoot(r: Running): Promise<boolean> {
    const until = this.deps.now() + BOOT_MS;
    while (this.deps.now() < until && !r.stopping) {
      const out = await this.adb(r.serial, ['shell', 'getprop', 'sys.boot_completed'], 5_000);
      if (out?.toString('utf8').trim() === '1') return true;
      await this.deps.sleep(1_000);
    }
    return false;
  }

  private fail(root: string, account: string, error: string): AppWindowState {
    const state: AppWindowState = { status: 'closed', account, error };
    this.last.set(root, state);
    this.deps.onChange(root, state);
    return state;
  }

  private stopped(root: string, error?: string): void {
    const r = this.running.get(root);
    if (!r) return;
    r.watching = false;
    this.running.delete(root);
    this.last.set(root, { status: 'closed', account: r.account, ...(error ? { error } : {}) });
    this.deps.onChange(root, this.last.get(root)!);
  }

  /** 映すのを始める・やめる。映している間だけ写しを撮り続ける */
  watch(root: string, on: boolean): void {
    const r = this.running.get(root);
    if (!r) return;
    if (!on) {
      r.watching = false;
      return;
    }
    if (r.watching) return;
    r.watching = true;
    r.generation += 1;
    const generation = r.generation;
    const previous = r.loopDone;
    r.loopDone = previous.then(() => this.loop(root, r, generation));
  }

  private async loop(root: string, r: Running, generation: number): Promise<void> {
    while (r.watching && r.generation === generation && this.running.get(root) === r) {
      if (r.status === 'open') {
        const png = await this.adb(r.serial, ['exec-out', 'screencap', '-p'], 10_000);
        const size = png ? pngSize(png) : null;
        if (png && size && r.watching && r.generation === generation) {
          r.size = size;
          this.deps.onFrame(root, { data: png.toString('base64'), width: size.width, height: size.height, window: 'android', layer: 'android', bounds: null, mime: 'image/png' });
        }
      }
      await this.deps.sleep(FRAME_GAP_MS);
    }
  }

  /** どのテスト先の写しも止める（テスト先を切り替える前に。端末は閉じない） */
  unwatchAll(): void {
    for (const r of this.running.values()) r.watching = false;
  }

  /** 人の操作を端末に送る（前の命令が終わってから次を流す） */
  input(root: string, input: MirrorInput): void {
    const r = this.running.get(root);
    if (!r || r.status !== 'open' || r.size.width === 0) return;
    // 打てない文字は捨てずに知らせる（窓で触る代わりが無いので、黙っていると入らない理由が分からない）
    const unsupported = textUnsupported(input);
    const note = unsupported ? t('日本語など、英数字と記号以外の文字はいまは端末に打てません') : undefined;
    if (note !== r.inputNote && (unsupported || input.kind === 'text' || (input.kind === 'key' && input.event === 'down'))) {
      r.inputNote = note;
      this.emit(root);
    }
    const commands = androidCommands(input, r.size, r.input, this.deps.now());
    // 待っている間に閉じた・開き直したら送らない（閉じた端末に残りの行や Enter を打たない）
    for (const args of commands) {
      r.queue = r.queue.then(async () => {
        if (r.stopping || this.running.get(root) !== r) return;
        await this.adb(r.serial, args);
      });
    }
  }

  async close(root: string): Promise<void> {
    const r = this.running.get(root);
    if (!r) return;
    r.stopping = true;
    r.watching = false;
    if (r.started) {
      // 窓が無いので、emu kill で止める。答えなければプロセスを止める
      if ((await this.adb(r.serial, ['emu', 'kill'], 10_000)) === null) r.started.kill();
    }
    this.stopped(root);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((root) => this.close(root)));
  }
}
