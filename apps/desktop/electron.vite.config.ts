import path from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { execFileSync } from 'node:child_process';
import { sanitizeRepoUrl, type BuildInfo } from './src/main/app/source-policy';

/**
 * ビルド元（コミットと origin）を main に焼き込む。手元でビルドした版は、これを頼りに
 * 「ソースから更新」（src/main/app/source-updater.ts）で main の進みを見つける。
 */
function buildInfo(): BuildInfo {
  const git = (...args: string[]): string | null => {
    try {
      return execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return null;
    }
  };
  return {
    commit: git('rev-parse', 'HEAD'),
    dirty: Boolean(git('status', '--porcelain', '--untracked-files=no')),
    repoUrl: sanitizeRepoUrl(git('remote', 'get-url', 'origin')),
    ci: Boolean(process.env.CI),
  };
}

// renderer の root / input は electron-vite の既定（src/renderer, src/renderer/index.html）に任せる。
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: { __ECHO_BUILD__: JSON.stringify(buildInfo()) },
    resolve: {
      alias: {
        // core は out/main に束ねる（配布アプリに node_modules を持たせないため）。
        // dist(CJS) だと Rollup が名前付き export を解決できないので TS ソースを直接指す。
        '@gnosis-echo/core': path.resolve(__dirname, '../../packages/core/src/index.ts'),
        '@gnosis-echo/protocol': path.resolve(__dirname, '../../packages/protocol/src/index.ts'),
        // AI まわり（CLI と共有）。core と同じく out/main に束ねる
        '@gnosis-echo/ai': path.resolve(__dirname, '../../packages/ai/src/index.ts'),
        // コードレビューの結果を読むだけ（node の組み込みしか使わない）。束ねて配布アプリに入れる
        '@gnosis-echo/code-review/results': path.resolve(__dirname, '../../packages/code-review/src/results.mjs'),
        // 画面での確かめの記録の形（紙芝居つき #1271。node の組み込みしか使わない）
        '@gnosis-echo/code-review/screen': path.resolve(__dirname, '../../packages/code-review/src/screen-record.mjs'),
      },
    },
    build: {
      rollupOptions: {
        // ble-scanner = スマホのパスキーの Bluetooth を拾う utilityProcess（main/browser/hybrid-session.ts が起こす）
        input: {
          index: path.resolve(__dirname, 'src/main/index.ts'),
          'ble-scanner': path.resolve(__dirname, 'src/main/browser/ble-scanner.ts'),
          // code-worker = 会話の AI が書いたコードを隔離した箱（QuickJS）で動かす worker（main/code/code-runs.ts が起こす）
          'code-worker': path.resolve(__dirname, 'src/main/code/code-worker.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        // アプリの中のブラウザのページに入れる記録スクリプト（core の 1 ファイルだけを束ねる）
        '@gnosis-echo/core/recorder-script': path.resolve(__dirname, '../../packages/core/src/recorder-script.ts'),
        '@gnosis-echo/core/a11y': path.resolve(__dirname, '../../packages/core/src/a11y.ts'),
        // 保存してあった IndexedDB をページより先に入れる
        '@gnosis-echo/core/indexed-db': path.resolve(__dirname, '../../packages/core/src/indexed-db.ts'),
        // ログインのフォームの見分け（CLI の実行も同じものをページに入れる）
        '@gnosis-echo/core/login-form-script': path.resolve(__dirname, '../../packages/core/src/login-form-script.ts'),
      },
    },
    build: {
      rollupOptions: {
        // index = echo の画面（renderer）用、browser = アプリの中のブラウザ（対象のページ）用
        input: {
          index: path.resolve(__dirname, 'src/preload/index.ts'),
          browser: path.resolve(__dirname, 'src/preload/browser.ts'),
        },
      },
    },
  },
  renderer: {
    plugins: [react()],
    resolve: {
      alias: {
        // renderer が core から取り込むのは DOM にも Node にも依存しない部品だけ（ファイルの文字取り出し・端末の一覧）
        '@gnosis-echo/core/file-text': path.resolve(__dirname, '../../packages/core/src/file-text.ts'),
        '@gnosis-echo/core/device': path.resolve(__dirname, '../../packages/core/src/device.ts'),
        '@gnosis-echo/core/test-tags': path.resolve(__dirname, '../../packages/core/src/test-tags.ts'),
        '@gnosis-echo/core/cron': path.resolve(__dirname, '../../packages/core/src/cron.ts'),
        '@gnosis-echo/core/report': path.resolve(__dirname, '../../packages/core/src/report.ts'),
        '@gnosis-echo/core/conditions': path.resolve(__dirname, '../../packages/core/src/conditions.ts'),
        '@gnosis-echo/core/net-rules': path.resolve(__dirname, '../../packages/core/src/net-rules.ts'),
        '@gnosis-echo/core/net-speed': path.resolve(__dirname, '../../packages/core/src/net-speed.ts'),
        '@gnosis-echo/core/carry-site-groups': path.resolve(__dirname, '../../packages/core/src/carry-site-groups.ts'),
        '@gnosis-echo/core/tab-memory': path.resolve(__dirname, '../../packages/core/src/tab-memory.ts'),
        '@gnosis-echo/core/action-timing': path.resolve(__dirname, '../../packages/core/src/action-timing.ts'),
        '@gnosis-echo/core/a11y': path.resolve(__dirname, '../../packages/core/src/a11y.ts'),
      },
    },
  },
});
