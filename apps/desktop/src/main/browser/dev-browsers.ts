import { spawn } from 'node:child_process';
import { t } from '../i18n.ts';

/**
 * 開発起動（ソースから `npm run dev`）のとき、Playwright のブラウザ本体を揃える。
 *
 * ランナーは `launch({ headless: true })` で Chromium の headless shell を使う。これは npm の依存ではなく
 * `playwright install chromium` で別に落とすもので、入っていない（または Playwright の版が変わって
 * 必要な版が変わった）と、ランナーが「Executable doesn't exist ...」で落ちる。
 * `npx playwright install chromium` を人に頼む代わりに、起動時にアプリが自分で走らせる。
 * `install` は入っていれば何もせずすぐ終わるので、毎回走らせてよい。
 *
 * 配布版は同梱ブラウザ（runner-path.ts の runnerEnv）を使うので、ここは通らない。
 */

export type InstallState =
  | { kind: 'idle' }
  | { kind: 'installing' }
  | { kind: 'ready' }
  | { kind: 'failed'; reason: string };

export type InstallArgs = {
  /** playwright/cli.js の場所 */
  cli: string;
  /** Node として動かす実行ファイル（Electron なら ELECTRON_RUN_AS_NODE を付ける） */
  execPath: string;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
};

const BROWSERS = ['chromium'];

export class DevBrowsers {
  private state: InstallState = { kind: 'idle' };
  private done: Promise<void> = Promise.resolve();

  get status(): InstallState {
    return this.state;
  }

  /** 揃え始める。終わりを待ちたいときは返り値を await する（失敗しても reject しない）。 */
  start({ cli, execPath, env, log = () => {} }: InstallArgs): Promise<void> {
    if (this.state.kind === 'installing') return this.done;
    this.state = { kind: 'installing' };
    log(`[browsers] ${t('Playwright のブラウザを確かめています（無ければダウンロードします。初回は数百 MB）')}`);
    this.done = new Promise<void>((resolve) => {
      let child;
      try {
        child = spawn(execPath, [cli, 'install', ...BROWSERS], {
          env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '1' },
          // 進み具合は `npm run dev` を動かした端末に出す
          stdio: 'inherit',
          windowsHide: true,
        });
      } catch (e) {
        this.state = { kind: 'failed', reason: e instanceof Error ? e.message : String(e) };
        resolve();
        return;
      }
      child.on('error', (e) => {
        this.state = { kind: 'failed', reason: e.message };
        log(`[browsers] ${t('起動できませんでした: {error}', { error: e.message })}`);
        resolve();
      });
      child.on('exit', (code, signal) => {
        if (code === 0) {
          this.state = { kind: 'ready' };
          log(`[browsers] ${t('ブラウザは揃っています')}`);
        } else {
          const reason = signal ? t('シグナル {signal}', { signal }) : t('終了コード {code}', { code: String(code) });
          this.state = { kind: 'failed', reason };
          log(`[browsers] ${t('ブラウザの準備に失敗しました（{reason}）', { reason })}`);
        }
        resolve();
      });
    });
    return this.done;
  }

  /**
   * ランナーを走らせる直前の関所。確かめている途中なら終わるまで待ってから、揃っていなければ人に分かる言葉で止める。
   * 入っていれば `install` はすぐ終わるが、遅い PC では起動直後の実行がこの確認と重なる。断ると人がもう一度押すことになるので待つ。
   */
  async ready(): Promise<void> {
    if (this.state.kind === 'installing') await this.done;
    this.assertReady();
  }

  /**
   * 今の状態での関所。揃っていなければ、人に分かる言葉で止める
   * （ランナーに任せると Playwright 英語の長いスタックになる）。
   */
  assertReady(): void {
    switch (this.state.kind) {
      case 'ready':
      case 'idle':
        return;
      case 'installing':
        throw new Error(
          t('ブラウザを準備しています（初回は数百 MB のダウンロード。進み具合は npm run dev を動かした端末に出ます）。終わってからもう一度試してください。'),
        );
      case 'failed':
        throw new Error(
          t('ブラウザの準備に失敗しました（{reason}）。リポジトリの直下で `npx playwright install chromium` を実行してから、アプリを起動し直してください。', { reason: this.state.reason }),
        );
    }
  }
}
