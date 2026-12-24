import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { app, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import {
  FIRST_CHECK_DELAY_MS,
  downloadPageUrl,
  feedUrlFromAppUpdateYml,
  installMode,
  isChannelFileMissing,
  isCheckDue,
  type AppUpdater,
  type InstallMode,
  type UpdateChannel,
  type UpdateStatus,
} from './update-policy';

/**
 * 自動更新（electron-updater）。「確認 → 更新する（ユーザー操作）→ ダウンロードが済んだらそのまま再起動して適用」。
 * 押すのは 1 回だけ（ダウンロード済みで「再起動して更新」をもう一度押させない）。
 *
 * - 配信先はビルド時の ECHO_UPDATE_URL（generic provider）。electron-builder が
 *   Resources/app-update.yml に書くので、それが無いビルドは更新確認そのものをしない。
 *   リポジトリが private のあいだは GitHub provider（トークン同梱が要る）を使わない。
 * - 送るのはフィード（latest*.yml）への GET だけ。端末の識別子は送らない（テレメトリなしの方針）。
 * - 未署名 mac / portable 版はアプリ内で入れ替えられないので、ダウンロードページを開く（manual）。
 * - 「受け取る版」が先行版（rc）なら rc-mac.yml / rc.yml、開発版（dev）なら dev-mac.yml / dev.yml を見る。まだ無ければ正式版を見る。
 * - 実行・組み立て・会話・ブラウザの途中でも再起動してよい。止まったものは起動し直したあと続きから
 *   （ブラウザの並び・会話の返事・組み立ての仕事・実行の残り・手で始めた探検。index.ts の resume…）。
 */
export type UpdaterDeps = {
  send: (status: UpdateStatus) => void;
  getAutoCheck: () => boolean;
  setAutoCheck: (on: boolean) => void;
  getLastCheckAt: () => number | undefined;
  setLastCheckAt: (at: number) => void;
  /** 受け取る更新の種類（無ければ正式版だけ） */
  getChannel?: () => UpdateChannel;
};

export class Updater implements AppUpdater {
  private status: UpdateStatus;
  private readonly feedUrl: string | null;
  private readonly mode: Exclude<InstallMode, 'source'>;
  private timer: NodeJS.Timeout | undefined;
  private listening = false;
  private quietCheck = false;

  constructor(private readonly deps: UpdaterDeps) {
    this.feedUrl = app.isPackaged ? readFeedUrl() : null;
    this.mode = installMode({
      platform: process.platform,
      macSigned: process.platform === 'darwin' && isMacDeveloperIdSigned(),
      winPortable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR),
      linuxAppImage: Boolean(process.env.APPIMAGE),
    });
    this.status = {
      state: this.feedUrl ? 'idle' : 'disabled',
      currentVersion: app.getVersion(),
      mode: this.mode,
      autoCheck: deps.getAutoCheck(),
    };
  }

  get snapshot(): UpdateStatus {
    return this.status;
  }

  /** 配信先が設定されたビルドか。false なら更新確認そのものをしない */
  get enabled(): boolean {
    return this.feedUrl !== null;
  }

  /** 起動後しばらく待ってから確認し、その後は 1 時間おきに「前回から 6 時間経ったか」を見る。 */
  start(): void {
    if (!this.feedUrl) return;
    setTimeout(() => this.poke(), FIRST_CHECK_DELAY_MS);
    this.timer = setInterval(() => this.poke(), 60 * 60 * 1000);
    this.timer.unref();
  }

  poke(): void {
    if (!this.feedUrl || !this.deps.getAutoCheck()) return;
    if (!isCheckDue(this.deps.getLastCheckAt(), Date.now())) return;
    void this.check(false);
  }

  setAutoCheck(on: boolean): void {
    this.deps.setAutoCheck(on);
    this.update({ autoCheck: on });
  }

  async check(userInitiated: boolean): Promise<void> {
    if (!this.feedUrl) {
      this.update({ state: 'disabled', userInitiated });
      return;
    }
    // ダウンロード中・済みの状態を「確認中」で上書きしない
    if (this.status.state === 'downloading' || this.status.state === 'downloaded') {
      this.update({ userInitiated });
      return;
    }
    this.listen();
    // 自動確認は裏で行い、失敗も出さない。出ている「更新があります」を消さないため（source-updater と同じ）
    this.quietCheck = !userInitiated && this.status.state === 'available';
    if (!this.quietCheck) this.update({ state: 'checking', userInitiated, message: undefined });
    try {
      this.useChannel(this.deps.getChannel?.() ?? 'latest');
      try {
        await autoUpdater.checkForUpdates();
      } catch (e) {
        if (!(isChannelFileMissing(e) && autoUpdater.channel !== 'latest')) throw e;
        // 先行版・開発版をまだ一度も出していない配信先。正式版を見る
        this.useChannel('latest');
        await autoUpdater.checkForUpdates();
      }
      this.deps.setLastCheckAt(Date.now());
    } catch (e) {
      // イベント側（'error'）でも拾うが、checkForUpdates 自体が投げる経路もある
      this.failed(e);
    }
  }

  /** auto: アプリ内でダウンロード。manual: ダウンロードページをブラウザで開く。 */
  async download(): Promise<void> {
    if (!this.feedUrl) return;
    if (this.mode === 'manual') {
      await shell.openExternal(downloadPageUrl(this.feedUrl));
      return;
    }
    if (this.status.state !== 'available') return;
    this.update({ state: 'downloading', percent: 0 });
    try {
      await autoUpdater.downloadUpdate();
    } catch (e) {
      this.update({ state: 'error', message: errorMessage(e), userInitiated: true });
    }
  }

  install(): void {
    if (this.status.state !== 'downloaded') return;
    // isSilent=false（Windows はインストーラの進捗を出す）, isForceRunAfter=true（入れ替え後に起動し直す）
    autoUpdater.quitAndInstall(false, true);
  }

  // 中止とログはソースから更新（source-updater.ts）のためのもの。配信版のダウンロードは短く、画面にも出さない
  cancel(): void {}
  openLog(): void {}

  /** electron-updater は channel を入れると allowDowngrade を true にするので、入れるたびに戻す（rc から正式版へ戻しても版は下げない） */
  private useChannel(channel: UpdateChannel): void {
    autoUpdater.channel = channel;
    autoUpdater.allowDowngrade = false;
  }

  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    autoUpdater.autoDownload = false;
    // ダウンロード済みなら、次にアプリを終了したときにも適用する（auto のときだけ意味がある）
    autoUpdater.autoInstallOnAppQuit = this.mode === 'auto';
    autoUpdater.allowDowngrade = false;
    // electron-updater は userData/.updaterId のランダム ID を x-user-staging-id ヘッダで毎回送る。
    // 端末を識別できてしまうので固定値で上書きする（段階配信の抽選は手元の値で行われるので影響しない）
    autoUpdater.requestHeaders = { 'x-user-staging-id': '00000000-0000-4000-8000-000000000000' };
    autoUpdater.on('update-available', (info) => this.update({ state: 'available', version: info.version }));
    autoUpdater.on('update-not-available', () => this.update({ state: 'not-available', version: undefined }));
    autoUpdater.on('download-progress', (p) => this.update({ state: 'downloading', percent: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', (info) => {
      this.update({ state: 'downloaded', version: info.version, percent: 100 });
      // ダウンロードは「更新する」を押したときにしか始まらないので、済んだらそのまま入れ替える。
      // イベントの中で quitAndInstall を呼ぶと electron-updater の後始末と重なるので、一拍おく
      setImmediate(() => this.install());
    });
    autoUpdater.on('error', (e) => {
      // 先行版のフィードが無いときは check() が正式版で確かめ直す
      if (isChannelFileMissing(e) && autoUpdater.channel !== 'latest') return;
      this.failed(e);
    });
  }

  private failed(e: unknown): void {
    if (this.quietCheck && this.status.state === 'available') return;
    this.update({ state: 'error', message: errorMessage(e) });
  }

  private update(patch: Partial<UpdateStatus>): void {
    this.status = { ...this.status, ...patch };
    this.deps.send(this.status);
  }
}

function readFeedUrl(): string | null {
  try {
    return feedUrlFromAppUpdateYml(fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8'));
  } catch {
    return null;
  }
}

/** Squirrel.Mac は Developer ID 署名が無いと入れ替えに失敗するので、先に見分ける。 */
function isMacDeveloperIdSigned(): boolean {
  // .../gnosis-echo.app/Contents/MacOS/gnosis-echo → .../gnosis-echo.app
  const bundle = path.resolve(path.dirname(process.execPath), '../..');
  const r = spawnSync('codesign', ['-dv', '--verbose=2', bundle], { encoding: 'utf8' });
  return r.status === 0 && /Authority=Developer ID Application/.test(r.stderr ?? '');
}

function errorMessage(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  // electron-updater のエラーは HTTP 応答全文を含むことがあるので 1 行目だけにする
  return text.split('\n')[0].slice(0, 300);
}
